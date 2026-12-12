"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { describeError } from "@/lib/member-safe-error";
import { writeLanded } from "@/lib/scoped-write";

// ADMIN-GATED: tie a pending signup to the legacy roster record it matches, by
// stamping legacy_members.claimed_by / claimed_at.
//
// WHY THIS EXISTS. Only the invite scripts ever wrote claimed_by, so a legacy
// credential holder who found the portal and signed up themselves stayed
// "Account: None" on the Legacy page for ever — and, worse, stayed in the
// invite scripts' queue (they select `claimed_by IS NULL`), which would create a
// SECOND account for a person who already had one. Linking is the staff action
// that closes that loop, and it is deliberate rather than automatic: a name-only
// match can be the wrong Brian Reinhart, so a human picks the record.
//
// One legacy row links to one profile. A person holding several credentials has
// several rows, so staff link each one; a row already linked to a different
// account is refused rather than moved, since that would silently unclaim
// somebody else's credential.

type LinkResult = { ok: true } | { ok: false; error: string };

export async function linkLegacyRecord(memberId: string, legacyRecordId: string): Promise<LinkResult> {
  if (!memberId || !legacyRecordId) return { ok: false, error: "bad_request" };

  // 1. Admin gate on the cookie-bound session — never trust the client.
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: caller } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminRole(caller?.portal_role)) return { ok: false, error: "forbidden" };

  // 2. The row must exist and must not already belong to a different account.
  const admin = createSupabaseAdminClient();
  const { data: record, error: readError } = await admin
    .from("legacy_members")
    .select("id,claimed_by")
    .eq("id", legacyRecordId)
    .maybeSingle();
  if (readError) {
    console.error(`[admin/approvals:link-legacy:read] ${describeError(readError)}`);
    return { ok: false, error: "lookup_failed" };
  }
  if (!record) return { ok: false, error: "record_not_found" };
  if (record.claimed_by && record.claimed_by !== memberId) {
    return { ok: false, error: "already_claimed" };
  }
  if (record.claimed_by === memberId) return { ok: true };

  // 3. Link it.
  const { data: linked, error: updateError } = await admin
    .from("legacy_members")
    .update({ claimed_by: memberId, claimed_at: new Date().toISOString() })
    .eq("id", legacyRecordId)
    .is("claimed_by", null)
    .select("id");
  if (updateError) {
    console.error(`[admin/approvals:link-legacy:update] ${describeError(updateError)}`);
    return { ok: false, error: "link_failed" };
  }
  // `.is("claimed_by", null)` is the guard that stops this from unclaiming
  // somebody else's credential, and it is the step between the read above and
  // this write that it protects. Losing that race matches ZERO rows and is not
  // a database error, so without this branch the record went to a different
  // account while staff were told it went to this one — and an audit row said
  // so too. The second claimant reads already_claimed, same as if the read had
  // caught it.
  if (!writeLanded(linked)) return { ok: false, error: "already_claimed" };

  // 4. Audit trail. Ids only — a member's email never goes into a log line.
  try {
    await admin.from("admin_audit_log").insert({
      admin_id: user.id,
      action: "legacy_record_linked",
      target_table: "legacy_members",
      target_id: legacyRecordId,
      details: { member_id: memberId },
    });
  } catch {
    /* best-effort — the link itself is committed */
  }

  revalidatePath("/admin/approvals");
  revalidatePath("/admin/legacy");
  return { ok: true };
}
