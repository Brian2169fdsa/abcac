import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// Server actions behind the staff forms that used to write from the browser:
// create-invoice-form, issue-cert-form (+ member lookup), app-status-control,
// send-message-form, request-document and member-manage (account status / role).

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();
const updateUserById = vi.fn();
const sendApprovalCredentialsEmail = vi.fn();
const sendEmail = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/app/(admin)/admin/approvals/approve-account", () => ({
  sendApprovalCredentialsEmail: (id: string) => sendApprovalCredentialsEmail(id),
}));
vi.mock("@/lib/email", () => ({
  sendEmail: (m: unknown) => sendEmail(m),
  deliverEmail: async (m: unknown) => ((await sendEmail(m)) ? { ok: true, id: null } : { ok: false, skipped: true, reason: "not_configured" }),
}));
vi.mock("@/lib/automation/workflows/cert-sync-apply", () => ({ applyCertSyncPlan: vi.fn() }));

import { createMemberInvoice } from "@/app/(admin)/admin/members/[id]/billing-actions";
import { issueCertification } from "@/app/(admin)/admin/members/[id]/cert-actions";
import { setApplicationStatus } from "@/app/(admin)/admin/applications/actions";
import { searchMembers } from "@/app/(admin)/admin/members/member-search-actions";
import {
  sendMemberMessage,
  requestMemberDocument,
  changeMemberRole,
} from "@/app/(admin)/admin/members/[id]/cockpit-actions";
import {
  approveMemberAccount,
  rejectMemberAccount,
  deactivateMemberAccount,
} from "@/app/(admin)/admin/members/actions";

function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  adminResult?: ResultFor;
  serverResult?: ResultFor;
}) {
  serverRef.current = makeClient(
    opts.user,
    opts.serverResult ??
      ((table) => (table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null })),
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
  (adminRef.current.client.auth as unknown as Record<string, unknown>).admin = { updateUserById };
}

const admin = () => adminRef.current!;
const audits = () => admin().callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);

beforeEach(() => {
  revalidatePath.mockClear();
  updateUserById.mockReset().mockResolvedValue({ data: {}, error: null });
  sendApprovalCredentialsEmail.mockReset().mockResolvedValue({ ok: true });
  sendEmail.mockReset().mockResolvedValue(true);
});

