import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// Staff review server actions that replaced browser-side writes:
//   • reviewSubmission        (components/admin/review-actions.tsx)
//   • fulfillDocumentRequest  (components/admin/fulfill-request-button.tsx)
// Server (cookie) and admin (service-role) clients are chainable fakes.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { reviewSubmission } from "@/app/(admin)/admin/documents/review-submission";
import { fulfillDocumentRequest } from "@/app/(admin)/admin/documents/fulfill-request";

const ID = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";

/** select → the current row; update → the rows the compare-and-set changed. */
function rowResult(table: string, current: Record<string, unknown> | null, changed: unknown = [{ id: ID }]): ResultFor {
  return (t, op) => {
    if (t === table && op === "select") return { data: current };
    if (t === table && op === "update") return { data: changed };
    return { data: null };
  };
}

function setup(opts: { user: { id: string } | null; callerRole: string | null; adminResult?: ResultFor }) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

const audits = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);

beforeEach(() => {
  revalidatePath.mockClear();
});

describe.each([
  ["reviewSubmission", () => reviewSubmission("ceu_records", ID, "approved", "pending")],
  ["fulfillDocumentRequest", () => fulfillDocumentRequest(ID)],
])("%s — access control", (_name, call) => {
  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await call()).toMatchObject({ ok: false, error: "unauthorized", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each(["member", null, "owner"])("forbids a caller whose role is %s — nothing is read or written", async (role) => {
    setup({ user: { id: "u1" }, callerRole: role });
    expect(await call()).toMatchObject({ ok: false, error: "forbidden", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("reviewSubmission", () => {
  const pendingCeu = { id: ID, member_id: MEMBER, status: "pending" };

  it("rejects invalid input before any lookup", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", pendingCeu) });
    const bad = [
      // @ts-expect-error unsupported table
      () => reviewSubmission("profiles", ID, "approved", "pending"),
      () => reviewSubmission("ceu_records", "not-a-uuid", "approved", "pending"),
      // @ts-expect-error unknown decision
      () => reviewSubmission("ceu_records", ID, "paid", "pending"),
      // "needs revision" is a documents-only status.
      () => reviewSubmission("ceu_records", ID, "needs_revision", "pending", "fix it"),
      // @ts-expect-error status must be a string or null
      () => reviewSubmission("ceu_records", ID, "approved", { $ne: null }),
      // @ts-expect-error note must be a string
      () => reviewSubmission("ceu_records", ID, "rejected", "pending", 42),
    ];
    for (const call of bad) expect(await call()).toMatchObject({ ok: false, error: "bad_request" });
    expect(await reviewSubmission("ceu_records", ID, "rejected", "pending", "x".repeat(2001))).toMatchObject({
      ok: false,
      error: "note_too_long",
    });
    expect(await reviewSubmission("documents", ID, "needs_revision", "pending", "   ")).toMatchObject({
      ok: false,
      error: "note_required",
    });
    expect(serverRef.current!.calls).toHaveLength(0);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("returns not_found for an unknown record", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", null) });
    expect(await reviewSubmission("ceu_records", ID, "approved", "pending")).toMatchObject({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("ceu_records", "update")).toHaveLength(0);
  });

  it("admin: approves a pending CEU record — row, audit, revalidation", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", pendingCeu) });
    expect(await reviewSubmission("ceu_records", ID, "approved", "pending")).toEqual({ ok: true });

    const upd = adminRef.current!.callsFor("ceu_records", "update")[0];
    // admin_notes is cleared so the "CEU approved" notification (the status
    // trigger of migration 048 uses admin_notes as its body) never carries a
    // reason left by an earlier, reopened rejection.
    expect(upd.payload).toEqual({ status: "approved", reviewed_at: expect.any(String), admin_notes: null });
    // Compare-and-set on the status that was read.
    expect(upd.filters).toEqual([{ col: "id", val: ID }, { col: "status", val: "pending" }]);

    expect(audits()).toEqual([
      {
        admin_id: "a1",
        action: "ceu_records_approved",
        target_table: "ceu_records",
        target_id: ID,
        details: { status: "approved", previous_status: "pending", member_id: MEMBER },
      },
    ]);
    for (const path of ["/admin/ceus", `/admin/members/${MEMBER}`, "/account/ceus", "/account"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
    // The member is told by the DB status triggers; the action inserts nothing.
    expect(adminRef.current!.callsFor("notifications")).toHaveLength(0);
    expect(adminRef.current!.callsFor("messages")).toHaveLength(0);
  });

  it("superadmin: rejects a document with a trimmed note shared with the member", async () => {
    setup({
      user: { id: "s1" },
      callerRole: "superadmin",
      adminResult: rowResult("documents", { id: ID, member_id: MEMBER, status: "pending" }),
    });
    expect(await reviewSubmission("documents", ID, "rejected", "pending", "  Illegible scan  ")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("documents", "update")[0];
    expect(upd.payload).toEqual({ status: "rejected", reviewed_at: expect.any(String), admin_notes: "Illegible scan" });
    expect(audits()[0]).toMatchObject({
      admin_id: "s1",
      action: "documents_rejected",
      target_table: "documents",
      details: { status: "rejected", previous_status: "pending", member_id: MEMBER, note: "Illegible scan" },
    });
    for (const path of ["/admin/documents", `/admin/members/${MEMBER}`, "/account/documents"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("a rejection without a reason stores a null note", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", pendingCeu) });
    expect(await reviewSubmission("ceu_records", ID, "rejected", "pending")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("ceu_records", "update")[0].payload).toMatchObject({
      status: "rejected",
      admin_notes: null,
    });
    expect(audits()[0].details).not.toHaveProperty("note");
  });

  it("documents: 'needs revision' stores the required note", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("documents", { id: ID, member_id: MEMBER, status: "pending" }),
    });
    expect(await reviewSubmission("documents", ID, "needs_revision", "pending", "Sign page 2")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("documents", "update")[0].payload).toEqual({
      status: "needs_revision",
      reviewed_at: expect.any(String),
      admin_notes: "Sign page 2",
    });
    expect(audits()[0]).toMatchObject({ action: "documents_needs_revision", details: { note: "Sign page 2" } });
  });

  it("treats a record with no status as pending (compare-and-set uses IS NULL)", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("documents", { id: ID, member_id: MEMBER, status: null }),
    });
    expect(await reviewSubmission("documents", ID, "approved", null)).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("documents", "update")[0].filters).toEqual([
      { col: "id", val: ID },
      { col: "status", val: null },
    ]);
  });

  it("reopen: returns a decided record to pending, clears reviewed_at, keeps the note", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("ceu_records", { id: ID, member_id: MEMBER, status: "rejected" }),
    });
    expect(await reviewSubmission("ceu_records", ID, "pending", "rejected")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("ceu_records", "update")[0];
    expect(upd.payload).toEqual({ status: "pending", reviewed_at: null });
    expect(upd.filters).toEqual([{ col: "id", val: ID }, { col: "status", val: "rejected" }]);
    expect(audits()[0]).toMatchObject({
      action: "ceu_records_pending",
      details: { status: "pending", previous_status: "rejected" },
    });
  });

  it("refuses to reopen a record that is already pending", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", pendingCeu) });
    expect(await reviewSubmission("ceu_records", ID, "pending", "pending")).toMatchObject({ ok: false, error: "not_decided" });
    expect(adminRef.current!.callsFor("ceu_records", "update")).toHaveLength(0);
  });

  it.each([
    ["a colleague already approved it", "approved", "pending", "rejected" as const],
    ["a colleague reopened it", "pending", "approved", "pending" as const],
    ["a colleague changed the decision", "rejected", "approved", "pending" as const],
  ])("already_decided when %s — no write, no audit", async (_why, actual, seen, decision) => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("ceu_records", { id: ID, member_id: MEMBER, status: actual }),
    });
    const res = await reviewSubmission("ceu_records", ID, decision, seen, "x");
    expect(res).toMatchObject({ ok: false, error: "already_decided", message: expect.stringContaining("already updated") });
    expect(adminRef.current!.callsFor("ceu_records", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a second decision on an already-decided record even when the page showed that status", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("documents", { id: ID, member_id: MEMBER, status: "approved" }),
    });
    expect(await reviewSubmission("documents", ID, "rejected", "approved", "x")).toMatchObject({
      ok: false,
      error: "already_decided",
    });
    expect(adminRef.current!.callsFor("documents", "update")).toHaveLength(0);
  });

  it("already_decided when the compare-and-set matches no row (decided between read and write)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("ceu_records", pendingCeu, []) });
    expect(await reviewSubmission("ceu_records", ID, "approved", "pending")).toMatchObject({
      ok: false,
      error: "already_decided",
    });
    expect(audits()).toHaveLength(0);
  });

  it("surfaces a failed write and does not audit", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (t, op) =>
        t === "ceu_records" && op === "select"
          ? { data: pendingCeu }
          : t === "ceu_records" && op === "update"
            ? { error: { message: "db down" } }
            : { data: null },
    });
    expect(await reviewSubmission("ceu_records", ID, "approved", "pending")).toMatchObject({
      ok: false,
      error: "update_failed",
      message: expect.stringContaining("db down"),
    });
    expect(audits()).toHaveLength(0);
  });
});

