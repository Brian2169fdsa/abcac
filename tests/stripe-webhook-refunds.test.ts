import { describe, it, expect, vi, beforeEach } from "vitest";

// Refunds, disputes and subscription lifecycle events on POST /api/stripe/webhook.
// Same approach as stripe-webhook.test.ts: Stripe and Supabase are faked, the
// route is called directly, and the recorded DB calls are asserted.

// ---- Mocks ---------------------------------------------------------------

const constructEvent = vi.fn();
const sessionsList = vi.fn();
const paymentIntentsRetrieve = vi.fn();
const invoicesRetrieve = vi.fn();
const chargesRetrieve = vi.fn();

vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: true,
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => constructEvent(...a) },
    checkout: { sessions: { list: (...a: unknown[]) => sessionsList(...a) } },
    paymentIntents: { retrieve: (...a: unknown[]) => paymentIntentsRetrieve(...a) },
    invoices: { retrieve: (...a: unknown[]) => invoicesRetrieve(...a) },
    charges: { retrieve: (...a: unknown[]) => chargesRetrieve(...a) },
  },
}));

const sendEmail = vi.fn(async () => {});
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

const pushTaskToClickUp = vi.fn(async () => false);
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: (...a: unknown[]) => pushTaskToClickUp(...a) }));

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
// A tiny in-memory `payments` table plus a call log. Unlike the simpler fake in
// stripe-webhook.test.ts it honours the filters the refund/dispute handlers rely
// on for idempotency (.lt("refunded_cents") and .eq("status") on UPDATE), so a
// second delivery of the same event really does change nothing.

type Row = Record<string, unknown>;
type Call = { table: string; op: string; payload?: Row; filters: [string, string, unknown][] };

function makeAdmin(opts: {
  payments?: Row[];
  invoices?: Row[];
  paymentSubmissions?: Row[];
  profiles?: Row[];
  failPaymentsUpdate?: boolean;
  failPaymentsRead?: boolean;
  duplicateInsert?: boolean;
} = {}) {
  const calls: Call[] = [];
  const payments: Row[] = (opts.payments ?? []).map((p) => ({ ...p }));
  const profiles: Row[] = opts.profiles ?? [];
  const invoices: Row[] = (opts.invoices ?? []).map((i) => ({ ...i }));
  const paymentSubmissions: Row[] = opts.paymentSubmissions ?? [];

  const matches = (row: Row, filters: [string, string, unknown][]) =>
    filters.every(([kind, col, val]) => {
      if (kind === "eq") return row[col] === val;
      if (kind === "in") return (val as unknown[]).includes(row[col]);
      if (kind === "lt") return Number(row[col] ?? 0) < Number(val);
      return true;
    });

  function from(table: string) {
    const filters: [string, string, unknown][] = [];
    let op: "select" | "update" = "select";
    let payload: Row | undefined;
    const b: Record<string, unknown> = {};

    b.insert = (row: Row) => {
      calls.push({ table, op: "insert", payload: row, filters: [] });
      if (table === "payments") {
        if (opts.duplicateInsert) return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        payments.push({ id: `p-new-${payments.length}`, ...row });
      }
      return { error: null };
    };
    b.update = (row: Row) => {
      op = "update";
      payload = row;
      calls.push({ table, op: "update", payload: row, filters });
      return b;
    };
    b.select = () => b;
    b.eq = (col: string, val: unknown) => { filters.push(["eq", col, val]); return b; };
    b.in = (col: string, val: unknown) => { filters.push(["in", col, val]); return b; };
    b.lt = (col: string, val: unknown) => { filters.push(["lt", col, val]); return b; };
    b.order = () => b;
    b.limit = () => b;
    b.maybeSingle = async () => {
      if (table === "payments") {
        if (opts.failPaymentsRead && filters.some(([, col]) => col === "stripe_session_id")) {
          return { data: null, error: { message: "connection refused" } };
        }
        return { data: payments.find((row) => matches(row, filters)) ?? null, error: null };
      }
      if (table === "profiles") return { data: profiles.find((row) => matches(row, filters)) ?? null, error: null };
      if (table === "payment_submissions") {
        calls.push({ table, op: "select", filters });
        return { data: paymentSubmissions.find((row) => matches(row, filters)) ?? null, error: null };
      }
      return { data: null, error: null };
    };
    // Awaiting an UPDATE builder (with or without .select()) applies it.
    b.then = (resolve: (v: unknown) => unknown) => {
      if (op !== "update") {
        // Awaiting a SELECT builder lists the matching rows.
        if (table === "invoices") {
          calls.push({ table, op: "select", filters });
          return resolve({ data: invoices.filter((row) => matches(row, filters)).map((row) => ({ id: row.id })), error: null });
        }
        return resolve({ data: null, error: null });
      }
      if (table === "invoices") {
        const hit = invoices.filter((row) => matches(row, filters));
        hit.forEach((row) => Object.assign(row, payload));
        return resolve({ data: hit.map((row) => ({ id: row.id })), error: null });
      }
      if (table === "payments") {
        if (opts.failPaymentsUpdate) return resolve({ data: null, error: { message: "connection refused" } });
        const hit = payments.filter((row) => matches(row, filters));
        hit.forEach((row) => Object.assign(row, payload));
        return resolve({ data: hit.map((row) => ({ id: row.id })), error: null });
      }
      return resolve({ data: [], error: null });
    };
    return b;
  }

  return { from: vi.fn(from), calls, payments, invoices };
}

