// ABCAC — did the write actually change anything?
//
// ── The class of defect ─────────────────────────────────────────────────────
// A PostgREST UPDATE or DELETE that matches ZERO rows is NOT an error. It
// resolves `{ data: …, error: null }`, so
//
//     const { error } = await sb.from("profiles").update(patch).eq("id", id);
//     if (!error) flash("Saved.");
//
// prints "Saved." for a write that changed nothing at all — a missing profile
// row (the handle_new_user trigger did not land), an id that is not the
// signed-in member's, or an RLS policy that declined the row. The member reads
// a confirmation, closes the page, and the preference or the detail they just
// set is simply not there.
//
// To know, the chain has to ask for the affected rows back with .select(...)
// and the caller has to COUNT them. The two zero-row shapes do not look alike:
//
//   * `.select("id")`                → `{ data: [] }`  — and `[]` IS TRUTHY,
//                                      so `if (!rows)` never fires;
//   * `.select("id").maybeSingle()`  → `{ data: null }`.
//
// rowsChanged() below answers both with one number, so a call site cannot pick
// the wrong emptiness test. It says nothing about errors: a failed query
// RESOLVES as `{ data: null, error }`, so the caller must still bind `error`
// and run it through logAndMask (CLAUDE.md: members never read Postgres text).
//
// Pure function, no Supabase, no React — so the rule is unit-tested.

/**
 * How many rows a write returned, from whatever `.select(...)` handed back.
 *
 * `null`/`undefined` (a `.maybeSingle()` that matched nothing, or a FAILED
 * query) is 0; an array is its length, so `[]` is 0 rather than truthy; a
 * single returned object is 1.
 */
export function rowsChanged(data: unknown): number {
  if (data === null || data === undefined) return 0;
  return Array.isArray(data) ? data.length : 1;
}

/** Shorthand for the only question most call sites have. */
export function writeChangedNothing(data: unknown): boolean {
  return rowsChanged(data) === 0;
}

// ── The member-facing sentences for a write that matched no row ─────────────
// Kept here beside the rule so the wording is reviewed in one place, and so a
// `"use server"` action (which may export only async functions) can import
// them instead of declaring them.

/** /account/profile — the personal-information form saved nothing. */
export const PROFILE_ROW_MISSING_ERROR =
  "We could not save your information — ABCAC has no profile on file for this sign-in. "
  + "Nothing you typed has been lost. Please contact ABCAC and we will sort it out with you.";

/** /account/settings — the directory preference was not stored. */
export const DIRECTORY_PREFERENCE_SAVE_ERROR =
  "We could not save your directory preference just now. Your listing has not changed — "
  + "please try again, and contact ABCAC if it keeps happening.";

/** /account/settings — the directory preference matched no profile row. */
export const DIRECTORY_PREFERENCE_ROW_MISSING_ERROR =
  "We could not save your directory preference — ABCAC has no profile on file for this sign-in, "
  + "so your listing has not changed. Please contact ABCAC and we will sort it out with you.";

/** /account/messages — mark-as-read did not land for every message. */
export const MESSAGES_MARK_READ_ERROR =
  "Some messages could not be marked as read just now, so they may still count towards the unread "
  + "badge. Nothing you have sent or received has been lost — refresh this page in a moment.";
