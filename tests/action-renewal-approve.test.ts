import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const sendEmail = vi.fn(async (_opts: { to: string; subject: string; html: string }) => true);
vi.mock("@/lib/email", () => ({ sendEmail: (opts: { to: string; subject: string; html: string }) => sendEmail(opts) }));

import { approveRenewal } from "@/app/(admin)/admin/renewals/actions";

const CERT_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const APP_ID = "33333333-3333-4333-8333-333333333333";
const RENEWAL_SLUG = "certification-renewal-2-year-credential-renewal-fee";

const CERT = { id: CERT_ID, member_id: MEMBER_ID, cert_type: "CAC", cert_number: "1042", status: "active", expiration_date: "2026-07-31", source_application_id: null };
const SCHEDULES = [{ credential_type: "CAC", renewal_cycle_months: 24, ceu_total_required: 40, ceu_ethics_required: 3, ceu_cultural_required: 3, grace_period_days: 0 }];
const PAYMENT = { id: "p1", member_id: MEMBER_ID, slug: RENEWAL_SLUG, product_name: "Certification Renewal", amount_cents: 15000, status: "paid", created_at: "2026-06-01T18:00:00Z" };

interface World {
  user?: { id: string } | null;
  role?: string | null;
  cert?: Record<string, unknown> | null;
  schedules?: unknown[];
  payments?: unknown[];
  invoices?: unknown[];
  applications?: unknown[];
  audit?: unknown[];
  /** Rows the guarded UPDATE reports as changed. */
  changed?: unknown[];
  errors?: Partial<Record<string, unknown>>;
}

function setup(world: World = {}) {
  const user = world.user === undefined ? { id: "staff-1" } : world.user;
  const role = world.role === undefined ? "admin" : world.role;
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: { portal_role: role } } : { data: null }));
  adminRef.current = makeClient(user, (table: string, op: Op): QueryResult => {
    const error = world.errors?.[`${table}:${op}`];
    if (error) return { data: null, error };
    if (table === "certifications" && op === "select") return { data: world.cert === undefined ? CERT : world.cert };
    if (table === "certifications" && op === "update") return { data: world.changed ?? [{ id: CERT_ID }] };
    if (table === "cert_schedules") return { data: world.schedules ?? SCHEDULES };
    if (table === "payments") return { data: world.payments ?? [PAYMENT] };
    if (table === "invoices") return { data: world.invoices ?? [] };
    if (table === "applications") return { data: world.applications ?? [] };
    if (table === "admin_audit_log" && op === "select") return { data: world.audit ?? [] };
    if (table === "profiles") return { data: { first_name: "Jane", email: "jane@example.org" } };
    return { data: null };
  });
}

const admin = () => adminRef.current!;
const updates = () => admin().callsFor("certifications", "update");
const audits = () => admin().callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);
const input = (over: Record<string, unknown> = {}) => ({ certificationId: CERT_ID, memberId: MEMBER_ID, ...over });

beforeEach(() => {
  vi.useFakeTimers();
  // Noon in Arizona on 2026-06-11.
  vi.setSystemTime(new Date("2026-06-11T19:00:00Z"));
  revalidatePath.mockClear();
  sendEmail.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("approveRenewal — who may", () => {
  it("is staff-only and touches nothing otherwise", async () => {
    setup({ user: null });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "unauthorized" });
    expect(admin().calls).toHaveLength(0);
    setup({ role: "member" });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "forbidden" });
    expect(admin().calls).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("rejects ids that are not ids before reading anything", async () => {
    setup();
    for (const bad of [input({ certificationId: "c1" }), input({ memberId: "" }), input({ overrideReason: 7 }), null]) {
      // @ts-expect-error deliberately invalid input
      expect(await approveRenewal(bad)).toMatchObject({ ok: false, error: "bad_request" });
    }
    expect(admin().calls).toHaveLength(0);
  });
});

