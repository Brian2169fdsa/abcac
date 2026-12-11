import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// Member-directory staff actions (approve / reactivate, deactivate, invite) and
// the role guard on changeMemberRole. Server (cookie) and admin (service-role)
// clients are chainable fakes; the admin fake also carries auth.admin.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();
const updateUserById = vi.fn();
const inviteUserByEmail = vi.fn();
const sendApprovalCredentialsEmail = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/app/(admin)/admin/approvals/approve-account", () => ({
  sendApprovalCredentialsEmail: (id: string) => sendApprovalCredentialsEmail(id),
}));

import { approveMemberAccount, deactivateMemberAccount, inviteMember } from "@/app/(admin)/admin/members/actions";
import { changeMemberRole } from "@/app/(admin)/admin/members/[id]/cockpit-actions";

function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  /** The target profile as the service-role client reads it. */
  target?: Record<string, unknown> | null;
  adminResult?: ResultFor;
}) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(
    opts.user,
    opts.adminResult ??
      ((table, op) => (table === "profiles" && op === "select" ? { data: opts.target ?? null } : { data: null })),
  );
  (adminRef.current.client.auth as unknown as Record<string, unknown>).admin = { updateUserById, inviteUserByEmail };
}

const audits = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);
const profileUpdates = () => adminRef.current!.callsFor("profiles", "update");

beforeEach(() => {
  revalidatePath.mockClear();
  updateUserById.mockReset().mockResolvedValue({ data: {}, error: null });
  inviteUserByEmail.mockReset().mockResolvedValue({ data: { user: { id: "new-user" } }, error: null });
  sendApprovalCredentialsEmail.mockReset().mockResolvedValue({ ok: true });
});

describe.each([
  ["approveMemberAccount", () => approveMemberAccount("m1")],
  ["deactivateMemberAccount", () => deactivateMemberAccount("m1", "duplicate account")],
  ["inviteMember", () => inviteMember({ email: "new@example.com", firstName: "New", lastName: "Member" })],
])("%s — access control", (_name, call) => {
  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null, target: { account_status: "pending", portal_role: "member" } });
    expect(await call()).toEqual({ ok: false, error: "unauthorized" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each(["member", null, "owner"])("forbids a caller whose role is %s — nothing is read or written", async (role) => {
    setup({ user: { id: "u1" }, callerRole: role, target: { account_status: "pending", portal_role: "member" } });
    expect(await call()).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(updateUserById).not.toHaveBeenCalled();
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("approveMemberAccount", () => {
  it("rejects a missing member id", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await approveMemberAccount("")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns not_found for an unknown member", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    expect(await approveMemberAccount("m1")).toEqual({ ok: false, error: "not_found" });
    expect(profileUpdates()).toHaveLength(0);
  });

  it("admin: approves a pending account, activates pending certs, emails, audits", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "pending" } });
    expect(await approveMemberAccount("m1")).toEqual({ ok: true });

    const upd = profileUpdates()[0];
    expect(upd.payload).toMatchObject({ account_status: "approved", account_review_notes: null });
    expect((upd.payload as any).account_reviewed_at).toEqual(expect.any(String));
    expect(upd.payload).not.toHaveProperty("portal_role");
    expect(upd.filters).toEqual([{ col: "id", val: "m1" }]);

    const certs = adminRef.current!.callsFor("certifications", "update")[0];
    expect(certs.payload).toEqual({ status: "active" });
    expect(certs.filters).toEqual([{ col: "member_id", val: "m1" }, { col: "status", val: "pending" }]);

    expect(sendApprovalCredentialsEmail).toHaveBeenCalledWith("m1");
    expect(updateUserById).not.toHaveBeenCalled();
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "account_approved",
        target_table: "profiles",
        target_id: "m1",
        details: { member_id: "m1", previous_status: "pending" },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("is a no-op for an already-approved account (no write, no email, no audit)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "approved" } });
    expect(await approveMemberAccount("m1")).toEqual({ ok: true });
    expect(profileUpdates()).toHaveLength(0);
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it("reactivation lifts the sign-in ban and does NOT touch certifications or send the welcome email", async () => {
    setup({ user: { id: "a1" }, callerRole: "superadmin", target: { account_status: "deactivated" } });
    expect(await approveMemberAccount("m1")).toEqual({ ok: true });
    expect(updateUserById).toHaveBeenCalledWith("m1", { ban_duration: "none" });
    expect(profileUpdates()[0].payload).toMatchObject({ account_status: "approved" });
    expect(adminRef.current!.callsFor("certifications")).toHaveLength(0);
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
    expect(audits()[0]).toMatchObject({ action: "account_reactivated", details: { previous_status: "deactivated" } });
  });

  it("leaves the account deactivated when the ban cannot be lifted", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "deactivated" } });
    updateUserById.mockResolvedValue({ data: null, error: { message: "auth down" } });
    expect(await approveMemberAccount("m1")).toEqual({ ok: false, error: "auth down" });
    expect(profileUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("surfaces a failed status update and does not audit or email", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: { account_status: "pending" } }
          : table === "profiles" && op === "update"
            ? { error: { message: "db down" } }
            : { data: null },
    });
    expect(await approveMemberAccount("m1")).toEqual({ ok: false, error: "db down" });
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it("still succeeds when the approval email throws", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "rejected" } });
    sendApprovalCredentialsEmail.mockRejectedValue(new Error("resend down"));
    expect(await approveMemberAccount("m1")).toEqual({ ok: true });
    expect(audits()[0]).toMatchObject({ action: "account_approved", details: { previous_status: "rejected" } });
  });
});

