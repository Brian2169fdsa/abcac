"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole, isSuperadminRole } from "@/lib/auth/roles";
import { deliverEmail, type EmailResult } from "@/lib/email";
import { accountChangesRequestedEmail } from "@/lib/email-templates";
import { siteUrl } from "@/lib/site-url";
import { sendApprovalCredentialsEmail } from "@/app/(admin)/admin/approvals/approve-account";

// Member-directory actions for staff: approve / reactivate an account, send a
// pending one back for changes, deactivate one, and invite (pre-provision) a new member.
//
// Same security shape as members/[id]/cockpit-actions.ts: every action RE-READS
// the caller's portal_role server-side from the validated cookie session
// (getUser(), never a client-supplied value or header) and gates with
// `isAdminRole`. Writes then go through the service-role client — which the
// profile guard trigger (migration 036) lets through — and every action writes
// an `admin_audit_log` row.
//
// None of these actions can change `portal_role`: granting / revoking staff
// access is `changeMemberRole` (cockpit-actions.ts), which is superadmin-only.

type ActionResult = { ok: true; message?: string } | { ok: false; error: string; message?: string };

const LIST_PAGE = "/admin/members";
const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

/** Supabase has no "ban forever"; ~100 years is the documented idiom. */
const BAN_FOREVER = "876000h";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Rule: a plain admin cannot change the account status of an admin / superadmin account. */
const STAFF_ACCOUNT_PROTECTED =
  "This is a staff account. Only a superadmin can change its account status.";

/** Re-read the caller from the cookie session. Returns the user id + role. */
async function requireCaller(): Promise<
  | { ok: true; userId: string; role: string | null }
  | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  return { ok: true, userId: user.id, role: profile?.portal_role ?? null };
}

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

async function audit(
  admin: AdminClient,
  adminId: string,
  action: string,
  targetId: string | null,
  details: Record<string, unknown>,
) {
  try {
    await admin.from("admin_audit_log").insert({
      admin_id: adminId,
      action,
      target_table: "profiles",
      target_id: targetId,
      details,
    });
  } catch {
    /* best-effort */
  }
}

/** Stored with the decision and shown to the member, so keep it bounded. */
const MAX_NOTE = 2000;

const ALREADY_DECIDED =
  "This account was already reviewed (possibly by another staff member). The page has been refreshed.";

/** Why the approval email did not go out, in words staff can act on. */
const APPROVAL_EMAIL_PROBLEMS: Record<string, string> = {
  email_not_configured: "email sending is not set up on this site",
  no_email: "the member has no email address on file",
};

/** Pages that show an account's review state: staff queues + the member's own portal. */
function revalidateAccount(memberId: string) {
  revalidatePath(LIST_PAGE);
  revalidatePath(MEMBER_PAGE(memberId));
  revalidatePath("/admin/approvals");
  revalidatePath("/account");
  revalidatePath("/account/onboarding");
}

/**
 * Approve a member account (pending / rejected → approved), or reactivate a
 * deactivated one. ADMIN-GATED.
 *
 * This is the one approval path: the member directory, the member page and the
 * Account Approvals queue (components/admin/account-approval-actions.tsx) all
 * call it. On a first approval the member's self-reported `pending`
 * certifications become `active` and ONE "you're approved" email is sent (the
 * credentials email). A REACTIVATION only lifts the sign-in ban and restores
 * the status — it never touches certifications. The in-app notification is
 * raised by the `trg_notify_account_status` DB trigger (migration 048).
 *
 * `expectStatus: "pending"` is what the approvals queue passes: the decision is
 * refused (`already_decided`) when the account is no longer awaiting review,
 * so a stale queue cannot re-approve an account a colleague just rejected. The
 * write itself is a compare-and-set on the status that was read, so two staff
 * approving at once send one email, not two.
 */