function req(): Request {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": "sig_test" },
    body: "raw-body",
  });
}

const PAID = {
  id: "pay-1",
  member_id: "user-1",
  payment_submission_id: "ps-1",
  stripe_session_id: "cs_1",
  stripe_event_id: "evt_checkout",
  product_name: "Initial Certification",
  amount_cents: 25000,
  currency: "usd",
  status: "paid",
  refunded_cents: 0,
};

/** The admin-issued invoice PAID settled, stamped by the webhook with the payment intent. */
const INVOICE = { id: "inv-1", member_id: "user-1", stripe_payment_intent: "pi_1", status: "paid", refunded_cents: 0 };

function refundEvent(id: string, amountRefunded: number, extra: Row = {}) {
  return {
    id,
    type: "charge.refunded",
    data: { object: { id: "ch_1", payment_intent: "pi_1", invoice: null, amount: 25000, amount_refunded: amountRefunded, refunded: amountRefunded >= 25000, currency: "usd", ...extra } },
  };
}

function disputeEvent(id: string, type: string, status: string) {
  return {
    id,
    type,
    data: { object: { id: "dp_1", charge: "ch_1", payment_intent: "pi_1", amount: 25000, currency: "usd", reason: "fraudulent", status, evidence_details: { due_by: 1790000000 } } },
  };
}

const callsFor = (table: string, op: string) => adminClient.calls.filter((c) => c.table === table && c.op === op);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  adminClient = makeAdmin({ payments: [PAID], invoices: [INVOICE] });
  sessionsList.mockResolvedValue({ data: [{ id: "cs_1" }] });
  paymentIntentsRetrieve.mockResolvedValue({ id: "pi_1", invoice: null });
  invoicesRetrieve.mockResolvedValue({ id: "in_1", subscription: null });
  chargesRetrieve.mockResolvedValue({ id: "ch_1", payment_intent: "pi_1", invoice: null });
});

