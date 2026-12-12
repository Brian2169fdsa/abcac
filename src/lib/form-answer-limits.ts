// ABCAC — how long one answer on an application form may be, said out loud.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// Every value a member types into a packet form is stored as a FormAnnotation
// inside the application's `member_notes` JSON. The two server actions that
// write those annotations — src/app/(portal)/account/forms/actions.ts (the
// member) and src/app/sign/application/[token]/actions.ts (an invited signer)
// — both ran the value through `clean(value, 2000)`, i.e.
// `String(...).trim().slice(0, 2000)`.
//
// `slice` does not fail. A narrative typed into one of the `textarea` fields
// was therefore CUT at 2000 characters on save and the page came back with the
// member's answer quietly shorter. No limit was stated, no counter was shown,
// no error was raised. The one person who needed to know — the applicant whose
// explanation now stops mid-sentence — was the one person not told.
//
// ── WHAT REPLACES IT ────────────────────────────────────────────────────────
// One bound, named once, in three places that can all see it:
//
//   * the inputs carry it (`maxLength={ANSWER_MAX_CHARS}` in
//     src/components/native-form-editor.tsx and
//     src/components/digital-pdf-editor.tsx), so the browser stops the
//     keystroke and the paste rather than the database stopping the sentence;
//   * `answerLimitHint` puts a counter on screen BEFORE the limit bites, and
//     says plainly when it has been reached;
//   * the server REFUSES instead of cutting. `overLongAnswers` finds the
//     offending answers and `answersTooLongMessage` names them, so nothing is
//     written and the member is told which answer to shorten.
//
// `REVIEW_REASON_MAX` (src/lib/review-decision.ts) is the precedent: a stated,
// shared bound on staff-written text, for exactly the same reason. 2000 is the
// number both actions already enforced, so no stored packet changes meaning.
//
// Pure functions only — no React, no Supabase — so both the client components
// and the two server actions import the same rules.

import type { DigitalFormDocument, FormAnnotation } from "@/lib/digital-form-types";

/**
 * The longest one answer on an application form may be.
 *
 * Unchanged from the `clean(annotation.value, 2000)` both writers applied, on
 * purpose: raising it would make answers already stored (and already cut) look
 * like answers that fit. What changed is that the bound is now visible and
 * refused at, not applied silently.
 */
export const ANSWER_MAX_CHARS = 2000;

/**
 * How close to the limit the counter appears.
 *
 * "Tell them before it happens" is the whole point, so the counter has to show
 * up with room to rewrite — not at the last character. A hint that were always
 * on screen would be noise on the ninety-odd short fields of a packet, which
 * is why this is a threshold and not a permanent label.
 */
export const ANSWER_HINT_FROM_CHARS = ANSWER_MAX_CHARS - 200;

/** What the member reads once their answer is at the bound. */
export const ANSWER_LIMIT_REACHED = `You have reached the ${ANSWER_MAX_CHARS}-character limit for this answer.`;

/**
 * The counter under a long-answer field, or null while it is not needed.
 *
 * Returning null below the threshold is as much a requirement as the sentence
 * above it: a warning that fires when nothing is being cut teaches the member
 * to ignore the one that matters.
 */
export function answerLimitHint(length: number): string | null {
  const used = Math.max(0, Math.trunc(Number(length) || 0));
  if (used < ANSWER_HINT_FROM_CHARS) return null;
  if (used >= ANSWER_MAX_CHARS) return ANSWER_LIMIT_REACHED;
  return `${ANSWER_MAX_CHARS - used} characters left of ${ANSWER_MAX_CHARS}.`;
}

/** What an over-long answer is called in the refusal, when it has no label. */
export const UNLABELLED_ANSWER = "an answer on this form";

/** How many offending answers the refusal names before it summarises. */
const NAMED_IN_MESSAGE = 5;

/**
 * Every answer in this packet that is over the limit, by the label the member
 * saw above the field.
 *
 * Reads the annotations as they stand — no trimming, no slicing — so it
 * measures what would be written. Duplicate labels collapse: two over-long
 * answers under one label are one thing for the member to go and fix.
 */
export function overLongAnswers(documents: DigitalFormDocument[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const document of documents ?? []) {
    for (const annotation of (document?.annotations ?? []) as FormAnnotation[]) {
      const value = typeof annotation?.value === "string" ? annotation.value : "";
      if (value.length <= ANSWER_MAX_CHARS) continue;
      const label = (annotation?.label ?? "").trim() || UNLABELLED_ANSWER;
      if (seen.has(label)) continue;
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

/**
 * The plain sentence a member gets when a save is refused for length.
 *
 * It says three things, because leaving any of them out is how this becomes a
 * mystery: nothing was saved, which answer is too long, and what to do. The
 * list is bounded the way the missing-required-fields message is, so a packet
 * with twenty over-long answers does not produce a paragraph.
 */
export function answersTooLongMessage(labels: string[]): string {
  const named = (labels ?? []).filter((label) => label.trim().length > 0);
  if (named.length === 0) {
    return `One of your answers is longer than the ${ANSWER_MAX_CHARS}-character limit, so nothing was saved. Shorten it and save again.`;
  }
  const shown = named.slice(0, NAMED_IN_MESSAGE).join("; ");
  const rest = named.length > NAMED_IN_MESSAGE ? ` — and ${named.length - NAMED_IN_MESSAGE} more` : "";
  const one = named.length === 1;
  return `${one ? "This answer is" : "These answers are"} longer than the ${ANSWER_MAX_CHARS}-character limit, so nothing was saved: ${shown}${rest}. Shorten ${one ? "it" : "them"} and save again.`;
}
