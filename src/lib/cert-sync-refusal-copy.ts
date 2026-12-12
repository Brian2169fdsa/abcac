/* ───────────────────────────────────────────────────────────────────────────
 * CERTIFICATION SYNC — what the save path may tell a member, and why.
 *
 * `saveCertificationSync` refuses a submission in one of two registers, and a
 * member has to be able to tell them apart:
 *
 *   a REFUSAL  — something about their form or their record is the reason, and
 *                the sentence names what to do. "Select at least two of your
 *                active certifications to synchronize."
 *   a FAULT    — a read or a write did not happen, so ABCAC knows nothing about
 *                the reason. The sentence must name no action of theirs.
 *
 * Until now the save path printed a refusal for a fault. supabase-js RESOLVES
 * a failed query — `{ data: null, error }`, nothing thrown, so an enclosing
 * try/catch never sees it either, and a failed select yields `data: null`, NOT
 * `[]`. `const { data: certs } = await …` plus `certs ?? []` turned an
 * unreadable `certifications` table into an empty selection, buildCertSyncPlan
 * refused it, and a member who had just ticked three credentials was told to
 * select at least two. They select them again; it fails again. One read later,
 * a lookup that failed was reported as "Certification Sync request not found."
 *
 * The copy lives here rather than beside the reads because a "use server"
 * module may export only async functions, and rather than in
 * src/lib/member-safe-error.ts because that module's exports are deliberately
 * surface-agnostic ("your work", "your saved packet") — these two have to name
 * the specific thing that could not be checked in order not to re-make the
 * claim they replace. Same reasoning, and the same shape, as
 * src/lib/signer-invitation.ts, which separates "we could not look up that
 * signer invitation" from "that signer invitation is not on your application".
 *
 * Importing it from src/lib rather than src/lib/cert-sync.ts also keeps these
 * server-save sentences out of the public sync calculator's client bundle.
 * ─────────────────────────────────────────────────────────────────────────── */

/**
 * The `certifications` read failed.
 *
 * It refuses the replaced claim by name, because the member has just been
 * turned away from a form they filled in correctly and "select at least two"
 * is the plausible reading of any refusal here. It names no next action over
 * the selection: the one thing this save could not do is look at the selection.
 */
export const CERT_SYNC_CERTIFICATIONS_UNAVAILABLE =
  "We could not check your certifications just now, so this request has not been submitted. "
  + "That is not a statement about which credentials you selected, or about what ABCAC holds for you "
  + "— your selection is still on this page. "
  + "Please try again in a moment, and contact ABCAC if it keeps happening.";

/**
 * The saved-request lookup failed. "Not found" would be a claim about the
 * member's own record, made by the one code path that could not read it.
 */
export const CERT_SYNC_REQUEST_UNAVAILABLE =
  "We could not open your saved Certification Sync request just now, so nothing has been changed. "
  + "That is not a statement that it is gone — your request and everything in it are still on your record. "
  + "Please try again in a moment, and contact ABCAC if it keeps happening.";

/**
 * The read SUCCEEDED and the member's selection genuinely cannot be synced.
 * Kept here beside the fault copy so that an edit to either one sees both, and
 * so the test can prove this one is still returned where it is true. The
 * wording is the save path's own; buildCertSyncPlan has its own, narrower
 * sentence for a selection it was actually given.
 */
export const CERT_SYNC_SELECT_TWO =
  "Select at least two of your active certifications to synchronize.";

/** The read succeeded and found no such request on this member's account. */
export const CERT_SYNC_REQUEST_NOT_FOUND = "Certification Sync request not found.";
