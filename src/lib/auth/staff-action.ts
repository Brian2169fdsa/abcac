import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";

// Shared gate + audit helper for staff SERVER ACTIONS (not a "use server"
// module itself, so nothing here is callable from the browser).
//
// The gate follows the pattern of admin/requests/decide-request.ts: the caller
// is resolved with getUser() on the cookie-bound client (validated against
// Supabase Auth, never a client-supplied id or header) and their portal_role is
// re-read from `profiles` on every call. Only admin / superadmin pass.

/** What every staff action returns on failure: a stable code + text for staff. */
export type StaffActionFailure = { ok: false; error: string; message: string };

export const STAFF_ACTION_MESSAGES = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "Your account is not authorized to do that.",
  bad_request: "That request was not valid. Refresh the page and try again.",
  not_found: "That record no longer exists. The page has been refreshed.",
} as const;

export function staffFailure(error: string, message?: string): StaffActionFailure {
  return {
    ok: false,
    error,
    message: message ?? (STAFF_ACTION_MESSAGES as Record<string, string>)[error] ?? `Failed: ${error}`,
  };
}

/** Re-read the caller from the cookie session and require a staff role. */
export async function requireStaffCaller(): Promise<{ ok: true; userId: string } | StaffActionFailure> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return staffFailure("unauthorized");
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return staffFailure("forbidden");
  return { ok: true, userId: user.id };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every id these actions take is a uuid primary key. */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

/**
 * Write one admin_audit_log row with the service-role client. Best-effort: the
 * action it describes is already saved, so a failed insert is logged, not
 * returned (supabase-js reports errors, it does not throw).
 */
export async function writeStaffAudit(
  admin: AdminClient,
  entry: {
    adminId: string;
    action: string;
    targetTable: string;
    targetId: string | null;
    details: Record<string, unknown> | null;
  },
): Promise<void> {
  try {
    const { error } = await admin.from("admin_audit_log").insert({
      admin_id: entry.adminId,
      action: entry.action,
      target_table: entry.targetTable,
      target_id: entry.targetId,
      details: entry.details,
    });
    if (error) console.error(`audit log insert failed (${entry.action}):`, error);
  } catch (err) {
    console.error(`audit log insert failed (${entry.action}):`, err);
  }
}
