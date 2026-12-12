// ABCAC — what a staff member reads when an admin action does not go through.
//
// The admin server actions answer `{ ok: false, error }`, and the console
// prints that string. Two kinds of string were reaching the screen:
//
//   1. Raw Postgres text, from `return { ok: false, error: error.message }`.
//      A board member clicking Deny on a reciprocity request and reading
//      `new row for relation "reciprocity_requests" violates check constraint
//      "reciprocity_requests_status_check"` has been handed a stack trace.
//      Those call sites now log the detail and return ADMIN_ACTION_FAILED.
//
//   2. Machine tokens — `forbidden`, `bad_request`, `unauthorized` — rendered
//      verbatim as "Update failed: forbidden". The tokens are the right thing
//      for the action to return (they are branch names, and the tests pin
//      them), but they are not English. `adminActionMessage` translates them at
//      the point of display.
//
// Anything else — "Enter the SMT candidate reference", "Testing request not
// found", a tier gate's reason — is already a sentence written for staff and is
// passed through untouched. Those messages are the useful ones and masking them
// would be a regression.

/** Shown when an admin write fails for a reason the screen cannot improve on. */
export const ADMIN_ACTION_FAILED =
  "That change could not be saved. Please try again, and contact ABCAC if it keeps happening. The detail is in the server log.";

/**
 * Shown on a console PAGE whose read failed, in place of an empty table.
 *
 * The same swallow as the member portal, with the staff consequence reversed:
 * `const { data } = await sb.from("testing_requests")...` resolves to null on a
 * failed read, and the exam queue then printed "No testing requests yet." to
 * the one person whose job is to pre-register paid candidates with SMT. An
 * empty queue is a legitimate state, so it must not be how a failure looks.
 */
export const ADMIN_LOAD_ERROR =
  "This list could not be loaded just now, so it is showing nothing rather than everything. "
  + "Reload the page before acting on it — this is not a statement that there are no records. "
  + "The detail is in the server log.";

/** Machine tokens the admin server actions return, in staff English. */
const TOKEN_MESSAGES: Readonly<Record<string, string>> = {
  unauthorized: "You are signed out. Reload the page and sign in again.",
  forbidden: "Your access level cannot make this change. Ask an administrator.",
  bad_request: "That action could not be carried out as sent. Reload the page and try again.",
  not_escalated: "This run is no longer waiting on a decision — reload the page.",
  execute_failed: ADMIN_ACTION_FAILED,
  reject_failed: ADMIN_ACTION_FAILED,
  invalid_threshold: "Thresholds must be between 0 and 1, with auto at or above propose.",
};

/**
 * The sentence to show for an action result's `error`.
 *
 * A known token becomes its sentence; an empty or missing error becomes the
 * generic sentence; anything else is already staff-facing copy and is returned
 * as given.
 */
export function adminActionMessage(error: string | null | undefined): string {
  if (!error) return ADMIN_ACTION_FAILED;
  const token = error.trim();
  return TOKEN_MESSAGES[token] ?? token;
}

/** The tokens `adminActionMessage` knows, for tests and for callers listing them. */
export const KNOWN_ACTION_TOKENS = Object.freeze(Object.keys(TOKEN_MESSAGES));
