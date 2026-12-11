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
const sendEmail = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/email", () => ({ deliverEmail: (opts: unknown) => sendEmail(opts) }));
vi.mock("@/app/(admin)/admin/approvals/approve-account", () => ({
  sendApprovalCredentialsEmail: (id: string) => sendApprovalCredentialsEmail(id),
}));

import {
  approveMemberAccount,
  deactivateMemberAccount,
  inviteMember,
  rejectMemberAccount,
} from "@/app/(admin)/admin/members/actions";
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
      ((table, op) =>
        table === "profiles" && op === "select"
          ? { data: opts.target ?? null }
          : // The status writes are compare-and-set and read back the changed row.
            table === "profiles" && op === "update"
            ? { data: [{ id: "m1" }] }
            : { data: null }),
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
  sendEmail.mockReset().mockResolvedValue({ ok: true, id: "e1" });
});

describe.each([
  ["approveMemberAccount", () => approveMemberAccount("m1")],
  ["approveMemberAccount (approvals queue)", () => approveMemberAccount("m1", { expectStatus: "pending" })],
  ["rejectMemberAccount", () => rejectMemberAccount("m1", "upload your certificate")],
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
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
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
    // Compare-and-set on the status that was read.
    expect(upd.filters).toEqual([{ col: "id", val: "m1" }, { col: "account_status", val: "pending" }]);

    const certs = adminRef.current!.callsFor("certifications", "update")[0];
    expect(certs.payload).toEqual({ status: "active" });
    expect(certs.filters).toEqual([{ col: "member_id", val: "m1" }, { col: "status", val: "pending" }]);

    // Exactly ONE "you're approved" email: the credentials email. The old
    // browser flow also sent an admin-notify email for the same event.
    expect(sendApprovalCredentialsEmail).toHaveBeenCalledTimes(1);
    expect(sendApprovalCredentialsEmail).toHaveBeenCalledWith("m1");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "account_approved",
        target_table: "profiles",
        target_id: "m1",
        details: { member_id: "m1", previous_status: "pending", certifications_activated: 0, approval_email: "ok" },
      }),
    ]);
    for (const path of ["/admin/members", "/admin/members/m1", "/admin/approvals", "/account", "/account/onboarding"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("approvals queue: refuses an account that is no longer pending (already_decided) and writes nothing", async () => {
    for (const status of ["rejected", "approved", "deactivated"]) {
      setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: status } });
      const res = await approveMemberAccount("m1", { expectStatus: "pending" });
      expect(res).toMatchObject({ ok: false, error: "already_decided", message: expect.any(String) });
      expect(profileUpdates()).toHaveLength(0);
      expect(adminRef.current!.callsFor("certifications")).toHaveLength(0);
      expect(audits()).toHaveLength(0);
    }
    expect(updateUserById).not.toHaveBeenCalled();
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
  });

  it("refuses when a colleague decided between the read and the write (no email, no cert change, no audit)", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: { account_status: "pending" } }
          : table === "profiles" && op === "update"
            ? { data: [] } // the compare-and-set matched no row
            : { data: null },
    });
    expect(await approveMemberAccount("m1", { expectStatus: "pending" })).toMatchObject({
      ok: false,
      error: "already_decided",
    });
    expect(adminRef.current!.callsFor("certifications")).toHaveLength(0);
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it("rejects an unknown expectStatus", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "pending" } });
    // @ts-expect-error only "pending" is accepted
    expect(await approveMemberAccount("m1", { expectStatus: "approved" })).toEqual({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("approves but warns staff, and audits the failure, when the certifications cannot be activated", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: { account_status: "pending" } }
          : table === "profiles" && op === "update"
            ? { data: [{ id: "m1" }] }
            : table === "certifications"
              ? { error: { message: "certs down" } }
              : { data: null },
    });
    const res = await approveMemberAccount("m1", { expectStatus: "pending" });
    expect(res).toMatchObject({ ok: true, message: expect.stringContaining("certs down") });
    expect(audits()[0]).toMatchObject({
      action: "account_approved",
      details: { certification_error: "certs down", approval_email: "ok" },
    });
    expect(audits()[0].details).not.toHaveProperty("certifications_activated");
  });

  it("audits how many certifications were activated and a credentials email that was not sent", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: { account_status: "pending" } }
          : table === "profiles" && op === "update"
            ? { data: [{ id: "m1" }] }
            : table === "certifications"
              ? { data: [{ id: "c1" }, { id: "c2" }] }
              : { data: null },
    });
    sendApprovalCredentialsEmail.mockResolvedValue({ ok: false, error: "no_email" });
    // The approval stands, and staff are told the email did not go out.
    expect(await approveMemberAccount("m1")).toEqual({
      ok: true,
      message: expect.stringMatching(/approval email was NOT sent \(the member has no email address on file\)/),
    });
    expect(audits()[0].details).toEqual({
      member_id: "m1",
      previous_status: "pending",
      certifications_activated: 2,
      approval_email: "no_email",
    });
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

  it("tells staff when email is not configured instead of claiming the email went out", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "pending" } });
    sendApprovalCredentialsEmail.mockResolvedValue({ ok: false, error: "email_not_configured" });
    const res = await approveMemberAccount("m1");
    expect(res).toEqual({ ok: true, message: expect.stringContaining("email sending is not set up on this site") });
    expect(audits()[0].details).toMatchObject({ approval_email: "email_not_configured" });
  });

  it("still succeeds when the approval email throws", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "rejected" } });
    sendApprovalCredentialsEmail.mockRejectedValue(new Error("resend down"));
    expect(await approveMemberAccount("m1")).toEqual({ ok: true, message: expect.stringContaining("approval email was NOT sent") });
    expect(audits()[0]).toMatchObject({
      action: "account_approved",
      details: { previous_status: "rejected", approval_email: "failed" },
    });
  });
});

