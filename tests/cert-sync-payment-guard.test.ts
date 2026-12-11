import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

// A member could open Checkout for a short (cheap) Certification Sync plan,
// edit the still-"submitted" request into a long one, then pay for the short
// one. Two guards close that:
//   • saveCertificationSync refuses to change a request once Checkout has been
//     opened for it;
//   • applyCertSyncPlan refuses to apply a plan the payments on file do not cover.

const adminRef: { current: FakeClient | null } = { current: null };
const serverRef: { current: FakeClient | null } = { current: null };
const revalidatePath = vi.fn();
const pushTaskToClickUp = vi.fn(async (..._a: unknown[]) => false);

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => adminRef.current!.client,
  createSupabaseServerClient: () => serverRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => "m1" }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: (...a: unknown[]) => pushTaskToClickUp(...a) }));

import { saveCertificationSync, type CertificationSyncInput } from "@/app/(portal)/account/certification-sync/save-certification-sync";
import { applyCertSyncPlan, type ApplicationForSync } from "@/lib/automation/workflows/cert-sync-apply";
import { applyCertSync } from "@/app/(admin)/admin/members/[id]/cert-actions";
import { SYNC_FEE_CENTS_PER_MONTH } from "@/lib/cert-sync";

type Results = Partial<Record<string, QueryResult>>; // keyed "table:op"
const client = (results: Results): FakeClient =>
  makeClient({ id: "staff-1" }, (table: string, op: Op) => results[`${table}:${op}`] ?? { data: null });

beforeEach(() => {
  revalidatePath.mockClear();
  pushTaskToClickUp.mockClear();
});

// ── Member side ──────────────────────────────────────────────────────────────

