import { describe, it, expect, vi, beforeEach } from "vitest";

// Webhook coverage for the MONEY-OUT / money-never-arrived events:
// charge.refunded, charge.refund.updated, charge.dispute.created,
// charge.dispute.closed, invoice.payment_failed, payment_intent.payment_failed.
// Same mocking shape as stripe-webhook.test.ts (which covers the paid events);
// the fake admin client here additionally serves the payment_events ledger and
// distinguishes the event-id idempotency read on `payments` from the
// charge → payment lookup, which selects a wider column list.

// ---- Mocks ---------------------------------------------------------------

const constructEvent = vi.fn();

vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: true,
  stripe: { webhooks: { constructEvent: (...a: unknown[]) => constructEvent(...a) } },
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

type Call = { table: string; op: string; payload?: unknown; filters: Array<{ col: string; val: unknown }> };

const PAYMENT = {
  id: "pay-1",
  member_id: "user-1",
  payment_submission_id: "ps-1",
  product_name: "Initial Certification",
  amount_cents: 25000,
  currency: "usd",
  status: "paid",
};

function makeAdmin(
  opts: {
    reads?: Partial<{
      /** event-id idempotency read on `payments` (select "id"). */
      payments: unknown;
      /** payment_events idempotency read. */
      paymentEvent: unknown;
      /** charge → payment lookup (wide select). */
      paymentLookup: unknown;
      /** payment_submissions row carrying the linked workflow record. */
      paymentSubmission: unknown;
      profile: unknown;
    }>;
    /** Per-table insert error, e.g. a UNIQUE violation on payment_events. */
    insertError?: (table: string) => { code?: string; message?: string } | null;
  } = {},
) {
  const calls: Call[] = [];
  const reads = opts.reads ?? {};

  function from(table: string) {
    const b: Record<string, unknown> = {};
    const filters: Array<{ col: string; val: unknown }> = [];
    let cols = "";
    b.insert = (payload: unknown) => {
      calls.push({ table, op: "insert", payload, filters });
      return { error: opts.insertError?.(table) ?? null };
    };
    b.update = (payload: unknown) => {
      calls.push({ table, op: "update", payload, filters });
      return b;
    };
    b.select = (c?: unknown) => {
      if (typeof c === "string") cols = c;
      return b;
    };
    b.eq = (col: string, val: unknown) => {
      filters.push({ col, val });
      return b;
    };
    b.in = () => b;
    b.order = () => b;
    b.maybeSingle = async () => {
      if (table === "payments") {
        // The wide lookup carries payment_submission_id; the idempotency read
        // selects only "id".
        if (cols.includes("payment_submission_id")) return { data: reads.paymentLookup ?? null };
        return { data: reads.payments ?? null };
      }
      if (table === "payment_events") return { data: reads.paymentEvent ?? null };
      if (table === "payment_submissions") return { data: reads.paymentSubmission ?? null };
      if (table === "profiles") return { data: reads.profile ?? null };
      return { data: null };
    };
    return b;
  }

  return {
    from: vi.fn(from),
    calls,
    find: (table: string, op: string) => calls.find((c) => c.table === table && c.op === op),
    all: (table: string, op: string) => calls.filter((c) => c.table === table && c.op === op),
  };
}

function req(): Request {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": "sig_test" },
    body: "raw-body",
  });
}

function charge(over: Record<string, unknown> = {}) {
  return {
    id: "ch_1",
    payment_intent: "pi_1",
    amount: 25000,
    amount_refunded: 25000,
    currency: "usd",
    refunds: { data: [{ id: "re_1", reason: "requested_by_customer" }] },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  adminClient = makeAdmin({ reads: { paymentLookup: PAYMENT } });
  sendEmail.mockClear();
});

// ── charge.refunded ──────────────────────────────────────────────────────────

