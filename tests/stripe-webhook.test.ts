import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks ---------------------------------------------------------------

const constructEvent = vi.fn();
let stripeConfigured = true;

vi.mock("@/lib/stripe", () => ({
  get isStripeConfigured() {
    return stripeConfigured;
  },
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => constructEvent(...a) },
  },
}));

const sendEmail = vi.fn(async () => {});
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

vi.mock("@/lib/site-config", () => ({
  siteConfig: { name: "ABCAC", shortName: "ABCAC", contact: { email: "abcac@abcac.org", emailHref: "mailto:abcac@abcac.org", phone: "480-980-1770" } },
}));

let adminClient: ReturnType<typeof makeAdmin>;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => adminClient,
}));

import { POST } from "@/app/api/stripe/webhook/route";

// ---- Fake admin client ---------------------------------------------------
//
// Records insert/update calls per table and serves canned reads. Each
// .from(table) returns a fresh chainable builder; terminal read methods
// resolve to { data } configured via `reads`, and insert/update resolve to
// { error: null } while logging the payload to `calls`.

type Call = { table: string; op: string; payload?: unknown };

function makeAdmin(opts: {
  reads?: Partial<{
    payments: unknown; // idempotency lookup (.maybeSingle)
    profile: unknown; // profiles read (.maybeSingle)
    paymentSubmission: unknown;
    application: unknown; // applications read (.maybeSingle)
    testingRequest: unknown; // testing_requests read (.maybeSingle)
    /** Other PAID payment forms for the same record (the duplicate-payment lookup, `.neq("id", …)`). */
    otherPaidSubmissions: unknown[];
    /** Payment rows already recorded for the event's Checkout Session (the one-payment-per-session lookup). */
    sessionPayments: unknown[];
  }>;
  /**
   * Result of an awaited `update(...)` chain, per table. By default an update
   * matches one row (`{ data: [{ id }], error: null }`); pass `{ data: [] }` for
   * "no row matched" or `{ error }` for a failed write.
   */
  updates?: Record<string, { data?: unknown; error?: unknown }>;
  /** Error returned by `insert` into a table (e.g. a duplicate payments row). */
  insertErrors?: Record<string, unknown>;
} = {}) {
  const calls: Call[] = [];
  const reads = opts.reads ?? {};

  function from(table: string) {
    const b: Record<string, unknown> = {};
    let pendingOp: string | null = null;
    let excludesOwnRow = false;
    b.neq = () => { excludesOwnRow = true; return b; };
    b.limit = () => b;
    b.insert = (payload: unknown) => {
      calls.push({ table, op: "insert", payload });
      return { error: opts.insertErrors?.[table] ?? null };
    };
    b.update = (payload: unknown) => {
      pendingOp = "update";
      calls.push({ table, op: "update", payload });
      return b;
    };
    b.select = () => b;
    b.eq = () => b;
    b.in = () => b;
    b.maybeSingle = async () => {
      if (table === "payments") return { data: reads.payments ?? null };
      if (table === "profiles") return { data: reads.profile ?? null };
      if (table === "payment_submissions") return { data: reads.paymentSubmission ?? null };
      if (table === "applications") return { data: reads.application ?? null };
      if (table === "testing_requests") return { data: reads.testingRequest ?? null };
      return { data: null };
    };
    // Awaiting the chain itself (an update, with or without .select("id")).
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
      const configured = opts.updates?.[table];
      const result = pendingOp === "update"
        ? { data: configured ? configured.data ?? null : [{ id: "row-1" }], error: configured?.error ?? null }
        : table === "payment_submissions" && excludesOwnRow
          ? { data: reads.otherPaidSubmissions ?? [], error: null }
          : table === "payments"
            ? { data: reads.sessionPayments ?? [], error: null }
            : { data: null, error: null };
      return Promise.resolve(result).then(onF, onR);
    };
    return b;
  }

  return { from: vi.fn(from), calls };
}

/**
 * A notification about the PROGRESS of the member's record ("application fee
 * received, packet in review", "ready for pre-registration"). Every recorded
 * payment also gets one plain "Payment received" notice in the billing
 * category; that one says only that the money arrived and is asserted separately.
 */
function isProgressNotice(c: Call) {
  return c.table === "notifications" && c.op === "insert" && (c.payload as { category?: string }).category !== "billing";
}
function billingNotices() {
  return adminClient.calls
    .filter((c) => c.table === "notifications" && c.op === "insert" && (c.payload as { category?: string }).category === "billing")
    .map((c) => c.payload as { member_id: string; title: string; body: string; link: string });
}

