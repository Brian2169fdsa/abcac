import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

// Approving a renewal whose fee came from a separately created invoice must
// also close the member's open renewal application for that credential —
// otherwise the member keeps seeing "Submitted / Fee: Not recorded / pay by
// check" for a credential that has already been renewed.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => true) }));

import { approveRenewal } from "@/app/(admin)/admin/renewals/actions";
import { renewalApplicationToClose, isOpenApplicationStatus } from "@/app/(admin)/admin/renewals/renewal-approval";
import { feeStatusFor, isRenewalFulfilled, showsPaymentPrompt } from "@/app/(portal)/account/applications/fee-status";

const CERT_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const APP_ID = "33333333-3333-4333-8333-333333333333";
const APP_2 = "44444444-4444-4444-8444-444444444444";

const CERT = { id: CERT_ID, member_id: MEMBER_ID, cert_type: "CAC", cert_number: "1042", status: "active", expiration_date: "2026-07-31", source_application_id: "initial-app" };
const SCHEDULES = [{ credential_type: "CAC", renewal_cycle_months: 24, ceu_total_required: 40, ceu_ethics_required: 3, ceu_cultural_required: 3, grace_period_days: 0 }];
const INVOICE = { id: "inv1", member_id: MEMBER_ID, invoice_number: "INV-0007", description: "CAC renewal fee", amount_cents: 15000, status: "paid", paid_at: "2026-06-02T18:00:00Z", created_at: "2026-06-01T18:00:00Z" };
const app = (over: Record<string, unknown> = {}) => ({ id: APP_ID, member_id: MEMBER_ID, app_type: "renewal", cert_type: "CAC", status: "submitted", ...over });

interface World {
  applications?: unknown[];
  payments?: unknown[];
  invoices?: unknown[];
  /** Rows the guarded application UPDATE reports as changed. */
  closed?: unknown[];
  errors?: Partial<Record<string, unknown>>;
}

function setup(world: World = {}) {
  const user = { id: "staff-1" };
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: { portal_role: "admin" } } : { data: null }));
  adminRef.current = makeClient(user, (table: string, op: Op): QueryResult => {
    const error = world.errors?.[`${table}:${op}`];
    if (error) return { data: null, error };
    if (table === "certifications" && op === "select") return { data: CERT };
    if (table === "certifications" && op === "update") return { data: [{ id: CERT_ID }] };
    if (table === "cert_schedules") return { data: SCHEDULES };
    if (table === "payments") return { data: world.payments ?? [] };
    if (table === "invoices") return { data: world.invoices ?? [INVOICE] };
    if (table === "applications" && op === "select") return { data: world.applications ?? [app()] };
    if (table === "applications" && op === "update") return { data: world.closed ?? [{ id: APP_ID }] };
    if (table === "admin_audit_log" && op === "select") return { data: [] };
    if (table === "profiles") return { data: { first_name: "Jane", email: "jane@example.org" } };
    return { data: null };
  });
}

