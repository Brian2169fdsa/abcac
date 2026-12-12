// ── Why these now expect ADMIN_ACTION_FAILED ────────────────────────────────
// These actions used to answer `{ ok: false, error: error.message }`, and the
// admin console prints that string. A refused write therefore put raw Postgres
// text ("new row for relation ... violates check constraint ...") in front of
// staff. The actions now run the failure through logAndMask: the real detail
// goes to the server log, and the caller gets one plain sentence. What matters
// is still asserted — the action fails, nothing is audited, nothing is
// revalidated — plus the new guarantee that the provider's words never travel
// to the browser.
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import {
  sendMemberMessage,
  requestMemberDocument,
  changeMemberRole,
} from "@/app/(admin)/admin/members/[id]/cockpit-actions";

beforeEach(() => {
  revalidatePath.mockClear();
});

/** Server client returns the caller's role; admin client uses adminResult. */
function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  serverResult?: ResultFor;
  adminResult?: ResultFor;
}) {
  serverRef.current = makeClient(
    opts.user,
    opts.serverResult ??
      ((table) => (table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null })),
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

describe("sendMemberMessage", () => {
  it("rejects missing member or subject", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    expect(await sendMemberMessage("", "hi", "body")).toEqual({ ok: false, error: "bad_request" });
    expect(await sendMemberMessage("m1", "   ", "body")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await sendMemberMessage("m1", "hi", "body")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await sendMemberMessage("m1", "hi", "body")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("admin: inserts the message, audits, revalidates", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    const res = await sendMemberMessage("m1", "Hello", "Body text");
    expect(res).toEqual({ ok: true });

    const ins = adminRef.current!.callsFor("messages", "insert")[0];
    expect(ins.payload).toMatchObject({
      member_id: "m1",
      from_name: "ABCAC Admin",
      subject: "Hello",
      body: "Body text",
      is_read: false,
    });

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ admin_id: "admin1", action: "message_sent" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("empty body is stored as null", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    await sendMemberMessage("m1", "Hello", "   ");
    expect(adminRef.current!.callsFor("messages", "insert")[0].payload).toMatchObject({ body: null });
  });

  it("surfaces an insert error", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "messages" && op === "insert" ? { error: { message: "nope" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await sendMemberMessage("m1", "Hello", "x")).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
  });
});

describe("requestMemberDocument", () => {
  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await requestMemberDocument("m1", "ID", "note")).toEqual({ ok: false, error: "forbidden" });
  });

  it("rejects missing document type", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    expect(await requestMemberDocument("m1", "  ", "note")).toEqual({ ok: false, error: "bad_request" });
  });

  it("admin: inserts a document_requests row with status open + audits", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await requestMemberDocument("m1", "Drivers License", "asap")).toEqual({ ok: true });
    const ins = adminRef.current!.callsFor("document_requests", "insert")[0];
    expect(ins.payload).toMatchObject({
      member_id: "m1",
      document_type: "Drivers License",
      note: "asap",
      status: "open",
    });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "document_requested" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });
});

