// ABCAC — member account-status helpers for the automation engine.
//
// Staff can deactivate an account (profiles.account_status = 'deactivated',
// plus an auth ban — migration 060 keeps it sticky). Automation must not bill,
// nudge, or change the credentials of a deactivated account on its own: the
// sweeps skip those members (no run is recorded, so work resumes if staff
// reactivate the account) and the rules escalate as defense in depth when a
// row is dispatched some other way.

import type { SupabaseClient } from "@supabase/supabase-js";

export const DEACTIVATED_STATUS = "deactivated";

/** Anomaly flag + summary suffix used by every rule that refuses a deactivated account. */
export const DEACTIVATED_ANOMALY = "account_deactivated";

/** `.in()` filters travel in the URL — keep id lists comfortably short. */
const ID_CHUNK = 200;

/** True when the member's account has been deactivated by staff. */
export async function isMemberDeactivated(
  admin: SupabaseClient,
  memberId: string | null | undefined,
): Promise<boolean> {
  if (!memberId) return false;
  const { data } = await admin
    .from("profiles")
    .select("id,account_status")
    .eq("id", memberId)
    .maybeSingle();
  return (data as { account_status?: string | null } | null)?.account_status === DEACTIVATED_STATUS;
}

/** Batched variant for the sweeps: which of these members are deactivated? */
export async function deactivatedMemberIds(
  admin: SupabaseClient,
  memberIds: (string | null | undefined)[],
): Promise<Set<string>> {
  const ids = Array.from(new Set(memberIds.filter((v): v is string => Boolean(v))));
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data } = await admin
      .from("profiles")
      .select("id,account_status")
      .in("id", ids.slice(i, i + ID_CHUNK))
      .eq("account_status", DEACTIVATED_STATUS);
    // Re-check the status in JS: never trust a result shape to imply the filter.
    for (const row of (Array.isArray(data) ? data : []) as { id?: string | null; account_status?: string | null }[]) {
      if (row?.id && row.account_status === DEACTIVATED_STATUS) out.add(row.id);
    }
  }
  return out;
}
