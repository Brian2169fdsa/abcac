/**
 * A marker for a message that was written FOR the member.
 *
 * A `catch` cannot tell a sentence we wrote ("Upload no more than 10 files.")
 * from a sentence Postgres or Supabase Storage wrote ("new row for relation
 * … violates check constraint …"). Rendering whatever landed in the catch is
 * how provider text reaches a member's screen, and CLAUDE.md forbids that.
 *
 * So a member-facing handler throws this for copy it owns, lets everything
 * else throw raw, and ends with the one line that keeps the two apart:
 *
 *   err instanceof MemberMessageError ? err.message : logAndMask(context, err)
 *
 * This is the pattern `src/components/portal-forms.tsx` established with a
 * file-local copy of this class; it lives here so a second member-facing form
 * does not need a third. (portal-forms.tsx still has its own — it is in an
 * open PR, so collapsing the two is a follow-up, not this change.)
 */
export class MemberMessageError extends Error {}
