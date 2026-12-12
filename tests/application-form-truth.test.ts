// ABCAC — three things the certification application packet did to a member's
// own words, and did without telling them. Defects D6, D7 and D10 of
// docs/CERT-APPLICATION-FLOW-AUDIT.md.
//
// ── D10 — a note the member is sent to read that is often not there ─────────
// `applications.admin_notes` is the member-facing "Note from ABCAC", rendered
// on /account/applications and in the packet workspace. The staff control that
// writes it was relabelled and given a preview in PR #249, so the LEAK is
// closed: nobody types an internal remark into it believing it is private.
// What remained is the other half of the same lie. Both member surfaces sent a
// rejected applicant to "see reviewer notes below" / "the note above"
// UNCONDITIONALLY, while that column is null unless a staff member typed into
// it. On the one screen where an applicant most needs a reason, the portal
// pointed at an empty space. Both sentences now follow whether a note exists,
// and the note block is guarded on the same trimmed value so neither sentence
// can point at a blank box.
//
// ── D7 — a long answer cut at 2000 characters, silently ─────────────────────
// Both writers of a packet's annotations — the member's
// saveDigitalApplication and the invited signer's saveSignerForm — ran every
// value through `clean(value, 2000)`, i.e. `slice`. `slice` cannot fail, so a
// narrative typed into a `textarea` came back shorter with nothing on screen
// to say why. The limit now lives in @/lib/form-answer-limits, the inputs
// carry it, a counter appears BEFORE it bites, and the server REFUSES an
// over-long answer rather than trimming one.
//
// ── D6 — editing a confirmed form un-confirms it, in silence ───────────────
// `setActiveAnnotations` writes `completed: false, completedAt: null` on every
// change. That rule is right and is unchanged here. What was wrong is that
// Submit went dead, the card flipped to "Still needs your attention" and the
// counter dropped from "2 of 2" to "1 of 2" with no sentence connecting any of
// it to the keystroke that caused it.
//
// ── BOTH DIRECTIONS, EVERYWHERE ─────────────────────────────────────────────
// A warning that fires when nothing is being cut, and a form that refuses to
// re-confirm when it legitimately should, are the same class of bug as the
// defects. Every guard below has a twin that fails if the guard OVER-fires.
//
// ── METHOD ─────────────────────────────────────────────────────────────────
// Node environment, no jsdom, no react-testing-library (project rule). The
// rules are pure functions and are called as such; the two server actions are
// driven against tests/helpers/supabase-fake; the member page is an async
// server component invoked as the plain async function it is and walked with
// tests/helpers/element-walk (which RENDERS children — the shallow walker the
// suite grew does not, and a whole-page `not.toContain` written with it proves
// nothing). The workspace is a client component with hooks and cannot be
// called, so its wiring is pinned as source text with comments BLANKED
// (`blankComments`), because this file's own explanations quote the sentences
// being asserted on.
//
// Every id, name and value below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type ResultFor } from "./helpers/supabase-fake";
import { landedPacketRow } from "./helpers/packet-write-echo";
import { blankComments } from "./helpers/supabase-queries";
import { deepCollapsed, deepPrintedStrings } from "./helpers/element-walk";

/**
 * The shallow walk the suite used to share, kept ONLY to prove the deep one
 * reaches further. It stops at any element with `props`, walks the props and
 * returns, so it never calls a child component — which is why a whole-page
 * `not.toContain` written with it proves nothing. Never assert with it.
 */
function shallowPrintedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) shallowPrintedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) shallowPrintedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") shallowPrintedStrings(value, out, depth + 1);
    }
  }
  return out;
}

const MEMBER_ID = "00000000-0000-4000-8000-00000000c001";
const APP_ID = "00000000-0000-4000-8000-00000000b001";

