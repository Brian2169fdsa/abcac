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

type ActionResult = { ok: true } | { ok: false; error: string; message?: string };

const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

// Statuses staff can set on a credential. `suspended` is read everywhere a
// credential's standing is shown (credentialStanding in lib/certifications.ts)
// and, like expired / revoked, is left out of the public directory by the
// directory_credentials view (status = 'active' only). `pending` is the
// member's self-reported state and is never set from here.
const VALID_STATUSES = ["active", "expired", "suspended", "revoked"] as const;
type CertStatus = (typeof VALID_STATUSES)[number];

const MAX_CERT_TEXT = 64;

/** A real calendar date in YYYY-MM-DD form. */
function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const invalid = (message: string): ActionResult => ({ ok: false, error: "bad_request", message });

/** The date part of a stored date / timestamp, or null. */
const day = (v: unknown): string | null => (typeof v === "string" && v ? v.slice(0, 10) : null);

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
 *
 * Dates must be real YYYY-MM-DD dates and the expiration cannot fall before
 * the issue date (checked against the stored value of whichever date is not
 * being edited). The audit entry records each changed field old → new.
 */
export async function updateCertification(
  memberId: string,
  id: string,
  fields: CertEditableFields,
): Promise<ActionResult> {
  if (!memberId || !id || !fields || typeof fields !== "object") return { ok: false, error: "bad_request" };
  for (const key of ["cert_number", "issued_date", "expiration_date", "ic_rc_level"] as const) {
    const v = fields[key];
    if (v != null && typeof v !== "string") return { ok: false, error: "bad_request" };
  }

  // Build the patch from only the provided keys, so a partial edit leaves
  // untouched columns alone.
  const patch: Record<string, string | null> = {};
  if ("cert_number" in fields) patch.cert_number = norm(fields.cert_number);
  if ("issued_date" in fields) patch.issued_date = norm(fields.issued_date);
  if ("expiration_date" in fields) patch.expiration_date = norm(fields.expiration_date);
  if ("ic_rc_level" in fields) patch.ic_rc_level = norm(fields.ic_rc_level);
  if (Object.keys(patch).length === 0) return { ok: false, error: "bad_request" };

  if ((patch.cert_number?.length ?? 0) > MAX_CERT_TEXT || (patch.ic_rc_level?.length ?? 0) > MAX_CERT_TEXT) {
    return invalid(`Keep the certificate number and IC&RC level under ${MAX_CERT_TEXT} characters.`);
  }
  if (patch.issued_date && !isIsoDate(patch.issued_date)) return invalid("The issued date is not a valid date.");
  if (patch.expiration_date && !isIsoDate(patch.expiration_date)) return invalid("The expiration date is not a valid date.");

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: current, error: readError } = await admin
    .from("certifications")
    .select("id,member_id,cert_type,cert_number,issued_date,expiration_date,ic_rc_level,status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!current) return { ok: false, error: "not_found", message: "That certification was not found for this member." };
  const before = current as Record<string, unknown>;

  // Stored dates may be timestamps; compare and record the date part.
  const stored = (key: string): string | null =>
    key === "issued_date" || key === "expiration_date" ? day(before[key]) : ((before[key] as string | null | undefined) ?? null);
  const issued = "issued_date" in patch ? patch.issued_date : stored("issued_date");
  const expires = "expiration_date" in patch ? patch.expiration_date : stored("expiration_date");
  if (issued && expires && expires < issued) {
    return invalid("The expiration date cannot be before the issued date.");
  }

  // Only what actually changes is written and audited.
  const changes: Record<string, { from: string | null; to: string | null }> = {};
  const write: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(patch)) {
    const from = stored(key);
    if (from === value) continue;
    changes[key] = { from, to: value };
    write[key] = value;
  }
  if (Object.keys(write).length === 0) return { ok: true };

  const { error } = await admin
    .from("certifications")
    .update(write)
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) {
    // certifications_type_number_key (migration 045): one number per credential type.
    if ((error as { code?: string }).code === "23505") {
      return {
        ok: false,
        error: "duplicate_cert_number",
        message: `Another ${(before.cert_type as string | null) ?? ""} certification already has number ${write.cert_number ?? ""}.`.replace(/\s+/g, " "),
      };
    }
    return { ok: false, error: error.message };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "certification_updated",
      target_table: "certifications",
      target_id: id,
      details: { member_id: memberId, cert_type: before.cert_type ?? null, fields: write, changes },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * Set a certification's status to active | expired | suspended | revoked.
 * ADMIN-GATED. Any other value is refused. Scoped by id AND member_id; the
 * audit entry records the transition (previous_status → status).
 */
export async function setCertStatus(
  memberId: string,
  id: string,
  status: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };
  if (typeof status !== "string" || !VALID_STATUSES.includes(status as CertStatus)) {
    return invalid("That is not a status a certification can be set to.");
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: current, error: readError } = await admin
    .from("certifications")
    .select("id,member_id,cert_type,status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!current) return { ok: false, error: "not_found", message: "That certification was not found for this member." };
  const before = current as { cert_type?: string | null; status?: string | null };
  const previous = before.status ?? null;
  if (previous === status) return { ok: true };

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
      details: { member_id: memberId, cert_type: before.cert_type ?? null, previous_status: previous, status },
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
  // Already approved: nothing was written this time, so there is nothing to
  // audit (the first apply wrote the real row, with the certification ids).
  if (result.alreadyApplied) return { ok: true };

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
/** Application types a NEW certificate is issued for. A renewal extends the existing one (Renewals page). */
const ISSUANCE_APP_TYPES = ["initial", "initial_certification"];
const CERT_FILE_EXT = ["pdf", "jpg", "jpeg", "png"];

const ACCOUNT_NOT_APPROVED: Record<string, string> = {
  pending: "This member's account is still pending review. Approve the account before issuing a certification.",
  rejected: "This member's account was rejected. A certification cannot be issued to it.",
  deactivated: "This member's account is deactivated. Reactivate the account before issuing a certification.",
};

const bad = (message: string): IssueResult => ({ ok: false, error: "bad_request", message });

/**
 * Issue a certification to a member (inserts an `active` certifications row).
 * ADMIN-GATED. Replaces the browser insert in issue-cert-form.tsx.
 *
 * - The member's account must be approved (profiles.account_status): a
 *   pending, rejected or deactivated account is refused.
 * - `credential` must be one of the issuable credentials, or the cert_type of
 *   the source application.
 * - `expirationDate` is required. The form suggests it from the credential's
 *   cert_schedules cycle; nothing here invents one.
 * - `sourceApplicationId`, when given, must be an APPROVED INITIAL application
 *   of THIS member, for the same credential, with no certificate issued for it
 *   yet. A renewal application is refused: renewals extend the existing
 *   credential on the Renewals page, and a second certificate would leave the
 *   member with two rows for one credential.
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
  if (!expirationDate) return bad("Enter the expiration date.");
  if (!isIsoDate(expirationDate)) return bad("The expiration date is not a valid date.");
  if (issuedDate && expirationDate < issuedDate) {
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
  const { data: member } = await admin.from("profiles").select("id,account_status").eq("id", memberId).maybeSingle();
  if (!member) return { ok: false, error: "not_found", message: "That member no longer exists." };
  const accountStatus = (member as { account_status?: string | null }).account_status ?? null;
  if (accountStatus !== "approved") {
    return {
      ok: false,
      error: "account_not_approved",
      message:
        ACCOUNT_NOT_APPROVED[accountStatus ?? ""] ??
        "This member's account is not approved. Approve the account before issuing a certification.",
    };
  }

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
    if (a.app_type === "renewal") {
      return {
        ok: false,
        error: "renewal_application",
        message:
          "That is a renewal application. A renewal extends the member's existing credential: approve it on the Renewals page (Admin → Renewals) instead of issuing a new certificate.",
      };
    }
    if (a.status !== "approved" || !ISSUANCE_APP_TYPES.includes(a.app_type ?? "")) {
      return {
        ok: false,
        error: "application_not_approved",
        message: "A certificate can only be issued for an approved initial certification application.",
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