export async function approveMemberAccount(
  memberId: string,
  opts?: { expectStatus?: "pending" },
): Promise<ActionResult> {
  if (!memberId || typeof memberId !== "string") return { ok: false, error: "bad_request" };
  if (opts?.expectStatus !== undefined && opts.expectStatus !== "pending") return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: target } = await admin
    .from("profiles")
    .select("account_status,portal_role")
    .eq("id", memberId)
    .maybeSingle();
  if (!target) return { ok: false, error: "not_found" };
  // A plain admin may not change the account status of a staff account.
  if (isAdminRole(target.portal_role as string | null) && !isSuperadminRole(caller.role)) {
    return { ok: false, error: "staff_account_protected", message: STAFF_ACCOUNT_PROTECTED };
  }
  const previous = (target.account_status as string | null) ?? null;
  if (opts?.expectStatus && previous !== opts.expectStatus) {
    return { ok: false, error: "already_decided", message: ALREADY_DECIDED };
  }
  if (previous === "approved") return { ok: true };

  const reactivating = previous === "deactivated";
  if (reactivating) {
    // Lift the auth-level ban first: if that fails the account stays
    // consistently deactivated rather than "approved but unable to sign in".
    const { error: unbanError } = await admin.auth.admin.updateUserById(memberId, { ban_duration: "none" });
    if (unbanError) return { ok: false, error: unbanError.message };
  }

  const write = admin
    .from("profiles")
    .update({
      account_status: "approved",
      account_reviewed_at: new Date().toISOString(),
      account_review_notes: null,
    })
    .eq("id", memberId);
  const { data: changed, error } = await (previous === null
    ? write.is("account_status", null)
    : write.eq("account_status", previous)
  ).select("id");
  if (error) return { ok: false, error: error.message };
  if (!changed || changed.length === 0) {
    return { ok: false, error: "already_decided", message: ALREADY_DECIDED };
  }

  const details: Record<string, unknown> = { member_id: memberId, previous_status: previous };
  let warning: string | undefined;
  if (!reactivating) {
    const { data: activated, error: certError } = await admin
      .from("certifications")
      .update({ status: "active" })
      .eq("member_id", memberId)
      .eq("status", "pending")
      .select("id");
    if (certError) {
      // The account IS approved; tell staff the credentials still need
      // activating instead of failing silently.
      details.certification_error = certError.message;
      warning = `The account was approved, but the member's self-reported certifications could not be activated: ${certError.message}. Activate them from the member's page.`;
    } else {
      details.certifications_activated = Array.isArray(activated) ? activated.length : 0;
    }
    // The credentials email is best-effort, but staff are told the truth about
    // it: a skipped or failed send becomes a visible warning, never a silent "ok".
    let emailProblem: string;
    try {
      const sent = await sendApprovalCredentialsEmail(memberId);
      details.approval_email = sent.ok ? "ok" : sent.error;
      emailProblem = sent.ok ? "" : sent.error;
    } catch {
      /* best-effort — the approval is already saved */
      details.approval_email = "failed";
      emailProblem = "failed";
    }
    if (emailProblem) {
      const emailWarning = `The account was approved, but the approval email was NOT sent (${APPROVAL_EMAIL_PROBLEMS[emailProblem] ?? "the email could not be delivered"}). Please let the member know another way.`;
      warning = warning ? `${warning} ${emailWarning}` : emailWarning;
    }
  }

  await audit(admin, caller.userId, reactivating ? "account_reactivated" : "account_approved", memberId, details);

  revalidateAccount(memberId);
  return warning ? { ok: true, message: warning } : { ok: true };
}

/**
 * Send a pending account back to the member for changes (pending → rejected).
 * ADMIN-GATED. The counterpart of approving from the Account Approvals queue.
 *
 * Only an account that is still awaiting review can be rejected: anything else
 * (already approved, already rejected, deactivated) is refused with
 * `already_decided`, and the write is a compare-and-set on `pending`. So this
 * can never close the portal for an approved member or a working staff account
 * — deactivation is the separate, reasoned action for that.
 *
 * `note` is optional and is shared with the member: it is stored as
 * `account_review_notes` (shown on their onboarding page and carried by the
 * `trg_notify_account_status` in-app notification, migration 048) and included
 * in the email. The member can then update their registration and resubmit.
 */
export async function rejectMemberAccount(memberId: string, note?: string | null): Promise<ActionResult> {
  if (!memberId || typeof memberId !== "string") return { ok: false, error: "bad_request" };
  if (note != null && typeof note !== "string") return { ok: false, error: "bad_request" };
  const trimmedNote = (note ?? "").trim();
  if (trimmedNote.length > MAX_NOTE) {
    return { ok: false, error: "note_too_long", message: `Keep the note under ${MAX_NOTE} characters.` };
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: target } = await admin
    .from("profiles")
    .select("account_status,portal_role,email,first_name")
    .eq("id", memberId)
    .maybeSingle();
  if (!target) return { ok: false, error: "not_found" };
  // A plain admin may not change the account status of a staff account.
  if (isAdminRole(target.portal_role as string | null) && !isSuperadminRole(caller.role)) {
    return { ok: false, error: "staff_account_protected", message: STAFF_ACCOUNT_PROTECTED };
  }
  if (target.account_status !== "pending") {
    return { ok: false, error: "already_decided", message: ALREADY_DECIDED };
  }

  const { data: changed, error } = await admin
    .from("profiles")
    .update({
      account_status: "rejected",
      account_reviewed_at: new Date().toISOString(),
      account_review_notes: trimmedNote || null,
    })
    .eq("id", memberId)
    .eq("account_status", "pending")
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!changed || changed.length === 0) {
    return { ok: false, error: "already_decided", message: ALREADY_DECIDED };
  }

  // Email the member what to fix (best-effort). The real outcome is recorded
  // in the audit row and, when nothing went out, shown to the staff member.
  const to = (target.email as string | null) || null;
  const delivery: EmailResult = to
    ? await deliverEmail({
        to,
        ...accountChangesRequestedEmail({ firstName: target.first_name as string | null, note: trimmedNote }),
      })
    : { ok: false, skipped: true, reason: "no_recipient" };
  // `deliverEmail` never throws; a mocked/odd result is treated as "not sent".
  const emailed = Boolean(delivery?.ok);
  const emailStatus = emailed ? "ok" : delivery && !delivery.ok ? delivery.reason : "failed";

  await audit(admin, caller.userId, "account_rejected", memberId, {
    member_id: memberId,
    previous_status: "pending",
    note: trimmedNote || null,
    emailed,
    email_status: emailStatus,
  });

  revalidateAccount(memberId);
  if (emailed) return { ok: true };
  const why =
    emailStatus === "not_configured"
      ? "email sending is not set up on this site"
      : emailStatus === "no_recipient"
        ? "the member has no usable email address on file"
        : "the email could not be delivered";
  return {
    ok: true,
    message: `The registration was sent back for changes, but the email to the member was NOT sent (${why}). The member will see your note in the portal when they sign in.`,
  };
}