describe("saveCertificationSync — no edits once checkout has been opened", () => {
  // Two active credentials 30 months apart: the "long" plan.
  const CERTS = [
    { id: "c1", cert_type: "CAC", cert_number: "1", expiration_date: "2026-06-01", status: "active" },
    { id: "c2", cert_type: "CADAC", cert_number: "2", expiration_date: "2028-12-01", status: "active" },
  ];
  const input = (over: Partial<CertificationSyncInput> = {}): CertificationSyncInput => ({
    id: "app-1",
    status: "submitted",
    submissionMode: "digital",
    fullName: "Dana Reyes",
    phone: "480-555-0100",
    certificationIds: ["c1", "c2"],
    signatureName: "Dana Reyes",
    ...over,
  });
  const base = (over: Results = {}): Results => ({
    "certifications:select": { data: CERTS },
    "applications:select": { data: { id: "app-1", status: "submitted" } },
    "applications:update": { data: { id: "app-1" } },
    "applications:insert": { data: { id: "app-new" } },
    "payment_submissions:select": { data: [] },
    "payments:select": { data: [] },
    ...over,
  });
  const writes = () => adminRef.current!.calls.filter((c) => c.op !== "select");

  it.each(["checkout_created", "paid"])("refuses to change a request with a %s checkout", async (status) => {
    adminRef.current = client(base({ "payment_submissions:select": { data: [{ id: "ps-1", status }] } }));
    const res = await saveCertificationSync(input());
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/Payment has already been started/);
    expect(res.error).toMatch(/contact ABCAC/);
    expect(writes()).toHaveLength(0);

    // The lookup is for THIS application's checkout records, in the two live states.
    const lookup = adminRef.current.callsFor("payment_submissions", "select")[0];
    expect(lookup.filters).toContainEqual({ col: "linked_record_type", val: "applications" });
    expect(lookup.filters).toContainEqual({ col: "linked_record_id", val: "app-1" });
    expect(lookup.filters).toContainEqual({ col: "status", val: ["checkout_created", "paid"] });
  });

  it("refuses when a payment is already recorded against the application", async () => {
    adminRef.current = client(base({ "payments:select": { data: [{ id: "pay-1" }] } }));
    const res = await saveCertificationSync(input());
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("Payment has already been started") });
    expect(adminRef.current.callsFor("payments", "select")[0].filters).toContainEqual({ col: "application_id", val: "app-1" });
    expect(writes()).toHaveLength(0);
  });

  it("also refuses saving it back to a draft", async () => {
    adminRef.current = client(base({ "payment_submissions:select": { data: [{ id: "ps-1" }] } }));
    expect((await saveCertificationSync(input({ status: "draft" }))).ok).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it("fails closed when the checkout lookup errors", async () => {
    adminRef.current = client(base({ "payment_submissions:select": { error: { message: "timeout" } } }));
    const res = await saveCertificationSync(input());
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("could not confirm") });
    expect(writes()).toHaveLength(0);

    adminRef.current = client(base({ "payments:select": { error: { message: "timeout" } } }));
    expect((await saveCertificationSync(input())).ok).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it("still lets the member edit a submitted request before any checkout exists", async () => {
    adminRef.current = client(base());
    const res = await saveCertificationSync(input());
    expect(res).toMatchObject({ ok: true, id: "app-1", status: "submitted" });
    if (!res.ok) return;
    expect(res.plan?.totalMonths).toBe(30);
    expect(res.plan?.totalFeeCents).toBe(30 * SYNC_FEE_CENTS_PER_MONTH);
    const upd = adminRef.current.callsFor("applications", "update")[0];
    expect(upd.filters).toContainEqual({ col: "id", val: "app-1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
  });

  it("a brand-new request needs no checkout lookup", async () => {
    adminRef.current = client(base());
    expect(await saveCertificationSync(input({ id: null }))).toMatchObject({ ok: true, id: "app-new" });
    expect(adminRef.current.callsFor("payment_submissions", "select")).toHaveLength(0);
  });
});

// ── Staff / automation side ──────────────────────────────────────────────────

const PLAN = {
  targetExpiration: "2028-12-01",
  items: [
    { id: "c1", monthsForward: 30 },
    { id: "c2", monthsForward: 0 },
  ],
  totalMonths: 30,
  totalFeeCents: 30 * SYNC_FEE_CENTS_PER_MONTH, // $450
};
const notes = (plan: unknown = PLAN) => JSON.stringify({ requestKind: "certification_sync", plan });
const APP: ApplicationForSync = { id: "app-1", member_id: "m1", app_type: "cert_sync", status: "under_review", member_notes: notes() };
const ACTIVE = [{ id: "c1", status: "active" }, { id: "c2", status: "active" }];
const FEE = PLAN.totalFeeCents;

describe("applyCertSyncPlan — what was paid must cover the plan", () => {
  const run = (payments: QueryResult, app: ApplicationForSync = APP) => {
    adminRef.current = client({ "certifications:select": { data: ACTIVE }, "payments:select": payments });
    return applyCertSyncPlan(adminRef.current.client as never, app);
  };
  const noWrites = () => expect(adminRef.current!.calls.filter((c) => c.op !== "select")).toHaveLength(0);

  it("refuses a 30-month plan paid for as a 2-month one, and tells staff the numbers", async () => {
    const res = await run({ data: [{ id: "pay-1", status: "paid", amount_cents: 2 * SYNC_FEE_CENTS_PER_MONTH }] });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/^underpaid: /);
    expect(res.error).toContain("$450.00");
    expect(res.error).toContain("$30.00");
    expect(res.error).toContain("$420.00");
    expect(res.error).toMatch(/Nothing was changed/);
    noWrites();
    // The payments read is scoped to this application and this member.
    const read = adminRef.current!.callsFor("payments", "select")[0];
    expect(read.filters).toContainEqual({ col: "application_id", val: "app-1" });
    expect(read.filters).toContainEqual({ col: "member_id", val: "m1" });
  });

  it("refuses when nothing has been paid", async () => {
    expect(await run({ data: [] })).toMatchObject({ ok: false, error: expect.stringContaining("$0.00 has been collected") });
    noWrites();
  });

  it("counts money net of refunds, and not at all when refunded, disputed or failed", async () => {
    const cases: Record<string, unknown>[][] = [
      [{ status: "partially_refunded", amount_cents: FEE, refunded_cents: 1 }],
      [{ status: "refunded", amount_cents: FEE }],
      [{ status: "disputed", amount_cents: FEE }],
      [{ status: "dispute_lost", amount_cents: FEE }],
      [{ status: "failed", amount_cents: FEE }],
    ];
    for (const payments of cases) {
      const res = await run({ data: payments });
      expect(res, JSON.stringify(payments)).toMatchObject({ ok: false, error: expect.stringMatching(/^underpaid: /) });
      noWrites();
    }
  });

  it("applies when the payments cover the fee exactly, or across more than one payment", async () => {
    for (const payments of [
      [{ status: "paid", amount_cents: FEE }],
      [{ status: "paid", amount_cents: FEE - 3000 }, { status: "paid", amount_cents: 3000 }],
      [{ status: "partially_refunded", amount_cents: FEE + 1500, refunded_cents: 1500 }],
    ]) {
      const res = await run({ data: payments });
      expect(res).toEqual({ ok: true, appliedCertIds: ["c1", "c2"], targetExpiration: "2028-12-01" });
      expect(adminRef.current!.callsFor("certifications", "update")[0].payload).toEqual({ expiration_date: "2028-12-01", sync_enabled: true });
      expect(adminRef.current!.callsFor("applications", "update")[0].payload).toMatchObject({ status: "approved" });
    }
  });

  it("fails closed when the payments cannot be read", async () => {
    const res = await run({ error: { message: "timeout" } });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^payment_check_failed: /) });
    noWrites();
  });

  it("refuses a stored plan with no usable fee", async () => {
    for (const totalFeeCents of [undefined, null, "450", Number.NaN, -1]) {
      const res = await run({ data: [{ status: "paid", amount_cents: FEE }] }, { ...APP, member_notes: notes({ ...PLAN, totalFeeCents }) });
      expect(res).toEqual({ ok: false, error: "no_plan" });
      noWrites();
    }
  });

  it("an already-approved application is a no-op flagged as such, with no payment read", async () => {
    const res = await run({ data: [] }, { ...APP, status: "approved" });
    expect(res).toEqual({ ok: true, appliedCertIds: [], targetExpiration: "", alreadyApplied: true });
    expect(adminRef.current!.calls).toHaveLength(0);
  });
});

