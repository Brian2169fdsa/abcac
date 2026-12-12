"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { applyCertSyncPlan } from "@/lib/automation/workflows/cert-sync-apply";
import { REVOKE_REASON_MAX } from "@/lib/cert-revocation";
import { logAndMask } from "@/lib/member-safe-error";
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";
import { missedWrite, writeLanded } from "@/lib/scoped-write";

// Certification lifecycle actions for the member-detail page. Closes parity gap
// B5: admins can ISSUE a cert (issue-cert-form) but previously could not
// revoke/expire/edit/toggle-sync an existing one.
//
// Mirrors cockpit-actions.ts: every action RE-CHECKS the caller's portal_role
// server-side on the cookie-bound session (the client never carries trusted
// authorization), writes through the service-role admin client, scopes every
// write by BOTH id AND member_id, writes an admin_audit_log entry, and
// revalidates the member page. `certifications` is member-read-only
// (migration 013) but the admin RLS policy permits these admin writes.

type ActionResult = { ok: true } | { ok: false; error: string };

const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

// Statuses settable through the plain lifecycle control. 'revoked' is NOT one
// of them: revocation is destructive from the member's point of view (their
// certificate and wallet card stop being downloadable and the credential drops
// out of public verification), so it has its own action below which records a
// reason and a timestamp. Routing it through one action means a revocation can
// never be written without that stamp.
const VALID_STATUSES = ["active", "expired"] as const;
type CertStatus = (typeof VALID_STATUSES)[number];


/** Editable scalar fields on a certification (lifecycle edit, not re-issue). */
export type CertEditableFields = {
  cert_number?: string | null;
  issued_date?: string | null;
  expiration_date?: string | null;
  ic_rc_level?: string | null;
};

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

/** Normalize an editable string field: trim, and treat empty as null. */
function norm(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === "" ? null : t;
}

/**
 * Edit the lifecycle fields of an existing certification. ADMIN-GATED. Scoped
 * by id AND member_id so an admin cannot accidentally edit another member's
 * cert by passing a mismatched pair. Only cert_number, issued_date,
 * expiration_date, and ic_rc_level are editable here — re-issuing a cert
 * (cert_type / file upload) lives in issue-cert-form.
 */
export async function updateCertification(
  memberId: string,
  id: string,
  fields: CertEditableFields,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };

  // Build the patch from only the provided keys, so a partial edit leaves
  // untouched columns alone.
  const patch: Record<string, string | null> = {};
  if ("cert_number" in fields) patch.cert_number = norm(fields.cert_number);
  if ("issued_date" in fields) patch.issued_date = norm(fields.issued_date);
  if ("expiration_date" in fields) patch.expiration_date = norm(fields.expiration_date);
  if ("ic_rc_level" in fields) patch.ic_rc_level = norm(fields.ic_rc_level);
  if (Object.keys(patch).length === 0) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: changed, error } = await admin
    .from("certifications")
    .update(patch)
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/member:certification", error, ADMIN_ACTION_FAILED) };
  // No row matched: the id is stale, or it does not belong to this member. Say
  // so and audit NOTHING — a log line claiming a certification changed when it
  // did not is the one thing worse than no log line at all.
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:certification", `cert=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_updated",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, fields: patch },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * Set a certification's status to active | expired. ADMIN-GATED. Scoped by id
 * AND member_id and audited (old/new transition is recorded via the new
 * status; the page revalidates to reflect the change).
 *
 * Setting a credential back to 'active' is the REINSTATE half of revoke: it
 * clears the revocation stamp (revoked_at / revoked_reason / revoked_by) so
 * the row is current again and the public directory view — which requires both
 * status='active' AND revoked_at IS NULL (migration 062) — lets it through.
 * The credential's own history (number, dates, generated documents) is never
 * touched, so nothing is lost either way.
 *
 * 'revoked' is rejected here on purpose; use revokeCertification().
 */
