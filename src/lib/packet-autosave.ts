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
 * THE SECOND DEFECT, WHICH IS THE SAME ONE SEEN FROM PAPER MODE
 *   An autosave writes five things: the submission mode, the documents, the
 *   attached paper packet's storage path and file name, and the linked testing
 *   request. The change-detection only ever read the documents. So a member who
 *   attached their completed paper packet, switched Digital → Paper, or picked
 *   the exam request this application belongs to, and typed nothing into a
 *   digital form, was refused twice over: once because the packet "had no
 *   content" (no annotation had any text), and again because the snapshot of
 *   the documents was unchanged. Nothing reached the server until they pressed
 *   Save draft, and `beforeunload` — comparing the same narrow snapshot — did
 *   not warn them either. Paper members got the exact silent total loss the
 *   autosave was built to end. Everything the save WRITES is therefore in the
 *   snapshot, and the question is no longer "has anything been typed" but "is
 *   there anything to save".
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
 *   2. NEVER WRITE A ROW FOR A PACKET WITH NOTHING IN IT. Saving before the
 *      member has done anything would create an empty `applications` row for
 *      everyone who so much as opened the page, and the staff queue would fill
 *      with ghosts. "Nothing in it" is judged against everything the save
 *      writes, not just the typing: an attached paper packet, Paper mode
 *      chosen, a confirmed form or a linked testing request is each something
 *      worth keeping on its own. And the rule only guards the FIRST write —
 *      once the row exists there is no ghost to create, so a member who clears
 *      a draft back to empty has that saved too, which the old rule could
 *      never do.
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
 * Everything an autosave writes, apart from the literal status.
 *
 * This is deliberately the whole payload of `saveDigitalApplication` and not
 * "the documents plus a bit": the snapshot, the has-anything check and the
 * unload warning all read this one shape, so a field that reaches the server
 * cannot be left out of the question of whether it is worth sending. The
 * workspace's own state object is a superset of it and is passed straight in.
 */
export interface PacketDraftState {
  /** "digital" or "paper" — written as `submissionMode`. */
  mode: "digital" | "paper";
  documents: DigitalFormDocument[];
  /** Storage path of the attached paper packet — written as `paperDocumentPath`. */
  paperPath: string | null;
  /** The attached file's name as the member sees it — written as `paperFileName`. */
  paperName: string | null;
  /**
   * The exam pre-registration this application is linked to. Only the
   * testing:accommodations workflow can set it, and the component holds "" for
   * "none chosen", so it is normalised to null everywhere below.
   */
  testingRequestId: string | null;
}

/** "" and null both mean "nothing here". */
function filled(value: string | null | undefined): boolean {
  return (value ?? "").trim().length > 0;
}

/**
 * A packet as one comparable string — all five things the save writes.
 *
 * `formKey` order is fixed by sorting rather than taken from the array, because
 * the component rebuilds `documents` in packet order on some paths and in
 * extraction order on others — an autosave that fired because two arrays held
 * the same answers in a different order would be a write with nothing in it.
 *
 * `completed` and `completedAt` are INCLUDED: confirming a form is a change the
 * member would expect to survive, and `completedAt` moves only when `completed`
 * does. Coordinates are included too — dragging a signature box is an edit.
 *
 * The mode, the attachment and the linked testing request are INCLUDED for the
 * blunter reason that the save sends them: while this hashed the documents
 * alone, attaching a paper packet was not a change, and a Paper-mode member's
 * only piece of work was the one piece autosave could not see.
 */
export function packetSnapshot(state: PacketDraftState): string {
  return JSON.stringify({
    m: state.mode,
    p: state.paperPath ?? null,
    f: state.paperName ?? null,
    r: state.testingRequestId || null,
    d: [...state.documents]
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
  });
}

/**
 * Whether there is anything in this packet worth writing a row for. Rule 2.
 *
 * Not "has the member typed": a member who attaches their completed paper
 * packet and types nothing has done the whole job, and losing that is the
 * defect this file was widened for. Mode counts only when it is "paper",
 * because every packet starts "digital" and nobody chose that.
 */
export function packetHasSomethingToSave(state: PacketDraftState): boolean {
  if (state.mode === "paper") return true;
  if (filled(state.paperPath) || filled(state.paperName)) return true;
  if (filled(state.testingRequestId)) return true;
  return state.documents.some(
    (document) =>
      document.completed === true
      || document.annotations.some((annotation) => annotation.value.trim().length > 0),
  );
}

export interface AutosaveDecisionInput {
  /** The packet's status as the server last reported it. */
  status: string | null;
  /** Everything the save would write. */
  draft: PacketDraftState;
  /**
   * Whether this packet already has an `applications` row. Rule 2 exists to
   * stop a row being created for a member who only opened the page; once one
   * exists it has nothing left to protect.
   */
  hasSavedRow: boolean;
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
        | "nothing-to-save"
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
  if (!input.hasSavedRow && !packetHasSomethingToSave(input.draft)) {
    return { save: false, because: "nothing-to-save" };
  }
  if (input.inFlight) return { save: false, because: "in-flight" };
  if (input.busy) return { save: false, because: "busy" };
  if (packetSnapshot(input.draft) === input.savedSnapshot) return { save: false, because: "unchanged" };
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