describe("fulfillDocumentRequest", () => {
  const openRequest = { id: ID, member_id: MEMBER, document_type: "ID", status: "open" };

  it("rejects an id that is not a uuid", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("document_requests", openRequest) });
    expect(await fulfillDocumentRequest("")).toMatchObject({ ok: false, error: "bad_request" });
    expect(await fulfillDocumentRequest("1 or 1=1")).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("returns not_found for an unknown request", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("document_requests", null) });
    expect(await fulfillDocumentRequest(ID)).toMatchObject({ ok: false, error: "not_found" });
  });

  it("admin: fulfills an open request — row, audit, revalidation", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("document_requests", openRequest) });
    expect(await fulfillDocumentRequest(ID)).toEqual({ ok: true });

    const upd = adminRef.current!.callsFor("document_requests", "update")[0];
    expect(upd.payload).toEqual({ status: "fulfilled", fulfilled_at: expect.any(String) });
    expect(upd.filters).toEqual([{ col: "id", val: ID }, { col: "status", val: "open" }]);
    expect(audits()).toEqual([
      {
        admin_id: "a1",
        action: "document_request_fulfilled",
        target_table: "document_requests",
        target_id: ID,
        details: { member_id: MEMBER, document_type: "ID" },
      },
    ]);
    for (const path of ["/admin/documents", `/admin/members/${MEMBER}`, "/account/documents", "/account"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("refuses a request that is already fulfilled (already_decided) — fulfilled_at is not overwritten", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: rowResult("document_requests", { ...openRequest, status: "fulfilled" }),
    });
    expect(await fulfillDocumentRequest(ID)).toMatchObject({ ok: false, error: "already_decided", message: expect.any(String) });
    expect(adminRef.current!.callsFor("document_requests", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("already_decided when the member's upload closed it between read and write", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: rowResult("document_requests", openRequest, []) });
    expect(await fulfillDocumentRequest(ID)).toMatchObject({ ok: false, error: "already_decided" });
    expect(audits()).toHaveLength(0);
  });

  it("surfaces a failed write and does not audit", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (t, op) =>
        t === "document_requests" && op === "select"
          ? { data: openRequest }
          : t === "document_requests" && op === "update"
            ? { error: { message: "db down" } }
            : { data: null },
    });
    expect(await fulfillDocumentRequest(ID)).toMatchObject({ ok: false, error: "update_failed" });
    expect(audits()).toHaveLength(0);
  });
});
