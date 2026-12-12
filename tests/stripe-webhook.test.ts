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
//
// STUBBED METHODS: insert, update, select, eq, in, gte, limit, maybeSingle.
// Anything else THROWS by name rather than coming back undefined. That matters:
// `gte`/`limit` were missing when the webhook started writing member
// notifications through ensureNotification (which chains
// .gte("created_at", …).limit(1)), the builder returned undefined, the helper's
// own try/catch swallowed the TypeError, and the only symptom was an assertion
// reporting `undefined` with nothing to say why. A named failure is the whole
// point of the guard below — add the method here when a call site needs it.
//
// `notifications` reads are modelled rather than canned: maybeSingle() serves a
// notification this same fake has already been asked to insert for the same
// member and title. That is ensureNotification's de-duplication key, so the
// tests below can show a repeat being suppressed and two DIFFERENT records
// still getting one notification each.

type Call = { table: string; op: string; payload?: unknown; filters: Array<{ col: string; val: unknown }> };

function makeAdmin(opts: {
  reads?: Partial<{
    payments: unknown; // idempotency lookup (.maybeSingle)
    profile: unknown; // profiles read (.maybeSingle)
    paymentSubmission: unknown;
  }>;
} = {}) {
  const calls: Call[] = [];
  const reads = opts.reads ?? {};

  /** A notification already written for this member+title, or null. */
  function existingNotification(filters: Array<{ col: string; val: unknown }>) {
    const member = filters.find((f) => f.col === "member_id")?.val;
    const title = filters.find((f) => f.col === "title")?.val;
    const match = calls.find(
      (c) =>
        c.table === "notifications" &&
        c.op === "insert" &&
        (c.payload as { member_id?: unknown; title?: unknown })?.member_id === member &&
        (c.payload as { member_id?: unknown; title?: unknown })?.title === title,
    );
    return match ? { id: "notif-existing" } : null;
  }

  function from(table: string) {
    const b: Record<string, unknown> = {};
    const filters: Array<{ col: string; val: unknown }> = [];
    let pendingOp: string | null = null;
    b.insert = (payload: unknown) => {
      calls.push({ table, op: "insert", payload, filters });
      return { error: null };
    };
    b.update = (payload: unknown) => {
      pendingOp = "update";
      calls.push({ table, op: "update", payload, filters });
      return b;
    };
    b.select = () => b;
    b.eq = (col: string, val: unknown) => {
      filters.push({ col, val });
      return b;
    };
    b.in = () => b;
    b.gte = (col: string, val: unknown) => {
      filters.push({ col, val });
      return b;
    };
    b.limit = () => b;
    b.maybeSingle = async () => {
      if (table === "payments") return { data: reads.payments ?? null };
      if (table === "profiles") return { data: reads.profile ?? null };
      if (table === "payment_submissions") return { data: reads.paymentSubmission ?? null };
      if (table === "notifications") return { data: existingNotification(filters) };
      return { data: null };
    };
    void pendingOp;
    // Fail by NAME on an unstubbed method. `then` must stay undefined: the
    // route awaits a builder directly (`await update;`), and a thrown `then`
    // would break that instead of reporting a missing query method.
    return new Proxy(b, {
      get(target, property) {
        if (property in target || typeof property !== "string" || property === "then") {
          return (target as Record<string | symbol, unknown>)[property as string];
        }
        throw new TypeError(
          `fake supabase builder: .${property}() is not stubbed (table "${table}"). Add it to makeAdmin in tests/stripe-webhook.test.ts.`,
        );
      },
    });
  }

  return { from: vi.fn(from), calls };
}