/**
 * Deactivate a member account. ADMIN-GATED.
 *
 * Two layers, in this order:
 *   1. the Supabase auth user is banned (no new sign-ins, no token refresh);
 *   2. `profiles.account_status` becomes `deactivated`, which the middleware
 *      treats like any non-approved account (the portal is closed at once, even
 *      for a session whose access token has not expired yet).
 *
 * Refuses to deactivate the caller's own account (anti self-lockout) and any
 * account that still holds a staff role: a superadmin must revoke the role
 * first (changeMemberRole), so a plain admin can never lock out another staff
 * member or a superadmin, and no account is ever "deactivated but still admin".
 * Credentials are NOT touched — suspend/expire them from the member page if the
 * deactivation should also affect the public directory / verification.
 */
export async function deactivateMemberAccount(memberId: string, reason: string): Promise<ActionResult> {
  const trimmedReason = (reason ?? "").trim();
  if (!memberId) return { ok: false, error: "bad_request" };
  if (!trimmedReason) return { ok: false, error: "reason_required" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };
  if (memberId === caller.userId) return { ok: false, error: "cannot_deactivate_self" };

  const admin = createSupabaseAdminClient();
  const { data: target } = await admin
    .from("profiles")
    .select("account_status,portal_role")
    .eq("id", memberId)
    .maybeSingle();
  if (!target) return { ok: false, error: "not_found" };
  if (isAdminRole(target.portal_role as string | null)) return { ok: false, error: "revoke_staff_role_first" };
  const previous = (target.account_status as string | null) ?? null;
  if (previous === "deactivated") return { ok: true };

  const { error: banError } = await admin.auth.admin.updateUserById(memberId, { ban_duration: BAN_FOREVER });
  if (banError) return { ok: false, error: banError.message };

  const { error } = await admin
    .from("profiles")
    .update({
      account_status: "deactivated",
      account_reviewed_at: new Date().toISOString(),
      account_review_notes: trimmedReason,
    })
    .eq("id", memberId);
  if (error) return { ok: false, error: error.message };

  await audit(admin, caller.userId, "account_deactivated", memberId, {
    member_id: memberId,
    previous_status: previous,
    reason: trimmedReason,
  });

  revalidatePath(LIST_PAGE);
  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

export type InviteMemberInput = {
  email: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
};

type InviteResult = { ok: true; memberId: string } | { ok: false; error: string };

/**
 * Create a member account and email them an invitation to set a password.
 * ADMIN-GATED.
 *
 * The auth user is created by Supabase's invite API; the `handle_new_user`
 * trigger (migration 021) creates the profile from the metadata as `pending`,
 * and — because staff vouch for a member they create themselves — the profile
 * is then marked `approved` so the invitee never meets the approval gate.
 *
 * The new account is ALWAYS a plain member: this action takes no role, so it
 * cannot be used to mint staff. (Staff access is a separate, superadmin-only
 * step.)
 */
export async function inviteMember(input: InviteMemberInput): Promise<InviteResult> {
  const email = (input?.email ?? "").trim().toLowerCase();
  const firstName = (input?.firstName ?? "").trim();
  const lastName = (input?.lastName ?? "").trim();
  const phone = (input?.phone ?? "").trim();
  if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, error: "invalid_email" };
  if (!firstName || !lastName) return { ok: false, error: "name_required" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();
  if (existing) return { ok: false, error: "already_exists" };

  const { data, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { first_name: firstName, last_name: lastName, phone: phone || null },
    // Invite links always land on the set-password page (src/lib/auth/email-link.ts).
    redirectTo: siteUrl("/auth/callback?next=/reset-password"),
  });
  const memberId = data?.user?.id;
  if (inviteError || !memberId) {
    return { ok: false, error: inviteError?.message ?? "invite_failed" };
  }

  // Pre-approve. Only the status columns are written — never portal_role.
  const { error } = await admin
    .from("profiles")
    .update({ account_status: "approved", account_reviewed_at: new Date().toISOString() })
    .eq("id", memberId);

  await audit(admin, caller.userId, "member_invited", memberId, {
    member_id: memberId,
    email,
    pre_approved: !error,
  });

  revalidatePath(LIST_PAGE);
  // The invitation went out; a failed pre-approval just leaves the account in
  // the normal approval queue, so say so instead of reporting a failed invite.
  if (error) return { ok: false, error: "invited_but_not_approved" };
  return { ok: true, memberId };
}
