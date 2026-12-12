// ABCAC — did that scoped write actually land, and what do we say if it did not?
//
// ── The defect ──────────────────────────────────────────────────────────────
// A PostgREST UPDATE (or DELETE) that matches ZERO rows is not an error.
//
//   const { error } = await admin
//     .from("certifications")
//     .update(patch)
//     .eq("id", id)
//     .eq("member_id", memberId);
//   if (error) return { ok: false, … };
//   // → `error` is null whether one row changed or none did.
//
// So every caller that reported success from `!error` alone told a human the
// record had moved when it may not have. On a SCOPED write — one carrying an
// `.eq()` on an ownership or status column, not just the primary key — a
// zero-row match is routine rather than hypothetical:
//
//   • the id is stale (the row was deleted or reassigned since the page loaded);
//   • the member_id does not match the id (a mismatched pair);
//   • a status precondition changed underneath — the compare-and-set LOST, which
//     is the whole reason the `.eq("status", …)` is in the statement;
//   • an RLS policy refused the write. This is the one that bites hardest: a
//     SELECT-only role's UPDATE is not rejected, it simply matches nothing, so
//     the browser reads back `{ error: null }` and the screen says "Saved".
//
// Each of those is exactly the case the scoping exists to catch, and each one
// passed silently. Worse, several of those call sites then wrote an
// `admin_audit_log` row recording the change. An audit log that records changes
// which did not happen is worse than one that records nothing, because it is the
// thing you consult when someone disputes a certification's status.
//
// ── The fix ─────────────────────────────────────────────────────────────────
// Ask the write to return what it touched (`.select("id")`), read the row count
// with `writeLanded()`, and when nothing came back say so and write no audit
// row. A zero-row match is NOT a database error, so the honest answer is
// neither the success path nor `ADMIN_ACTION_FAILED`: it is its own branch, with
// its own sentence, named here so a test can pin it.

/** Shown to STAFF when a scoped admin write matched no row. */
export const ADMIN_WRITE_MISSED =
  "Nothing was saved — that record could not be found, or it had already changed. Reload the page to see where it stands, then try again.";

/** Shown to a MEMBER when a scoped write on their own record matched no row. */
export const MEMBER_WRITE_MISSED =
  "We could not save that change — the record could not be found, or it had already changed. Refresh this page to see where it stands, then try again.";

/**
 * How many rows a write returned, from the `data` of a `.select()`-ed
 * update/delete.
 *
 * `null` and `undefined` read as ZERO, which is the opposite of the reading in
 * `checkout-settle.ts`'s own `rowCount`, and deliberately so. Both biases are
 * chosen by what the caller does next:
 *
 *   • there, an under-count would SKIP a staff task for a seat that really was
 *     paid for, and an over-count at worst opens a duplicate task a human
 *     closes, so "something changed" is the harmless reading;
 *   • here, an over-count writes an AUDIT ROW for a change that did not happen,
 *     while an under-count tells staff to reload a page whose record is in fact
 *     already correct. The audit log is the record a certification body is
 *     answerable for, so "nothing changed" is the harmless reading.
 *
 * In practice supabase-js resolves a non-error `.select()` to an array, so the
 * two readings only ever diverge if a client or deploy stopped returning the
 * representation at all.
 */
export function writtenRowCount(data: unknown): number {
  if (data === null || data === undefined) return 0;
  if (Array.isArray(data)) return data.length;
  // A single object — a chain that ended in `.maybeSingle()`/`.single()`.
  return 1;
}

/** True when a `.select()`-ed write reports at least one affected row. */
export function writeLanded(data: unknown): boolean {
  return writtenRowCount(data) > 0;
}

/**
 * Log the missed write under `context` and return the sentence to show.
 *
 * Shaped like `logAndMask` in `member-safe-error.ts` so a call site can write
 * `return { ok: false, error: missedWrite(…) }` and cannot accidentally invent
 * its own copy. `what` identifies the row by ID ONLY — never a member's name or
 * email, the same rule the legacy-link audit trail already follows.
 */
export function missedWrite(
  context: string,
  what: string,
  message: string = ADMIN_WRITE_MISSED,
): string {
  console.error(`[${context}] scoped write matched no row (${what}) — nothing was saved, nothing audited`);
  return message;
}