// ── Access control, shared ───────────────────────────────────────────────────
describe.each([
  ["createMemberInvoice", () => createMemberInvoice("m1", { description: "Renewal Fee", amount: 150 })],
  ["issueCertification", () => issueCertification("m1", { credential: "CADAC", expirationDate: "2028-03-01" })],
  ["setApplicationStatus", () => setApplicationStatus("app1", "approved")],
  ["searchMembers", () => searchMembers("jane")],
  ["sendMemberMessage", () => sendMemberMessage("m1", "Hello", "Body")],
  ["requestMemberDocument", () => requestMemberDocument("m1", "Transcript", "")],
  ["rejectMemberAccount", () => rejectMemberAccount("m1", "fix it")],
])("%s — access control", (_name, call) => {
  it("returns unauthorized with no session and touches nothing", async () => {
    setup({ user: null, callerRole: null });
    expect(await call()).toEqual({ ok: false, error: "unauthorized" });
    expect(admin().calls).toHaveLength(0);
  });

  it.each(["member", null, "owner"])("refuses a caller whose role is %s — nothing read or written", async (role) => {
    setup({ user: { id: "u1" }, callerRole: role });
    expect(await call()).toEqual({ ok: false, error: "forbidden" });
    expect(admin().calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// ── createMemberInvoice ──────────────────────────────────────────────────────
describe("createMemberInvoice", () => {
  const ok: ResultFor = (table, op) =>
    table === "profiles"
      ? { data: { id: "m1" } }
      : table === "invoices" && op === "insert"
        ? { data: { id: "inv1", invoice_number: "INV-001000" } }
        : { data: null };

  it.each([
    ["no member", "", { description: "Fee", amount: 10 }, "bad_request"],
    ["blank description", "m1", { description: "   ", amount: 10 }, "description_required"],
    ["description too long", "m1", { description: "x".repeat(201), amount: 10 }, "description_too_long"],
    ["zero amount", "m1", { description: "Fee", amount: 0 }, "invalid_amount"],
    ["negative amount", "m1", { description: "Fee", amount: -5 }, "invalid_amount"],
    ["NaN amount", "m1", { description: "Fee", amount: Number.NaN }, "invalid_amount"],
    ["string amount", "m1", { description: "Fee", amount: "150" as unknown as number }, "invalid_amount"],
    ["amount over the cap", "m1", { description: "Fee", amount: 100000.01 }, "invalid_amount"],
  ])("refuses %s before touching the database", async (_n, memberId, input, error) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: ok });
    expect(await createMemberInvoice(memberId, input)).toMatchObject({ ok: false, error });
    expect(admin().calls).toHaveLength(0);
  });

  it("returns not_found for an unknown member and inserts nothing", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await createMemberInvoice("m1", { description: "Fee", amount: 10 })).toMatchObject({ ok: false, error: "not_found" });
    expect(admin().callsFor("invoices")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("admin: inserts an unpaid invoice in cents (no invoice_number), audits the real row, revalidates", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: ok });
    expect(await createMemberInvoice("m1", { description: "  Renewal Fee ", amount: 150.5 })).toEqual({
      ok: true,
      invoiceId: "inv1",
      invoiceNumber: "INV-001000",
    });
    expect(admin().callsFor("invoices", "insert")[0].payload).toEqual({
      member_id: "m1",
      description: "Renewal Fee",
      amount_cents: 15050,
      status: "unpaid",
    });
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "invoice_created",
        target_table: "invoices",
        target_id: "inv1",
        details: { member_id: "m1", amount_cents: 15050, description: "Renewal Fee", invoice_number: "INV-001000" },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/invoices");
  });

  it("surfaces an insert error and writes no audit row", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "superadmin",
      adminResult: (table, op) =>
        table === "profiles" ? { data: { id: "m1" } } : table === "invoices" && op === "insert" ? { error: { message: "db down" } } : { data: null },
    });
    expect(await createMemberInvoice("m1", { description: "Fee", amount: 10 })).toEqual({ ok: false, error: "db down" });
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// ── issueCertification ───────────────────────────────────────────────────────
describe("issueCertification", () => {
  const EXP = "2028-03-01";
  const world = (over: { app?: unknown; issued?: unknown[]; insertError?: unknown; accountStatus?: string | null } = {}): ResultFor => (table, op) => {
    if (table === "profiles") return { data: { id: "m1", account_status: over.accountStatus === undefined ? "approved" : over.accountStatus } };
    if (table === "applications") return { data: over.app ?? null };
    if (table === "certifications" && op === "select") return { data: over.issued ?? [] };
    if (table === "certifications" && op === "insert") {
      return over.insertError ? { error: over.insertError } : { data: { id: "c1" } };
    }
    return { data: null };
  };

  it.each([
    ["no member", "", { credential: "CADAC", expirationDate: EXP }],
    ["no credential", "m1", { credential: "", expirationDate: EXP }],
    ["unknown credential", "m1", { credential: "WIZARD", expirationDate: EXP }],
    ["non-string field", "m1", { credential: "CADAC", expirationDate: EXP, certNumber: 42 as unknown as string }],
    ["malformed issued date", "m1", { credential: "CADAC", expirationDate: EXP, issuedDate: "03/01/2026" }],
    ["impossible expiration date", "m1", { credential: "CADAC", expirationDate: "2026-02-31" }],
    ["no expiration date (nothing is defaulted)", "m1", { credential: "CADAC", issuedDate: "2026-03-01" }],
    ["a blank expiration date", "m1", { credential: "CADAC", expirationDate: "  " }],
    ["expiration before issue", "m1", { credential: "CADAC", issuedDate: "2026-03-01", expirationDate: "2026-02-01" }],
    ["over-long certificate number", "m1", { credential: "CADAC", expirationDate: EXP, certNumber: "9".repeat(65) }],
    ["certificate file in ANOTHER member's folder", "m1", { credential: "CADAC", expirationDate: EXP, certificatePath: "m2/certs/1_cert.pdf" }],
    ["certificate file outside certs/", "m1", { credential: "CADAC", expirationDate: EXP, certificatePath: "m1/1_cert.pdf" }],
    ["certificate path traversal", "m1", { credential: "CADAC", expirationDate: EXP, certificatePath: "m1/certs/../../m2/x.pdf" }],
    ["certificate file with a bad extension", "m1", { credential: "CADAC", expirationDate: EXP, certificatePath: "m1/certs/1_cert.exe" }],
  ])("refuses %s before touching the database", async (_n, memberId, input) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world() });
    expect(await issueCertification(memberId, input)).toMatchObject({ ok: false, error: "bad_request" });
    expect(admin().calls).toHaveLength(0);
  });

  it("returns not_found for an unknown member", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await issueCertification("m1", { credential: "CADAC", expirationDate: EXP })).toMatchObject({ ok: false, error: "not_found" });
    expect(admin().callsFor("certifications", "insert")).toHaveLength(0);
  });

  it.each([
    ["pending", "pending review"],
    ["rejected", "rejected"],
    ["deactivated", "deactivated"],
    [null, "not approved"],
    ["something_else", "not approved"],
  ])("refuses a member whose account is %s — no certification, no audit", async (accountStatus, words) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ accountStatus }) });
    const res = await issueCertification("m1", { credential: "CADAC", certNumber: "1", issuedDate: "2026-03-01", expirationDate: EXP });
    expect(res).toMatchObject({ ok: false, error: "account_not_approved" });
    expect((res as { message?: string }).message).toContain(words);
    expect(admin().callsFor("applications")).toHaveLength(0);
    expect(admin().callsFor("certifications")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("admin: inserts an active certification, audits with the new id, revalidates", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world() });
    const res = await issueCertification("m1", {
      credential: "CADAC",
      certNumber: " 12345 ",
      icRcLevel: "",
      issuedDate: "2026-03-01",
      expirationDate: "2028-03-01",
      certificatePath: "m1/certs/1700000000000_cert.pdf",
    });
    expect(res).toEqual({ ok: true, certificationId: "c1" });
    expect(admin().callsFor("certifications", "insert")[0].payload).toEqual({
      member_id: "m1",
      cert_type: "CADAC",
      cert_number: "12345",
      ic_rc_level: null,
      issued_date: "2026-03-01",
      expiration_date: "2028-03-01",
      certificate_url: "m1/certs/1700000000000_cert.pdf",
      status: "active",
      source_application_id: null,
    });
    expect(admin().callsFor("applications")).toHaveLength(0);
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "certification_issued",
        target_table: "certifications",
        target_id: "c1",
        details: expect.objectContaining({ member_id: "m1", cert_type: "CADAC", cert_number: "12345", certificate_file: true }),
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/applications");
  });

  it.each(["initial", "initial_certification"])("links an approved %s application of the same member and credential", async (appType) => {
    setup({
      user: { id: "a1" },
      callerRole: "superadmin",
      adminResult: world({ app: { id: "app1", member_id: "m1", app_type: appType, cert_type: "CCS", status: "approved" } }),
    });
    expect(await issueCertification("m1", { credential: "CCS", expirationDate: EXP, sourceApplicationId: "app1" })).toEqual({ ok: true, certificationId: "c1" });
    const lookup = admin().callsFor("applications", "select")[0];
    expect(lookup.filters).toEqual([{ col: "id", val: "app1" }, { col: "member_id", val: "m1" }]);
    expect(admin().callsFor("certifications", "insert")[0].payload).toMatchObject({ source_application_id: "app1", cert_type: "CCS" });
    expect(audits()[0].details).toMatchObject({ source_application_id: "app1" });
  });

  it.each([
    ["an application that is not this member's", null, "application_not_found"],
    ["an application that is not approved", { app_type: "initial", cert_type: "CCS", status: "under_review" }, "application_not_approved"],
    ["an approved RENEWAL application (renewals extend the credential)", { app_type: "renewal", cert_type: "CCS", status: "approved" }, "renewal_application"],
    ["a renewal application that is not approved either", { app_type: "renewal", cert_type: "CCS", status: "under_review" }, "renewal_application"],
    ["a non-issuance application type", { app_type: "name_change", cert_type: "CCS", status: "approved" }, "application_not_approved"],
    ["an application for another credential", { app_type: "initial", cert_type: "CADAC", status: "approved" }, "credential_mismatch"],
  ])("refuses %s — no certification, no audit", async (_n, app, error) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ app }) });
    expect(await issueCertification("m1", { credential: "CCS", expirationDate: EXP, sourceApplicationId: "app1" })).toMatchObject({ ok: false, error });
    expect(admin().callsFor("certifications", "insert")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("a renewal application is refused with a message pointing to the Renewals page", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: world({ app: { app_type: "renewal", cert_type: "CCS", status: "approved" } }),
    });
    const res = await issueCertification("m1", { credential: "CCS", expirationDate: EXP, sourceApplicationId: "app1" });
    expect((res as { message?: string }).message).toContain("Renewals page");
  });

  it("refuses a second certificate for the same application", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: world({ app: { app_type: "initial", cert_type: "CCS", status: "approved" }, issued: [{ id: "c0" }] }),
    });
    expect(await issueCertification("m1", { credential: "CCS", expirationDate: EXP, sourceApplicationId: "app1" })).toMatchObject({ ok: false, error: "already_issued" });
    expect(admin().callsFor("certifications", "insert")).toHaveLength(0);
  });

  it("explains a duplicate (credential, number) and does not audit", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ insertError: { code: "23505", message: "duplicate key" } }) });
    expect(await issueCertification("m1", { credential: "CADAC", certNumber: "52", expirationDate: EXP })).toMatchObject({ ok: false, error: "duplicate_cert_number" });
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// ── setApplicationStatus ─────────────────────────────────────────────────────
describe("setApplicationStatus", () => {
  const world = (current: unknown, changed: unknown[] = [{ id: "app1" }]): ResultFor => (table, op) =>
    table === "applications" && op === "select"
      ? { data: current }
      : table === "applications" && op === "update"
        ? { data: changed }
        : { data: null };

  it.each([
    ["", "approved"],
    ["app1", "draft"],
    ["app1", "paid"],
    ["app1", ""],
    ["app1", 7 as unknown as string],
  ])("refuses invalid input (%s, %s)", async (id, status) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ status: "submitted", member_id: "m1" }) });
    expect(await setApplicationStatus(id, status)).toMatchObject({ ok: false, error: "bad_request" });
    expect(admin().calls).toHaveLength(0);
  });

  it("returns not_found for an unknown application", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world(null) });
    expect(await setApplicationStatus("app1", "approved")).toMatchObject({ ok: false, error: "not_found" });
    expect(admin().callsFor("applications", "update")).toHaveLength(0);
  });

  it("refuses to decide a draft the member has not submitted", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ status: "draft", member_id: "m1" }) });
    expect(await setApplicationStatus("app1", "approved")).toMatchObject({ ok: false, error: "not_submitted" });
    expect(admin().callsFor("applications", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("is a no-op when the status is unchanged (no write, no audit)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ status: "approved", member_id: "m1" }) });
    expect(await setApplicationStatus("app1", "approved")).toEqual({ ok: true });
    expect(admin().callsFor("applications", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("admin: compare-and-set update, audit with old → new, revalidates all three pages", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ status: "under_review", member_id: "m1", app_type: "renewal" }) });
    expect(await setApplicationStatus("app1", "approved")).toEqual({ ok: true });
    const upd = admin().callsFor("applications", "update")[0];
    expect(upd.payload).toEqual({ status: "approved", reviewed_at: expect.any(String) });
    expect(upd.filters).toEqual([{ col: "id", val: "app1" }, { col: "status", val: "under_review" }]);
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "application_status",
        target_table: "applications",
        target_id: "app1",
        details: { member_id: "m1", app_type: "renewal", previous_status: "under_review", status: "approved" },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/applications");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/applications/app1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("reports a concurrent change instead of auditing a write that did not happen", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: world({ status: "submitted", member_id: "m1" }, []) });
    // A rejection carries the note the member reads (see action-application-decision.test.ts).
    expect(await setApplicationStatus("app1", "rejected", "Supervised hours are missing.")).toMatchObject({ ok: false, error: "application_changed" });
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// ── searchMembers ────────────────────────────────────────────────────────────
describe("searchMembers", () => {
  it.each(["", " ", "a", "%", "(),"])("refuses a query with fewer than 2 usable characters (%j)", async (q) => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await searchMembers(q)).toMatchObject({ ok: false, error: "query_too_short" });
    expect(admin().calls).toHaveLength(0);
  });

  it("refuses a non-string query", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await searchMembers(null as unknown as string)).toEqual({ ok: false, error: "bad_request" });
  });

  it("admin: one sanitized filter per word, labelled results", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table) =>
        table === "profiles"
          ? { data: [{ id: "m1", first_name: "Jane", last_name: "Doe", email: "jane@example.com" }, { id: "m2", first_name: null, last_name: null, email: "x@example.com" }] }
          : { data: null },
    });
    const res = await searchMembers("  jane  do%e,(x) ");
    expect(res).toEqual({
      ok: true,
      members: [
        { id: "m1", label: "Jane Doe (jane@example.com)" },
        { id: "m2", label: "(x@example.com)" },
      ],
    });
    const call = admin().callsFor("profiles", "select")[0];
    expect(call.filters.map((f) => f.val)).toEqual([
      "first_name.ilike.%jane%,last_name.ilike.%jane%,email.ilike.%jane%",
      "first_name.ilike.%doex%,last_name.ilike.%doex%,email.ilike.%doex%",
    ]);
  });
});

