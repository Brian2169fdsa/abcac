/**
 * When a half-filled application packet should save itself.
 *
 * THE DEFECT THIS EXISTS FOR
 *   The digital packet is between 93 and 195 fields depending on the
 *   credential, and until now NOTHING was written until the member pressed
 *   "Save draft". A closed laptop, a dead battery, a session that expired, a
 *   stray back-gesture on a phone — any of them threw the lot away, and the
 *   member had no way to know that was the deal. It is the worst failure in the
 *   application flow because it is silent, total and entirely ours.
 *
 * WHY THE DECISION LIVES HERE AND NOT IN THE COMPONENT
 *   `DigitalApplicationWorkspace` is a client component with nineteen pieces of
 *   state and no test harness that can render it (the repo's vitest runs in the
 *   node environment, with no jsdom and no react-testing-library). A timer
 *   buried in a `useEffect` there would be untestable, so every rule an
 *   autosave has to get right is a pure function in this file, and the
 *   component is left with the plumbing. The component's own wiring is pinned
 *   by source-text assertions in tests/packet-autosave.test.ts.
 *
 * THE RULES, AND WHY EACH ONE IS A BUG IF DROPPED
 *   1. NEVER AUTOSAVE A PACKET THAT IS NOT A DRAFT. `saveDigitalApplication`
 *      takes the status to write. An autosave firing on a submitted packet
 *      would write `status: "draft"` and silently un-submit an application
 *      that ABCAC is already reviewing. This is the one that would do real
 *      damage, so it is the first condition and it is tested in both
 *      directions.
 *   2. NEVER AUTOSAVE AN EMPTY PACKET. Saving before the member has typed
 *      anything would create an empty `applications` row for everyone who so
 *      much as opened the page, and the staff queue would fill with ghosts.
 *   3. NEVER AUTOSAVE WHILE A SAVE IS IN FLIGHT. The first save of a packet
 *      has no id yet and the server creates the row; two of those racing
 *      create two rows and the member ends up editing one of them.
 *   4. NEVER AUTOSAVE OVER AN EXPLICIT ACTION. While the member is pressing
 *      Save draft, Submit, Upload or Invite, the component is mid-flight on
 *      something it told them about; an autosave landing in the middle would
 *      compete for the same row and overwrite its own result message.
 *   5. ONLY WHEN SOMETHING CHANGED. A snapshot comparison, not a dirty flag:
 *      a flag set by every keystroke handler is a flag that the next handler
 *      forgets to set. Typing a character and deleting it again leaves the
 *      packet identical, and saving it would be a write and a "Saved just now"
 *      that mean nothing.
 *   6. NOT MORE OFTEN THAN THE MINIMUM GAP. The member types continuously;
 *      without a floor this is one write per keystroke-pause for twenty
 *      minutes.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 *   It does not decide that an autosave FAILURE should block the member, and it
 *   does not touch `status`. A failed autosave leaves every answer in React
 *   state exactly where it was; the member is told quietly that we have not
 *   managed to save yet, and Save draft still works. Autosave is a safety net
 *   under the explicit save, never a replacement for it.
 */

import type { DigitalFormDocument } from "./digital-form-types";

/** How long after the last change an autosave waits. Long enough that typing a
 *  sentence is one save, short enough that a closed laptop costs a sentence. */
export const AUTOSAVE_IDLE_MS = 4000;

/** The floor between two autosaves, however much is typed in between. */
export const AUTOSAVE_MIN_GAP_MS = 20000;

/** The statuses an autosave may write to. Anything else is ABCAC's copy now. */
export const AUTOSAVE_EDITABLE_STATUSES: readonly (string | null)[] = [null, "draft"];

export const AUTOSAVE_SAVING = "Saving your answers…";
export const AUTOSAVE_SAVED = "Your answers are saved.";
export const AUTOSAVE_FAILED =
  "We have not managed to save your answers automatically. Nothing you have typed is lost — "
  + "press Save draft, and tell ABCAC if it will not save.";
