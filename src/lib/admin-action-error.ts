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

/**
 * Machine tokens the admin server actions return, in staff English.
 *
 * Grouped by what the staff member is actually being told, because the right
 * reaction differs and the groups must not be allowed to blur into each other:
 *
 *   • a refusal or a bad request is something they can act on;
 *   • a LOST RACE is not their mistake at all — somebody else got there first
 *     and nothing was written, so the sentence has to say that rather than
 *     imply they did something wrong;
 *   • one of these is not a failure in the first place but an instruction
 *     pointing at the control they should have used.
 *
 * Only tokens that can actually reach a staff screen belong here. A token an
 * API route answers to a `fetch` caller is a machine-readable contract and is
 * correct as a token; translating those would be a regression.
 */
const TOKEN_MESSAGES: Readonly<Record<string, string>> = {
  // ── Session and access ─────────────────────────────────────────────────────
  unauthorized: "You are signed out. Reload the page and sign in again.",
  forbidden: "Your access level cannot make this change. Ask an administrator.",
  cannot_change_self:
    "You cannot change your own access level. Ask another administrator to make this change.",
  confirmation_required:
    "This change has to be confirmed before it is saved. Confirm it and try again.",

  // ── The request itself was not usable ──────────────────────────────────────
  bad_request: "That action could not be carried out as sent. Reload the page and try again.",
  bad_args: "The console sent an incomplete instruction for this run. Reload the page and try again.",
  bad_state:
    "This record is not in a state this action can work from. Open it, check where it stands, then retry.",
  no_fields: "Nothing on the form was changed, so there was nothing to save. Edit a field first.",
  no_staged_action:
    "This run has no stored action to carry out, so there is nothing to approve. Reject it and contact ABCAC.",
  no_plan:
    "This application has no saved sync plan to apply. Run the review again before applying it.",
  missing_ceu_id: "This run no longer names the CEU record it was about. Reload the queue.",
  missing_invoice_id: "This run no longer names the invoice it was about. Reload the queue.",

  // ── The database did not answer ────────────────────────────────────────────
  // Distinct from `not_found` on purpose. supabase-js resolves a failed query,
  // so a read that did not answer used to arrive looking like a row that is
  // not there, and staff were told the record had been deleted. This sentence
  // must never say the record is missing: nobody knows whether it is.
  read_failed:
    "ABCAC's database did not answer when this run looked the record up, so nothing was written. Nothing has changed. Try again in a minute, and tell the ABCAC office if it keeps happening.",
  // The same distinction turned on the CALLER rather than the record. A
  // `profiles` read that did not answer left the role null, and every admin
  // action then answered `forbidden` — telling an administrator their own
  // access level was too low, and sending them to ask somebody else. The
  // action still fails closed; only the sentence changes, because the staff
  // member's next step is to retry, not to go and find a colleague.
  role_check_failed:
    "ABCAC's database did not answer when this action checked your access level, so nothing was written. This is not a statement that your access is too low. Try again in a minute, and tell the ABCAC office if it keeps happening.",

  // ── Nothing there to act on ────────────────────────────────────────────────
  not_found: "That record is no longer there. Reload the page.",
  invoice_not_found: "That invoice is no longer there. Reload the page.",

  // ── Lost races: somebody else got there first, and nothing was written ─────
  // These are not failures of the person reading them. Each one says what
  // happened and sends them to look rather than to retry blindly.
  state_moved:
    "Somebody else changed this record first, so nothing was written. Reload the page to see where it stands now.",
  certifications_changed:
    "This member's certifications changed after the plan was drawn up, so nothing was written. Review the application again.",
  already_claimed:
    "Another staff member picked this up first, so nothing was written. Reload the page to see what they did.",
  not_pending:
    "This run is no longer waiting for approval — somebody else has decided it already. Reload the page.",
  not_escalated: "This run is no longer waiting on a decision — reload the page.",
  invoice_not_payable:
    "This invoice is no longer payable — its status has already moved on. Reload the page.",

  // ── An instruction, not a failure ──────────────────────────────────────────
  use_revoke_action:
    "Revoking a certification is a separate step, because it has to record a written reason. Use Revoke instead of the status control.",

  // ── What was typed, and the limits on it ───────────────────────────────────
  reason_required: "Enter a reason — it is saved with the change.",
  reason_too_long: "That reason is too long to save. Shorten it and try again.",
  // The two below are translated from Postgres's SQLSTATE at the write, not
  // from a length check before it, because the columns behind them carry no
  // limit this code could check: see billing-actions.ts. Each names the one
  // field at its site that can cause it, so the sentence can say what to do.
  amount_too_large: "That amount is too large to save. Enter a smaller amount.",
  invalid_date:
    "That date could not be read. Enter it as a calendar date — 2027-03-31 for the 31st of March 2027 — and try again.",
  cannot_link_self: "A member cannot supervise themselves. Choose a different person.",
  invalid_threshold: "Thresholds must be between 0 and 1, with auto at or above propose.",

  // ── Payments and email a run could not get past ────────────────────────────
  unverified_payment:
    "This payment has not been verified against Stripe, so the run was held. Check the payment in Finance first.",
  no_certification_to_print:
    "There is no certification on this member to print, so the run was held. Issue the certification first.",
  invalid_recipient:
    "The email address on this record cannot be sent to. Correct it on the member's profile, then retry.",
  email_not_configured:
    "Email sending is not configured on this deployment, so nothing was sent. Contact ABCAC.",
  resend_unreachable:
    "The email provider could not be reached, so nothing was sent. Try again shortly.",

  // ── Failures the screen cannot improve on ──────────────────────────────────
  execute_failed: ADMIN_ACTION_FAILED,
  reject_failed: ADMIN_ACTION_FAILED,
  planner_failed: ADMIN_ACTION_FAILED,
};

/**
 * A bare snake_case identifier — `bad_args`, `state_moved`, `forbidden` — and
 * nothing else. Anything with a space, a capital or punctuation in it is prose.
 */
const BARE_TOKEN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

/**
 * The sentence to show for an action result's `error`.
 *
 * A known token becomes its sentence. An empty or missing error becomes the
 * generic sentence. Anything that is NOT a bare token is already staff-facing
 * copy — a tier gate's reason, "Testing request not found" — and is returned
 * exactly as given; masking a written sentence would be the worse regression,
 * so this is deliberately not a whitelist over messages.
 *
 * A bare token that is NOT in the map is the defect this module exists to fix,
 * so it gets the generic sentence rather than being printed. New branch names
 * appear in the actions all the time, and "Update failed: bad_args" is never
 * the right thing to put in front of a board member.
 */
export function adminActionMessage(error: string | null | undefined): string {
  if (!error) return ADMIN_ACTION_FAILED;
  const token = error.trim();
  if (!token) return ADMIN_ACTION_FAILED;
  const known = TOKEN_MESSAGES[token];
  if (known) return known;
  return BARE_TOKEN.test(token) ? ADMIN_ACTION_FAILED : token;
}

/** The tokens `adminActionMessage` knows, for tests and for callers listing them. */
export const KNOWN_ACTION_TOKENS = Object.freeze(Object.keys(TOKEN_MESSAGES));