describe("POST /api/stripe/webhook — refunds", () => {
  it("still rejects an unverifiable signature before touching anything", async () => {
    constructEvent.mockImplementation(() => { throw new Error("bad sig"); });
    const res = await POST(req());
    expect(res.status).toBe(400);
    expect(adminClient.calls).toHaveLength(0);
    expect(sessionsList).not.toHaveBeenCalled();
  });

  it("marks the payment and its linked invoice refunded on a full refund", async () => {
    constructEvent.mockReturnValue(refundEvent("evt_refund_full", 25000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    expect(sessionsList).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 1 });
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });

    // The invoice is matched by payment intent and scoped to the paying member.
    const invoiceUpdate = callsFor("invoices", "update")[0];
    expect(invoiceUpdate.payload).toEqual({ status: "refunded", refunded_cents: 25000 });
    expect(invoiceUpdate.filters).toContainEqual(["in", "id", ["inv-1"]]);
    expect(invoiceUpdate.filters).toContainEqual(["eq", "member_id", "user-1"]);
    expect(adminClient.invoices[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
    // The lookup that found it was member-scoped too.
    const invoiceLookup = callsFor("invoices", "select")[0];
    expect(invoiceLookup.filters).toContainEqual(["eq", "member_id", "user-1"]);
    expect(invoiceLookup.filters).toContainEqual(["in", "stripe_payment_intent", ["pi_1", "cs_1"]]);

    // The intake record Finance lists follows the payment.
    expect(callsFor("payment_submissions", "update")[0].payload).toEqual({ status: "refunded" });

    // Staff task (internal), staff email, member notification.
    const task = callsFor("member_tasks", "insert")[0];
    expect(task.payload).toMatchObject({ member_id: "user-1", status: "open", visible_to_member: false });
    expect(String(task.payload!.title)).toContain("Refund recorded");
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "abcac@abcac.org" });
    expect(callsFor("notifications", "insert")[0].payload).toMatchObject({ member_id: "user-1", category: "billing", link: "/account/invoices" });

    // Nothing is revoked automatically.
    for (const table of ["certifications", "applications", "testing_requests", "reciprocity_requests", "profiles"]) {
      expect(callsFor(table, "update")).toHaveLength(0);
    }
  });

  it("records a partial refund as partially_refunded with the amount, and keeps the intake record paid", async () => {
    constructEvent.mockReturnValue(refundEvent("evt_refund_part", 5000));
    const res = await POST(req());
    expect(res.status).toBe(200);

    expect(adminClient.payments[0]).toMatchObject({ status: "partially_refunded", refunded_cents: 5000 });
    expect(callsFor("invoices", "update")[0].payload).toEqual({ status: "partially_refunded", refunded_cents: 5000 });
    expect(callsFor("payment_submissions", "update")).toHaveLength(0);
    expect(String(callsFor("member_tasks", "insert")[0].payload!.title)).toContain("Partial refund recorded");
  });

  it("raises the refunded total when a second partial refund completes the refund", async () => {
    constructEvent.mockReturnValue(refundEvent("evt_refund_a", 5000));
    await POST(req());
    constructEvent.mockReturnValue(refundEvent("evt_refund_b", 25000));
    await POST(req());
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
    expect(callsFor("member_tasks", "insert")).toHaveLength(2);
  });

  it("ignores a redelivered refund event — no second update, task, email or notification", async () => {
    constructEvent.mockReturnValue(refundEvent("evt_refund_dup", 25000));
    await POST(req());
    const res = await POST(req());
    expect(res.status).toBe(200);

    expect(callsFor("payments", "update")).toHaveLength(1);
    expect(callsFor("invoices", "update")).toHaveLength(1);
    expect(callsFor("member_tasks", "insert")).toHaveLength(1);
    expect(callsFor("notifications", "insert")).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("ignores an older refund event that arrives after a newer one", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, status: "refunded", refunded_cents: 25000 }] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_stale", 5000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
    expect(adminClient.calls.filter((c) => c.op !== "select")).toHaveLength(0);
  });

  it("ignores a refund for a charge whose session was never recorded (200, nothing written)", async () => {
    sessionsList.mockResolvedValue({ data: [{ id: "cs_someone_else" }] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_unknown", 25000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(adminClient.calls.filter((c) => c.op === "insert" || c.op === "update")).toHaveLength(0);
    expect(adminClient.payments[0]).toMatchObject({ status: "paid", refunded_cents: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("asks Stripe to redeliver a refund that overtook checkout.session.completed for one of OUR checkouts", async () => {
    // Stripe does not deliver events in order. The session carries the payment
    // form our checkout routes attach and is paid, but no payments row exists
    // yet: answering 200 would lose the refund for good.
    sessionsList.mockResolvedValue({ data: [{ id: "cs_not_recorded_yet", payment_status: "paid", metadata: { payment_submission_id: "sub-77" } }] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_early", 25000));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "payment_record_failed" });
    expect(adminClient.calls.filter((c) => c.op === "update" || c.op === "insert")).toHaveLength(0);
  });

  it("asks Stripe to redeliver a dispute that overtook checkout.session.completed for one of OUR checkouts", async () => {
    sessionsList.mockResolvedValue({ data: [{ id: "cs_not_recorded_yet", payment_status: "paid", metadata: { payment_submission_id: "sub-77" } }] });
    constructEvent.mockReturnValue({ id: "evt_dispute_early", type: "charge.dispute.created", data: { object: { id: "dp_1", charge: "ch_1", payment_intent: "pi_1", amount: 15000, currency: "usd", status: "needs_response" } } });
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(adminClient.calls.filter((c) => c.op === "update" || c.op === "insert")).toHaveLength(0);
  });

  it("ignores a refund for a charge with no checkout session and no invoice", async () => {
    sessionsList.mockResolvedValue({ data: [] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_foreign", 25000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(paymentIntentsRetrieve).toHaveBeenCalledWith("pi_1");
    expect(adminClient.calls.filter((c) => c.op === "insert" || c.op === "update")).toHaveLength(0);
  });

  it("matches a subscription renewal refund by invoice id without asking Stripe", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, id: "pay-renewal", stripe_session_id: "in_77", product_name: "Annual provider fee", amount_cents: 50000 }] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_renewal", 50000, { invoice: "in_77", amount: 50000, payment_intent: "pi_77", refunded: true }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(sessionsList).not.toHaveBeenCalled();
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 50000 });
  });

  it("matches the first charge of a subscription through its invoice and checkout session", async () => {
    sessionsList.mockImplementation(async (params: Row) => ({ data: params.subscription === "sub_1" ? [{ id: "cs_1" }] : [] }));
    invoicesRetrieve.mockResolvedValue({ id: "in_first", subscription: "sub_1" });
    constructEvent.mockReturnValue(refundEvent("evt_refund_sub_first", 25000, { invoice: "in_first" }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(invoicesRetrieve).toHaveBeenCalledWith("in_first");
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
  });

  it("does not treat a subscription failure or cancellation ledger row as the refunded payment", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, id: "pay-failed", stripe_session_id: "in_77", status: "failed" }] });
    sessionsList.mockResolvedValue({ data: [] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_ledger", 25000, { invoice: "in_77" }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.payments[0]).toMatchObject({ status: "failed", refunded_cents: 0 });
  });

  it("returns 500 so Stripe retries when the payment row cannot be updated", async () => {
    adminClient = makeAdmin({ payments: [PAID], failPaymentsUpdate: true });
    constructEvent.mockReturnValue(refundEvent("evt_refund_db_down", 25000));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "payment_record_failed" });
    expect(callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("returns 500 when the payments lookup fails, rather than treating it as an unknown charge", async () => {
    adminClient = makeAdmin({ payments: [PAID], failPaymentsRead: true });
    constructEvent.mockReturnValue(refundEvent("evt_refund_read_down", 25000));
    const res = await POST(req());
    expect(res.status).toBe(500);
  });

  it("returns 500 when Stripe cannot be asked which session the charge belongs to", async () => {
    sessionsList.mockRejectedValue(new Error("stripe unavailable"));
    constructEvent.mockReturnValue(refundEvent("evt_refund_stripe_down", 25000));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(adminClient.payments[0]).toMatchObject({ status: "paid" });
  });
});

describe("POST /api/stripe/webhook — disputes", () => {
  it("marks the payment and invoice disputed and raises a high-priority staff task", async () => {
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_open", "charge.dispute.created", "needs_response"));
    const res = await POST(req());
    expect(res.status).toBe(200);

    expect(adminClient.payments[0]).toMatchObject({ status: "disputed", refunded_cents: 0 });
    const invoiceUpdate = callsFor("invoices", "update")[0];
    expect(invoiceUpdate.payload).toEqual({ status: "disputed" });
    expect(invoiceUpdate.filters).toContainEqual(["eq", "member_id", "user-1"]);

    const task = callsFor("member_tasks", "insert")[0];
    expect(task.payload).toMatchObject({ member_id: "user-1", priority: "high", visible_to_member: false });
    expect(String(task.payload!.title)).toContain("Payment disputed");
    expect(String(task.payload!.detail)).toContain("fraudulent");
    expect(sendEmail).toHaveBeenCalledTimes(1);

    // The member is not notified and nothing is revoked.
    expect(callsFor("notifications", "insert")).toHaveLength(0);
    for (const table of ["certifications", "applications", "testing_requests", "profiles"]) {
      expect(callsFor(table, "update")).toHaveLength(0);
    }
  });

  it("ignores a redelivered dispute.created event", async () => {
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_dup", "charge.dispute.created", "needs_response"));
    await POST(req());
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(callsFor("payments", "update")).toHaveLength(1);
    expect(callsFor("member_tasks", "insert")).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("marks a lost dispute dispute_lost", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, status: "disputed" }], invoices: [{ ...INVOICE, status: "disputed" }] });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_lost", "charge.dispute.closed", "lost"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.payments[0]).toMatchObject({ status: "dispute_lost" });
    expect(callsFor("invoices", "update")[0].payload).toEqual({ status: "dispute_lost" });
    expect(String(callsFor("member_tasks", "insert")[0].payload!.title)).toContain("Dispute lost");
  });

  it("restores a won dispute to paid, or to its refund status", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, status: "disputed" }] });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_won", "charge.dispute.closed", "won"));
    await POST(req());
    expect(adminClient.payments[0]).toMatchObject({ status: "paid" });

    adminClient = makeAdmin({ payments: [{ ...PAID, status: "disputed", refunded_cents: 5000 }] });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_won_2", "charge.dispute.closed", "won"));
    await POST(req());
    expect(adminClient.payments[0]).toMatchObject({ status: "partially_refunded", refunded_cents: 5000 });
  });

  it("keeps the disputed status when a refund lands during an open dispute, but records the amount", async () => {
    adminClient = makeAdmin({ payments: [{ ...PAID, status: "disputed" }] });
    constructEvent.mockReturnValue(refundEvent("evt_refund_in_dispute", 25000));
    await POST(req());
    expect(adminClient.payments[0]).toMatchObject({ status: "disputed", refunded_cents: 25000 });
  });

  it("looks the charge up when the dispute carries no payment intent", async () => {
    const event = disputeEvent("evt_dispute_no_pi", "charge.dispute.created", "needs_response");
    (event.data.object as Row).payment_intent = null;
    constructEvent.mockReturnValue(event);
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(chargesRetrieve).toHaveBeenCalledWith("ch_1");
    expect(adminClient.payments[0]).toMatchObject({ status: "disputed" });
  });

  it("ignores a dispute on a charge that has no recorded payment", async () => {
    sessionsList.mockResolvedValue({ data: [] });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_unknown", "charge.dispute.created", "needs_response"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.filter((c) => c.op === "insert" || c.op === "update")).toHaveLength(0);
  });

  it("returns 500 so Stripe retries when the dispute cannot be recorded", async () => {
    adminClient = makeAdmin({ payments: [PAID], failPaymentsUpdate: true });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_db_down", "charge.dispute.created", "needs_response"));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(callsFor("member_tasks", "insert")).toHaveLength(0);
  });
});

