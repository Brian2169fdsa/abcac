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
 * `src/components/portal-forms.tsx` established the pattern with a file-local
 * copy of this class. Two classes of the same name doing the same job is the
 * drift this module exists to prevent: an `instanceof` against the wrong one
 * either masks a sentence meant for the member or leaks one that was not. So
 * portal-forms.tsx now imports this class, and every member-facing form that
 * needs the marker imports it from here rather than declaring its own.
 */
export class MemberMessageError extends Error {}
