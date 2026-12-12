import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

// Admin refund action (Admin → Finance → payment detail). Mirrors
// action-billing.test.ts: a cookie-bound server client for the authz re-read
// and a service-role client for the writes, both faked.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();
const refundsCreate = vi.fn();
let stripeConfigured = true;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/stripe", () => ({
  get isStripeConfigured() {
    return stripeConfigured;
  },
  stripe: { refunds: { create: (...a: unknown[]) => refundsCreate(...a) } },
}));

import { issueRefund } from "@/app/(admin)/admin/finance/payments/[id]/refund-actions";

const PAYMENT = {
  id: "pay-1",
  member_id: "m1",
  product_name: "Initial Certification",
  amount_cents: 25000,
  amount_refunded_cents: 0,
  currency: "usd",
  status: "paid",
  stripe_payment_intent: "pi_1",
  stripe_charge_id: "ch_1",
};

function setup(opts: {
  user?: { id: string } | null;
  callerRole?: string | null;
  payment?: Record<string, unknown> | null;
  /** The id the escalated run insert comes back with; null means it wrote nothing. */
  gateRunId?: string | null;
  /** An error from that insert, which supabase-js RESOLVES rather than throwing. */
  gateInsertError?: { message: string } | null;
  /** An error from the optimistic `payments` update after Stripe accepted. */
  paymentsUpdateError?: { message: string } | null;
}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.callerRole === undefined ? "admin" : opts.callerRole;
  const payment = opts.payment === undefined ? PAYMENT : opts.payment;
  const gateRunId = opts.gateRunId === undefined ? "run-1" : opts.gateRunId;
  const gateInsertError = opts.gateInsertError ?? null;
  const paymentsUpdateError = opts.paymentsUpdateError ?? null;

  serverRef.current = makeClient(user, (table) =>
    table === "profiles" ? { data: { portal_role: role } } : { data: null },
  );
  const adminResult: ResultFor = (table, op): QueryResult => {
    if (table === "payments" && op === "select") return { data: payment };
    if (table === "payments" && op === "update" && paymentsUpdateError) {
      return { error: paymentsUpdateError };
    }
    if (table === "automation_runs" && op === "insert") {
      if (gateInsertError) return { error: gateInsertError };
      return { data: gateRunId ? { id: gateRunId } : null };
    }
    return { data: null };
  };
  adminRef.current = makeClient(user, adminResult);
}

beforeEach(() => {
  revalidatePath.mockClear();
  refundsCreate.mockReset();
  refundsCreate.mockResolvedValue({ id: "re_1" });
  stripeConfigured = true;
});

describe("issueRefund — guards", () => {
  it("rejects a missing id or a non-positive amount", async () => {
    setup({});
    expect(await issueRefund("")).toEqual({ ok: false, error: "bad_request" });
    expect(await issueRefund("pay-1", { amount: 0 })).toEqual({ ok: false, error: "bad_request" });
    expect(await issueRefund("pay-1", { amount: -5 })).toEqual({ ok: false, error: "bad_request" });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller and never calls Stripe", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("allows a superadmin", async () => {
    setup({ callerRole: "superadmin" });
    expect(await issueRefund("pay-1")).toMatchObject({ ok: true });
  });

  it("refuses when Stripe is not configured", async () => {
    stripeConfigured = false;
    setup({});
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "payments_not_configured" });
  });

  it("refuses a payment that does not exist", async () => {
    setup({ payment: null });
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "payment_not_found" });
  });

  it("refuses an already fully refunded payment", async () => {
    setup({ payment: { ...PAYMENT, status: "refunded", amount_refunded_cents: 25000 } });
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "already_refunded" });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("refuses more than the amount still refundable", async () => {
    setup({ payment: { ...PAYMENT, amount_refunded_cents: 20000 } });
    expect(await issueRefund("pay-1", { amount: 100 })).toEqual({ ok: false, error: "amount_exceeds_remaining" });
  });

  it("refuses a legacy row with no Stripe reference", async () => {
    setup({ payment: { ...PAYMENT, stripe_payment_intent: null, stripe_charge_id: null } });
    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "no_stripe_reference" });
  });
});

