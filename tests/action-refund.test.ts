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
}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.callerRole === undefined ? "admin" : opts.callerRole;
  const payment = opts.payment === undefined ? PAYMENT : opts.payment;

  serverRef.current = makeClient(user, (table) =>
    table === "profiles" ? { data: { portal_role: role } } : { data: null },
  );
  const adminResult: ResultFor = (table, op): QueryResult => {
    if (table === "payments" && op === "select") return { data: payment };
    if (table === "automation_runs" && op === "insert") return { data: { id: "run-1" } };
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
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 25000, full: true });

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
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 5000, full: false });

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
    expect(res).toEqual({ ok: true, refundId: "re_1", amountCents: 5000, full: true });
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
