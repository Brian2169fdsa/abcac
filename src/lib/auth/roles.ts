import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Portal access tiers. A higher tier inherits every power of the tiers below it:
 *   member     — a signed-in credential holder (own rows only)
 *   staff      — LIMITED STAFF: may open the admin console and READ the queues
 *                and member records, but may not change anything
 *   admin      — staff who manage members and review queues (full write)
 *   superadmin — the "god account" who can also mint/demote admins
 *
 * ── Why `staff` is not an admin ──────────────────────────────────────────────
 * Every mutating server action and API route gates on `isAdminRole()`, and
 * `isAdminRole()` is deliberately FALSE for staff. That is what makes the tier
 * limited: a new role that only hid buttons would be decoration, so the tier is
 * defined by what the server refuses, not by what the UI draws. Reads are
 * enforced in the database too — migration 059 adds `public.is_staff()` and
 * SELECT-only RLS policies, so a staff session cannot write even if it talks to
 * PostgREST directly with its own token.
 *
 * Adding a tier here does NOT widen any existing gate: `isAdminRole` keeps its
 * exact `admin | superadmin` membership, so staff is locked out of every
 * existing write path by construction.
 */
export type PortalRole = "member" | "staff" | "admin" | "superadmin";

const RANK: Record<PortalRole, number> = {
  member: 0,
  staff: 1,
  admin: 2,
  superadmin: 3,
};

const LABEL: Record<PortalRole, string> = {
  member: "Member",
  staff: "Limited staff",
  admin: "Admin",
  superadmin: "Superadmin",
};

/** Human-readable label for a role. */
export function roleLabel(role: PortalRole): string {
  return LABEL[role];
}

/** Numeric rank: member 0 < admin 1 < superadmin 2. */
export function roleRank(role: PortalRole): number {
  return RANK[role];
}

/** True when `role` is at least as privileged as `min`. */
export function isAtLeast(role: PortalRole, min: PortalRole): boolean {
  return roleRank(role) >= roleRank(min);
}

/** True only for the superadmin "god account" tier. */
export function isSuperadmin(role: PortalRole): boolean {
  return role === "superadmin";
}

/** True for admin OR superadmin (superadmins keep every admin power). */
export function isAdmin(role: PortalRole): boolean {
  return isAtLeast(role, "admin");
}

/**
 * Null-safe predicate for RAW database values (`portal_role` is `string | null`).
 * True for "admin" OR "superadmin" so superadmins are never accidentally
 * excluded by an exact `=== "admin"` comparison. Use this at every admin gate.
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "superadmin";
}

/** Null-safe predicate for raw DB values: true only for the superadmin tier. */
export function isSuperadminRole(role: string | null | undefined): boolean {
  return role === "superadmin";
}

/**
 * Null-safe predicate for raw DB values: may this role OPEN the admin console
 * and read its queues? True for staff, admin and superadmin.
 *
 * Use this ONLY for entry and for read-only rendering. Never use it to gate a
 * write — writes gate on `isAdminRole`, which excludes staff.
 */
export function isStaffRole(role: string | null | undefined): boolean {
  return role === "staff" || role === "admin" || role === "superadmin";
}

/** True for the limited-staff tier exactly (not admin, not superadmin). */
export function isLimitedStaffRole(role: string | null | undefined): boolean {
  return role === "staff";
}

/** Every assignable tier, least privileged first. */
export const ASSIGNABLE_ROLES: PortalRole[] = ["member", "staff", "admin", "superadmin"];

/** True when `value` is one of the four known tiers. */
export function isPortalRole(value: unknown): value is PortalRole {
  return (
    value === "member" || value === "staff" || value === "admin" || value === "superadmin"
  );
}

/**
 * Does moving a profile to `next` hand it powers it does not already have —
 * i.e. is this a PRIVILEGE ESCALATION that a human must confirm first?
 *
 * True whenever the new tier can write (admin or superadmin) and is strictly
 * above the current one. Granting admin, granting superadmin, and promoting a
 * limited-staff account to admin all qualify. Demotions and sideways moves do
 * not: taking power away is the safe direction and must never be slowed down.
 *
 * `changeMemberRole` requires an explicit confirmation flag whenever this is
 * true, so the guard holds server-side and not merely in the dialog.
 */
export function isPrivilegeEscalation(
  current: string | null | undefined,
  next: PortalRole,
): boolean {
  if (!isAdminRole(next)) return false;
  const from = isPortalRole(current) ? roleRank(current) : -1;
  return roleRank(next) > from;
}

/** One plain sentence naming what a role change hands over, for the confirm step. */
export function escalationWarning(next: PortalRole): string {
  if (next === "superadmin") {
    return "Superadmin can change anyone's role, including yours, and can turn off automation. This is the highest level of access.";
  }
  if (next === "admin") {
    return "Admin can edit member records, issue and revoke credentials, refund payments, and approve accounts.";
  }
  return "";
}

/**
 * Thin server helper: reads the signed-in user's portal_role.
 * Returns "member" when there is no session or no profile row, so callers can
 * treat the result as least-privilege by default. All decision logic lives in
 * the pure helpers above so it stays unit-testable without a DB.
 */
export async function getPortalRole(supabase: SupabaseClient): Promise<PortalRole> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "member";

  const { data } = await supabase
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .single();

  const role = data?.portal_role;
  return isPortalRole(role) ? role : "member";
}