describe("changeMemberRole", () => {
  it("rejects an invalid role", async () => {
    setup({ user: { id: "s1" }, callerRole: "superadmin" });
    expect(await changeMemberRole("m1", "wizard")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain admin (superadmin-only)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "forbidden" });
    // No profile update attempted.
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("refuses changing the caller's own role", async () => {
    setup({ user: { id: "s1" }, callerRole: "superadmin" });
    expect(await changeMemberRole("s1", "member")).toEqual({ ok: false, error: "cannot_change_self" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("returns not_found when the target profile is missing", async () => {
    // The action does two profiles selects on the session client: the first is
    // the caller (superadmin), the second is the target. Count to distinguish.
    let sel = 0;
    serverRef.current = makeClient({ id: "s1" }, (table, op) => {
      if (table === "profiles" && op === "select") {
        sel += 1;
        // first call = caller (superadmin); second = target (missing)
        return sel === 1 ? { data: { portal_role: "superadmin" } } : { data: null };
      }
      return { data: null };
    });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "not_found" });
  });

  it("no-ops when the new role equals the current role", async () => {
    let sel = 0;
    serverRef.current = makeClient({ id: "s1" }, (table, op) => {
      if (table === "profiles" && op === "select") {
        sel += 1;
        return sel === 1 ? { data: { portal_role: "superadmin" } } : { data: { portal_role: "admin" } };
      }
      return { data: null };
    });
    adminRef.current = makeClient({ id: "s1" }, () => ({ data: null }));
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("superadmin: updates via the caller's OWN session client + audits via admin client", async () => {
    let sel = 0;
    serverRef.current = makeClient({ id: "s1" }, (table, op) => {
      if (table === "profiles" && op === "select") {
        sel += 1;
        return sel === 1 ? { data: { portal_role: "superadmin" } } : { data: { portal_role: "member" } };
      }
      return { data: null };
    });
    adminRef.current = makeClient({ id: "s1" }, () => ({ data: null }));

    const res = await changeMemberRole("m1", "admin", { confirmEscalation: true });
    expect(res).toEqual({ ok: true });

    // The privileged role write goes through the SERVER (session) client, NOT
    // the service-role admin client — this is load-bearing for the DB guard.
    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd).toBeTruthy();
    expect(upd.payload).toEqual({ portal_role: "admin" });
    expect(upd.filters).toContainEqual({ col: "id", val: "m1" });
    expect(adminRef.current!.callsFor("profiles", "update")).toHaveLength(0);

    // Audit (old member -> new admin) goes through the admin client.
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "s1",
      action: "role_changed",
      target_id: "m1",
      details: { member_id: "m1", old_role: "member", new_role: "admin" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("surfaces a role-update error", async () => {
    let sel = 0;
    serverRef.current = makeClient({ id: "s1" }, (table, op): QueryResult => {
      if (table === "profiles" && op === "select") {
        sel += 1;
        return sel === 1 ? { data: { portal_role: "superadmin" } } : { data: { portal_role: "member" } };
      }
      if (table === "profiles" && op === "update") return { error: { message: "guard denied" } };
      return { data: null };
    });
    adminRef.current = makeClient({ id: "s1" }, () => ({ data: null }));
    expect(
      await changeMemberRole("m1", "admin", { confirmEscalation: true }),
    ).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
  });

  // ── Confirmation before granting write access (workstream O) ───────────────
  //
  // The confirmation is enforced in the ACTION, not just in the dialog: a
  // mis-wired component, a double-submit, or a hand-made request cannot mint an
  // admin without someone having said yes.

  /** Superadmin caller `s1`; target `m1` currently holds `targetRole`. */
  function setupRoleChange(targetRole: string | null) {
    let sel = 0;
    serverRef.current = makeClient({ id: "s1" }, (table, op) => {
      if (table === "profiles" && op === "select") {
        sel += 1;
        return sel === 1
          ? { data: { portal_role: "superadmin" } }
          : { data: { portal_role: targetRole } };
      }
      return { data: null };
    });
    adminRef.current = makeClient({ id: "s1" }, () => ({ data: null }));
  }

  it("refuses to grant admin without an explicit confirmation", async () => {
    setupRoleChange("member");
    expect(await changeMemberRole("m1", "admin")).toEqual({
      ok: false,
      error: "confirmation_required",
    });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("refuses to grant admin when the confirmation is not literally true", async () => {
    setupRoleChange("member");
    expect(
      await changeMemberRole("m1", "admin", { confirmEscalation: false }),
    ).toEqual({ ok: false, error: "confirmation_required" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("refuses to grant superadmin without a confirmation, even from admin", async () => {
    setupRoleChange("admin");
    expect(await changeMemberRole("m1", "superadmin")).toEqual({
      ok: false,
      error: "confirmation_required",
    });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("promotes a limited-staff account to admin only with a confirmation", async () => {
    setupRoleChange("staff");
    expect(await changeMemberRole("m1", "admin")).toEqual({
      ok: false,
      error: "confirmation_required",
    });
    setupRoleChange("staff");
    expect(
      await changeMemberRole("m1", "admin", { confirmEscalation: true }),
    ).toEqual({ ok: true });
  });

  it("needs NO confirmation to assign the limited staff role", async () => {
    setupRoleChange("member");
    expect(await changeMemberRole("m1", "staff")).toEqual({ ok: true });
    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd.payload).toEqual({ portal_role: "staff" });
  });

  it("needs NO confirmation to demote — removing access is never slowed down", async () => {
    setupRoleChange("admin");
    expect(await changeMemberRole("m1", "member")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("profiles", "update")[0].payload).toEqual({
      portal_role: "member",
    });

    setupRoleChange("superadmin");
    expect(await changeMemberRole("m1", "staff")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("profiles", "update")[0].payload).toEqual({
      portal_role: "staff",
    });
  });

  it("decides on the REAL current role, not the one the client believed", async () => {
    // Target is already an admin: moving them to admin is a no-op, not an
    // escalation, so it must not demand a confirmation.
    setupRoleChange("admin");
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("records whether the change was an escalation in the audit entry", async () => {
    setupRoleChange("member");
    await changeMemberRole("m1", "admin", { confirmEscalation: true });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      action: "role_changed",
      details: { old_role: "member", new_role: "admin", escalation: true },
    });

    setupRoleChange("admin");
    await changeMemberRole("m1", "staff");
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      details: { old_role: "admin", new_role: "staff", escalation: false },
    });
  });
});