describe("deactivateMemberAccount", () => {
  it("requires a member id and a reason", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "approved", portal_role: "member" } });
    expect(await deactivateMemberAccount("", "why")).toEqual({ ok: false, error: "bad_request" });
    expect(await deactivateMemberAccount("m1", "   ")).toEqual({ ok: false, error: "reason_required" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each(["admin", "superadmin"])("refuses to let a %s deactivate their own account", async (role) => {
    setup({ user: { id: "a1" }, callerRole: role, target: { account_status: "approved", portal_role: role } });
    expect(await deactivateMemberAccount("a1", "oops")).toEqual({ ok: false, error: "cannot_deactivate_self" });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each([
    ["admin", "superadmin"],
    ["admin", "admin"],
    ["superadmin", "admin"],
    ["superadmin", "superadmin"],
  ])("a %s cannot deactivate an account that still holds the %s role", async (callerRole, targetRole) => {
    setup({ user: { id: "a1" }, callerRole, target: { account_status: "approved", portal_role: targetRole } });
    expect(await deactivateMemberAccount("s2", "leaving")).toEqual({ ok: false, error: "revoke_staff_role_first" });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(profileUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("returns not_found for an unknown member", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    expect(await deactivateMemberAccount("m1", "why")).toEqual({ ok: false, error: "not_found" });
  });

  it("admin: bans the auth user, marks the profile deactivated, audits with the reason", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "approved", portal_role: "member" } });
    expect(await deactivateMemberAccount("m1", "  duplicate account ")).toEqual({ ok: true });

    expect(updateUserById).toHaveBeenCalledWith("m1", { ban_duration: "876000h" });
    const upd = profileUpdates()[0];
    expect(upd.payload).toMatchObject({ account_status: "deactivated", account_review_notes: "duplicate account" });
    expect(upd.payload).not.toHaveProperty("portal_role");
    expect(upd.filters).toEqual([{ col: "id", val: "m1" }]);
    expect(adminRef.current!.callsFor("certifications")).toHaveLength(0);
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "account_deactivated",
        target_table: "profiles",
        target_id: "m1",
        details: { member_id: "m1", previous_status: "approved", reason: "duplicate account" },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members");
  });

  it("does not mark the profile deactivated when the ban fails", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "approved", portal_role: "member" } });
    updateUserById.mockResolvedValue({ data: null, error: { message: "auth down" } });
    expect(await deactivateMemberAccount("m1", "why")).toEqual({ ok: false, error: "auth down" });
    expect(profileUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("is a no-op for an already-deactivated account", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "deactivated", portal_role: "member" } });
    expect(await deactivateMemberAccount("m1", "again")).toEqual({ ok: true });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });
});