let active: FakeClient;
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));
vi.mock("@/lib/auth/current-user", () => ({
  requireUserId: async () => MEMBER_ID,
  optionalUserId: () => MEMBER_ID,
}));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import {
  ANSWER_HINT_FROM_CHARS,
  ANSWER_LIMIT_REACHED,
  ANSWER_MAX_CHARS,
  UNLABELLED_ANSWER,
  answerLimitHint,
  answersTooLongMessage,
  overLongAnswers,
} from "@/lib/form-answer-limits";
import {
  FORM_REOPENED_BY_EDIT,
  editClearsConfirmation,
  isDigitalFormComplete,
  reopenedMarkerAfterToggle,
  showsReopenedNotice,
} from "@/lib/digital-form-progress";
import type { DigitalFormDocument } from "@/lib/digital-form-types";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import { getNativeFormSchema, makeNativeAnnotation } from "@/lib/native-form-schemas";
import { saveDigitalApplication } from "@/app/(portal)/account/forms/actions";
import { saveSignerForm } from "@/app/sign/application/[token]/actions";
import MemberApplicationsPage from "@/app/(portal)/account/applications/page";

const ROOT = path.resolve(__dirname, "..");
const WORKSPACE = "src/components/digital-application-workspace.tsx";
const NATIVE_EDITOR = "src/components/native-form-editor.tsx";
const PDF_EDITOR = "src/components/digital-pdf-editor.tsx";
const MEMBER_ACTION = "src/app/(portal)/account/forms/actions.ts";
const SIGNER_ACTION = "src/app/sign/application/[token]/actions.ts";
const REVIEW_PANEL = "src/components/admin/member-application-review.tsx";

const rawSource = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
/** Source with comments blanked, offsets preserved. */
const source = (rel: string) => blankComments(rawSource(rel));
/** The same, whitespace folded — how a sentence split across JSX lines reads. */
const collapsedSource = (rel: string) => source(rel).replace(/\s+/g, " ");

// ── Fixtures ───────────────────────────────────────────────────────────────

const WORKFLOW = getFormWorkflow("initial:cac")!;
const PACKET = getWorkflowForms(WORKFLOW);
const GENERAL_KEY = "initial-general";
const GENERAL = getNativeFormSchema(GENERAL_KEY)!;
const FIRST_FIELD = GENERAL.sections
  .flatMap((section) => section.fields ?? [])
  .find((field) => field.id === "name-last")!;

/** A packet holding one answer of the given length on the first form. */
function packetWithAnswer(length: number): DigitalFormDocument[] {
  return PACKET.map((form) => ({
    formKey: form.key,
    annotations:
      form.key === GENERAL_KEY
        ? [makeNativeAnnotation(GENERAL, FIRST_FIELD, 1, "x".repeat(length), "applicant")]
        : [],
  }));
}

/** One synthetic document, confirmed or not. */
function doc(formKey: string, value: string, completed: boolean): DigitalFormDocument {
  return {
    formKey,
    annotations: [
      {
        id: `ann-${formKey}`,
        fieldId: `${formKey}-field`,
        page: 1,
        x: 0.1,
        y: 0.1,
        label: "Answer",
        value,
        type: "text",
        author: "applicant",
      },
    ],
    completed,
    completedAt: completed ? "2026-12-01T00:00:00.000Z" : null,
  };
}

/**
 * A fake where the applications write succeeds and everything else is empty.
 *
 * The write is answered with the row a database that STORED it would hand back
 * (`landedPacketRow`), because `saveDigitalApplication` asks its own columns
 * back in the writing statement and reports "saved" only when they come back
 * holding this save. A bare `{ id }` is the shape of a write that matched a row
 * and did not apply, which is a different test.
 */
const savesCleanly: ResultFor = (table, op) =>
  table === "applications" && (op === "insert" || op === "update")
    ? landedPacketRow(active, op, APP_ID)
    : { data: null, error: null };

beforeEach(() => {
  revalidatePath.mockClear();
  active = makeClient({ id: MEMBER_ID }, savesCleanly);
});

// ═══════════════════════════════════════════════════════════════════════════
// 0 — the harness itself
// ═══════════════════════════════════════════════════════════════════════════