// ── sendMemberMessage / requestMemberDocument (form-facing additions) ────────
describe("sendMemberMessage / requestMemberDocument — limits and revalidation", () => {
  it("refuses an over-long subject or body before any write", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await sendMemberMessage("m1", "s".repeat(201), "b")).toEqual({ ok: false, error: "too_long" });
    expect(await sendMemberMessage("m1", "s", "b".repeat(10001))).toEqual({ ok: false, error: "too_long" });
    expect(await sendMemberMessage("m1", 5 as unknown as string, "b")).toEqual({ ok: false, error: "bad_request" });
    expect(admin().calls).toHaveLength(0);
  });

  it("message: writes the row + audit and revalidates the messaging page too", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await sendMemberMessage("m1", "Hello", "Body")).toEqual({ ok: true });
    expect(admin().callsFor("messages", "insert")[0].payload).toEqual({
      member_id: "m1",
      from_name: "ABCAC Admin",
      subject: "Hello",
      body: "Body",
      is_read: false,
    });
    expect(audits()[0]).toMatchObject({ admin_id: "a1", action: "message_sent", details: { member_id: "m1", subject: "Hello" } });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/messaging");
  });

  it("refuses an over-long document type or note before any write", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await requestMemberDocument("m1", "t".repeat(201), "")).toEqual({ ok: false, error: "too_long" });
    expect(await requestMemberDocument("m1", "t", "n".repeat(2001))).toEqual({ ok: false, error: "too_long" });
    expect(admin().calls).toHaveLength(0);
  });

  it("document request: writes the open request + audit and revalidates the documents page too", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await requestMemberDocument("m1", "Transcript", " asap ")).toEqual({ ok: true });
    expect(admin().callsFor("document_requests", "insert")[0].payload).toEqual({
      member_id: "m1",
      document_type: "Transcript",
      note: "asap",
      status: "open",
    });
    expect(audits()[0]).toMatchObject({ admin_id: "a1", action: "document_requested", target_table: "document_requests" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/documents");
  });
});