describe("inviteMember", () => {
  const input = { email: "  New.Member@Example.com ", firstName: " New ", lastName: "Member", phone: "480-555-0100" };

  it.each(["", "nope", "a@b", "two words@example.com"])("rejects the invalid email %j", async (email) => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await inviteMember({ ...input, email })).toEqual({ ok: false, error: "invalid_email" });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("requires a first and last name", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await inviteMember({ ...input, lastName: " " })).toEqual({ ok: false, error: "name_required" });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("refuses an email that already has a profile", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { id: "existing" } });
    expect(await inviteMember(input)).toEqual({ ok: false, error: "already_exists" });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(adminRef.current!.callsFor("profiles", "select")[0].filters).toEqual([
      { col: "email", val: "new.member@example.com" },
    ]);
  });

  it("admin: invites, pre-approves the new profile as a plain member, audits", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example.org/";
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    expect(await inviteMember(input)).toEqual({ ok: true, memberId: "new-user" });

    expect(inviteUserByEmail).toHaveBeenCalledWith("new.member@example.com", {
      data: { first_name: "New", last_name: "Member", phone: "480-555-0100" },
      redirectTo: "https://portal.example.org/auth/callback?next=/reset-password",
    });
    const upd = profileUpdates()[0];
    expect(upd.filters).toEqual([{ col: "id", val: "new-user" }]);
    expect(Object.keys(upd.payload as object).sort()).toEqual(["account_reviewed_at", "account_status"]);
    expect((upd.payload as any).account_status).toBe("approved");
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "member_invited",
        target_table: "profiles",
        target_id: "new-user",
        details: { member_id: "new-user", email: "new.member@example.com", pre_approved: true },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members");
  });

  it("cannot be used to mint staff: a smuggled role never reaches the invite or the profile", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    await inviteMember({ ...input, role: "superadmin", portal_role: "superadmin" } as any);
    expect(JSON.stringify(inviteUserByEmail.mock.calls)).not.toMatch(/superadmin|portal_role/);
    expect(JSON.stringify(profileUpdates().map((c) => c.payload))).not.toMatch(/superadmin|portal_role/);
  });

  it("reports an invite failure and writes nothing", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    inviteUserByEmail.mockResolvedValue({ data: { user: null }, error: { message: "rate limited" } });
    expect(await inviteMember(input)).toEqual({ ok: false, error: "rate limited" });
    expect(profileUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("says so when the invite went out but pre-approval failed (still audited)", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) => (table === "profiles" && op === "update" ? { error: { message: "db down" } } : { data: null }),
    });
    expect(await inviteMember(input)).toEqual({ ok: false, error: "invited_but_not_approved" });
    expect(audits()[0]).toMatchObject({ action: "member_invited", details: { pre_approved: false } });
  });
});

describe("changeMemberRole — who may grant or revoke staff access", () => {
  /** Cookie client: 1st profiles read = caller, 2nd = target. */
  function roleSetup(callerRole: string | null, target: Record<string, unknown> | null) {
    let reads = 0;
    serverRef.current = makeClient({ id: "caller" }, (table, op) => {
      if (table !== "profiles" || op !== "select") return { data: null };
      reads += 1;
      return { data: reads === 1 ? { portal_role: callerRole } : target };
    });
    adminRef.current = makeClient({ id: "caller" });
  }

  it.each(["admin", "member", null])("a %s caller cannot change anyone's role", async (role) => {
    roleSetup(role, { portal_role: "member", account_status: "approved" });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "forbidden" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it.each(["superadmin", "admin"])("a staff admin cannot raise their own role to %s", async (next) => {
    roleSetup("admin", { portal_role: "admin", account_status: "approved" });
    expect(await changeMemberRole("caller", next)).toEqual({ ok: false, error: "forbidden" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("a superadmin cannot change their own role (anti self-lockout)", async () => {
    roleSetup("superadmin", { portal_role: "superadmin", account_status: "approved" });
    expect(await changeMemberRole("caller", "member")).toEqual({ ok: false, error: "cannot_change_self" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("superadmin: grants admin to an approved member and audits old → new", async () => {
    roleSetup("superadmin", { portal_role: "member", account_status: "approved" });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: true });
    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd.payload).toEqual({ portal_role: "admin" });
    expect(upd.filters).toEqual([{ col: "id", val: "m1" }]);
    expect(audits()[0]).toMatchObject({
      admin_id: "caller",
      action: "role_changed",
      target_id: "m1",
      details: { old_role: "member", new_role: "admin" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members");
  });

  it.each(["pending", "rejected", "deactivated"])("refuses to grant staff access to a %s account", async (status) => {
    roleSetup("superadmin", { portal_role: "member", account_status: status });
    expect(await changeMemberRole("m1", "admin")).toEqual({ ok: false, error: "account_not_approved" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("superadmin: can always revoke staff access, even from a non-approved account", async () => {
    roleSetup("superadmin", { portal_role: "admin", account_status: "deactivated" });
    expect(await changeMemberRole("m1", "member")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("profiles", "update")[0].payload).toEqual({ portal_role: "member" });
  });

  it("rejects a role outside member/admin/superadmin", async () => {
    roleSetup("superadmin", { portal_role: "member", account_status: "approved" });
    expect(await changeMemberRole("m1", "owner")).toEqual({ ok: false, error: "bad_request" });
  });
});