export async function setCertStatus(
  memberId: string,
  id: string,
  status: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };
  if (status === "revoked") return { ok: false, error: "use_revoke_action" };
  if (!VALID_STATUSES.includes(status as CertStatus)) {
    return { ok: false, error: "bad_request" };
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: changed, error } = await admin
    .from("certifications")
    .update({ status })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/member:certification", error, ADMIN_ACTION_FAILED) };
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:certification", `cert=${id} member=${memberId}`) };
  }

  // Clearing the revocation stamp is a SECOND write on purpose. The three
  // columns arrive with migration 062, and PostgREST rejects a whole statement
  // that names a column the deployed database does not have yet — so folding
  // them into the status update above would break this long-standing control
  // on a database where 062 has not been applied. Separated and ignored on
  // failure, the status flip always lands and the stamp is cleared as soon as
  // the migration is in place.
  if (status === "active") {
    const { error: clearErr } = await admin
      .from("certifications")
      .update({ revoked_at: null, revoked_reason: null, revoked_by: null })
      .eq("id", id)
      .eq("member_id", memberId);
    if (clearErr) {
      console.error(`[cert-actions.reinstate] could not clear the revocation stamp: ${clearErr.message}`);
    }
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_status_changed",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, status, reinstated: status === "active" },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * REVOKE a certification. ADMIN-GATED, scoped by id AND member_id, audited.
 *
 * Nothing is deleted. The row keeps its credential type, number, dates and
 * generated documents and gains a revocation stamp — status='revoked' plus
 * revoked_at, the staff reason, and the admin who did it (migration 062) — so
 * the history survives and setCertStatus(memberId, id, "active") reverses it.
 *
 * Effects of the stamp, all of which follow from the status/revoked_at pair:
 *   • the public /verify and /directory pages read public.directory_credentials,
 *     which selects only status='active' AND revoked_at IS NULL, so the
 *     credential stops verifying publicly;
 *   • the credential_verification automation rule skips revoked rows, so a
 *     third party's verification request can no longer be AUTO-confirmed
 *     against a pulled credential (it escalates to a human instead);
 *   • the member's portal page stops offering the certificate and wallet-card
 *     downloads and stops showing the certificate document.
 *
 * A reason is required: a revocation with no recorded reason is not auditable.
 */
export async function revokeCertification(
  memberId: string,
  id: string,
  reason: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };
  const trimmedReason = (reason ?? "").trim();
  if (!trimmedReason) return { ok: false, error: "reason_required" };
  if (trimmedReason.length > REVOKE_REASON_MAX) return { ok: false, error: "reason_too_long" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const revokedAt = new Date().toISOString();
  const { data: changed, error } = await admin
    .from("certifications")
    .update({
      status: "revoked",
      revoked_at: revokedAt,
      revoked_reason: trimmedReason,
      revoked_by: caller.userId,
    })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/member:certification", error, ADMIN_ACTION_FAILED) };
  // A revocation that did not land must never be recorded as one: the stamp is
  // what the public /verify page and the dispute trail both read.
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:certification", `cert=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_revoked",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, reason: trimmedReason, revoked_at: revokedAt },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * Toggle a certification's sync_enabled flag. ADMIN-GATED, scoped by id AND
 * member_id, audited, revalidated.
 */
export async function toggleCertSync(
  memberId: string,
  id: string,
  enabled: boolean,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: changed, error } = await admin
    .from("certifications")
    .update({ sync_enabled: enabled })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/member:certification", error, ADMIN_ACTION_FAILED) };
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:certification", `cert=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_sync_toggled",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, sync_enabled: enabled },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * Applies a paid/under-review Certification Sync application: sets the
 * target expiration date the member's own certifications computed at
 * submission on every certification in that plan, flips sync_enabled, and
 * approves the application. Delegates to applyCertSyncPlan() — the same
 * function the automation executor (enable_cert_sync) uses — so the manual
 * and automated paths can never disagree about what "apply the sync" means.
 * ADMIN-GATED, audited, revalidates both the applications queue and (when
 * known) the member cockpit.
 */
export async function applyCertSync(applicationId: string): Promise<ActionResult> {
  if (!applicationId) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: app } = await admin
    .from("applications")
    .select("id,member_id,app_type,status,member_notes")
    .eq("id", applicationId)
    .maybeSingle();
  if (!app) return { ok: false, error: "not_found" };

  const result = await applyCertSyncPlan(admin, app);
  if (!result.ok) return { ok: false, error: result.error };

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_sync_applied",
      target_table: "applications",
      target_id: applicationId,
      details: { member_id: app.member_id, synced_cert_ids: result.appliedCertIds, target_expiration: result.targetExpiration },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath("/admin/applications");
  if (app.member_id) revalidatePath(MEMBER_PAGE(app.member_id));
  return { ok: true };
}