describe("issueRefund — full refund", () => {
  it("refunds the remaining amount, records the human gate and audits", async () => {
    setup({});
    const res = await issueRefund("pay-1", { reason: "duplicate", note: "  charged twice  " });
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 25000, full: true, recorded: true });

    // Stripe call: full remaining amount, idempotency key keyed on the row.
    expect(refundsCreate).toHaveBeenCalledTimes(1);
    const [body, options] = refundsCreate.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(body).toMatchObject({ payment_intent: "pi_1", amount: 25000, reason: "duplicate" });
    expect(options.idempotencyKey).toBe("abcac-refund:pay-1:0:25000");

    // Human gate: escalated run written BEFORE the money moves, then approved.
    const run = adminRef.current!.callsFor("automation_runs", "insert")[0];
    expect(run.payload).toMatchObject({
      workflow: "refund_void",
      entity_type: "payment",
      entity_id: "pay-1",
      member_id: "m1",
      tier: "escalate",
      rule_version: "refund-1",
      staged_action: null,
      status: "escalated",
    });
    const resolved = adminRef.current!.callsFor("automation_runs", "update")[0];
    expect(resolved.payload).toMatchObject({ status: "approved", resolved_by: "admin1" });

    // Payment row state.
    const upd = adminRef.current!.callsFor("payments", "update")[0];
    expect(upd.payload).toMatchObject({
      amount_refunded_cents: 25000,
      refund_status: "full",
      refund_reason: "duplicate",
      status: "refunded",
    });
    expect(upd.filters).toContainEqual({ col: "id", val: "pay-1" });

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      approved_by: "admin1",
      action: "payment_refunded",
      target_table: "payments",
      target_id: "pay-1",
      automation_run_id: "run-1",
      rule_version: "refund-1",
    });

    expect(revalidatePath).toHaveBeenCalledWith("/admin/finance/payments/pay-1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/finance");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("defaults an unknown reason to requested_by_customer", async () => {
    setup({});
    await issueRefund("pay-1", { reason: "because" });
    const [body] = refundsCreate.mock.calls[0] as [Record<string, unknown>];
    expect(body.reason).toBe("requested_by_customer");
  });

  it("falls back to the charge id when no payment intent is stored", async () => {
    setup({ payment: { ...PAYMENT, stripe_payment_intent: null } });
    await issueRefund("pay-1");
    const [body] = refundsCreate.mock.calls[0] as [Record<string, unknown>];
    expect(body).toMatchObject({ charge: "ch_1" });
    expect(body).not.toHaveProperty("payment_intent");
  });
});

describe("issueRefund — partial refund", () => {
  it("records a partial refund and never marks the payment refunded", async () => {
    setup({});
    const res = await issueRefund("pay-1", { amount: 50 });
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 5000, full: false, recorded: true });

    const [body] = refundsCreate.mock.calls[0] as [Record<string, unknown>];
    expect(body.amount).toBe(5000);

    const upd = adminRef.current!.callsFor("payments", "update")[0];
    expect(upd.payload).toMatchObject({ amount_refunded_cents: 5000, refund_status: "partial" });
    expect(upd.payload).not.toHaveProperty("status");

    const run = adminRef.current!.callsFor("automation_runs", "insert")[0];
    expect(run.payload).toMatchObject({ anomaly_flags: ["partial_refund"] });
  });

  it("adds to an existing refunded total and completes it when it reaches the charge", async () => {
    setup({ payment: { ...PAYMENT, amount_refunded_cents: 20000 } });
    const res = await issueRefund("pay-1", { amount: 50 });
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 5000, full: true, recorded: true });
    const [, options] = refundsCreate.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(options.idempotencyKey).toBe("abcac-refund:pay-1:20000:5000");
    const upd = adminRef.current!.callsFor("payments", "update")[0];
    expect(upd.payload).toMatchObject({ amount_refunded_cents: 25000, refund_status: "full", status: "refunded" });
  });
});

