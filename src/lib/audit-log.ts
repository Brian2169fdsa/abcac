// ABCAC — admin_audit_log read helpers (workstream G).
//
// WHY THE FOREIGN KEY IS NAMED IN THE SELECT. `admin_audit_log` has TWO
// foreign keys into `profiles`:
//
//   admin_id    UUID REFERENCES public.profiles(id)                      -- 002_admin_portal.sql
//   approved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL   -- 032_audit_log_automation_columns.sql
//
// Both are declared inline with no CONSTRAINT name, so Postgres generated the
// default names `admin_audit_log_admin_id_fkey` and
// `admin_audit_log_approved_by_fkey`. With two candidate relationships an
// unqualified PostgREST embed — `select=*,profiles(first_name)` — cannot pick
// one and the whole query fails with
//
//   "Could not embed because more than one relationship was found for
//    'admin_audit_log' and 'profiles'"
//
// which is why the audit pages rendered empty. Naming the constraint with the
// `profiles!<fk>(...)` hint disambiguates it. The hint is stripped from the
// response, so the embedded row still arrives under the `profiles` key.
//
// NULL admin_id. `admin_id` is nullable: automation writes rows with
// actor_type 'system'/'agent' and no admin, and a purge can clear the column on
// rows whose admin profile is gone. A null FK makes PostgREST return
// `profiles: null` — the row is still returned, so the only requirement is that
// the label never assumes a profile is there. auditActorLabel handles that.

/** The real constraint backing admin_audit_log.admin_id → profiles.id. */
export const ADMIN_AUDIT_ADMIN_FK = "admin_audit_log_admin_id_fkey";

/** The sibling FK (admin_audit_log.approved_by → profiles.id) that makes a bare embed ambiguous. */
export const ADMIN_AUDIT_APPROVER_FK = "admin_audit_log_approved_by_fkey";

/** Columns of the acting admin's profile that the audit views render. */
export const AUDIT_ADMIN_PROFILE_COLUMNS = "first_name,last_name,email";

/**
 * `select` string for an audit-log read that joins the acting admin's profile.
 * Always use this rather than spelling out `profiles(...)`, which is ambiguous.
 */
export const AUDIT_LOG_SELECT =
  `*, profiles!${ADMIN_AUDIT_ADMIN_FK}(${AUDIT_ADMIN_PROFILE_COLUMNS})` as const;

export interface AuditProfile {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}

/** An audit row as far as actor labelling is concerned. */
export interface AuditActorRow {
  admin_id?: string | null;
  actor_type?: string | null;
  profiles?: AuditProfile | AuditProfile[] | null;
}

/**
 * PostgREST returns a to-one embed as an object, but some client/typegen
 * combinations hand it back as a one-element array. Accept both.
 */
export function pickAuditProfile(
  profiles: AuditProfile | AuditProfile[] | null | undefined,
): AuditProfile | null {
  if (!profiles) return null;
  if (Array.isArray(profiles)) return profiles[0] ?? null;
  return profiles;
}

/** "Ada Lovelace (ada@x.com)" / "Ada Lovelace" / "ada@x.com", or null if the profile is empty. */
export function auditProfileLabel(
  profiles: AuditProfile | AuditProfile[] | null | undefined,
  { withEmail = false }: { withEmail?: boolean } = {},
): string | null {
  const p = pickAuditProfile(profiles);
  if (!p) return null;
  const name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
  if (withEmail && name && p.email) return `${name} (${p.email})`;
  return name || p.email || null;
}

/**
 * Who took the action, for the "Admin"/"Actor" column. Rows with a null
 * `admin_id` — automation, or an admin whose profile was purged — must still
 * render something a person can read, never a blank cell or a crash.
 */
export function auditActorLabel(
  row: AuditActorRow,
  { withEmail = false }: { withEmail?: boolean } = {},
): string {
  const label = auditProfileLabel(row.profiles, { withEmail });
  if (label) return label;
  if (row.actor_type === "system") return "System";
  if (row.actor_type === "agent") return "Agent";
  // A human action whose admin profile is gone (or was never recorded).
  if (row.admin_id) return "Admin (profile unavailable)";
  return "Unattributed";
}