export const AUTOSAVE_UNSAVED_WARNING =
  "Your packet has changes that are not saved yet.";

/**
 * A packet's answers as one comparable string.
 *
 * `formKey` order is fixed by sorting rather than taken from the array, because
 * the component rebuilds `documents` in packet order on some paths and in
 * extraction order on others — an autosave that fired because two arrays held
 * the same answers in a different order would be a write with nothing in it.
 *
 * `completed` and `completedAt` are INCLUDED: confirming a form is a change the
 * member would expect to survive, and `completedAt` moves only when `completed`
 * does. Coordinates are included too — dragging a signature box is an edit.
 */
export function packetSnapshot(documents: DigitalFormDocument[]): string {
  return JSON.stringify(
    [...documents]
      .sort((a, b) => a.formKey.localeCompare(b.formKey))
      .map((document) => ({
        k: document.formKey,
        c: document.completed === true,
        t: document.completedAt ?? null,
        a: [...document.annotations]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((annotation) => [
            annotation.id,
            annotation.fieldId ?? "",
            annotation.page,
            annotation.x,
            annotation.y,
            annotation.width ?? null,
            annotation.height ?? null,
            annotation.type,
            annotation.author,
            annotation.value,
          ]),
      })),
  );
}

/** Whether the member has typed anything at all yet. Rule 2. */
export function packetHasContent(documents: DigitalFormDocument[]): boolean {
  return documents.some((document) =>
    document.annotations.some((annotation) => annotation.value.trim().length > 0),
  );
}

export interface AutosaveDecisionInput {
  /** The packet's status as the server last reported it. */
  status: string | null;
  documents: DigitalFormDocument[];
  /** The snapshot as of the last successful save, autosave or explicit. */
  savedSnapshot: string;
  /** True while an explicit action (save, submit, upload, invite) is running. */
  busy: boolean;
  /** True while an autosave of our own is in flight. */
  inFlight: boolean;
  /** `Date.now()` at the moment of the decision. */
  now: number;
  /** `Date.now()` of the last autosave attempt, or 0 if none. */
  lastAttemptAt: number;
}

export type AutosaveDecision =
  | { save: true }
  | {
      save: false;
      /** Which rule said no. For the component's own tests and the console. */
      because:
        | "not-a-draft"
        | "nothing-typed"
        | "in-flight"
        | "busy"
        | "unchanged"
        | "too-soon";
    };

/**
 * The whole decision, in the order the rules are written above.
 *
 * Order matters for the reason it matters in any gate: the most damaging case
 * has to be refused before any of the cheaper ones can let it through. A
 * submitted packet must be refused even when everything else about it looks
 * like a save that is due.
 */
export function autosaveDecision(input: AutosaveDecisionInput): AutosaveDecision {
  if (!AUTOSAVE_EDITABLE_STATUSES.includes(input.status)) return { save: false, because: "not-a-draft" };
  if (!packetHasContent(input.documents)) return { save: false, because: "nothing-typed" };
  if (input.inFlight) return { save: false, because: "in-flight" };
  if (input.busy) return { save: false, because: "busy" };
  if (packetSnapshot(input.documents) === input.savedSnapshot) return { save: false, because: "unchanged" };
  if (input.lastAttemptAt > 0 && input.now - input.lastAttemptAt < AUTOSAVE_MIN_GAP_MS) {
    return { save: false, because: "too-soon" };
  }
  return { save: true };
}

/**
 * How long to wait before deciding again.
 *
 * After a refusal for "too soon" the component must come back when the gap has
 * passed rather than on the next keystroke, or a member typing steadily would
 * never get the save the floor was only meant to delay.
 */
export function autosaveDelayMs(decision: AutosaveDecision, sinceLastAttemptMs: number): number {
  if (decision.save) return AUTOSAVE_IDLE_MS;
  if (decision.because === "too-soon") {
    return Math.max(AUTOSAVE_IDLE_MS, AUTOSAVE_MIN_GAP_MS - sinceLastAttemptMs);
  }
  return AUTOSAVE_IDLE_MS;
}