describe("rejectMemberAccount", () => {
  const pendingMember = { account_status: "pending", email: "pat@example.com", first_name: "Pat" };

  it("rejects a missing member id, a non-string note and an over-long note before touching anything", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: pendingMember });
    expect(await rejectMemberAccount("", "x")).toEqual({ ok: false, error: "bad_request" });
    // @ts-expect-error deliberately not a string
    expect(await rejectMemberAccount("m1", { $ne: "" })).toEqual({ ok: false, error: "bad_request" });
    expect(await rejectMemberAccount("m1", "x".repeat(2001))).toMatchObject({ ok: false, error: "note_too_long" });
    expect(serverRef.current!.calls).toHaveLength(0);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("returns not_found for an unknown member", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: null });
    expect(await rejectMemberAccount("m1", "x")).toEqual({ ok: false, error: "not_found" });
    expect(profileUpdates()).toHaveLength(0);
  });

  it("admin: rejects a pending account with the note, emails the member once, audits, revalidates", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: pendingMember });
    expect(await rejectMemberAccount("m1", "  Upload your <CAC> certificate  ")).toEqual({ ok: true });

    const upd = profileUpdates()[0];
    expect(upd.payload).toMatchObject({
      account_status: "rejected",
      account_review_notes: "Upload your <CAC> certificate",
    });
    expect((upd.payload as any).account_reviewed_at).toEqual(expect.any(String));
    expect(upd.payload).not.toHaveProperty("portal_role");
    expect(upd.filters).toEqual([{ col: "id", val: "m1" }, { col: "account_status", val: "pending" }]);
    // A rejection never touches credentials or the sign-in ban.
    expect(adminRef.current!.callsFor("certifications")).toHaveLength(0);
    expect(updateUserById).not.toHaveBeenCalled();

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0] as { to: string; subject: string; html: string };
    expect(mail.to).toBe("pat@example.com");
    expect(mail.subject).toBe("Your ABCAC registration needs changes");
    expect(mail.html).toContain("Hi Pat,");
    // The staff note is its own block — it no longer runs into the next sentence.
    expect(mail.html).toContain("Note from ABCAC staff:</strong><br/>Upload your &lt;CAC&gt; certificate</p>");
    expect(mail.html).not.toContain("<CAC>");
    expect(mail.html).toContain("/account/onboarding");
    expect((mail as unknown as { text: string }).text).toContain("Upload your <CAC> certificate");
    expect(sendApprovalCredentialsEmail).not.toHaveBeenCalled();

    expect(audits()).toEqual([
      expect.objectContaining({
        admin_id: "a1",
        action: "account_rejected",
        target_table: "profiles",
        target_id: "m1",
        details: {
          member_id: "m1",
          previous_status: "pending",
          note: "Upload your <CAC> certificate",
          emailed: true,
          email_status: "ok",
        },
      }),
    ]);
    for (const path of ["/admin/members", "/admin/members/m1", "/admin/approvals", "/account", "/account/onboarding"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("stores no note when staff leave it blank, and records an email that was not sent", async () => {
    setup({ user: { id: "a1" }, callerRole: "superadmin", target: pendingMember });
    sendEmail.mockResolvedValue({ ok: false, skipped: true, reason: "not_configured" }); // RESEND_API_KEY unset
    expect(await rejectMemberAccount("m1", "   ")).toEqual({
      ok: true,
      message: expect.stringMatching(/email to the member was NOT sent \(email sending is not set up on this site\)/),
    });
    expect(profileUpdates()[0].payload).toMatchObject({ account_status: "rejected", account_review_notes: null });
    expect((sendEmail.mock.calls[0][0] as { html: string }).html).not.toContain("Note from");
    expect(audits()[0].details).toMatchObject({ note: null, emailed: false, email_status: "not_configured" });
  });

  it("does not try to email a member with no address on file", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", target: { account_status: "pending", email: null, first_name: null } });
    expect(await rejectMemberAccount("m1")).toEqual({ ok: true, message: expect.stringContaining("no usable email address") });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(audits()[0].details).toMatchObject({ emailed: false, email_status: "no_recipient" });
  });

  it.each(["approved", "rejected", "deactivated"])(
    "refuses an account that is already %s (already_decided): no write, no email, no audit",
    async (status) => {
      setup({ user: { id: "a1" }, callerRole: "admin", target: { ...pendingMember, account_status: status } });
      const res = await rejectMemberAccount("m1", "x");
      expect(res).toMatchObject({ ok: false, error: "already_decided", message: expect.any(String) });
      expect(profileUpdates()).toHaveLength(0);
      expect(sendEmail).not.toHaveBeenCalled();
      expect(audits()).toHaveLength(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("refuses when a colleague decided between the read and the write", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: pendingMember }
          : table === "profiles" && op === "update"
            ? { data: [] }
            : { data: null },
    });
    expect(await rejectMemberAccount("m1", "x")).toMatchObject({ ok: false, error: "already_decided" });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it("surfaces a failed write and does not email or audit", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (table, op) =>
        table === "profiles" && op === "select"
          ? { data: pendingMember }
          : table === "profiles" && op === "update"
            ? { error: { message: "db down" } }
            : { data: null },
    });
    expect(await rejectMemberAccount("m1", "x")).toEqual({ ok: false, error: "db down" });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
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