/** The member notifications the webhook actually wrote, in order. */
function notifications(): Array<{ member_id?: string; title?: string; link?: string }> {
  return adminClient.calls
    .filter((c) => c.table === "notifications" && c.op === "insert")
    .map((c) => c.payload as { member_id?: string; title?: string; link?: string });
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
    // Paying for a seat must still tell the MEMBER, and point them at the page
    // that tracks it. Written through ensureNotification rather than a bare
    // insert, so a redelivered event cannot say it twice.
    expect(notifications()).toHaveLength(1);
    expect(notifications()[0]).toMatchObject({ member_id: "user-1", link: "/account/testing" });
    expect(notifications()[0].title).toContain("Exam registration payment received");
  });

  it("gives two exam seats two notifications — the de-dupe key is per request", async () => {
    // ensureNotification suppresses a repeat of the same TITLE for the same
    // member inside five minutes. A member who pays for two seats in that
    // window must still hear about both, so the title carries the request's
    // own reference; a constant title would have swallowed the second.
    const session = (id: string, requestId: string, exam: string) => ({
      id: `evt_${id}`,
      type: "checkout.session.completed",
      data: { object: { id: `cs_${id}`, client_reference_id: "user-1", amount_total: 22500, currency: "usd", mode: "payment", metadata: { form_type: "testing_preregistration", testing_request_id: requestId, exam_code: exam, member_id: "user-1" } } },
    });

    constructEvent.mockReturnValue(session("seat_a", "aaaaaaaa-1111-4222-8333-444455556666", "ADC"));
    await POST(req());
    constructEvent.mockReturnValue(session("seat_b", "bbbbbbbb-1111-4222-8333-444455556666", "ADC"));
    await POST(req());

    const titles = notifications().map((row) => row.title);
    expect(titles).toHaveLength(2);
    expect(titles[0]).not.toEqual(titles[1]);
  });

  it("tells the member once when the SAME seat produces two paid events", async () => {
    // Two DIFFERENT Stripe events about one seat — checkout.session.completed
    // followed by async_payment_succeeded is the real shape of this, and so is
    // a redelivery after a first run that failed after writing `payments`.
    // Neither is stopped by the event-id guard, so this is the duplicate
    // notification the member used to receive, and what ensureNotification is
    // here to prevent.
    const session = (eventId: string, type: string) => ({
      id: eventId,
      type,
      data: { object: { id: "cs_one_seat", client_reference_id: "user-1", amount_total: 22500, currency: "usd", payment_status: "paid", mode: "payment", metadata: { form_type: "testing_preregistration", testing_request_id: "cccccccc-1111-4222-8333-444455556666", exam_code: "CS", member_id: "user-1" } } },
    });

    constructEvent.mockReturnValue(session("evt_seat_first", "checkout.session.completed"));
    await POST(req());
    constructEvent.mockReturnValue(session("evt_seat_async", "checkout.session.async_payment_succeeded"));
    await POST(req());

    expect(notifications()).toHaveLength(1);
  });

  it("asks for no notification at all when the event is a redelivery", async () => {
    // The payments idempotency guard returns before any side effect, so a
    // replayed event never even reaches ensureNotification.
    adminClient = makeAdmin({ reads: { payments: { id: "pay-existing" } } });
    constructEvent.mockReturnValue({
      id: "evt_testing_replay",
      type: "checkout.session.completed",
      data: { object: { id: "cs_testing", client_reference_id: "user-1", amount_total: 22500, currency: "usd", mode: "payment", metadata: { form_type: "testing_preregistration", testing_request_id: "tr-1", exam_code: "ADC", member_id: "user-1" } } },
    });
    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(notifications()).toEqual([]);
  });

  it("tells the member their application fee arrived, keyed to that application", async () => {
    constructEvent.mockReturnValue({
      id: "evt_app_fee",
      type: "checkout.session.completed",
      data: { object: { id: "cs_app_fee", client_reference_id: "user-1", amount_total: 15000, currency: "usd", mode: "payment", metadata: { form_type: "application_fee", application_id: "7f3c21aa-1111-4222-8333-444455556666", member_id: "user-1", product_name: "Certification Renewal" } } },
    });
    await POST(req());
    expect(notifications()).toHaveLength(1);
    expect(notifications()[0]).toMatchObject({ member_id: "user-1", link: "/account/applications" });
    // Keyed to the application, so two fees in the window are two notices.
    expect(notifications()[0].title).toContain("7f3c21aa");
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

  // ---- Finding the paid record by Checkout session id --------------------
  //
  // Stripe metadata is a copy of our own state living outside our database. A
  // session created by an older deploy, truncated, or rebuilt by hand in the
  // Stripe dashboard arrives with the money and no paperwork attached — the
  // manual matching the owner's operations review calls the biggest office
  // task. Since migration 068 the session id is stamped on the record and on
  // the intake row when checkout OPENS, so the signed session id alone is
  // enough to find the paperwork again.

  it("recovers the paid record from the session id when metadata is missing", async () => {
    adminClient = makeAdmin({
      reads: {
        profile: { email: "m@example.com", first_name: "Jo" },
        paymentSubmission: {
          id: "ps-recovered",
          form_type: "application_fee",
          linked_record_type: "applications",
          linked_record_id: "app-55",
          member_id: "user-1",
          payer_first_name: "Jo",
          payer_last_name: "Member",
          payer_email: "m@example.com",
          payer_phone: "4805551212",
          reference_number: null,
          notes: null,
        },
      },
    });
    constructEvent.mockReturnValue({
      id: "evt_recover",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_recover",
          amount_total: 37500,
          currency: "usd",
          mode: "payment",
          // No form_type, no ids, no member — only what Stripe signed.
          metadata: {},
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    // The payment is attributed to the member and the intake row anyway.
    const insert = adminClient.calls.find((c) => c.table === "payments" && c.op === "insert");
    expect(insert!.payload).toMatchObject({
      member_id: "user-1",
      payment_submission_id: "ps-recovered",
      stripe_session_id: "cs_recover",
      application_id: "app-55",
    });

    // And the application it paid for is advanced into the review queue.
    const appUpdate = adminClient.calls.find((c) => c.table === "applications" && c.op === "update");
    expect(appUpdate!.payload).toEqual({ status: "under_review" });
    expect(appUpdate!.filters).toContainEqual({ col: "id", val: "app-55" });
    expect(appUpdate!.filters).toContainEqual({ col: "member_id", val: "user-1" });
  });

  it("stamps the session id on the application even when its status has moved on", async () => {
    // The mark-paid update is guarded on status 'submitted', so an application
    // a staff member already advanced would otherwise end up with no Stripe
    // reference at all — exactly the payment nobody can match to paperwork.
    adminClient = makeAdmin({ reads: { profile: { email: "m@example.com", first_name: "Jo" } } });
    constructEvent.mockReturnValue({
      id: "evt_app_stamp",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_app_stamp",
          client_reference_id: "user-1",
          amount_total: 37500,
          currency: "usd",
          mode: "payment",
          metadata: {
            form_type: "application_fee",
            linked_record_type: "applications",
            linked_record_id: "app-91",
            application_id: "app-91",
            member_id: "user-1",
          },
        },
      },
    });

    await POST(req());
    const stamp = adminClient.calls
      .filter((c) => c.table === "applications" && c.op === "update")
      .find((c) => (c.payload as Record<string, unknown>)?.stripe_session_id === "cs_app_stamp");
    expect(stamp, "the application must carry the Checkout session id").toBeTruthy();
    expect(stamp!.filters).toContainEqual({ col: "id", val: "app-91" });
    expect(stamp!.filters).toContainEqual({ col: "member_id", val: "user-1" });
    // No status guard on the stamp itself.
    expect(stamp!.filters.some((f) => f.col === "status")).toBe(false);
  });

  it("stamps the session id on an invoice when it marks it paid", async () => {
    constructEvent.mockReturnValue({
      id: "evt_inv_session",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_inv_session",
          client_reference_id: "user-1",
          payment_intent: "pi_77",
          amount_total: 15000,
          currency: "usd",
          mode: "payment",
          metadata: { form_type: "invoice", invoice_id: "inv-9", member_id: "user-1" },
        },
      },
    });
    await POST(req());
    expect(adminClient.calls.find((c) => c.table === "invoices" && c.op === "update")!.payload).toMatchObject({
      status: "paid",
      stripe_payment_intent: "pi_77",
      stripe_session_id: "cs_inv_session",
    });
  });

  it("does not recover a linked record whose type disagrees with the form type", async () => {
    // The recovery path applies the same rule the metadata path does: a
    // form_type and a linked_record_type that disagree settle nothing.
    adminClient = makeAdmin({
      reads: {
        profile: { email: "m@example.com", first_name: "Jo" },
        paymentSubmission: {
          id: "ps-mismatch",
          form_type: "invoice",
          linked_record_type: "applications",
          linked_record_id: "app-66",
          member_id: "user-1",
          payer_first_name: "Jo",
          payer_last_name: "Member",
          payer_email: "m@example.com",
          payer_phone: "4805551212",
        },
      },
    });
    constructEvent.mockReturnValue({
      id: "evt_recover_bad",
      type: "checkout.session.completed",
      data: { object: { id: "cs_recover_bad", amount_total: 2500, currency: "usd", mode: "payment", metadata: {} } },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.find((c) => c.table === "applications" && c.op === "update")).toBeUndefined();
    expect(adminClient.calls.find((c) => c.table === "invoices" && c.op === "update")).toBeUndefined();
    // The money is still recorded — it just has no record to settle.
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeTruthy();
  });

  it("does not look up the intake row when metadata is already decisive", async () => {
    // The recovery query must cost nothing on the happy path.
    constructEvent.mockReturnValue({
      id: "evt_decisive",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_decisive",
          client_reference_id: "user-1",
          amount_total: 15000,
          currency: "usd",
          mode: "payment",
          metadata: {
            form_type: "invoice",
            linked_record_type: "invoices",
            linked_record_id: "inv-1",
            payment_submission_id: "ps-1",
            member_id: "user-1",
          },
        },
      },
    });
    await POST(req());
    const submissionReads = adminClient.calls.filter((c) => c.table === "payment_submissions");
    // Only the mark-paid update and its read-back — never a session lookup.
    expect(submissionReads.every((c) => !c.filters.some((f) => f.col === "stripe_session_id"))).toBe(true);
  });

  it("recovers nothing twice — a redelivered recovered event stops at the ledger", async () => {
    adminClient = makeAdmin({
      reads: {
        payments: { id: "pay-existing" }, // event id already recorded
        paymentSubmission: {
          id: "ps-recovered",
          form_type: "application_fee",
          linked_record_type: "applications",
          linked_record_id: "app-55",
          member_id: "user-1",
        },
      },
    });
    constructEvent.mockReturnValue({
      id: "evt_recover",
      type: "checkout.session.completed",
      data: { object: { id: "cs_recover", amount_total: 37500, currency: "usd", mode: "payment", metadata: {} } },
    });

    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.calls.find((c) => c.table === "applications")).toBeUndefined();
    expect(adminClient.calls.find((c) => c.table === "payments" && c.op === "insert")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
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
