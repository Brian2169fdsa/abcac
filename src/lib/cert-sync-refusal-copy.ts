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

/* ───────────────────────────────────────────────────────────────────────────
 * WHAT A SUCCESSFUL SAVE MAY SAY.
 *
 * The two registers above are both refusals. A save that RETURNS `ok: true`
 * has a third problem, and it is the worse one, because nobody goes looking:
 * the form printed its sentence from `status` alone, so a draft was told
 *
 *   "Draft saved. You can safely leave and return later."
 *
 * whatever had or had not happened on the server. A draft saved while the
 * `certifications` read was failing is stored without a plan, and the plan was
 * the only thing carrying the member's ticks — so the checkboxes came back
 * empty and the one sentence they had acted on, by closing the tab, was the
 * false one. Two things changed. The save now stores the ticked ids itself
 * (`selectedCertificationIds`), so the selection survives; and it says, in
 * `incomplete`, that the dates and the fee are not in the draft yet, instead
 * of letting the form promise that everything is.
 * ─────────────────────────────────────────────────────────────────────────── */

/** A draft that landed in full. */
export const CERT_SYNC_DRAFT_SAVED = "Draft saved. You can safely leave and return later.";

/** A submission that landed in full. */
export const CERT_SYNC_SUBMITTED =
  "Request submitted. Continue to secure payment to complete the request.";

/**
 * A draft that landed, minus the one part of it the `certifications` read was
 * going to supply.
 *
 * It opens with what IS stored, because that is the part the member is about
 * to rely on, and it names the ticks explicitly — the save writes them whether
 * or not a plan could be computed, so this is a promise the row can keep. It
 * then refuses the claim it replaces ("you can safely leave") only as far as
 * is true: the dates and the fee are not there yet. It asserts nothing about
 * the selection, for the same reason
 * CERT_SYNC_CERTIFICATIONS_UNAVAILABLE does not — the one thing this save
 * could not do is look at the selection — and it carries no figure or date,
 * because none could have been computed.
 */
export const CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN =
  "Your draft is saved, and so are the credentials you ticked. "
  + "We could not check your certifications just now, so ABCAC has not worked out the new "
  + "expiration date or the fee yet — that is not a statement about which credentials you "
  + "selected. Reload this page in a moment to see those before you submit, and contact ABCAC "
  + "if it keeps happening.";

/**
 * The one sentence a SUCCESSFUL save may print, and whether it is good news.
 *
 * A pure function rather than a branch in the form, so that both directions
 * are testable without rendering: it must produce the plain sentence for a
 * save that landed in full, and the qualified one only where the server says
 * part of it did not. `plan: null` cannot be that test — a draft with nothing
 * ticked has a null plan too, and it saved perfectly well.
 *
 * `unavailable` is the flag the refusal path already sets, and the form
 * renders it in the same amber as ./certification-sync-form.tsx's fault notice
 * and that page's own load banner. The cause
 * is the same kind of thing — a read that did not happen — and there is
 * nothing here for the member to correct, so the red refusal line would be
 * wrong; nor is it the unqualified good news the green line means. A third
 * colour would have to stand for a third kind of cause, and there is not one.
 */
export function certSyncSavedNotice(result: {
  status: "draft" | "submitted";
  incomplete?: string | null;
}): { text: string; unavailable: boolean } {
  if (result.incomplete) return { text: result.incomplete, unavailable: true };
  return {
    text: result.status === "draft" ? CERT_SYNC_DRAFT_SAVED : CERT_SYNC_SUBMITTED,
    unavailable: false,
  };
}