describe("issueRefund — Stripe failure", () => {
  it("surfaces the error, fails the run and writes no refund state", async () => {
    setup({});
    refundsCreate.mockRejectedValue(new Error("charge_already_refunded"));

    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "charge_already_refunded" });

    const resolved = adminRef.current!.callsFor("automation_runs", "update")[0];
    expect(resolved.payload).toMatchObject({ status: "failed", resolved_by: "admin1" });
    expect(adminRef.current!.callsFor("payments", "update")).toHaveLength(0);
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      action: "payment_refund_failed",
      details: { error: "charge_already_refunded" },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("issueRefund — the human gate must exist before the money moves", () => {
  // This is the only code path that moves money out of ABCAC's Stripe account.
  // The action's own header, and the sentence the panel shows staff, both say
  // the decision is written to the run history BEFORE the Stripe call. These
  // tests are what makes that true rather than merely documented.

  it("issues no refund when the escalated run wrote nothing", async () => {
    setup({ gateRunId: null });

    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "refund_gate_unrecorded" });

    // The money must not have moved.
    expect(refundsCreate).not.toHaveBeenCalled();
    expect(adminRef.current!.callsFor("payments", "update")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("issues no refund when that insert came back with an error", async () => {
    // supabase-js RESOLVES a failed insert, so this is a distinct path from the
    // one above: `error` is set and `data` never arrives.
    setup({ gateInsertError: { message: "permission denied for table automation_runs" } });

    expect(await issueRefund("pay-1")).toEqual({ ok: false, error: "refund_gate_unrecorded" });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("leaks no database text into the code staff see", async () => {
    setup({ gateInsertError: { message: 'permission denied for table "automation_runs"' } });
    const res = await issueRefund("pay-1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).not.toMatch(/permission denied/i);
      expect(res.error).not.toMatch(/automation_runs/);
    }
  });
});

describe("issueRefund — when Stripe refunds but our own row does not update", () => {
  // The refund is real, so this is a SUCCESSFUL result: reporting failure would
  // invite a staff member to try again. But it is a qualified success, because
  // Finance still shows the old refunded total until Stripe's webhook lands.

  const updateFailed = { message: 'could not serialize access to table "payments"' };

  it("still reports success, since the money really did move", async () => {
    setup({ paymentsUpdateError: updateFailed });
    const res = await issueRefund("pay-1");
    expect(res).toMatchObject({ ok: true, refundId: "re_1", amountCents: 25000, full: true });
  });

  it("tells the caller our record did not land", async () => {
    setup({ paymentsUpdateError: updateFailed });
    const res = await issueRefund("pay-1");
    expect(res).toMatchObject({ recorded: false });
  });

  it("does not let the audit entry claim a change the row never took", async () => {
    setup({ paymentsUpdateError: updateFailed });
    await issueRefund("pay-1");

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    const payload = audit.payload as {
      payload_before: { status: string; amount_refunded_cents: number };
      payload_after: { status: string; amount_refunded_cents: number };
      details: Record<string, unknown>;
    };
    // The row still holds its "before" values, so "after" must match them.
    expect(payload.payload_after).toEqual(payload.payload_before);
    expect(payload.payload_after.amount_refunded_cents).toBe(0);
    expect(payload.payload_after.status).toBe("paid");
    expect(payload.details).toMatchObject({ payments_row_updated: false });
  });

  it("records the true after-state on the ordinary path, and says nothing about a failed row", async () => {
    setup({});
    await issueRefund("pay-1");

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    const payload = audit.payload as {
      payload_after: { status: string; amount_refunded_cents: number };
      details: Record<string, unknown>;
    };
    expect(payload.payload_after).toEqual({ status: "refunded", amount_refunded_cents: 25000 });
    expect(payload.details).not.toHaveProperty("payments_row_updated");
  });
});