// ── member-manage rules: staff accounts and self ─────────────────────────────
describe("account status of a staff account", () => {
  const target = (t: Record<string, unknown>): ResultFor => (table, op) =>
    table === "profiles" && op === "select"
      ? { data: t }
      : table === "profiles" && op === "update"
        ? { data: [{ id: "m1" }] }
        : { data: null };

  it.each(["admin", "superadmin"])("plain admin cannot approve / reactivate a %s account", async (role) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: target({ account_status: "deactivated", portal_role: role }) });
    expect(await approveMemberAccount("m1")).toMatchObject({ ok: false, error: "staff_account_protected" });
    expect(admin().callsFor("profiles", "update")).toHaveLength(0);
    expect(updateUserById).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it.each(["admin", "superadmin"])("plain admin cannot reject a pending %s account", async (role) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: target({ account_status: "pending", portal_role: role, email: "s@example.com" }) });
    expect(await rejectMemberAccount("m1", "no")).toMatchObject({ ok: false, error: "staff_account_protected" });
    expect(admin().callsFor("profiles", "update")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it.each(["admin", "superadmin"])("nobody deactivates a %s account while it holds the role", async (role) => {
    for (const callerRole of ["admin", "superadmin"]) {
      setup({ user: { id: "a1" }, callerRole, adminResult: target({ account_status: "approved", portal_role: role }) });
      expect(await deactivateMemberAccount("m1", "left the board")).toEqual({ ok: false, error: "revoke_staff_role_first" });
      expect(updateUserById).not.toHaveBeenCalled();
      expect(admin().callsFor("profiles", "update")).toHaveLength(0);
    }
  });

  it("superadmin CAN approve a pending admin account, and it is audited", async () => {
    setup({ user: { id: "s1" }, callerRole: "superadmin", adminResult: target({ account_status: "pending", portal_role: "admin" }) });
    expect(await approveMemberAccount("m1")).toMatchObject({ ok: true });
    expect(admin().callsFor("profiles", "update")[0].payload).toMatchObject({ account_status: "approved" });
    expect(admin().callsFor("profiles", "update")[0].payload).not.toHaveProperty("portal_role");
    expect(audits()[0]).toMatchObject({ admin_id: "s1", action: "account_approved", target_id: "m1" });
  });

  it("plain admin can still approve an ordinary member", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: target({ account_status: "pending", portal_role: "member" }) });
    expect(await approveMemberAccount("m1")).toMatchObject({ ok: true });
    expect(audits()[0]).toMatchObject({ action: "account_approved" });
  });

  it("plain admin rejects a pending member: status + note written, audited", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: target({ account_status: "pending", portal_role: "member", email: "m@example.com" }) });
    expect(await rejectMemberAccount("m1", "  upload your ID ")).toEqual({ ok: true });
    expect(admin().callsFor("profiles", "update")[0].payload).toMatchObject({
      account_status: "rejected",
      account_review_notes: "upload your ID",
    });
    expect(audits()[0]).toMatchObject({ admin_id: "a1", action: "account_rejected", target_id: "m1" });
    expect(audits()[0].details).toMatchObject({ previous_status: "pending", note: "upload your ID" });
  });
});

describe("role changes from member-manage go through changeMemberRole", () => {
  const roles = (callerRole: string | null, targetRole = "member"): ResultFor => (table, op) =>
    table === "profiles" && op === "select" ? { data: { portal_role: callerRole ?? targetRole, account_status: "approved" } } : { data: null };

  it("a plain admin cannot change a role: nothing is written and nothing is audited", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "forbidden" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("a superadmin cannot demote themselves", async () => {
    setup({ user: { id: "s1" }, callerRole: "superadmin", serverResult: roles("superadmin") });
    expect(await changeMemberRole("s1", "member")).toEqual({ ok: false, error: "cannot_change_self" });
    expect(await changeMemberRole("s1", "admin")).toEqual({ ok: false, error: "cannot_change_self" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });
});