/** Staff tasks (member_tasks inserts) recorded on the current admin client. */
function staffTasks() {
  return adminClient.calls
    .filter((c) => c.table === "member_tasks" && c.op === "insert")
    .map((c) => c.payload as { title: string; detail: string; priority: string; visible_to_member: boolean });
}

function checkoutEvent(id: string, metadata: Record<string, string>, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "checkout.session.completed",
    data: { object: { id: `cs_${id}`, client_reference_id: "user-1", amount_total: 15000, currency: "usd", mode: "payment", payment_intent: "pi_1", metadata: { member_id: "user-1", product_name: "Test product", ...metadata }, ...extra } },
  };
}

function req(): Request {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": "sig_test" },
    body: "raw-body",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stripeConfigured = true;
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  adminClient = makeAdmin();
  sendEmail.mockClear();
});

describe("POST /api/stripe/webhook", () => {
  it("returns 500 when payments not configured / no webhook secret", async () => {
    stripeConfigured = false;
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "payments_not_configured" });

    stripeConfigured = true;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const res2 = await POST(req());
    expect(res2.status).toBe(500);
  });

  it("rejects a request whose signature can't be verified (400)", async () => {
    constructEvent.mockImplementation(() => {
      throw new Error("bad sig");
    });
    const res = await POST(req());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("invalid signature");
  });

  it("is idempotent — ignores an event id already recorded", async () => {
    adminClient = makeAdmin({ reads: { payments: { id: "p-existing" } } });
    constructEvent.mockReturnValue({
      id: "evt_dup",
      type: "checkout.session.completed",
      data: { object: { id: "cs_1", metadata: {} } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    // No payment insert should have happened.
    expect(adminClient.calls.some((c) => c.table === "payments" && c.op === "insert")).toBe(false);
  });

  it("ignores irrelevant event types but still acknowledges (200)", async () => {
    constructEvent.mockReturnValue({
      id: "evt_other",
      type: "customer.subscription.updated",
      data: { object: {} },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(adminClient.calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("writes a payment row on checkout.session.completed", async () => {
    adminClient = makeAdmin({ reads: { profile: { email: "m@example.com", first_name: "Jo" }, paymentSubmission: { id: "ps-1", form_type: "general_payment", linked_record_type: null, linked_record_id: null, payer_first_name: "Jo", payer_last_name: "Member", payer_email: "m@example.com", payer_phone: "4805551212", reference_number: null, notes: null } } });
    constructEvent.mockReturnValue({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_123",
          client_reference_id: "user-1",
          customer: "cus_9",
          amount_total: 25000,
          currency: "usd",
          mode: "payment",
          payment_intent: "pi_1",
          metadata: {
            slug: "initial-cert",
            product_name: "Initial Certification",
            member_id: "user-1",
            credential_level: "CACI",
            exam_mode: "remote",
            payment_submission_id: "ps-1",
          },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert).toBeTruthy();
    expect(insert!.payload).toMatchObject({
      member_id: "user-1",
      stripe_session_id: "cs_123",
      stripe_event_id: "evt_1",
      slug: "initial-cert",
      product_name: "Initial Certification",
      amount_cents: 25000,
      currency: "usd",
      mode: "payment",
      credential_level: "CACI",
      exam_mode: "remote",
      status: "paid",
      payment_submission_id: "ps-1",
    });

    // Persists the stripe_customer_id back onto the profile.
    const profileUpdate = adminClient.calls.find(
      (c) => c.table === "profiles" && c.op === "update",
    );
    expect(profileUpdate!.payload).toMatchObject({ stripe_customer_id: "cus_9" });

    // Sends a best-effort receipt email.
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "m@example.com" });
    expect(sendEmail.mock.calls[1][0]).toMatchObject({ to: "abcac@abcac.org" });

    // Shared templates: the receipt claims no attachment and names no processor;
    // the staff email links to Finance with an absolute URL.
    const receipt = sendEmail.mock.calls[0][0] as unknown as { subject: string; html: string; text: string };
    expect(receipt.subject).toBe("Your ABCAC payment receipt");
    expect(`${receipt.html} ${receipt.text}`).not.toMatch(/attached|staff processing|stripe/i);
    expect(receipt.text).toContain("Amount paid");
    const staff = sendEmail.mock.calls[1][0] as unknown as { subject: string; html: string };
    expect(staff.subject).toMatch(/^Payment received: /);
    expect(staff.html).toMatch(/href="https?:\/\/[^"]+\/admin\/finance"/);
  });

  it("populates payments.application_id from an application_fee checkout", async () => {
    adminClient = makeAdmin({ reads: { profile: { email: "m@example.com", first_name: "Jo" } } });
    constructEvent.mockReturnValue({
      id: "evt_appfee",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_appfee",
          client_reference_id: "user-1",
          amount_total: 37500,
          currency: "usd",
          mode: "payment",
          metadata: {
            slug: "initial-certification-full-application-exam-fee",
            product_name: "Initial Certification",
            member_id: "user-1",
            payment_type: "application_fee",
            form_type: "application_fee",
            application_id: "app-42",
          },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert!.payload).toMatchObject({ application_id: "app-42" });
  });

  it("populates payments.application_id from a certification_sync checkout via sync_application_id", async () => {
    adminClient = makeAdmin({ reads: { profile: { email: "m@example.com", first_name: "Jo" } } });
    constructEvent.mockReturnValue({
      id: "evt_sync",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_sync",
          client_reference_id: "user-1",
          amount_total: 1500,
          currency: "usd",
          mode: "subscription",
          metadata: {
            slug: "certification-sync",
            product_name: "Certification Sync",
            member_id: "user-1",
            payment_type: "cert_sync",
            form_type: "certification_sync",
            sync_application_id: "app-sync-9",
          },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert!.payload).toMatchObject({ application_id: "app-sync-9" });
  });

  it("marks a reciprocity request paid when metadata flags it", async () => {
    constructEvent.mockReturnValue({
      id: "evt_recip",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_recip",
          client_reference_id: "user-1",
          amount_total: 15000,
          currency: "usd",
          mode: "payment",
          metadata: {
            form_type: "reciprocity_request",
            payment_type: "reciprocity",
            reciprocity_request_id: "rr-7",
            member_id: "user-1",
          },
        },
      },
    });

    await POST(req());
    const update = adminClient.calls.find((c) => c.table === "reciprocity_requests" && c.op === "update");
    expect(update).toBeTruthy();
    expect(update!.payload).toMatchObject({ payment_status: "paid", stripe_session_id: "cs_recip" });
  });

  it("marks an invoice paid when metadata carries invoice_id", async () => {
    constructEvent.mockReturnValue({
      id: "evt_inv",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_inv",
          client_reference_id: "user-1",
          payment_intent: "pi_42",
          amount_total: 15000,
          currency: "usd",
          mode: "payment",
          metadata: { form_type: "invoice", invoice_id: "inv-1", member_id: "user-1" },
        },
      },
    });

    await POST(req());
    const update = adminClient.calls.find((c) => c.table === "invoices" && c.op === "update");
    expect(update).toBeTruthy();
    expect(update!.payload).toMatchObject({ status: "paid", stripe_payment_intent: "pi_42" });
  });

  it("moves a paid testing request into the SMT staff queue", async () => {
    constructEvent.mockReturnValue({
      id: "evt_testing",
      type: "checkout.session.completed",
      data: { object: { id: "cs_testing", client_reference_id: "user-1", amount_total: 22500, currency: "usd", mode: "payment", metadata: { form_type: "testing_preregistration", payment_type: "testing", testing_request_id: "tr-1", exam_code: "ADC", member_id: "user-1" } } },
    });
    await POST(req());
    expect(adminClient.calls.find((c) => c.table === "testing_requests" && c.op === "update")?.payload).toMatchObject({ payment_status: "paid", status: "paid", stripe_session_id: "cs_testing" });
    expect(adminClient.calls.find((c) => c.table === "member_tasks" && c.op === "insert")?.payload).toMatchObject({ title: "Pre-register ADC exam candidate with SMT", priority: "high" });
    expect(adminClient.calls.find(isProgressNotice)?.payload).toMatchObject({ link: "/account/testing" });
  });

  it("moves a paid certification sync request into admin review", async () => {
    constructEvent.mockReturnValue({
      id: "evt_sync",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_sync",
          client_reference_id: "user-1",
          amount_total: 9000,
          currency: "usd",
          mode: "payment",
          metadata: {
            form_type: "certification_sync",
            slug: "certification-sync",
            member_id: "user-1",
            sync_months: "6",
            sync_application_id: "app-sync-1",
          },
        },
      },
    });

    await POST(req());
    const applicationUpdate = adminClient.calls.find((c) => c.table === "applications" && c.op === "update");
    expect(applicationUpdate?.payload).toEqual({ status: "under_review" });

    const taskUpdate = adminClient.calls.find((c) => c.table === "member_tasks" && c.op === "update");
    expect(taskUpdate?.payload).toMatchObject({
      detail: expect.stringContaining("app-sync-1"),
    });

    expect(adminClient.calls.find((c) => c.table === "certifications" && c.op === "update")).toBeUndefined();
  });


  // ---- Hardening: authority comes from server-set form_type, never from ids alone
  it("ignores invoice_id on a general product checkout (form_type is not invoice)", async () => {
    constructEvent.mockReturnValue({
      id: "evt_forged_inv",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_forged",
          client_reference_id: "user-1",
          amount_total: 2500,
          currency: "usd",
          mode: "payment",
          metadata: { form_type: "general_payment", slug: "printed-certificate-copy", invoice_id: "someone-elses-invoice", member_id: "user-1" },
        },
      },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "invoices" && c.op === "update")).toBeUndefined();
    // The payment itself is still recorded.
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeTruthy();
  });

  it("ignores reciprocity/testing/application markers without the matching form_type", async () => {
    constructEvent.mockReturnValue({
      id: "evt_forged_multi",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_forged2",
          client_reference_id: "user-1",
          amount_total: 2500,
          currency: "usd",
          mode: "payment",
          metadata: {
            form_type: "general_payment",
            payment_type: "testing",
            testing_request_id: "tr-9",
            reciprocity_request_id: "rr-9",
            application_id: "app-9",
            member_id: "user-1",
          },
        },
      },
    });
    await POST(req());
    expect(adminClient.calls.find((c) => c.table === "testing_requests")).toBeUndefined();
    expect(adminClient.calls.find((c) => c.table === "reciprocity_requests")).toBeUndefined();
    expect(adminClient.calls.find((c) => c.table === "applications")).toBeUndefined();
  });

  it("skips an unpaid (delayed payment method) session and records nothing yet", async () => {
    constructEvent.mockReturnValue({
      id: "evt_unpaid",
      type: "checkout.session.completed",
      data: {
        object: { id: "cs_unpaid", client_reference_id: "user-1", payment_status: "unpaid", amount_total: 15000, currency: "usd", mode: "payment", metadata: { form_type: "invoice", invoice_id: "inv-1", member_id: "user-1" } },
      },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeUndefined();
    expect(adminClient.calls.find((c) => c.table === "invoices" && c.op === "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("records the payment before any side effect and stops on a duplicate insert", async () => {
    adminClient = makeAdmin();
    adminClient.from = vi.fn((table: string) => {
      const b: Record<string, unknown> = {};
      b.insert = (payload: unknown) => {
        adminClient.calls.push({ table, op: "insert", payload });
        return table === "payments" ? { error: { code: "23505", message: "duplicate key value violates unique constraint" } } : { error: null };
      };
      b.update = (payload: unknown) => { adminClient.calls.push({ table, op: "update", payload }); return b; };
      b.select = () => b; b.eq = () => b; b.in = () => b;
      b.maybeSingle = async () => ({ data: null });
      return b;
    }) as typeof adminClient.from;
    constructEvent.mockReturnValue({
      id: "evt_dup_race",
      type: "checkout.session.completed",
      data: { object: { id: "cs_dup", client_reference_id: "user-1", amount_total: 15000, currency: "usd", mode: "payment", metadata: { form_type: "invoice", invoice_id: "inv-1", member_id: "user-1" } } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(adminClient.calls.find((c) => c.table === "invoices" && c.op === "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("returns 500 so Stripe retries when the payments insert fails for a real reason", async () => {
    adminClient = makeAdmin();
    adminClient.from = vi.fn((table: string) => {
      const b: Record<string, unknown> = {};
      b.insert = () => (table === "payments" ? { error: { code: "XX000", message: "connection refused" } } : { error: null });
      b.update = () => b; b.select = () => b; b.eq = () => b; b.in = () => b;
      b.maybeSingle = async () => ({ data: null });
      return b;
    }) as typeof adminClient.from;
    constructEvent.mockReturnValue({
      id: "evt_db_down",
      type: "checkout.session.completed",
      data: { object: { id: "cs_db", client_reference_id: "user-1", amount_total: 15000, currency: "usd", mode: "payment", metadata: { form_type: "general_payment", member_id: "user-1" } } },
    });
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("closes the intake record when a checkout session expires", async () => {
    constructEvent.mockReturnValue({
      id: "evt_expired",
      type: "checkout.session.expired",
      data: { object: { id: "cs_exp", metadata: { payment_submission_id: "ps-77" } } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const update = adminClient.calls.find((c) => c.table === "payment_submissions" && c.op === "update");
    expect(update?.payload).toMatchObject({ status: "cancelled", stripe_session_id: "cs_exp" });
    expect(adminClient.calls.find((c) => c.table === "payments")).toBeUndefined();
  });

  it("writes a payment row on invoice.paid (renewal)", async () => {
    adminClient = makeAdmin({ reads: { profile: { id: "user-5" } } });
    constructEvent.mockReturnValue({
      id: "evt_renew",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_1",
          billing_reason: "subscription_cycle",
          customer: "cus_5",
          amount_paid: 1200,
          currency: "usd",
          lines: { data: [{ description: "Annual provider fee renewal" }] },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert!.payload).toMatchObject({
      member_id: "user-5",
      stripe_session_id: "in_1",
      stripe_event_id: "evt_renew",
      product_name: "Annual provider fee renewal",
      amount_cents: 1200,
      mode: "subscription",
      status: "paid",
    });
  });

  it("skips the first subscription invoice (handled by checkout.session.completed)", async () => {
    constructEvent.mockReturnValue({
      id: "evt_first",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_first",
          billing_reason: "subscription_create",
          customer: "cus_5",
          amount_paid: 1200,
          currency: "usd",
          lines: { data: [] },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.some((c) => c.table === "payments" && c.op === "insert")).toBe(false);
  });
});

// A follow-up that silently did nothing used to leave the member's record
// unpaid forever (the event is deduplicated, so Stripe's retry cannot heal it).
describe("POST /api/stripe/webhook — follow-up updates are verified", () => {
  it.each([
    ["fails", { error: { message: "connection reset" } }],
    ["matches no row", { data: [] }],
  ])("creates a manual-linking staff task when the invoice update %s", async (_label, result) => {
    adminClient = makeAdmin({ updates: { invoices: result } });
    constructEvent.mockReturnValue(checkoutEvent("inv_broken", { form_type: "invoice", invoice_id: "inv-1" }));
    const res = await POST(req());
    // Still 200: the payment row exists, so a retry would be dropped as a duplicate.
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeTruthy();
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: "Payment needs manual linking: invoice", priority: "high", visible_to_member: false });
    expect(tasks[0].detail).toContain("inv-1");
    expect(tasks[0].detail).toContain("cs_inv_broken");
    // Staff are emailed about it as well.
    expect(sendEmail.mock.calls.some((c) => /manual linking/i.test(String((c[0] as { subject?: string }).subject)))).toBe(true);
  });

  it("creates no staff task when the invoice update matched a row", async () => {
    constructEvent.mockReturnValue(checkoutEvent("inv_ok", { form_type: "invoice", invoice_id: "inv-1" }));
    await POST(req());
    expect(staffTasks()).toHaveLength(0);
  });

  it("creates a manual-linking staff task when the reciprocity update fails", async () => {
    adminClient = makeAdmin({ updates: { reciprocity_requests: { error: { message: "boom" } } } });
    constructEvent.mockReturnValue(checkoutEvent("recip_broken", { form_type: "reciprocity_request", payment_type: "reciprocity", reciprocity_request_id: "rr-7" }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Payment needs manual linking: reciprocity request");
    expect(tasks[0].detail).toContain("rr-7");
  });

  const TESTING_META = { form_type: "testing_preregistration", payment_type: "testing", testing_request_id: "tr-1", exam_code: "ADC" };

  it("asks staff to refund or reinstate when a paid testing request was cancelled before payment", async () => {
    adminClient = makeAdmin({ updates: { testing_requests: { data: [] } }, reads: { testingRequest: { id: "tr-1", status: "cancelled" } } });
    constructEvent.mockReturnValue(checkoutEvent("testing_cancelled", TESTING_META));
    const res = await POST(req());
    expect(res.status).toBe(200);
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toMatch(/refund or reinstate/i);
    expect(tasks[0].detail).toContain("tr-1");
    expect(tasks[0].detail).toContain("cancelled");
    // No SMT pre-registration task, and the member is not told it is queued.
    expect(tasks.some((t) => /Pre-register/.test(t.title))).toBe(false);
    expect(adminClient.calls.find(isProgressNotice)).toBeUndefined();
  });

  it("creates a manual-linking task (no SMT task, no member notification) when the testing update fails", async () => {
    adminClient = makeAdmin({ updates: { testing_requests: { error: { message: "boom" } } } });
    constructEvent.mockReturnValue(checkoutEvent("testing_broken", TESTING_META));
    await POST(req());
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Payment needs manual linking: exam registration");
    expect(adminClient.calls.find(isProgressNotice)).toBeUndefined();
  });

  const APP_META = { form_type: "application_fee", payment_type: "application_fee", application_id: "app-42", slug: "initial-certification-full-application-exam-fee" };

  it("advances a paid application and notifies the member", async () => {
    constructEvent.mockReturnValue(checkoutEvent("app_ok", APP_META));
    await POST(req());
    expect(adminClient.calls.find((c) => c.table === "applications" && c.op === "update")?.payload).toEqual({ status: "under_review" });
    expect(adminClient.calls.find(isProgressNotice)?.payload).toMatchObject({ title: "Application fee received" });
    expect(staffTasks()).toHaveLength(0);
  });

  it("still notifies (no staff task) when the application was already under review", async () => {
    adminClient = makeAdmin({ updates: { applications: { data: [] } }, reads: { application: { id: "app-42", status: "under_review", app_type: "initial" } } });
    constructEvent.mockReturnValue(checkoutEvent("app_in_review", APP_META));
    await POST(req());
    expect(adminClient.calls.find(isProgressNotice)).toBeTruthy();
    expect(staffTasks()).toHaveLength(0);
  });

  it.each([
    ["moved to another status", { id: "app-42", status: "rejected", app_type: "initial" }, "rejected"],
    ["of another type", { id: "app-42", status: "under_review", app_type: "renewal" }, "renewal"],
    ["missing", null, "not found"],
  ])("creates a staff task and does not notify when the application is %s", async (_label, application, expected) => {
    adminClient = makeAdmin({ updates: { applications: { data: [] } }, reads: { application } });
    constructEvent.mockReturnValue(checkoutEvent("app_stuck", APP_META));
    await POST(req());
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Application fee paid but the application was not advanced");
    expect(tasks[0].detail).toContain(expected);
    expect(adminClient.calls.find(isProgressNotice)).toBeUndefined();
  });

  it("creates a manual-linking task and does not notify when the application update fails", async () => {
    adminClient = makeAdmin({ updates: { applications: { error: { message: "boom" } } } });
    constructEvent.mockReturnValue(checkoutEvent("app_broken", APP_META));
    await POST(req());
    expect(staffTasks().map((t) => t.title)).toEqual(["Payment needs manual linking: application fee"]);
    expect(adminClient.calls.find(isProgressNotice)).toBeUndefined();
  });

  // Defence in depth for the checkout bug: a cheap product must never settle an application.
  it("never advances an application paid for with a product that is not an application fee", async () => {
    constructEvent.mockReturnValue(checkoutEvent("app_cheap", { ...APP_META, slug: "printed-certificate-copy" }, { amount_total: 2500 }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "applications")).toBeUndefined();
    expect(adminClient.calls.find(isProgressNotice)).toBeUndefined();
    // The payment is recorded, but NOT against the application (that column is what "fee paid" reads).
    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert!.payload).toMatchObject({ slug: "printed-certificate-copy", application_id: null });
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Payment does not match the application it names");
    expect(tasks[0].detail).toContain("app-42");
  });

  const SYNC_META = { form_type: "certification_sync", payment_type: "cert_sync", slug: "certification-sync", sync_application_id: "app-sync-1" };

  it("creates a manual-linking task and leaves the review task alone when the sync request update fails", async () => {
    adminClient = makeAdmin({ updates: { applications: { error: { message: "boom" } } } });
    constructEvent.mockReturnValue(checkoutEvent("sync_broken", SYNC_META));
    await POST(req());
    expect(staffTasks().map((t) => t.title)).toEqual(["Payment needs manual linking: Certification Sync request"]);
    expect(adminClient.calls.find((c) => c.table === "member_tasks" && c.op === "update")).toBeUndefined();
  });

  it("creates a staff task when a paid sync request is no longer open", async () => {
    adminClient = makeAdmin({ updates: { applications: { data: [] } }, reads: { application: { id: "app-sync-1", status: "rejected", app_type: "cert_sync" } } });
    constructEvent.mockReturnValue(checkoutEvent("sync_closed", SYNC_META));
    await POST(req());
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Certification Sync paid but the request was not advanced");
    expect(tasks[0].detail).toContain("rejected");
  });

  it("creates a manual-linking task when the payment form cannot be marked paid", async () => {
    adminClient = makeAdmin({ updates: { payment_submissions: { error: { message: "boom" } } } });
    constructEvent.mockReturnValue(checkoutEvent("form_broken", { form_type: "general_payment", payment_submission_id: "ps-9" }));
    await POST(req());
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Payment needs manual linking: payment form");
    expect(tasks[0].detail).toContain("ps-9");
  });
});

describe("POST /api/stripe/webhook — invoice.paid duplicate", () => {
  it("sends no receipt or staff email when the renewal payment row already exists (race)", async () => {
    adminClient = makeAdmin({
      reads: { profile: { id: "user-5", email: "m@example.com", first_name: "Jo" } },
      insertErrors: { payments: { code: "23505", message: "duplicate key value violates unique constraint" } },
    });
    constructEvent.mockReturnValue({
      id: "evt_renew_race",
      type: "invoice.paid",
      data: { object: { id: "in_1", billing_reason: "subscription_cycle", customer: "cus_5", amount_paid: 1200, currency: "usd", lines: { data: [{ description: "Annual provider fee renewal" }] } } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("sends the receipt and staff email once when the renewal is recorded", async () => {
    adminClient = makeAdmin({ reads: { profile: { id: "user-5", email: "m@example.com", first_name: "Jo" } } });
    constructEvent.mockReturnValue({
      id: "evt_renew_once",
      type: "invoice.paid",
      data: { object: { id: "in_2", billing_reason: "subscription_cycle", customer: "cus_5", amount_paid: 1200, currency: "usd", lines: { data: [{ description: "Annual provider fee renewal" }] } } },
    });
    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});

describe("POST /api/stripe/webhook — what the member is told in the portal", () => {
  it("records one 'Payment received' billing notice for a payment with no linked record", async () => {
    constructEvent.mockReturnValue(checkoutEvent("general_ok", { form_type: "general_payment", payment_type: "general", slug: "printed-certificate-copy", product_name: "Printed Certificate Copy" }, { amount_total: 2500 }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    const notices = billingNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ member_id: "user-1", title: "Payment received", link: "/account/invoices" });
    expect(notices[0].body).toContain("$25.00");
    expect(notices[0].body).toContain("Printed Certificate Copy");
  });

  it("does not repeat the notice when the same event is delivered again", async () => {
    adminClient = makeAdmin({ insertErrors: { payments: { code: "23505", message: "duplicate key value violates unique constraint" } } });
    constructEvent.mockReturnValue(checkoutEvent("general_again", { form_type: "general_payment" }));
    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(billingNotices()).toHaveLength(0);
  });

  it("says nothing while a delayed payment is still unpaid", async () => {
    constructEvent.mockReturnValue(checkoutEvent("general_unpaid", { form_type: "general_payment" }, { payment_status: "unpaid" }));
    await POST(req());
    expect(billingNotices()).toHaveLength(0);
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeUndefined();
  });

  const FAILED = (type: string) => ({
    id: "evt_closed",
    type,
    data: { object: { id: "cs_closed", client_reference_id: "user-1", amount_total: 15000, currency: "usd", metadata: { payment_submission_id: "sub-1", product_name: "IC&RC Reciprocity Transfer", portal_return_path: "/account/requests" } } },
  });

  it("tells the member when a delayed payment failed, and where to pay again", async () => {
    constructEvent.mockReturnValue(FAILED("checkout.session.async_payment_failed"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "payment_submissions" && c.op === "update")?.payload).toMatchObject({ status: "cancelled" });
    const notices = billingNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: "Payment did not go through", link: "/account/requests" });
    expect(notices[0].body).toContain("$150.00");
    expect(notices[0].body).toContain("still unpaid");
  });

  it("does not repeat the failed-payment notice on a redelivery (the form was already closed)", async () => {
    adminClient = makeAdmin({ updates: { payment_submissions: { data: [] } } });
    constructEvent.mockReturnValue(FAILED("checkout.session.async_payment_failed"));
    await POST(req());
    expect(billingNotices()).toHaveLength(0);
  });

  it("says nothing when a checkout session simply expired", async () => {
    constructEvent.mockReturnValue(FAILED("checkout.session.expired"));
    await POST(req());
    expect(billingNotices()).toHaveLength(0);
  });

  it("never links a failed-payment notice anywhere but a portal page", async () => {
    const event = FAILED("checkout.session.async_payment_failed");
    event.data.object.metadata.portal_return_path = "https://evil.example.com/account/x";
    constructEvent.mockReturnValue(event);
    await POST(req());
    expect(billingNotices()[0].link).toBe("/account/invoices");
  });
});

describe("POST /api/stripe/webhook — the same fee paid twice", () => {
  const INVOICE_META = { form_type: "invoice", invoice_id: "inv-1", payment_submission_id: "sub-2", product_name: "Records fee" };
  const linkedSubmission = { id: "sub-2", form_type: "invoice", linked_record_type: "invoices", linked_record_id: "inv-1", payer_first_name: "A", payer_last_name: "B", payer_email: "a@example.com", payer_phone: "1", reference_number: null, notes: null };

  it("asks staff to refund one when another paid payment exists for the same record", async () => {
    adminClient = makeAdmin({ reads: { paymentSubmission: linkedSubmission, otherPaidSubmissions: [{ id: "sub-1", stripe_session_id: "cs_first" }] } });
    constructEvent.mockReturnValue(checkoutEvent("dup_invoice", INVOICE_META));
    const res = await POST(req());
    expect(res.status).toBe(200);
    const tasks = staffTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Possible duplicate payment: Records fee");
    expect(tasks[0].detail).toContain("inv-1");
    expect(tasks[0].detail).toContain("cs_first");
    expect(tasks[0].priority).toBe("high");
    expect(tasks[0].visible_to_member).toBe(false);
    // The second payment is still recorded: the money did arrive.
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeTruthy();
  });

  it("creates no duplicate task for the first payment of a record", async () => {
    adminClient = makeAdmin({ reads: { paymentSubmission: linkedSubmission, otherPaidSubmissions: [] } });
    constructEvent.mockReturnValue(checkoutEvent("first_invoice", INVOICE_META));
    await POST(req());
    expect(staffTasks()).toHaveLength(0);
  });

  it("creates no duplicate task for a payment with no linked record", async () => {
    adminClient = makeAdmin({ reads: { paymentSubmission: { ...linkedSubmission, form_type: "general_payment", linked_record_type: null, linked_record_id: null }, otherPaidSubmissions: [{ id: "sub-9", stripe_session_id: "cs_other" }] } });
    constructEvent.mockReturnValue(checkoutEvent("general_two", { form_type: "general_payment", payment_submission_id: "sub-2" }));
    await POST(req());
    expect(staffTasks()).toHaveLength(0);
  });
});

describe("POST /api/stripe/webhook — one payment per Checkout Session", () => {
  beforeEach(() => {
    stripeConfigured = true;
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    constructEvent.mockReset();
    sendEmail.mockClear();
  });

  it("a second, differently numbered event for a session that is already recorded writes nothing and notifies nobody", async () => {
    adminClient = makeAdmin({ reads: { sessionPayments: [{ id: "pay-1" }] } });
    constructEvent.mockReturnValue(checkoutEvent("evt_second", { form_type: "invoice", invoice_id: "inv-1", payment_submission_id: "sub-1", slug: "invoice" }, { payment_status: "paid" }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.calls.filter((c) => c.op === "insert" || c.op === "update")).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("the same applies to async_payment_succeeded after a paid completion", async () => {
    adminClient = makeAdmin({ reads: { sessionPayments: [{ id: "pay-1" }] } });
    constructEvent.mockReturnValue({ ...checkoutEvent("evt_async", { form_type: "general_payment", slug: "printed-certificate-copy" }, { payment_status: "paid" }), type: "checkout.session.async_payment_succeeded" });
    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.calls.filter((c) => c.table === "payments" && c.op === "insert")).toEqual([]);
  });

  it("a session with no payment yet is recorded as before", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue(checkoutEvent("evt_first", { form_type: "general_payment", slug: "printed-certificate-copy" }, { payment_status: "paid" }));
    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true });
    expect(adminClient.calls.filter((c) => c.table === "payments" && c.op === "insert")).toHaveLength(1);
  });
});
