"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { sendApprovalCredentialsEmail } from "@/app/(admin)/admin/approvals/approve-account";

// Member-directory actions for staff: approve / reactivate an account,
// deactivate one, and invite (pre-provision) a new member.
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

type ActionResult = { ok: true } | { ok: false; error: string };

const LIST_PAGE = "/admin/members";
const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

/** Supabase has no "ban forever"; ~100 years is the documented idiom. */
const BAN_FOREVER = "876000h";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

/**
 * Approve a member account (pending / rejected → approved), or reactivate a
 * deactivated one. ADMIN-GATED.
 *
 * Mirrors the Account Approvals queue (components/admin/account-approval-
 * actions.tsx): on a first approval the member's self-reported `pending`
 * certifications become `active` and the "you're approved" email is sent. A
 * REACTIVATION only lifts the sign-in ban and restores the status — it never
 * touches certifications. The in-app notification is raised by the
 * `trg_notify_account_status` DB trigger (migration 048).
 */
export async function approveMemberAccount(memberId: string): Promise<ActionResult> {
  if (!memberId) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: target } = await admin
    .from("profiles")
    .select("account_status")
    .eq("id", memberId)
    .maybeSingle();
  if (!target) return { ok: false, error: "not_found" };
  const previous = (target.account_status as string | null) ?? null;
  if (previous === "approved") return { ok: true };

  const reactivating = previous === "deactivated";
  if (reactivating) {
    // Lift the auth-level ban first: if that fails the account stays
    // consistently deactivated rather than "approved but unable to sign in".
    const { error: unbanError } = await admin.auth.admin.updateUserById(memberId, { ban_duration: "none" });
    if (unbanError) return { ok: false, error: unbanError.message };
  }

  const { error } = await admin
    .from("profiles")
    .update({
      account_status: "approved",
      account_reviewed_at: new Date().toISOString(),
      account_review_notes: null,
    })
    .eq("id", memberId);
  if (error) return { ok: false, error: error.message };

  if (!reactivating) {
    await admin.from("certifications").update({ status: "active" }).eq("member_id", memberId).eq("status", "pending");
    try {
      await sendApprovalCredentialsEmail(memberId);
    } catch {
      /* best-effort — the approval is already saved */
    }
  }

  await audit(admin, caller.userId, reactivating ? "account_reactivated" : "account_approved", memberId, {
    member_id: memberId,
    previous_status: previous,
  });

  revalidatePath(LIST_PAGE);
  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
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

  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const { data, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { first_name: firstName, last_name: lastName, phone: phone || null },
    redirectTo: `${origin}/auth/callback?next=/reset-password`,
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