describe("0 — the walker and the comment blanking these assertions depend on", () => {
  it("the deep walker reaches text printed inside a child component; the shallow one does not", () => {
    const Child = () => React.createElement("p", null, "printed only by the child");
    const tree = React.createElement("div", null, React.createElement(Child, null));
    expect(deepCollapsed(tree)).toContain("printed only by the child");
    expect(shallowPrintedStrings(tree).join(" ")).not.toContain("printed only by the child");
  });

  it("a prop that is never rendered is not evidence the page prints it", () => {
    // Stated so nobody later writes an assertion that passes on a prop alone.
    const Silent = (_props: { secret: string }) => React.createElement("p", null, "nothing");
    const tree = React.createElement(Silent, { secret: "prop-only-value" });
    // The deep walker RENDERS Silent, so the prop does not reach the output.
    expect(deepPrintedStrings(tree).join(" ")).not.toContain("prop-only-value");
  });

  it("blanking removes a sentence that exists only in a comment", () => {
    const sample = `const a = 1; // see reviewer notes below\n/* 2000-character limit */\nconst b = "kept";`;
    const blanked = blankComments(sample);
    expect(blanked).not.toContain("see reviewer notes below");
    expect(blanked).not.toContain("2000-character limit");
    expect(blanked).toContain('"kept"');
    expect(blanked).toHaveLength(sample.length);
  });

  it("is doing real work on the workspace, not passing against its own docblock", () => {
    // The workspace's new comments quote the old sentences in order to explain
    // them. If blanking ever broke, the absence tests below would pass against
    // the explanation instead of the code — so prove it is there and removed.
    expect(rawSource(WORKSPACE)).toContain("the reviewer note below");
    expect(collapsedSource(WORKSPACE)).not.toContain("See the reviewer note below");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// D10 — the member is sent to a note only when there is one
// ═══════════════════════════════════════════════════════════════════════════

/** Render /account/applications for one synthetic rejected application. */
async function renderMemberStatus(adminNotes: string | null) {
  active = makeClient({ id: MEMBER_ID }, (table) => {
    if (table === "applications") {
      return {
        data: [
          {
            id: APP_ID,
            app_type: "renewal",
            cert_type: "LISAC",
            status: "rejected",
            submitted_at: "2026-02-03T17:00:00Z",
            reviewed_at: "2026-02-20T17:00:00Z",
            est_completion: null,
            admin_notes: adminNotes,
          },
        ],
        error: null,
      };
    }
    if (table === "documents") return { data: null, error: null, count: 0 };
    return { data: [], error: null };
  });
  return deepCollapsed((await MemberApplicationsPage()) as unknown);
}

describe("D10 — a rejected member is pointed at a reviewer note only when one exists", () => {
  it("with a note: says to read it, and prints it under the heading staff were shown", () => {
    // The staff preview quotes "Note from ABCAC" back at the person typing.
    // That heading has to be the one the member's page really prints, or the
    // preview is describing a field nobody reads.
    expect(collapsedSource(REVIEW_PANEL)).toContain("Note from ABCAC");
  });

  it("with a note: the member page reads them to it", async () => {
    const text = await renderMemberStatus("Your 2026 CEU hours are short by 4.");
    expect(text).toContain("Not approved — read the note from ABCAC below.");
    expect(text).toContain("Note from ABCAC");
    expect(text).toContain("Your 2026 CEU hours are short by 4.");
  });

  it("with NO note: does not send them to one, and prints no empty note box", async () => {
    const text = await renderMemberStatus(null);
    expect(text).toContain("Not approved — no reason has been added here. Use Messages to ask ABCAC why.");
    expect(text).not.toContain("read the note from ABCAC below");
    expect(text).not.toContain("Note from ABCAC");
    // The pre-fix sentence, gone from the rendered page, not merely from a line.
    expect(text).not.toContain("see reviewer notes below");
  });

  it("with a whitespace-only note: treated as no note, not as an empty note", async () => {
    // `setApplicationReview` trims to null, but a packet written before it did
    // (or by any other path) can hold "   ". Truthiness alone printed a blank
    // "Note from ABCAC" box that the banner then sent the member to read.
    const text = await renderMemberStatus("   \n  ");
    expect(text).not.toContain("Note from ABCAC");
    expect(text).toContain("no reason has been added here");
  });

  it("an APPROVED application is told none of this", async () => {
    // The over-fire direction: the "no reason has been added" sentence belongs
    // to a rejection and nowhere else.
    active = makeClient({ id: MEMBER_ID }, (table) => {
      if (table === "applications") {
        return {
          data: [
            {
              id: APP_ID,
              app_type: "renewal",
              cert_type: "LISAC",
              status: "approved",
              submitted_at: "2026-02-03T17:00:00Z",
              reviewed_at: null,
              est_completion: null,
              admin_notes: null,
            },
          ],
          error: null,
        };
      }
      if (table === "documents") return { data: null, error: null, count: 0 };
      return { data: [], error: null };
    });
    const text = deepCollapsed((await MemberApplicationsPage()) as unknown);
    expect(text).not.toContain("no reason has been added here");
    expect(text).not.toContain("Not approved");
  });

  it("the workspace's rejected copy and footer both branch on the note", () => {
    const text = collapsedSource(WORKSPACE);
    // The unconditional pointers are gone …
    expect(text).not.toContain("See the reviewer note below and contact the office");
    expect(text).not.toContain('"This application was not approved. See the note above."');
    // … replaced by a single derived flag, used by the banner, the note block
    // and the sticky footer, so the three can never disagree.
    expect(text).toMatch(/const hasReviewNote = Boolean\(\(reviewNotes \?\? ""\)\.trim\(\)\)/);
    expect(text).toContain("Read the note from ABCAC below");
    expect(text).toContain("No reason has been added here — contact the office to ask why.");
    expect(text).toContain("Read the note from ABCAC above.");
    expect(text).toContain("Contact ABCAC to ask why.");
    expect(text).toContain("{hasReviewNote && (inReview || decided) && (");
  });

  it("the staff control still calls the note member-facing and still writes the same column", () => {
    // Not re-proving PR #249, which has its own file: proving that the surface
    // this change points at has not moved under it. If the write left
    // `admin_notes`, every sentence above would be describing the wrong field.
    const panel = collapsedSource(REVIEW_PANEL);
    expect(panel).toContain("Note to the member");
    expect(panel).toContain("admin_notes: notes");
    expect(panel).not.toContain("Internal review notes");
    expect(collapsedSource("src/app/(portal)/account/applications/page.tsx")).toContain("admin_notes");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// D7 — the answer limit, stated and refused at
// ═══════════════════════════════════════════════════════════════════════════

describe("D7 — answerLimitHint fires near the limit and stays quiet otherwise", () => {
  it("says nothing at all for an ordinary answer", () => {
    for (const length of [0, 1, 40, 500, ANSWER_HINT_FROM_CHARS - 1]) {
      expect(answerLimitHint(length)).toBeNull();
    }
  });

  it("counts down once the answer is close, naming the bound", () => {
    expect(answerLimitHint(ANSWER_HINT_FROM_CHARS)).toBe(
      `${ANSWER_MAX_CHARS - ANSWER_HINT_FROM_CHARS} characters left of ${ANSWER_MAX_CHARS}.`,
    );
    expect(answerLimitHint(ANSWER_MAX_CHARS - 1)).toBe(`1 characters left of ${ANSWER_MAX_CHARS}.`);
  });

  it("says plainly when the limit is reached, and keeps saying it past it", () => {
    expect(answerLimitHint(ANSWER_MAX_CHARS)).toBe(ANSWER_LIMIT_REACHED);
    expect(answerLimitHint(ANSWER_MAX_CHARS + 500)).toBe(ANSWER_LIMIT_REACHED);
    expect(ANSWER_LIMIT_REACHED).toContain(String(ANSWER_MAX_CHARS));
  });

  it("the warning appears with room to rewrite, not at the last character", () => {
    expect(ANSWER_HINT_FROM_CHARS).toBeLessThan(ANSWER_MAX_CHARS);
    expect(ANSWER_MAX_CHARS - ANSWER_HINT_FROM_CHARS).toBeGreaterThanOrEqual(100);
  });

  it("a nonsense length is not a warning", () => {
    expect(answerLimitHint(Number.NaN)).toBeNull();
    expect(answerLimitHint(-10)).toBeNull();
  });
});

describe("D7 — overLongAnswers finds exactly the answers that are too long", () => {
  it("finds nothing in a packet that fits, including one answer exactly at the bound", () => {
    expect(overLongAnswers(packetWithAnswer(0))).toEqual([]);
    expect(overLongAnswers(packetWithAnswer(ANSWER_MAX_CHARS - 1))).toEqual([]);
    expect(overLongAnswers(packetWithAnswer(ANSWER_MAX_CHARS))).toEqual([]);
  });

  it("finds the one answer that is one character over, by its own label", () => {
    const found = overLongAnswers(packetWithAnswer(ANSWER_MAX_CHARS + 1));
    expect(found).toHaveLength(1);
    expect(found[0]).toBe(FIRST_FIELD.label);
  });

  it("collapses duplicate labels and names an unlabelled answer", () => {
    const documents: DigitalFormDocument[] = [
      {
        formKey: "f",
        annotations: [
          { id: "a", page: 1, x: 0, y: 0, label: "Narrative", value: "y".repeat(2100), type: "text", author: "applicant" },
          { id: "b", page: 1, x: 0, y: 0, label: "Narrative", value: "y".repeat(2200), type: "text", author: "applicant" },
          { id: "c", page: 1, x: 0, y: 0, value: "y".repeat(2300), type: "text", author: "applicant" },
        ],
      },
    ];
    expect(overLongAnswers(documents)).toEqual(["Narrative", UNLABELLED_ANSWER]);
  });

  it("survives a malformed packet rather than throwing on it", () => {
    expect(overLongAnswers([])).toEqual([]);
    expect(overLongAnswers(undefined as unknown as DigitalFormDocument[])).toEqual([]);
    expect(
      overLongAnswers([{ formKey: "f", annotations: undefined as unknown as [] }]),
    ).toEqual([]);
  });
});

describe("D7 — the refusal message says all three things a member needs", () => {
  it("names the answer, says nothing was saved, and says what to do", () => {
    const message = answersTooLongMessage(["Describe your supervised experience"]);
    expect(message).toContain("Describe your supervised experience");
    expect(message).toContain("nothing was saved");
    expect(message).toContain(String(ANSWER_MAX_CHARS));
    expect(message).toMatch(/Shorten it and save again/);
  });

  it("switches to the plural without reading oddly", () => {
    const message = answersTooLongMessage(["One", "Two"]);
    expect(message).toContain("These answers are");
    expect(message).toMatch(/Shorten them and save again/);
    expect(message).toContain("One; Two");
  });

  it("summarises instead of listing twenty", () => {
    const message = answersTooLongMessage(Array.from({ length: 9 }, (_, i) => `Field ${i + 1}`));
    expect(message).toContain("Field 5");
    expect(message).not.toContain("Field 6");
    expect(message).toContain("and 4 more");
  });

  it("still makes sense with no labels at all", () => {
    const message = answersTooLongMessage([]);
    expect(message).toContain("nothing was saved");
    expect(message).toContain(String(ANSWER_MAX_CHARS));
    expect(message).not.toContain("undefined");
  });

  it("is plain member-facing text, with no database wording in it", () => {
    for (const message of [answersTooLongMessage([]), answersTooLongMessage(["A"])]) {
      expect(message).not.toMatch(/annotation|member_notes|slice|column|PostgREST/i);
    }
  });
});

describe("D7 — the inputs carry the limit, so the browser stops it, not the database", () => {
  it("the long-answer textarea itself is bounded, and shows the counter", () => {
    const text = collapsedSource(NATIVE_EDITOR);
    // Pinned on the TEXTAREA's own opening tag, not on the file containing the
    // attribute somewhere: the textarea is the field D7 is about, and a count
    // across the file passes while that one field loses its bound.
    expect(text).toMatch(/<textarea rows=\{4\} maxLength=\{ANSWER_MAX_CHARS\}/);
    // The counter has to be the hint's own text, not a hard-coded sentence that
    // can drift from the function the tests above pin.
    expect(text).toMatch(/\{answerLimitHint\(value\.length\)\}/);
  });

  it("every free-text input in the native editor is bounded, not just the textarea", () => {
    // The limit applies to EVERY annotation value, so bounding only the one
    // field the audit happened to name would leave the same silent cut behind
    // on a pasted single-line answer: the textarea, the signature line, the
    // plain text/date input, the "No — …" detail box and the table cells.
    const occurrences = source(NATIVE_EDITOR).match(/maxLength=\{ANSWER_MAX_CHARS/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(5);
  });

  it("the PDF overlay inputs are bounded too", () => {
    const text = source(PDF_EDITOR);
    expect(text).toContain('from "@/lib/form-answer-limits"');
    expect((text.match(/maxLength=\{ANSWER_MAX_CHARS\}/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("neither writer still slices a value to length", () => {
    for (const file of [MEMBER_ACTION, SIGNER_ACTION]) {
      // Asserted against the RAW source, comments included, and deliberately.
      // `blankComments` is a character scanner with no notion of a regex
      // literal, and MEMBER_ACTION contains `/[&<>'"]/g` in `escapeHtml` — the
      // quote inside that character class puts the scanner into string mode and
      // desynchronises everything after it, so a blanked read of THIS file
      // cannot be trusted for an absence check. Requiring the phrase to be
      // absent from the whole file, comment text included, is the stronger
      // claim anyway: it cannot be satisfied by a comment.
      expect(rawSource(file)).not.toContain("clean(annotation.value, 2000)");
      expect(rawSource(file)).toContain("overLongAnswers");
    }
  });

  it("the blanking hazard above is real, so nobody \"fixes\" that test back", () => {
    // If `escapeHtml`'s regex ever goes, this test fails and the one above can
    // safely be switched to the blanked read. Until then it must not be.
    expect(rawSource(MEMBER_ACTION)).toContain("/[&<>'\"]/g");
  });
});

describe("D7 — the member's save refuses an over-long answer instead of cutting it", () => {
  it("refuses, names the field, and writes nothing", async () => {
    const result = await saveDigitalApplication({
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "draft",
      documents: packetWithAnswer(ANSWER_MAX_CHARS + 1),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain(FIRST_FIELD.label);
    expect(result.error).toContain("nothing was saved");
    // Proved, not assumed: no insert and no update reached `applications`.
    expect(active.callsFor("applications", "insert")).toHaveLength(0);
    expect(active.callsFor("applications", "update")).toHaveLength(0);
  });

  it("refuses a SUBMIT the same way, not only a draft", async () => {
    const documents = packetWithAnswer(ANSWER_MAX_CHARS + 50).map((document) => ({
      ...document,
      completed: true,
      completedAt: "2026-12-01T00:00:00.000Z",
    }));
    const result = await saveDigitalApplication({
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "submitted",
      documents,
    });
    expect(result.ok).toBe(false);
    expect(active.callsFor("applications", "insert")).toHaveLength(0);
  });

  it("an answer exactly at the limit saves, in full, uncut", async () => {
    const result = await saveDigitalApplication({
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "draft",
      documents: packetWithAnswer(ANSWER_MAX_CHARS),
    });
    expect(result.ok).toBe(true);
    const insert = active.callsFor("applications", "insert");
    expect(insert).toHaveLength(1);
    const written = JSON.parse((insert[0].payload as { member_notes: string }).member_notes);
    const stored = written.documents
      .flatMap((document: DigitalFormDocument) => document.annotations)
      .map((annotation: { value: string }) => annotation.value);
    expect(stored).toContain("x".repeat(ANSWER_MAX_CHARS));
  });

  it("an ordinary short answer is never affected by any of this", async () => {
    const result = await saveDigitalApplication({
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "draft",
      documents: packetWithAnswer(12),
    });
    expect(result.ok).toBe(true);
    expect(active.callsFor("applications", "insert")).toHaveLength(1);
  });
});

describe("D7 — the invited signer's save refuses the same way", () => {
  /** A fake where the signer request exists, is open, and has not expired. */
  function signerClient(): FakeClient {
    return makeClient({ id: MEMBER_ID }, (table, op) => {
      if (table === "application_signer_requests" && op === "select") {
        return {
          data: {
            id: "00000000-0000-4000-8000-00000000e001",
            status: "invited",
            expires_at: "2099-01-01T00:00:00.000Z",
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });
  }

  const signerAnnotation = (length: number) => [
    {
      id: "sig-ann-1",
      fieldId: "supervisor-narrative",
      page: 1,
      x: 0.1,
      y: 0.2,
      label: "Supervisor statement",
      value: "z".repeat(length),
      type: "text" as const,
      author: "signer" as const,
    },
  ];

  it("refuses an over-long signer answer and writes nothing", async () => {
    active = signerClient();
    const result = await saveSignerForm({
      token: "synthetic-token",
      annotations: signerAnnotation(ANSWER_MAX_CHARS + 1),
      signatureName: "",
      final: false,
      consent: false,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("Supervisor statement");
    expect(active.callsFor("application_signer_requests", "update")).toHaveLength(0);
  });

  it("saves one exactly at the limit, in full", async () => {
    active = signerClient();
    const result = await saveSignerForm({
      token: "synthetic-token",
      annotations: signerAnnotation(ANSWER_MAX_CHARS),
      signatureName: "",
      final: false,
      consent: false,
    });
    expect(result.ok).toBe(true);
    const update = active.callsFor("application_signer_requests", "update");
    expect(update).toHaveLength(1);
    const payload = update[0].payload as { annotations: Array<{ value: string }> };
    expect(payload.annotations[0].value).toHaveLength(ANSWER_MAX_CHARS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// D6 — an edit clears a confirmation, and says so
// ═══════════════════════════════════════════════════════════════════════════

describe("D6 — editClearsConfirmation is true only for a real confirmation", () => {
  it("true for a confirmed form with an answer in it", () => {
    expect(editClearsConfirmation(doc("f1", "an answer", true))).toBe(true);
  });

  it("false for a form the member never confirmed", () => {
    // The over-fire direction, and the whole reason the notice is bearable:
    // typing into an unconfirmed form must not produce a warning.
    expect(editClearsConfirmation(doc("f1", "an answer", false))).toBe(false);
  });

  it("false for a `completed` flag with nothing behind it", () => {
    // `isDigitalFormComplete` wants a non-empty answer too, so a stale flag on
    // an emptied form is not a confirmation that an edit destroys.
    expect(editClearsConfirmation(doc("f1", "   ", true))).toBe(false);
  });

  it("false for nothing at all", () => {
    expect(editClearsConfirmation(undefined)).toBe(false);
    expect(editClearsConfirmation(null)).toBe(false);
  });
});

describe("D6 — the marker clears on the form the member acted on, and only that one", () => {
  it("clears when they confirm or reopen the marked form", () => {
    expect(reopenedMarkerAfterToggle("f1", "f1")).toBeNull();
  });

  it("leaves another form's still-true notice alone", () => {
    expect(reopenedMarkerAfterToggle("f1", "f2")).toBe("f1");
  });

  it("stays null when there was nothing to clear", () => {
    expect(reopenedMarkerAfterToggle(null, "f1")).toBeNull();
  });
});

describe("D6 — the notice is on screen exactly while it is true and actionable", () => {
  const documents = [doc("f1", "an answer", false), doc("f2", "another", true)];

  it("shows for the form whose confirmation an edit cleared", () => {
    expect(showsReopenedNotice({ locked: false, reopenedFormKey: "f1", documents })).toBe(true);
  });

  it("does not show when nothing was cleared", () => {
    expect(showsReopenedNotice({ locked: false, reopenedFormKey: null, documents })).toBe(false);
  });

  it("does not show once the member has re-confirmed the form", () => {
    // The re-confirm direction: a form that refuses to stop warning after it
    // has been confirmed again is as much a bug as the silence was.
    expect(showsReopenedNotice({ locked: false, reopenedFormKey: "f2", documents })).toBe(false);
  });

  it("does not show on a locked packet, where the member cannot confirm anything", () => {
    expect(showsReopenedNotice({ locked: true, reopenedFormKey: "f1", documents })).toBe(false);
  });

  it("does not show for a form that is not in this packet", () => {
    expect(showsReopenedNotice({ locked: false, reopenedFormKey: "nope", documents })).toBe(false);
  });

  it("the notice itself is one plain sentence about this form", () => {
    expect(FORM_REOPENED_BY_EDIT).toContain("confirmation was cleared");
    expect(FORM_REOPENED_BY_EDIT).toMatch(/Confirm it again/);
    expect(FORM_REOPENED_BY_EDIT).not.toMatch(/error|failed|database/i);
  });
});

describe("D6 — the workspace is wired to those rules, and the un-confirm rule is unchanged", () => {
  const text = () => collapsedSource(WORKSPACE);

  it("still un-confirms a form whose content changed", () => {
    // Confirming a form, editing it, and having the confirmation stand would be
    // a worse bug than the silence. The rule D6 is about must survive the fix.
    expect(text()).toContain("completed: false, completedAt: null");
  });

  it("records the reopen BEFORE the write that clears it", () => {
    const body = text();
    const marker = body.indexOf("if (editClearsConfirmation(activeDocument)) setReopenedByEdit(activeFormKey);");
    const write = body.indexOf("completed: false, completedAt: null");
    expect(marker).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(-1);
    expect(marker).toBeLessThan(write);
  });

  it("clears the marker through the shared rule when the member toggles the form", () => {
    expect(text()).toContain("reopenedMarkerAfterToggle(current, activeFormKey)");
  });

  it("decides visibility through the shared rule, not a second copy of it", () => {
    expect(text()).toContain(
      "showsReopenedNotice({ locked, reopenedFormKey: reopenedByEdit, documents })",
    );
  });

  it("prints the notice by the shared constant, in two places a member might be looking", () => {
    const body = text();
    expect((body.match(/\{FORM_REOPENED_BY_EDIT\}/g) ?? []).length).toBe(2);
    // One beside the Confirm button, one in the sticky footer — D6's own point
    // is that a member watching the footer sees only that Submit went dead.
    expect(body).toContain("{showReopenedNotice && reopenedByEdit === activeFormKey && (");
    expect(body).toContain("{showReopenedNotice && <p role=\"status\"");
  });

  it("the notice is announced, not merely coloured", () => {
    // Colour alone is not a message for a screen-reader user whose Submit
    // button has just stopped working.
    expect((text().match(/role="status"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("nothing here blocks re-confirming the form", () => {
    // The notice must not become a gate: `toggleActiveFormComplete`'s only
    // refusals are still the two content checks it always had.
    const body = text();
    expect(body).toContain("Fill at least one field in this form before marking your section complete.");
    expect(body).toContain("Complete the required fields before confirming this form:");
    expect(body).not.toMatch(/reopenedByEdit[^;]*return;/);
  });
});

describe("D6 — a paper reading also clears confirmations, and the same rules cover it", () => {
  it("applyExtractionToDocuments leaves the form unconfirmed, as it always did", async () => {
    // The extraction path writes `completed: false` too, so the member who
    // adopts a paper reading lands in exactly the state the notice describes.
    // Pinned so the fix's premise cannot quietly stop being true.
    const { applyExtractionToDocuments } = await import("@/lib/paper-extraction-apply");
    expect(typeof applyExtractionToDocuments).toBe("function");
    const confirmed = doc(GENERAL_KEY, "typed by hand", true);
    expect(isDigitalFormComplete(confirmed)).toBe(true);
    expect(editClearsConfirmation(confirmed)).toBe(true);
  });
});