describe("charge.refunded — the refund reaches the record the charge paid for", () => {
  // Before this, a refund stopped at the money records. examPaymentGate in
  // src/lib/testing-requests.ts already refuses to pre-register a request whose
  // payment_status is "refunded" — but nothing ever wrote that value, so a
  // refunded exam request still read as paid and staff could hand SMT a
  // candidate ABCAC had given the money back for.

  it("marks a refunded exam request's payment_status refunded so staff cannot pre-register it", async () => {
    adminClient = makeAdmin({
      reads: {
        paymentLookup: PAYMENT,
        paymentSubmission: { linked_record_type: "testing_requests", linked_record_id: "tr-1", member_id: "user-1" },
      },
    });
    constructEvent.mockReturnValue({ id: "evt_refund_exam", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);

    const update = adminClient.find("testing_requests", "update");
    expect(update, "a full refund must reach the exam request").toBeTruthy();
    expect(update!.payload).toEqual({ payment_status: "refunded" });
    // Scoped to the record the charge paid for, and to its own member.
    expect(update!.filters).toContainEqual({ col: "id", val: "tr-1" });
    expect(update!.filters).toContainEqual({ col: "member_id", val: "user-1" });
  });

  it("marks a refunded reciprocity request's payment_status refunded", async () => {
    adminClient = makeAdmin({
      reads: {
        paymentLookup: PAYMENT,
        paymentSubmission: { linked_record_type: "reciprocity_requests", linked_record_id: "rr-4", member_id: "user-1" },
      },
    });
    constructEvent.mockReturnValue({ id: "evt_refund_recip", type: "charge.refunded", data: { object: charge() } });

    await POST(req());
    const update = adminClient.find("reciprocity_requests", "update");
    expect(update!.payload).toEqual({ payment_status: "refunded" });
    expect(update!.filters).toContainEqual({ col: "id", val: "rr-4" });
  });

  it("leaves the workflow record alone on a PARTIAL refund", async () => {
    // Part of the service is still paid for, and what a part-refunded exam seat
    // should mean is an ABCAC policy question, not a webhook's decision.
    adminClient = makeAdmin({
      reads: {
        paymentLookup: PAYMENT,
        paymentSubmission: { linked_record_type: "testing_requests", linked_record_id: "tr-1", member_id: "user-1" },
      },
    });
    constructEvent.mockReturnValue({
      id: "evt_refund_exam_partial",
      type: "charge.refunded",
      data: { object: charge({ amount_refunded: 5000 }) },
    });

    await POST(req());
    expect(adminClient.find("testing_requests", "update")).toBeUndefined();
    // The partial refund is still recorded on the payment itself.
    expect(adminClient.find("payments", "update")!.payload).toMatchObject({ refund_status: "partial" });
  });

  it("touches no workflow record for a refund on an ad-hoc purchase", async () => {
    // A printed certificate copy settles no workflow record, so the refund has
    // nowhere to propagate — and must not guess at one.
    adminClient = makeAdmin({
      reads: {
        paymentLookup: PAYMENT,
        paymentSubmission: { linked_record_type: null, linked_record_id: null, member_id: "user-1" },
      },
    });
    constructEvent.mockReturnValue({ id: "evt_refund_adhoc", type: "charge.refunded", data: { object: charge() } });

    await POST(req());
    for (const table of ["testing_requests", "reciprocity_requests", "applications"]) {
      expect(adminClient.find(table, "update")).toBeUndefined();
    }
  });

  it("does not propagate a redelivered refund a second time", async () => {
    // The payment_events ledger's UNIQUE(stripe_event_id) is the idempotency
    // point: a redelivered charge.refunded must stop there, before the
    // workflow record is touched again.
    adminClient = makeAdmin({
      reads: {
        paymentLookup: PAYMENT,
        paymentSubmission: { linked_record_type: "testing_requests", linked_record_id: "tr-1", member_id: "user-1" },
      },
      insertError: (table) => (table === "payment_events" ? { code: "23505", message: "duplicate key" } : null),
    });
    constructEvent.mockReturnValue({ id: "evt_refund_again", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.find("testing_requests", "update")).toBeUndefined();
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("charge.refunded", () => {
  it("records a FULL refund on the matched payment and closes the form + invoice", async () => {
    constructEvent.mockReturnValue({ id: "evt_refund_full", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    // Ledger row first — it is the idempotency point.
    const ledger = adminClient.find("payment_events", "insert");
    expect(ledger!.payload).toMatchObject({
      payment_id: "pay-1",
      member_id: "user-1",
      stripe_event_id: "evt_refund_full",
      event_type: "charge.refunded",
      stripe_object_id: "ch_1",
      amount_cents: 25000,
    });

    const upd = adminClient.find("payments", "update");
    expect(upd!.payload).toMatchObject({
      amount_refunded_cents: 25000,
      refund_status: "full",
      refund_reason: "requested_by_customer",
      stripe_charge_id: "ch_1",
      stripe_payment_intent: "pi_1",
      status: "refunded",
    });
    expect(upd!.filters).toContainEqual({ col: "id", val: "pay-1" });

    expect(adminClient.find("payment_submissions", "update")!.payload).toEqual({ status: "refunded" });

    const inv = adminClient.find("invoices", "update");
    expect(inv!.payload).toEqual({ status: "refunded" });
    expect(inv!.filters).toContainEqual({ col: "stripe_payment_intent", val: "pi_1" });
    expect(inv!.filters).toContainEqual({ col: "status", val: "paid" });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "abcac@abcac.org" });
  });

  it("records a PARTIAL refund without marking the payment refunded", async () => {
    constructEvent.mockReturnValue({
      id: "evt_refund_partial",
      type: "charge.refunded",
      data: { object: charge({ amount_refunded: 5000 }) },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toMatchObject({ amount_refunded_cents: 5000, refund_status: "partial" });
    // The decisive assertion: a partial refund is NEVER a full one.
    expect(upd.payload).not.toHaveProperty("status");
    expect(adminClient.find("payment_submissions", "update")).toBeUndefined();
    expect(adminClient.find("invoices", "update")).toBeUndefined();

    expect(adminClient.find("payment_events", "insert")!.payload).toMatchObject({
      amount_cents: 5000,
      detail: expect.objectContaining({ full: false, charge_amount_cents: 25000 }),
    });
  });

  it("is idempotent — a replay already in the ledger does nothing", async () => {
    adminClient = makeAdmin({ reads: { paymentLookup: PAYMENT, paymentEvent: { id: "pe-1" } } });
    constructEvent.mockReturnValue({ id: "evt_refund_full", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.find("payment_events", "insert")).toBeUndefined();
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is idempotent — a UNIQUE violation on the ledger stops before any side effect", async () => {
    adminClient = makeAdmin({
      reads: { paymentLookup: PAYMENT },
      insertError: (t) =>
        t === "payment_events" ? { code: "23505", message: "duplicate key value violates unique constraint" } : null,
    });
    constructEvent.mockReturnValue({ id: "evt_refund_full", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(adminClient.find("invoices", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("still records the event (and alerts staff) when no payment row matches", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue({ id: "evt_refund_orphan", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.find("payment_events", "insert")!.payload).toMatchObject({ payment_id: null, member_id: null });
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("asks Stripe to retry when the ledger insert fails for a real reason", async () => {
    adminClient = makeAdmin({
      reads: { paymentLookup: PAYMENT },
      insertError: (t) => (t === "payment_events" ? { code: "XX000", message: "connection refused" } : null),
    });
    constructEvent.mockReturnValue({ id: "evt_refund_db", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "payment_record_failed" });
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("acknowledges (no endless retry) when the ledger table is not there yet", async () => {
    adminClient = makeAdmin({
      reads: { paymentLookup: PAYMENT },
      insertError: (t) =>
        t === "payment_events" ? { code: "42P01", message: 'relation "payment_events" does not exist' } : null,
    });
    constructEvent.mockReturnValue({ id: "evt_refund_nomig", type: "charge.refunded", data: { object: charge() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    // Degrades gracefully: the payment state is still corrected.
    expect(adminClient.find("payments", "update")!.payload).toMatchObject({ status: "refunded" });
  });

  it("ignores a malformed event with no charge id", async () => {
    constructEvent.mockReturnValue({ id: "evt_refund_bad", type: "charge.refunded", data: { object: {} } });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.find("payment_events", "insert")).toBeUndefined();
  });
});

// ── charge.refund.updated ────────────────────────────────────────────────────

describe("charge.refund.updated", () => {
  it("flags a refund that FAILED, leaving the refunded amount alone", async () => {
    constructEvent.mockReturnValue({
      id: "evt_refund_failed",
      type: "charge.refund.updated",
      data: {
        object: { id: "re_9", charge: "ch_1", payment_intent: "pi_1", amount: 25000, currency: "usd", status: "failed", failure_reason: "expired_or_canceled_card" },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toEqual({ refund_status: "failed", refund_reason: "expired_or_canceled_card" });
    expect(upd.payload).not.toHaveProperty("amount_refunded_cents");
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("records a succeeded refund update in the ledger only (charge.refunded owns the amounts)", async () => {
    constructEvent.mockReturnValue({
      id: "evt_refund_ok",
      type: "charge.refund.updated",
      data: { object: { id: "re_10", charge: "ch_1", amount: 25000, currency: "usd", status: "succeeded" } },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.find("payment_events", "insert")).toBeTruthy();
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

// ── disputes ─────────────────────────────────────────────────────────────────

describe("charge.dispute.*", () => {
  const dispute = (over: Record<string, unknown> = {}) => ({
    id: "dp_1",
    charge: "ch_1",
    payment_intent: "pi_1",
    amount: 25000,
    currency: "usd",
    reason: "fraudulent",
    status: "needs_response",
    ...over,
  });

  it("records an opened dispute without moving the payment out of paid", async () => {
    constructEvent.mockReturnValue({ id: "evt_dispute_open", type: "charge.dispute.created", data: { object: dispute() } });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toMatchObject({
      stripe_dispute_id: "dp_1",
      dispute_status: "needs_response",
      dispute_amount_cents: 25000,
    });
    expect(upd.payload).toHaveProperty("disputed_at");
    expect(upd.payload).not.toHaveProperty("status");
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("marks the payment disputed when a dispute closes as LOST", async () => {
    constructEvent.mockReturnValue({
      id: "evt_dispute_lost",
      type: "charge.dispute.closed",
      data: { object: dispute({ status: "lost" }) },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toMatchObject({ dispute_status: "lost", status: "disputed" });
    expect(upd.payload).toHaveProperty("dispute_closed_at");
  });

  it("leaves the payment alone when a dispute closes as WON", async () => {
    constructEvent.mockReturnValue({
      id: "evt_dispute_won",
      type: "charge.dispute.closed",
      data: { object: dispute({ status: "won" }) },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toMatchObject({ dispute_status: "won" });
    expect(upd.payload).not.toHaveProperty("status");
  });

  it("is idempotent on a replayed dispute event", async () => {
    adminClient = makeAdmin({ reads: { paymentLookup: PAYMENT, paymentEvent: { id: "pe-2" } } });
    constructEvent.mockReturnValue({ id: "evt_dispute_open", type: "charge.dispute.created", data: { object: dispute() } });

    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.find("payments", "update")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

// ── failed payments ──────────────────────────────────────────────────────────

describe("invoice.payment_failed", () => {
  it("records the failure, resolves the member and opens a staff task", async () => {
    adminClient = makeAdmin({ reads: { profile: { id: "user-5" } } });
    constructEvent.mockReturnValue({
      id: "evt_inv_failed",
      type: "invoice.payment_failed",
      data: {
        object: {
          id: "in_9",
          customer: "cus_5",
          amount_due: 1200,
          currency: "usd",
          attempt_count: 2,
          lines: { data: [{ description: "Annual provider fee renewal" }] },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    expect(adminClient.find("payment_events", "insert")!.payload).toMatchObject({
      stripe_event_id: "evt_inv_failed",
      event_type: "invoice.payment_failed",
      stripe_object_id: "in_9",
      member_id: "user-5",
      amount_cents: 1200,
      detail: expect.objectContaining({ failure_code: "invoice_payment_failed" }),
    });

    expect(adminClient.find("member_tasks", "insert")!.payload).toMatchObject({
      member_id: "user-5",
      title: "Failed payment needs follow-up",
      priority: "high",
      visible_to_member: false,
    });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "abcac@abcac.org" });
  });

  it("records the failure even when the customer resolves to nobody", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue({
      id: "evt_inv_failed_anon",
      type: "invoice.payment_failed",
      data: { object: { id: "in_10", customer: "cus_x", amount_due: 1200, currency: "usd", lines: { data: [] } } },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(adminClient.find("payment_events", "insert")!.payload).toMatchObject({ member_id: null });
    expect(adminClient.find("member_tasks", "insert")).toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("payment_intent.payment_failed", () => {
  it("records the Stripe failure reason and opens a staff task from metadata", async () => {
    adminClient = makeAdmin();
    constructEvent.mockReturnValue({
      id: "evt_pi_failed",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_77",
          amount: 22500,
          currency: "usd",
          last_payment_error: { code: "card_declined", message: "Your card was declined." },
          metadata: { member_id: "user-1", product_name: "ADC exam registration" },
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);

    expect(adminClient.find("payment_events", "insert")!.payload).toMatchObject({
      event_type: "payment_intent.payment_failed",
      stripe_object_id: "pi_77",
      amount_cents: 22500,
      detail: expect.objectContaining({ failure_code: "card_declined", failure_message: "Your card was declined." }),
    });

    expect(adminClient.find("member_tasks", "insert")!.payload).toMatchObject({
      member_id: "user-1",
      detail: expect.stringContaining("Your card was declined."),
    });
  });

  it("stamps the failure on a matching payment row without un-paying it", async () => {
    constructEvent.mockReturnValue({
      id: "evt_pi_failed_match",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_1",
          amount: 25000,
          currency: "usd",
          last_payment_error: { code: "debit_not_authorized", message: "The bank debit failed." },
          metadata: {},
        },
      },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const upd = adminClient.find("payments", "update")!;
    expect(upd.payload).toMatchObject({
      failure_code: "debit_not_authorized",
      failure_message: "The bank debit failed.",
    });
    expect(upd.payload).not.toHaveProperty("status");
  });

  it("is idempotent on a replayed failure event", async () => {
    adminClient = makeAdmin({ reads: { paymentEvent: { id: "pe-3" } } });
    constructEvent.mockReturnValue({
      id: "evt_pi_failed",
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_77", amount: 100, currency: "usd", metadata: {} } },
    });

    const res = await POST(req());
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(adminClient.find("member_tasks", "insert")).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