describe("approveRenewal — a paid renewal", () => {
  it("extends the expiration by the schedule's cycle, audits it, emails the member", async () => {
    setup();
    expect(await approveRenewal(input())).toEqual({ ok: true, previousExpiration: "2026-07-31", newExpiration: "2028-07-31" });

    // Guarded write: this credential, this member, and only if the date is still the one that was read.
    expect(updates()).toHaveLength(1);
    expect(updates()[0].payload).toEqual({ expiration_date: "2028-07-31" });
    expect(updates()[0].filters).toEqual([
      { col: "id", val: CERT_ID },
      { col: "member_id", val: MEMBER_ID },
      { col: "expiration_date", val: "2026-07-31" },
    ]);

    expect(audits()).toEqual([
      {
        admin_id: "staff-1",
        action: "renewal_approved",
        target_table: "certifications",
        target_id: CERT_ID,
        details: {
          member_id: MEMBER_ID,
          cert_type: "CAC",
          cert_number: "1042",
          previous_expiration: "2026-07-31",
          new_expiration: "2028-07-31",
          cycle_months: 24,
          previous_status: "active",
          late: false,
          fee_ref: "payment:p1",
          fee_amount_cents: 15000,
          fee_paid_on: "2026-06-01",
          renewal_application_id: null,
          closed_application_id: null,
          closed_application_previous_status: null,
          open_renewal_applications_left: [],
          previous_source_application_id: null,
          override_unpaid: false,
          override_reason: null,
        },
      },
    ]);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const email = sendEmail.mock.calls[0][0];
    expect(email.to).toBe("jane@example.org");
    expect(email.subject).toContain("CAC");
    expect(email.html).toContain("Jul 31, 2028");
    // Shared template (renewalApprovedEmail): text alternative and an absolute link to the certificates page.
    const text = (email as unknown as { text: string }).text;
    expect(text).toContain("New expiration date: Jul 31, 2028");
    expect(email.html).toMatch(/href="https?:\/\/[^"]+\/account\/certifications"/);
    // The in-app notice comes from the database trigger (migration 048), not a second insert here.
    expect(admin().callsFor("notifications")).toHaveLength(0);

    for (const path of ["/admin/renewals", `/admin/members/${MEMBER_ID}`, "/account/certifications"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("uses the cycle of that credential's schedule, not a fixed two years", async () => {
    setup({ schedules: [{ ...SCHEDULES[0], renewal_cycle_months: 12 }] });
    expect(await approveRenewal(input())).toMatchObject({ ok: true, newExpiration: "2027-07-31" });
  });

  it("reactivates an expired credential and renews it from today", async () => {
    setup({ cert: { ...CERT, status: "expired", expiration_date: "2026-03-01" } });
    expect(await approveRenewal(input())).toMatchObject({ ok: true, newExpiration: "2028-06-11" });
    expect(updates()[0].payload).toEqual({ expiration_date: "2028-06-11", status: "active" });
    expect(audits()[0].details).toMatchObject({ late: true, previous_status: "expired" });
  });

  it("a fee paid on a renewal application ties the credential to that application", async () => {
    setup({
      cert: { ...CERT, source_application_id: "old-app" },
      applications: [{ id: APP_ID, member_id: MEMBER_ID, app_type: "renewal", cert_type: "CAC", status: "approved" }],
      payments: [{ ...PAYMENT, slug: "offline-application-fee", application_id: APP_ID, stripe_event_id: `offline:application:${APP_ID}` }],
    });
    expect(await approveRenewal(input())).toMatchObject({ ok: true });
    expect(updates()[0].payload).toEqual({ expiration_date: "2028-07-31", source_application_id: APP_ID });
    expect(audits()[0].details).toMatchObject({ renewal_application_id: APP_ID, previous_source_application_id: "old-app" });
  });
});

describe("approveRenewal — refusals change nothing", () => {
  const untouched = () => {
    expect(updates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  };

  it("a credential that does not belong to the member", async () => {
    setup({ cert: null });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "not_found" });
    untouched();
  });

  it("an unpaid renewal fee", async () => {
    setup({ payments: [] });
    const res = await approveRenewal(input());
    expect(res).toMatchObject({ ok: false, error: "fee_unpaid" });
    untouched();
  });

  it("an override without a reason", async () => {
    setup({ payments: [] });
    expect(await approveRenewal(input({ overrideUnpaid: true, overrideReason: " " }))).toMatchObject({ ok: false, error: "reason_required" });
    untouched();
  });

  it("no schedule for the credential type", async () => {
    setup({ schedules: [] });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "no_schedule" });
    untouched();
  });

  it("a revoked credential", async () => {
    setup({ cert: { ...CERT, status: "revoked" } });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "not_renewable" });
    untouched();
  });

  it("a second approval of the same cycle (the audit entry is on file)", async () => {
    setup({
      cert: { ...CERT, expiration_date: "2028-07-31" },
      audit: [{ target_id: CERT_ID, created_at: "2026-06-11T18:00:00Z", details: { member_id: MEMBER_ID, new_expiration: "2028-07-31", fee_ref: "payment:p1" } }],
    });
    expect(await approveRenewal(input({ overrideUnpaid: true, overrideReason: "approve it a second time" }))).toMatchObject({ ok: false, error: "already_renewed" });
    untouched();
  });

  it("a record that could not be read — never guesses", async () => {
    setup({ errors: { "admin_audit_log:select": { message: "timeout" } } });
    const res = await approveRenewal(input());
    expect(res).toMatchObject({ ok: false, error: "load_failed" });
    expect((res as { message: string }).message).toContain("Nothing was changed");
    untouched();
    setup({ errors: { "payments:select": { message: "timeout" } } });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "load_failed" });
    untouched();
  });
});

describe("approveRenewal — override, races, audit failure", () => {
  it("approves an unpaid renewal only with the override and records the reason", async () => {
    setup({ payments: [] });
    expect(await approveRenewal(input({ overrideUnpaid: true, overrideReason: "Board waived the fee for hardship" }))).toMatchObject({ ok: true, newExpiration: "2028-07-31" });
    expect(audits()[0].details).toMatchObject({ override_unpaid: true, override_reason: "Board waived the fee for hardship", fee_ref: null });
  });

  it("loses a double click: when the date already moved nothing is audited or emailed", async () => {
    setup({ changed: [] });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "changed" });
    expect(audits()).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("reports a failed write", async () => {
    setup({ errors: { "certifications:update": { message: "denied" } } });
    expect(await approveRenewal(input())).toMatchObject({ ok: false, error: "write_failed" });
    expect(audits()).toHaveLength(0);
  });

  it("says so when the renewal saved but the audit entry did not", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ errors: { "admin_audit_log:insert": { message: "denied" } } });
    const res = await approveRenewal(input());
    expect(res).toMatchObject({ ok: true, newExpiration: "2028-07-31" });
    expect((res as { warning?: string }).warning).toMatch(/audit entry could not be written/);
    spy.mockRestore();
  });
});