describe("applyCertSync (staff action) — audit", () => {
  function setup(app: Record<string, unknown>, payments: unknown[]) {
    serverRef.current = makeClient({ id: "staff-1" }, (table) => (table === "profiles" ? { data: { portal_role: "admin" } } : { data: null }));
    adminRef.current = client({
      "applications:select": { data: app },
      "certifications:select": { data: ACTIVE },
      "payments:select": { data: payments },
    });
  }
  const audits = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);

  it("audits a real apply with the certification ids and target date", async () => {
    setup({ ...APP }, [{ status: "paid", amount_cents: FEE }]);
    expect(await applyCertSync("app-1")).toEqual({ ok: true });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: "certification_sync_applied",
      target_id: "app-1",
      details: { member_id: "m1", synced_cert_ids: ["c1", "c2"], target_expiration: "2028-12-01" },
    });
  });

  it("writes NO audit row for the already-approved no-op (it used to log empty ids)", async () => {
    setup({ ...APP, status: "approved" }, []);
    expect(await applyCertSync("app-1")).toEqual({ ok: true });
    expect(audits()).toHaveLength(0);
    expect(adminRef.current!.calls.filter((c) => c.op !== "select")).toHaveLength(0);
  });

  it("returns the underpaid message to the button and audits nothing", async () => {
    setup({ ...APP }, [{ status: "paid", amount_cents: 3000 }]);
    const res = await applyCertSync("app-1");
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^underpaid: .*\$450\.00/) });
    expect(audits()).toHaveLength(0);
  });
});
