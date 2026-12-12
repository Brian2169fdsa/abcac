import type { DigitalFormDocument } from "@/lib/digital-form-types";

/**
 * What the member is told when an edit clears a confirmation they had given.
 *
 * Changing a confirmed form un-confirms it — `setActiveAnnotations` in
 * src/components/digital-application-workspace.tsx writes
 * `completed: false, completedAt: null` on every annotation change, and
 * `applyExtractionToDocuments` does the same when a paper reading fills a form
 * in. That rule is right: a form whose content changed has not been confirmed
 * as it now stands.
 *
 * What was wrong is that it happened in silence. With both forms confirmed and
 * Submit enabled, correcting one character disabled Submit again, flipped the
 * card to "Still needs your attention" and dropped the counter from "2 of 2"
 * to "1 of 2", with nothing on screen to connect any of that to the keystroke
 * that caused it. A member watching the footer rather than the cards simply
 * found that the Submit button had stopped working.
 */
export const FORM_REOPENED_BY_EDIT =
  "You changed this form after confirming it, so its confirmation was cleared. Confirm it again before you submit your packet.";

export function hasCompletedEntry(document: DigitalFormDocument) {
  return document.annotations.some((annotation) => annotation.value.trim().length > 0);
}

export function isDigitalFormComplete(document: DigitalFormDocument) {
  return document.completed === true && hasCompletedEntry(document);
}

export function isDigitalPacketComplete(documents: DigitalFormDocument[], requiredFormKeys: string[]) {
  return requiredFormKeys.every((formKey) => {
    const document = documents.find((item) => item.formKey === formKey);
    return Boolean(document && isDigitalFormComplete(document));
  });
}

/**
 * Is this packet actually ready for the member to submit?
 *
 * A digital packet is ready when every required form is confirmed. A PAPER
 * packet is ready only once the completed form has been uploaded — the footer
 * used to read "Your packet is ready to submit." for every paper packet, even
 * an empty one with nothing attached, while `saveDigitalApplication` rejected
 * the submit with "Upload your completed paper packet before submitting it."
 * One rule for the label, the Submit button and the server action.
 */
export function isPacketReadyToSubmit(input: {
  mode: "digital" | "paper";
  documents: DigitalFormDocument[];
  requiredFormKeys: string[];
  /** A completed paper packet is already stored for this application. */
  hasPaperUpload: boolean;
}): boolean {
  if (input.mode === "paper") return input.hasPaperUpload;
  return isDigitalPacketComplete(input.documents, input.requiredFormKeys);
}

// ─────────────────────────────────────────────────────────────────────────────
// Defect D6 — an edit clears a confirmation, and the member is told
// ─────────────────────────────────────────────────────────────────────────────
//
// The three rules the workspace needs are pure functions here, not conditions
// buried in a component, so both directions can be pinned: the notice must
// appear when a confirmation really was cleared, and must NOT appear when the
// member is editing a form they had never confirmed, has re-confirmed it, or
// can no longer edit the packet at all. A notice that cries wolf teaches the
// member to ignore the one that matters.

/**
 * Would editing this form clear a confirmation the member has given?
 *
 * True only for a form that is confirmed AS IT STANDS — `isDigitalFormComplete`
 * wants `completed === true` AND at least one non-empty answer, so a stale
 * `completed` flag on an emptied form is not a confirmation to mourn.
 */
export function editClearsConfirmation(document: DigitalFormDocument | undefined | null): boolean {
  return Boolean(document && isDigitalFormComplete(document));
}

/**
 * The reopened-by-edit marker after the member presses Confirm or Reopen.
 *
 * Scoped to the form they acted on: pressing Confirm on form 2 must not wipe
 * the still-true notice sitting on form 1.
 */
export function reopenedMarkerAfterToggle(
  current: string | null,
  toggledFormKey: string,
): string | null {
  return current === toggledFormKey ? null : current;
}

/**
 * Is the "your confirmation was cleared" line still true, and still actionable?
 *
 * Three ways it stops being either: the packet locked (the member cannot
 * confirm anything now), the form is no longer in the packet, or the member has
 * re-confirmed it. Any of them and the line goes.
 */
export function showsReopenedNotice(input: {
  locked: boolean;
  reopenedFormKey: string | null;
  documents: DigitalFormDocument[];
}): boolean {
  if (input.locked || !input.reopenedFormKey) return false;
  const document = (input.documents ?? []).find((item) => item.formKey === input.reopenedFormKey);
  if (!document) return false;
  return !isDigitalFormComplete(document);
}