const admin = () => adminRef.current!;
const appUpdates = () => admin().callsFor("applications", "update");
const certUpdates = () => admin().callsFor("certifications", "update");
const audits = () => admin().callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);
const input = { certificationId: CERT_ID, memberId: MEMBER_ID };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-11T19:00:00Z"));
  revalidatePath.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("approveRenewal — fee paid by a separate invoice", () => {
  it("closes the one open renewal application for the credential and links the credential to it", async () => {
    setup();
    expect(await approveRenewal(input)).toEqual({ ok: true, previousExpiration: "2026-07-31", newExpiration: "2028-07-31" });

    expect(certUpdates()[0].payload).toEqual({ expiration_date: "2028-07-31", source_application_id: APP_ID });

    // Guarded: this application, this member, a renewal, and still in the status that was read.
    expect(appUpdates()).toHaveLength(1);
    expect(appUpdates()[0].payload).toEqual({ status: "approved", reviewed_at: "2026-06-11T19:00:00.000Z" });
    expect(appUpdates()[0].filters).toEqual([
      { col: "id", val: APP_ID },
      { col: "member_id", val: MEMBER_ID },
      { col: "app_type", val: "renewal" },
      { col: "status", val: "submitted" },
    ]);

    const [renewal, application] = audits();
    expect(renewal.action).toBe("renewal_approved");
    expect(renewal.details).toMatchObject({
      fee_ref: "invoice:inv1",
      renewal_application_id: APP_ID,
      previous_source_application_id: "initial-app",
      closed_application_id: APP_ID,
      closed_application_previous_status: "submitted",
      open_renewal_applications_left: [],
    });
    expect(application).toEqual({
      admin_id: "staff-1",
      action: "application_status",
      target_table: "applications",
      target_id: APP_ID,
      details: { member_id: MEMBER_ID, app_type: "renewal", previous_status: "submitted", status: "approved", via: "renewal_approved", certification_id: CERT_ID },
    });
    for (const path of ["/account/applications", "/admin/applications", `/admin/applications/${APP_ID}`]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("closes an application that is under review, and one with no status yet", async () => {
    setup({ applications: [app({ status: "under_review" })] });
    expect(await approveRenewal(input)).toMatchObject({ ok: true });
    expect(appUpdates()[0].filters).toContainEqual({ col: "status", val: "under_review" });

    setup({ applications: [app({ status: null })] });
    expect(await approveRenewal(input)).toMatchObject({ ok: true });
    expect(appUpdates()[0].filters).toContainEqual({ col: "status", val: null });
  });

  it("several open renewal applications for the credential: none is closed, staff are warned", async () => {
    setup({ applications: [app(), app({ id: APP_2, status: "under_review" })] });
    const res = await approveRenewal(input);
    expect(res).toMatchObject({ ok: true, newExpiration: "2028-07-31" });
    expect((res as { warning?: string }).warning).toMatch(/2 open renewal applications for CAC, so none was closed automatically/);
    expect(appUpdates()).toHaveLength(0);
    // The credential is not tied to either of them.
    expect(certUpdates()[0].payload).toEqual({ expiration_date: "2028-07-31" });
    expect(audits()).toHaveLength(1);
    expect(audits()[0].details).toMatchObject({ renewal_application_id: null, closed_application_id: null, open_renewal_applications_left: [APP_ID, APP_2] });
  });

  it("leaves drafts, decided applications, other credentials and other app types alone", async () => {
    setup({
      applications: [
        app({ id: "a-draft", status: "draft" }),
        app({ id: "a-approved", status: "approved" }),
        app({ id: "a-rejected", status: "rejected" }),
        app({ id: "a-other-cert", cert_type: "CCS" }),
        app({ id: "a-untyped", cert_type: null }),
      ],
    });
    const res = await approveRenewal(input);
    expect(res).toEqual({ ok: true, previousExpiration: "2026-07-31", newExpiration: "2028-07-31" });
    expect(appUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(1);
  });

  it("a refused renewal closes nothing", async () => {
    setup({ invoices: [] });
    expect(await approveRenewal(input)).toMatchObject({ ok: false, error: "fee_unpaid" });
    expect(appUpdates()).toHaveLength(0);
    expect(certUpdates()).toHaveLength(0);
  });

  it("the application changed under us: the renewal stands, staff are told, nothing is recorded as closed", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ closed: [] });
    let res = await approveRenewal(input);
    expect(res).toMatchObject({ ok: true });
    expect((res as { warning?: string }).warning).toMatch(/renewal application could not be marked approved/);
    expect(audits()).toHaveLength(1);
    expect(audits()[0].details).toMatchObject({ closed_application_id: null, closed_application_previous_status: null });

    setup({ errors: { "applications:update": { message: "denied" } } });
    res = await approveRenewal(input);
    expect(res).toMatchObject({ ok: true });
    expect((res as { warning?: string }).warning).toMatch(/could not be marked approved/);
    spy.mockRestore();
  });
});

describe("approveRenewal — fee paid on the renewal application", () => {
  const PAYMENT = { id: "p1", member_id: MEMBER_ID, slug: "offline-application-fee", product_name: "Renewal", amount_cents: 15000, status: "paid", created_at: "2026-06-01T18:00:00Z", application_id: APP_ID, stripe_event_id: `offline:application:${APP_ID}` };

  it("closes that application when it is still open, and reports another open one", async () => {
    setup({ invoices: [], payments: [PAYMENT], applications: [app({ status: "under_review" }), app({ id: APP_2 })] });
    const res = await approveRenewal(input);
    expect(res).toMatchObject({ ok: true });
    expect((res as { warning?: string }).warning).toMatch(/another open renewal application for CAC/);
    expect(appUpdates()).toHaveLength(1);
    expect(appUpdates()[0].filters[0]).toEqual({ col: "id", val: APP_ID });
    expect(certUpdates()[0].payload).toMatchObject({ source_application_id: APP_ID });
  });

  it("does not touch it when staff already approved it", async () => {
    setup({ invoices: [], payments: [PAYMENT], applications: [app({ status: "approved" })] });
    expect(await approveRenewal(input)).toEqual({ ok: true, previousExpiration: "2026-07-31", newExpiration: "2028-07-31" });
    expect(appUpdates()).toHaveLength(0);
    expect(certUpdates()[0].payload).toMatchObject({ source_application_id: APP_ID });
  });
});

describe("renewalApplicationToClose (pure)", () => {
  const cert = CERT;
  it("matches the credential case-insensitively and ignores other members", () => {
    expect(renewalApplicationToClose({ cert, applications: [app({ cert_type: " cac " }), app({ id: "x", member_id: "someone-else" })] }).close?.id).toBe(APP_ID);
  });
  it("the counselor recertification packet (CAC/CADAC/AADC) is the application of a CAC, CADAC or AADC renewal", () => {
    const packet = app({ cert_type: "CAC/CADAC/AADC" });
    for (const cert_type of ["CAC", "CADAC", "AADC"]) {
      expect(renewalApplicationToClose({ cert: { ...cert, cert_type }, applications: [packet] })).toEqual({ close: packet, leftOpen: [] });
    }
    expect(renewalApplicationToClose({ cert: { ...cert, cert_type: "CCS" }, applications: [packet] }).close).toBeNull();
  });
  it("open means submitted, under review, or no status", () => {
    expect([null, undefined, "submitted", "under_review"].every(isOpenApplicationStatus)).toBe(true);
    expect(["draft", "approved", "rejected", "pending_payment"].some(isOpenApplicationStatus)).toBe(false);
  });
});

describe("member Application Status — fee line", () => {
  const renewal = { id: APP_ID, app_type: "renewal", status: "approved" };
  const none = new Set<string>();
  const fulfilled = new Set([APP_ID]);

  it("an approved renewal whose credential was renewed is not 'Not recorded'", () => {
    expect(feeStatusFor({ application: renewal, paid: false, fulfilledApplicationIds: fulfilled })).toEqual({ kind: "settled", label: "Settled — credential renewed" });
    expect(isRenewalFulfilled(renewal, fulfilled)).toBe(true);
  });
  it("a linked payment still reads Paid", () => {
    expect(feeStatusFor({ application: renewal, paid: true, fulfilledApplicationIds: fulfilled }).label).toBe("Paid");
  });
  it("everything else without a payment stays 'Not recorded'", () => {
    expect(feeStatusFor({ application: renewal, paid: false, fulfilledApplicationIds: none }).label).toBe("Not recorded");
    expect(feeStatusFor({ application: { ...renewal, status: "submitted" }, paid: false, fulfilledApplicationIds: fulfilled }).label).toBe("Not recorded");
    expect(feeStatusFor({ application: { ...renewal, app_type: "initial" }, paid: false, fulfilledApplicationIds: fulfilled }).label).toBe("Not recorded");
  });
  it("the pay notice is only for a submitted, unpaid application", () => {
    expect(showsPaymentPrompt({ ...renewal, status: "submitted" }, false)).toBe(true);
    expect(showsPaymentPrompt({ ...renewal, status: null }, false)).toBe(true);
    expect(showsPaymentPrompt({ ...renewal, status: "submitted" }, true)).toBe(false);
    for (const status of ["approved", "under_review", "rejected", "draft"]) expect(showsPaymentPrompt({ ...renewal, status }, false)).toBe(false);
  });
});
