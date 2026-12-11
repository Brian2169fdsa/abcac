"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { applyCertSyncPlan } from "@/lib/automation/workflows/cert-sync-apply";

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

const VALID_STATUSES = ["active", "expired", "revoked"] as const;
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
  const { error } = await admin
    .from("certifications")
    .update(patch)
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) return { ok: false, error: error.message };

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
 * Set a certification's status to active | expired | revoked. ADMIN-GATED.
 * Scoped by id AND member_id and audited (old/new transition is recorded via
 * the new status; the page revalidates to reflect the change).
 */
export async function setCertStatus(
  memberId: string,
  id: string,
  status: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };
  if (!VALID_STATUSES.includes(status as CertStatus)) {
    return { ok: false, error: "bad_request" };
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { error } = await admin
    .from("certifications")
    .update({ status })
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) return { ok: false, error: error.message };

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_status_changed",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, status },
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
  const { error } = await admin
    .from("certifications")
    .update({ sync_enabled: enabled })
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) return { ok: false, error: error.message };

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

export type IssueCertificationInput = {
  credential: string;
  certNumber?: string | null;
  icRcLevel?: string | null;
  /** ISO dates (YYYY-MM-DD). */
  issuedDate?: string | null;
  expirationDate?: string | null;
  /** Storage path of an already-uploaded certificate in `member-documents`. */
  certificatePath?: string | null;
  /** The approved application this certificate is issued for (migration 049). */
  sourceApplicationId?: string | null;
};

type IssueResult =
  | { ok: true; certificationId: string | null }
  | { ok: false; error: string; message?: string };

/** Credentials staff can issue from the form (cert_type has no CHECK — migration 045). */
const ISSUABLE_CREDENTIALS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS", "PRA"];
const ISSUANCE_APP_TYPES = ["initial", "initial_certification", "renewal"];
const CERT_FILE_EXT = ["pdf", "jpg", "jpeg", "png"];
const MAX_CERT_TEXT = 64;

/** A real calendar date in YYYY-MM-DD form. */
function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const bad = (message: string): IssueResult => ({ ok: false, error: "bad_request", message });

/**
 * Issue a certification to a member (inserts an `active` certifications row).
 * ADMIN-GATED. Replaces the browser insert in issue-cert-form.tsx.
 *
 * - `credential` must be one of the issuable credentials, or the cert_type of
 *   the source application.
 * - `sourceApplicationId`, when given, must be an APPROVED initial / renewal
 *   application of THIS member, for the same credential, with no certificate
 *   issued for it yet.
 * - `certificatePath`, when given, must be a file under `<memberId>/certs/` in
 *   the member-documents bucket (the form uploads it there before calling):
 *   the member-read storage policy is keyed on that leading folder, so a path
 *   under another member's folder is refused.
 *
 * The member's "Credential issued" notification is raised by
 * trg_notify_certification_issued (migration 048).
 */
export async function issueCertification(
  memberId: string,
  input: IssueCertificationInput,
): Promise<IssueResult> {
  if (!memberId || typeof memberId !== "string" || !input || typeof input !== "object") {
    return { ok: false, error: "bad_request" };
  }
  for (const v of [input.credential, input.certNumber, input.icRcLevel, input.issuedDate, input.expirationDate, input.certificatePath, input.sourceApplicationId]) {
    if (v != null && typeof v !== "string") return { ok: false, error: "bad_request" };
  }
  const credential = norm(input.credential);
  const certNumber = norm(input.certNumber);
  const icRcLevel = norm(input.icRcLevel);
  const issuedDate = norm(input.issuedDate);
  const expirationDate = norm(input.expirationDate);
  const certificatePath = norm(input.certificatePath);
  const sourceApplicationId = norm(input.sourceApplicationId);

  if (!credential) return bad("Select a credential.");
  if (credential.length > MAX_CERT_TEXT) return bad("Unknown credential.");
  if (!sourceApplicationId && !ISSUABLE_CREDENTIALS.includes(credential)) return bad("Unknown credential.");
  if ((certNumber?.length ?? 0) > MAX_CERT_TEXT || (icRcLevel?.length ?? 0) > MAX_CERT_TEXT) {
    return bad(`Keep the certificate number and IC&RC level under ${MAX_CERT_TEXT} characters.`);
  }
  if (issuedDate && !isIsoDate(issuedDate)) return bad("The issued date is not a valid date.");
  if (expirationDate && !isIsoDate(expirationDate)) return bad("The expiration date is not a valid date.");
  if (issuedDate && expirationDate && expirationDate < issuedDate) {
    return bad("The expiration date cannot be before the issued date.");
  }
  if (certificatePath) {
    const prefix = `${memberId}/certs/`;
    const name = certificatePath.startsWith(prefix) ? certificatePath.slice(prefix.length) : "";
    const ext = (name.split(".").pop() ?? "").toLowerCase();
    if (!/^[\w.\-]{1,200}$/.test(name) || name.includes("..") || !CERT_FILE_EXT.includes(ext)) {
      return bad("The certificate file is not valid for this member.");
    }
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: member } = await admin.from("profiles").select("id").eq("id", memberId).maybeSingle();
  if (!member) return { ok: false, error: "not_found", message: "That member no longer exists." };

  if (sourceApplicationId) {
    const { data: app } = await admin
      .from("applications")
      .select("id,member_id,app_type,cert_type,status")
      .eq("id", sourceApplicationId)
      .eq("member_id", memberId)
      .maybeSingle();
    const a = app as { app_type?: string | null; cert_type?: string | null; status?: string | null } | null;
    if (!a) {
      return { ok: false, error: "application_not_found", message: "That application does not belong to this member." };
    }
    if (a.status !== "approved" || !ISSUANCE_APP_TYPES.includes(a.app_type ?? "")) {
      return {
        ok: false,
        error: "application_not_approved",
        message: "A certificate can only be issued for an approved initial or renewal application.",
      };
    }
    if (a.cert_type !== credential) {
      return {
        ok: false,
        error: "credential_mismatch",
        message: `That application is for ${a.cert_type ?? "another credential"}, not ${credential}.`,
      };
    }
    const { data: issued } = await admin
      .from("certifications")
      .select("id")
      .eq("source_application_id", sourceApplicationId)
      .limit(1);
    if (Array.isArray(issued) && issued.length > 0) {
      return {
        ok: false,
        error: "already_issued",
        message: "A certificate has already been issued for that application.",
      };
    }
  }

  const { data: inserted, error } = await admin
    .from("certifications")
    .insert({
      member_id: memberId,
      cert_type: credential,
      cert_number: certNumber,
      ic_rc_level: icRcLevel,
      issued_date: issuedDate,
      expiration_date: expirationDate,
      certificate_url: certificatePath,
      status: "active",
      source_application_id: sourceApplicationId,
    })
    .select("id")
    .single();
  if (error) {
    // certifications_type_number_key (migration 045): one number per credential type.
    if ((error as { code?: string }).code === "23505") {
      return {
        ok: false,
        error: "duplicate_cert_number",
        message: `A ${credential} certification with number ${certNumber ?? ""} already exists.`,
      };
    }
    return { ok: false, error: error.message };
  }
  const certificationId = (inserted as { id?: string | null } | null)?.id ?? null;

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_issued",
      target_table: "certifications",
      target_id: certificationId,
      details: {
        member_id: memberId,
        cert_type: credential,
        cert_number: certNumber,
        expiration_date: expirationDate,
        source_application_id: sourceApplicationId,
        certificate_file: Boolean(certificatePath),
      },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  revalidatePath("/admin/members");
  revalidatePath("/admin/applications");
  return { ok: true, certificationId };
}