describe("POST /api/stripe/webhook — refund / dispute → invoice link", () => {
  // How an invoice gets tied to a payment depends on who marked it paid:
  //   pi_…                    the webhook, for an invoice paid from the invoice page
  //   cs_… (payment's own id) the payment-reconciliation automation
  //   offline:invoice:<id>    staff recording a check / cash payment
  const invoiceUpdates = () => callsFor("invoices", "update");

  it("refunds an invoice the reconciliation automation settled (stamped with the cs_ session id)", async () => {
    adminClient = makeAdmin({
      payments: [{ ...PAID, payment_submission_id: null }],
      invoices: [{ id: "inv-rec", member_id: "user-1", stripe_payment_intent: "cs_1", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_reconciled", 25000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
    expect(adminClient.invoices[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
  });

  it("marks a reconciled invoice disputed, and restores it when the dispute is won", async () => {
    adminClient = makeAdmin({
      payments: [{ ...PAID, payment_submission_id: null }],
      invoices: [{ id: "inv-rec", member_id: "user-1", stripe_payment_intent: "cs_1", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_rec_open", "charge.dispute.created", "needs_response"));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "disputed" });
    constructEvent.mockReturnValue(disputeEvent("evt_dispute_rec_won", "charge.dispute.closed", "won"));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "paid" });
  });

  it("records a partial refund on a reconciled invoice and never lowers the figure on a late event", async () => {
    adminClient = makeAdmin({
      payments: [{ ...PAID, payment_submission_id: null }],
      invoices: [{ id: "inv-rec", member_id: "user-1", stripe_payment_intent: "cs_1", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_part_1", 10000));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "partially_refunded", refunded_cents: 10000 });
    constructEvent.mockReturnValue(refundEvent("evt_part_stale", 5000));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "partially_refunded", refunded_cents: 10000 });
  });

  it("finds the invoice through the payment's attached form when no reference was stamped", async () => {
    adminClient = makeAdmin({
      payments: [PAID],
      paymentSubmissions: [{ id: "ps-1", linked_record_type: "invoices", linked_record_id: "inv-form" }],
      invoices: [{ id: "inv-form", member_id: "user-1", stripe_payment_intent: "", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_form", 25000));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "refunded", refunded_cents: 25000 });
  });

  it("does not follow an attached form that points at something other than an invoice", async () => {
    adminClient = makeAdmin({
      payments: [PAID],
      paymentSubmissions: [{ id: "ps-1", linked_record_type: "applications", linked_record_id: "inv-other" }],
      invoices: [{ id: "inv-other", member_id: "user-1", stripe_payment_intent: "pi_unrelated", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_app", 25000));
    await POST(req());
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded" });
    expect(adminClient.invoices[0]).toMatchObject({ status: "paid", refunded_cents: 0 });
    expect(invoiceUpdates()).toHaveLength(0);
  });

  it("resolves an offline payment's invoice from its offline:invoice:<id> key", async () => {
    // Offline payments are not Stripe charges, so this path is defensive: the
    // row is reachable only if it somehow carries a Stripe reference.
    adminClient = makeAdmin({
      payments: [{ ...PAID, payment_submission_id: null, stripe_event_id: "offline:invoice:inv-off" }],
      invoices: [{ id: "inv-off", member_id: "user-1", stripe_payment_intent: "offline:invoice:inv-off", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_offline", 25000));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "refunded" });
  });

  it("NEVER touches another member's invoice, whichever way it appears to be linked", async () => {
    adminClient = makeAdmin({
      payments: [{ ...PAID, stripe_event_id: "offline:invoice:inv-theirs-3" }],
      paymentSubmissions: [{ id: "ps-1", linked_record_type: "invoices", linked_record_id: "inv-theirs-2" }],
      invoices: [
        // Same references / ids, but owned by somebody else.
        { id: "inv-theirs-1", member_id: "user-2", stripe_payment_intent: "cs_1", status: "paid", refunded_cents: 0 },
        { id: "inv-theirs-2", member_id: "user-2", stripe_payment_intent: "pi_1", status: "paid", refunded_cents: 0 },
        { id: "inv-theirs-3", member_id: "user-2", stripe_payment_intent: "", status: "paid", refunded_cents: 0 },
        // An unrelated paid invoice of the paying member with the same amount.
        { id: "inv-mine-unrelated", member_id: "user-1", stripe_payment_intent: "cs_other", status: "paid", refunded_cents: 0 },
      ],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_cross", 25000));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.payments[0]).toMatchObject({ status: "refunded" });
    for (const invoice of adminClient.invoices) {
      expect(invoice).toMatchObject({ status: "paid", refunded_cents: 0 });
    }
    expect(invoiceUpdates()).toHaveLength(0);
    // Every invoice read was scoped to the paying member.
    for (const lookup of callsFor("invoices", "select")) {
      expect(lookup.filters).toContainEqual(["eq", "member_id", "user-1"]);
    }
  });

  it("links nothing for a payment with no member", async () => {
    adminClient = makeAdmin({
      payments: [{ ...PAID, member_id: null }],
      invoices: [{ id: "inv-x", member_id: "user-2", stripe_payment_intent: "pi_1", status: "paid", refunded_cents: 0 }],
    });
    constructEvent.mockReturnValue(refundEvent("evt_refund_nomember", 25000));
    await POST(req());
    expect(adminClient.invoices[0]).toMatchObject({ status: "paid" });
    expect(callsFor("invoices", "select")).toHaveLength(0);
    expect(invoiceUpdates()).toHaveLength(0);
  });
});

describe("POST /api/stripe/webhook — staff alert email", () => {
  it("uses the shared template with an absolute Finance link", async () => {
    constructEvent.mockReturnValue(refundEvent("evt_refund_mail", 25000));
    await POST(req());
    const mail = sendEmail.mock.calls[0][0] as unknown as { subject: string; html: string; text: string };
    expect(mail.subject).toBe("Refund recorded: Initial Certification");
    expect(mail.html).toMatch(/href="https?:\/\/[^"]+\/admin\/finance\/payments\/pay-1"/);
    expect(mail.text).toContain("/admin/finance/payments/pay-1");
    // The ClickUp task gets the same absolute link.
    const pushed = (pushTaskToClickUp.mock.calls[0] as unknown as [{ adminUrl: string }])[0];
    expect(pushed.adminUrl).toMatch(/^https?:\/\/[^/]+\/admin\/finance\/payments\/pay-1$/);
  });
});

describe("POST /api/stripe/webhook — subscription lifecycle", () => {
  const subscriptionDeleted = (id: string, extra: Row = {}) => ({
    id,
    type: "customer.subscription.deleted",
    data: {
      object: {
        id: "sub_1",
        customer: "cus_5",
        currency: "usd",
        cancellation_details: { reason: "cancellation_requested" },
        metadata: { product_name: "Annual Credential Fee – Approved CEU Providers", slug: "annual-credential-fee-approved-ceu-providers", member_id: "user-5" },
        ...extra,
      },
    },
  });

  it("records the end of a subscription against the member who owns the Stripe customer", async () => {
    adminClient = makeAdmin({ profiles: [{ id: "user-5", stripe_customer_id: "cus_5" }] });
    constructEvent.mockReturnValue(subscriptionDeleted("evt_sub_deleted"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    const insert = callsFor("payments", "insert")[0];
    expect(insert.payload).toMatchObject({
      member_id: "user-5",
      stripe_session_id: "sub_1",
      stripe_event_id: "evt_sub_deleted",
      slug: "annual-credential-fee-approved-ceu-providers",
      amount_cents: 0,
      mode: "subscription",
      status: "subscription_cancelled",
    });
    const task = callsFor("member_tasks", "insert")[0];
    expect(task.payload).toMatchObject({ member_id: "user-5", priority: "high", visible_to_member: false });
    expect(callsFor("notifications", "insert")[0].payload).toMatchObject({ member_id: "user-5", category: "billing" });
    // No credential, application or profile change.
    expect(adminClient.calls.filter((c) => c.op === "update")).toHaveLength(0);
  });

  it("ignores a deleted subscription for a customer no member owns", async () => {
    adminClient = makeAdmin({ profiles: [] });
    constructEvent.mockReturnValue(subscriptionDeleted("evt_sub_unknown", { customer: "cus_stranger", metadata: {} }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.calls.filter((c) => c.op === "insert" || c.op === "update")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("ignores a subscription event id that was already recorded", async () => {
    adminClient = makeAdmin({
      profiles: [{ id: "user-5", stripe_customer_id: "cus_5" }],
      payments: [{ id: "pay-ledger", stripe_event_id: "evt_sub_dup", status: "subscription_cancelled" }],
    });
    constructEvent.mockReturnValue(subscriptionDeleted("evt_sub_dup"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.calls.filter((c) => c.op === "insert")).toHaveLength(0);
  });

  it("stops before any side effect when a concurrent delivery already inserted the row", async () => {
    adminClient = makeAdmin({ profiles: [{ id: "user-5", stripe_customer_id: "cus_5" }], duplicateInsert: true });
    constructEvent.mockReturnValue(subscriptionDeleted("evt_sub_race"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  const paymentFailed = (id: string, billingReason: string) => ({
    id,
    type: "invoice.payment_failed",
    data: {
      object: {
        id: "in_9",
        billing_reason: billingReason,
        customer: "cus_5",
        amount_due: 50000,
        currency: "usd",
        lines: { data: [{ description: "Annual provider fee renewal" }] },
      },
    },
  });

  it("records a declined renewal once and asks the member to update their card", async () => {
    adminClient = makeAdmin({ profiles: [{ id: "user-5", stripe_customer_id: "cus_5" }] });
    constructEvent.mockReturnValue(paymentFailed("evt_fail_1", "subscription_cycle"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(callsFor("payments", "insert")[0].payload).toMatchObject({
      member_id: "user-5",
      stripe_session_id: "in_9",
      stripe_event_id: "evt_fail_1",
      product_name: "Annual provider fee renewal",
      amount_cents: 50000,
      mode: "subscription",
      status: "failed",
    });
    expect(callsFor("member_tasks", "insert")).toHaveLength(1);
    expect(callsFor("notifications", "insert")).toHaveLength(1);

    // Stripe's automatic retry of the same invoice is a new event; it is skipped.
    constructEvent.mockReturnValue(paymentFailed("evt_fail_2", "subscription_cycle"));
    const res2 = await POST(req());
    expect(res2.status).toBe(200);
    expect(callsFor("payments", "insert")).toHaveLength(1);
    expect(callsFor("member_tasks", "insert")).toHaveLength(1);
  });

  it("ignores a failed first subscription invoice and non-subscription invoices", async () => {
    adminClient = makeAdmin({ profiles: [{ id: "user-5", stripe_customer_id: "cus_5" }] });
    for (const reason of ["subscription_create", "manual"]) {
      constructEvent.mockReturnValue(paymentFailed(`evt_fail_${reason}`, reason));
      const res = await POST(req());
      expect(res.status).toBe(200);
    }
    expect(adminClient.calls.filter((c) => c.op === "insert")).toHaveLength(0);
  });
});

describe("POST /api/stripe/webhook — Stripe customer id", () => {
  it("stores the customer id on the paying member's profile when a one-time checkout completes", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue({
      id: "evt_checkout_customer",
      type: "checkout.session.completed",
      data: { object: { id: "cs_new", client_reference_id: "user-1", customer: "cus_new", amount_total: 2500, currency: "usd", mode: "payment", payment_status: "paid", payment_intent: "pi_new", metadata: { form_type: "general_payment", member_id: "user-1", product_name: "Printed certificate" } } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const update = callsFor("profiles", "update")[0];
    expect(update.payload).toEqual({ stripe_customer_id: "cus_new" });
    expect(update.filters).toContainEqual(["eq", "id", "user-1"]);
  });

  it("does not touch any profile when the session has no customer or no member", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue({
      id: "evt_checkout_no_customer",
      type: "checkout.session.completed",
      data: { object: { id: "cs_nc", client_reference_id: "user-1", customer: null, amount_total: 2500, currency: "usd", mode: "payment", payment_status: "paid", metadata: { form_type: "general_payment", member_id: "user-1" } } },
    });
    await POST(req());
    expect(callsFor("profiles", "update")).toHaveLength(0);
  });
});
