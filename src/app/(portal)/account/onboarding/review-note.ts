/**
 * profiles.account_review_notes is a staff field. The member may see it in
 * exactly one situation: their registration was sent back (`account_status =
 * 'rejected'`), where it is the reason they need to fix and resubmit — the same
 * text the rejection email already sent them. For every other status (pending,
 * deactivated, approved, …) it is internal and must never reach the browser.
 */
export function memberVisibleReviewNote(
  profile: { account_status?: string | null; account_review_notes?: string | null } | null | undefined,
): string | null {
  if (!profile || profile.account_status !== "rejected") return null;
  const note = typeof profile.account_review_notes === "string" ? profile.account_review_notes.trim() : "";
  return note || null;
}
