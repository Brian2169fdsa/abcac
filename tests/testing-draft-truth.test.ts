// ABCAC — the exam-registration draft keeps the work, and says only true things
// about it.
//
// ── WHAT WAS MISSING ───────────────────────────────────────────────────────
// /account/testing is the longest form in the portal and the most expensive
// charge in the catalogue ($225 in person, $275 remote, +$150 for the ABCAC
// credential). Nothing was written anywhere until the member pressed "Save &
// Continue to Payment", so a reload before that first submit lost every field
// and every attached file. Migration 077 adds testing_request_drafts and this
// file pins what the draft path may and may not say.
//
// NOT a defect, though the brief for this work said it was: abandoning Stripe
// Checkout never lost the registration. The form calls createTestingRequest
// FIRST, uploads the files, and only then opens Checkout, so backing out of
// Stripe leaves an `awaiting_payment` row with a live "Complete payment" link.
// Section 6 pins that ordering so it stays true.
//
// ── THE CLASS OF DEFECT THIS FILE IS ABOUT ─────────────────────────────────
// supabase-js RESOLVES a failed query — `{ data: null, error }`, nothing
// thrown, no enclosing try/catch reached — and a PostgREST UPDATE that matches
// ZERO rows is not an error either. So without a bound `error` AND a count of
// the rows that came back, "Draft saved." is printed for a write that stored
// nothing, and "you have no draft" is printed for a read that never happened.
// Both are a member retyping a $225 registration they had already saved.
//
// ── BOTH DIRECTIONS, EVERY TIME ────────────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every guard below is tested twice: once for the failure it exists to catch,
// and once for the ordinary case it must NOT fire on. The AZBBHE letter guard
// is the sharpest example — it must refuse a candidate with no letter anywhere,
// and must NOT refuse one whose letter is already on their draft, because the
// file input is empty after every reload.
//
// No jsdom and no react-testing-library (project rule): the pure rules are
// called directly, the page is an async server component invoked as the plain
// function it is with the returned element tree walked for strings, and the
// client component is read as source.
//
// Every id, name, email and file below is synthetic. No real member data
// appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { deepPrintedStrings } from "./helpers/element-walk";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
/** Source with every comment blanked, so a sentence IN a comment proves nothing. */
const code = (rel: string) => blankComments(read(rel));

const FORM = "src/app/(portal)/account/testing/testing-registration-form.tsx";
const DRAFT_ACTIONS = "src/app/(portal)/account/testing/draft-actions.ts";
const ACTIONS = "src/app/(portal)/account/testing/actions.ts";
const PAGE = "src/app/(portal)/account/testing/page.tsx";
const MIGRATION = "supabase/migrations/077_testing_registration_drafts.sql";

/** Synthetic signed-in member. */
const MEMBER_ID = "00000000-0000-4000-8000-00000000d7a0";
const DRAFT_ID = "00000000-0000-4000-8000-00000000d7b1";
const REQUEST_ID = "00000000-0000-4000-8000-00000000d7c2";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("@/lib/auth/current-user", () => ({
  requireUserId: async () => MEMBER_ID,
  optionalUserId: () => MEMBER_ID,
}));
vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("notFound"); },
}));

import {
  MAX_DRAFT_DOCUMENTS,
  TESTING_DRAFTS_TABLE,
  TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
  TESTING_DRAFT_DISCARDED,
  TESTING_DRAFT_DISCARD_FAILED,
  TESTING_DRAFT_DOCUMENTS_NOT_CARRIED,
  TESTING_DRAFT_LOAD_FAILED,
  TESTING_DRAFT_NOT_AVAILABLE,
  TESTING_DRAFT_NOT_SAVED,
  TESTING_DRAFT_SAVED,
  TESTING_DRAFT_SAVE_FAILED,
  draftHasAzbbheLetter,
  emptyTestingDraftDetails,
  normalizeTestingDraftDetails,
  normalizeTestingDraftDocuments,
  testingDraftDocumentPrefix,
  testingDraftsTableMissing,
  toTestingDraftView,
} from "@/lib/testing-draft";
import { TESTING_ATTACHMENT_NOT_SAVED } from "@/lib/testing-requests";
import {
  attachTestingDraftAzbbheLetter,
  attachTestingDraftDocuments,
  discardTestingRequestDraft,
  saveTestingRequestDraft,
} from "@/app/(portal)/account/testing/draft-actions";
import {
  attachTestingDocuments,
  createTestingRequest,
  type TestingRequestInput,
} from "@/app/(portal)/account/testing/actions";
import AccountTestingPage from "@/app/(portal)/account/testing/page";

// ── harness ────────────────────────────────────────────────────────────────

/**
 * A real PostgREST failure shape. Its text must never reach a member.
 *
 * Deliberately NOT `42P01 relation ... does not exist`, which was the first
 * fixture here and was wrong: since testingDraftsTableMissing() exists, that
 * shape means "migration 077 is not applied yet", which is its own branch and
 * its own sentence. Using it to stand for a generic outage made every failure
 * test below assert the wrong branch — the absent-table tests caught it. A
 * permission refusal is a genuine fault that no amount of waiting fixes.
 */
const PG_MESSAGE = "permission denied for table testing_request_drafts";
const dbError = (message = PG_MESSAGE) => ({
  code: "42501",
  message,
  details: "Failing statement: select * from testing_request_drafts",
  hint: null,
});
/** The absent table, which is NOT a failure. */
const MISSING_TABLE = {
  code: "PGRST205",
  message: "Could not find the table 'public.testing_request_drafts' in the schema cache",
  details: null,
  hint: null,
};
const DB_WORDS = /42501|42P01|permission denied|does not exist|Failing statement|relation "|PGRST/i;

type Resolve = (table: string, op: Op) => QueryResult;

/** Unanswered (table, op) pairs come back `{ data: [] }`, as elsewhere in the suite. */
function client(resolve: Resolve = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    return given.data !== undefined || given.error !== undefined ? given : { data: [] };
  });
}

// Every string the returned element tree would print. The walk is the shared
// deep one (tests/helpers/element-walk.ts): a child component in the tree is
// RENDERED rather than read through its props.

async function printedByPage(searchParams: Record<string, string> = {}): Promise<string> {
  return deepPrintedStrings(await AccountTestingPage({ searchParams } as never)).join("\u0000");
}

/**
 * The props the page handed <TestingRegistrationForm>.
 *
 * The form is a CLIENT component, so it appears in the server component's
 * returned tree as an element reference — its own markup is never rendered
 * here, and deepPrintedStrings() cannot see a word of it. What the page DECIDED is
 * in the props, which is the thing worth asserting anyway.
 */
function formPropsFromPage(node: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 80 || node == null || typeof node !== "object") return null;
  const element = node as { props?: Record<string, unknown> };
  if (element.props && "draftsEnabled" in element.props) return element.props;
  for (const value of Object.values(element.props ?? (node as Record<string, unknown>))) {
    if (typeof value === "function") continue;
    const found = formPropsFromPage(value, depth + 1);
    if (found) return found;
  }
  return null;
}

async function formProps(searchParams: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const props = formPropsFromPage(await AccountTestingPage({ searchParams } as never));
  expect(props, "the page did not render TestingRegistrationForm with a draftsEnabled prop").not.toBeNull();
  return props!;
}

/** What the form posts for a draft save: a part-filled registration. */
const TYPED = {
  purchaserFirstName: "Robin",
  purchaserLastName: "Takahashi",
  purchaserEmail: "robin.takahashi@example.invalid",
  purchaserPhone: "480-555-0101",
  purchaserAddress: "900 Imaginary Rd, Tempe, AZ 85281",
  purchaserDateOfBirth: "1988-02-11",
  examCode: "ADC",
  testingMode: "remote",
  testingLocation: "",
  seeksAbcacCredential: true,
  credentialLevel: "CADAC",
  azbbheApproved: "yes",
  azbbheReference: "AZ-SYN-4821",
  payingForOther: false,
  testerFirstName: "",
  testerLastName: "",
  testerEmail: "",
  testerAddress: "",
  testerDateOfBirth: "",
  accommodationsRequested: true,
  accommodationsDetail: ["Extended Time", "Separate Room"],
};

/** A complete, valid submit — the same seat every time unless overridden. */
const SUBMIT: TestingRequestInput = {
  purchaserFirstName: "Robin",
  purchaserLastName: "Takahashi",
  purchaserEmail: "robin.takahashi@example.invalid",
  purchaserPhone: "480-555-0101",
  purchaserAddress: "900 Imaginary Rd, Tempe, AZ 85281",
  purchaserDateOfBirth: "1988-02-11",
  examCode: "ADC",
  testingMode: "remote",
  testingLocation: "",
  seeksAbcacCredential: false,
  credentialLevel: "",
  azbbheApproved: false,
  payingForOther: false,
  testerFirstName: "",
  testerLastName: "",
  testerEmail: "",
  testerAddress: "",
  testerDateOfBirth: "",
  accommodationsRequested: false,
};

const DRAFT_DOC = { name: "transcript.pdf", path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/aaa-transcript.pdf` };
const DRAFT_LETTER = { name: "azbbhe-approval.pdf", path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/azbbhe-bbb-approval.pdf` };

const logged: string[] = [];

beforeEach(() => {
  active = client();
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE PURE RULES. What is stored, and what comes back out.
// ═══════════════════════════════════════════════════════════════════════════

describe("normalizeTestingDraftDetails — bounds the row without refusing the work", () => {
  it("keeps every field a part-filled form posted", () => {
    const stored = normalizeTestingDraftDetails(TYPED);
    expect(stored).toMatchObject({
      purchaserFirstName: "Robin",
      purchaserEmail: "robin.takahashi@example.invalid",
      examCode: "ADC",
      testingMode: "remote",
      seeksAbcacCredential: true,
      credentialLevel: "CADAC",
      azbbheApproved: "yes",
      azbbheReference: "AZ-SYN-4821",
      accommodationsRequested: true,
      accommodationsDetail: ["Extended Time", "Separate Room"],
    });
  });

  it("accepts an ENTIRELY empty form — refusing to store one is the defect", () => {
    // The whole point of a draft is that it may be as unfinished as the member
    // left it. A validator here would refuse to keep the work it exists to keep.
    const stored = normalizeTestingDraftDetails({});
    expect(stored).toEqual(emptyTestingDraftDetails());
    expect(stored.testingMode).toBe("in_person");
  });

  it("survives junk, null and a non-object without throwing", () => {
    for (const junk of [null, undefined, "nope", 7, [], true]) {
      expect(normalizeTestingDraftDetails(junk)).toEqual(emptyTestingDraftDetails());
    }
    expect(normalizeTestingDraftDetails({ accommodationsDetail: "not-an-array" }).accommodationsDetail).toEqual([]);
    expect(normalizeTestingDraftDetails({ seeksAbcacCredential: "yes" }).seeksAbcacCredential).toBe(false);
  });

  it("drops a vocabulary value the form could not display, and keeps the ones it can", () => {
    // Both directions: an exam code that is not in EXAM_OPTIONS would render as
    // a <select> with no matching <option>, i.e. as blank — so it is cleared
    // deliberately. A REAL code must survive, or the guard has eaten the work.
    expect(normalizeTestingDraftDetails({ examCode: "NOT-AN-EXAM" }).examCode).toBe("");
    expect(normalizeTestingDraftDetails({ credentialLevel: "WIZARD" }).credentialLevel).toBe("");
    expect(normalizeTestingDraftDetails({ azbbheApproved: "maybe" }).azbbheApproved).toBe("");
    expect(normalizeTestingDraftDetails({ testingMode: "telepathic" }).testingMode).toBe("in_person");

    for (const examCode of ["ADC", "AADC", "CS", "CCJP", "PR", "PS"]) {
      expect(normalizeTestingDraftDetails({ examCode }).examCode).toBe(examCode);
    }
    for (const credentialLevel of ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS"]) {
      expect(normalizeTestingDraftDetails({ credentialLevel }).credentialLevel).toBe(credentialLevel);
    }
    for (const answer of ["yes", "no"]) {
      expect(normalizeTestingDraftDetails({ azbbheApproved: answer }).azbbheApproved).toBe(answer);
    }
    expect(normalizeTestingDraftDetails({ testingMode: "remote" }).testingMode).toBe("remote");
  });

  it("bounds the lengths and the accommodation count", () => {
    const stored = normalizeTestingDraftDetails({
      purchaserFirstName: "x".repeat(5000),
      purchaserAddress: "y".repeat(9000),
      accommodationsDetail: Array.from({ length: 400 }, (_, i) => `option ${i}`),
    });
    expect(stored.purchaserFirstName).toHaveLength(500);
    expect(stored.purchaserAddress).toHaveLength(2000);
    expect(stored.accommodationsDetail).toHaveLength(20);
  });
});

describe("normalizeTestingDraftDocuments", () => {
  it("keeps well-formed entries and drops the rest", () => {
    expect(normalizeTestingDraftDocuments([DRAFT_DOC])).toEqual([DRAFT_DOC]);
    expect(normalizeTestingDraftDocuments([{ name: "", path: "p" }, { name: "n", path: "" }, null, 3, "x"])).toEqual([]);
    expect(normalizeTestingDraftDocuments("not-a-list")).toEqual([]);
    expect(normalizeTestingDraftDocuments(null)).toEqual([]);
  });

  it("stops at the column's own limit", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `f${i}.pdf`, path: `p/${i}` }));
    expect(normalizeTestingDraftDocuments(many)).toHaveLength(MAX_DRAFT_DOCUMENTS);
  });
});

describe("toTestingDraftView — a row the page read, as the form wants it", () => {
  it("reads a saved draft back whole", () => {
    const view = toTestingDraftView({
      id: DRAFT_ID,
      details: TYPED,
      azbbhe_letter_name: DRAFT_LETTER.name,
      azbbhe_letter_path: DRAFT_LETTER.path,
      supporting_documents: [DRAFT_DOC],
      updated_at: "2026-12-11T18:04:00.000Z",
    });
    expect(view?.id).toBe(DRAFT_ID);
    expect(view?.details.purchaserFirstName).toBe("Robin");
    expect(view?.details.accommodationsDetail).toEqual(["Extended Time", "Separate Room"]);
    expect(view?.supportingDocuments).toEqual([DRAFT_DOC]);
    expect(view?.azbbheLetterName).toBe(DRAFT_LETTER.name);
    expect(view?.savedAt).toBe("2026-12-11T18:04:00.000Z");
  });

  it("is null for no row, and for a row with no usable id", () => {
    expect(toTestingDraftView(null)).toBeNull();
    expect(toTestingDraftView(undefined)).toBeNull();
    expect(toTestingDraftView({})).toBeNull();
    expect(toTestingDraftView({ id: "" })).toBeNull();
    // `.maybeSingle()` on the fake resolves `{ data: [] }` in parts of this
    // suite, and `[]` is truthy — it must still read as "no draft".
    expect(toTestingDraftView([] as never)).toBeNull();
  });

  it("keeps the uploads on a row whose `details` is unreadable", () => {
    // The files on that row are real and the member has to be able to see them.
    // "Your files are attached, your typing is not" is the truth here, and it
    // is the only thing this function ever invents.
    const view = toTestingDraftView({
      id: DRAFT_ID,
      details: "corrupt",
      azbbhe_letter_name: DRAFT_LETTER.name,
      azbbhe_letter_path: DRAFT_LETTER.path,
      supporting_documents: [DRAFT_DOC],
    });
    expect(view?.details).toEqual(emptyTestingDraftDetails());
    expect(view?.supportingDocuments).toEqual([DRAFT_DOC]);
    expect(draftHasAzbbheLetter(view)).toBe(true);
  });
});

describe("draftHasAzbbheLetter — both directions, because the form gates on it", () => {
  const base = { id: DRAFT_ID, details: {}, supporting_documents: [] };

  it("is true only when BOTH the path and the name are on the row", () => {
    expect(draftHasAzbbheLetter(toTestingDraftView({ ...base, azbbhe_letter_name: DRAFT_LETTER.name, azbbhe_letter_path: DRAFT_LETTER.path }))).toBe(true);
    expect(draftHasAzbbheLetter(toTestingDraftView({ ...base, azbbhe_letter_path: DRAFT_LETTER.path }))).toBe(false);
    expect(draftHasAzbbheLetter(toTestingDraftView({ ...base, azbbhe_letter_name: DRAFT_LETTER.name }))).toBe(false);
    expect(draftHasAzbbheLetter(toTestingDraftView(base))).toBe(false);
  });

  it("is false for no draft at all, rather than throwing", () => {
    expect(draftHasAzbbheLetter(null)).toBe(false);
    expect(draftHasAzbbheLetter(undefined)).toBe(false);
  });

  it("treats a whitespace-only path or name as no letter", () => {
    expect(draftHasAzbbheLetter(toTestingDraftView({ ...base, azbbhe_letter_name: "   ", azbbhe_letter_path: "   " }))).toBe(false);
  });
});

describe("testingDraftDocumentPrefix — a draft's files live in the member's own folder", () => {
  it("is scoped to the member first and the draft second", () => {
    expect(testingDraftDocumentPrefix(MEMBER_ID, DRAFT_ID)).toBe(`${MEMBER_ID}/testing/drafts/${DRAFT_ID}/`);
  });

  it("cannot collide with a submitted registration's folder", () => {
    // A registration's files sit at `<member>/testing/<requestId>/`. If a draft
    // id and a request id were ever the same value, these two must still differ,
    // or carrying files from a draft onto a registration would overwrite them.
    expect(testingDraftDocumentPrefix(MEMBER_ID, REQUEST_ID)).not.toBe(`${MEMBER_ID}/testing/${REQUEST_ID}/`);
  });
});

describe("testingDraftsTableMissing — migration 077 is applied by hand", () => {
  // The code and the migration do not ship together, so this deploy can be live
  // while the table is not. Both directions matter twice over here: calling a
  // real failure "not switched on" hides a fault, and calling an absent table a
  // failure puts a banner on every single load of the page about a draft that
  // could not exist.
  it("is true for the shapes PostgREST uses for an absent table", () => {
    expect(testingDraftsTableMissing({ code: "42P01", message: 'relation "testing_request_drafts" does not exist' })).toBe(true);
    expect(testingDraftsTableMissing({ code: "PGRST205", message: "Could not find the table in the schema cache" })).toBe(true);
    expect(testingDraftsTableMissing({ message: "Could not find the table 'public.testing_request_drafts' in the schema cache" })).toBe(true);
  });

  it("is FALSE for a real failure, which must still be reported as one", () => {
    expect(testingDraftsTableMissing({ code: "42501", message: "permission denied for table testing_request_drafts" })).toBe(false);
    expect(testingDraftsTableMissing({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(testingDraftsTableMissing({ message: "fetch failed" })).toBe(false);
    expect(testingDraftsTableMissing(null)).toBe(false);
    expect(testingDraftsTableMissing(undefined)).toBe(false);
    expect(testingDraftsTableMissing("nope")).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. SAVING A DRAFT. One row per member, and "saved" only when it was.
// ═══════════════════════════════════════════════════════════════════════════

describe("saveTestingRequestDraft", () => {
  it("inserts the member's first draft, scoped to them", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: null };
      if (table === TESTING_DRAFTS_TABLE && op === "insert") return { data: { id: DRAFT_ID } };
      return {};
    });
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.id).toBe(DRAFT_ID);
    const insert = active.callsFor(TESTING_DRAFTS_TABLE, "insert");
    expect(insert).toHaveLength(1);
    expect(insert[0].payload).toMatchObject({ member_id: MEMBER_ID });
    expect((insert[0].payload as { details: Record<string, unknown> }).details).toMatchObject({
      purchaserFirstName: "Robin",
      examCode: "ADC",
      azbbheReference: "AZ-SYN-4821",
    });
  });

  it("REUSES the existing draft instead of inserting a second one", async () => {
    // Two drafts for one form is the defect saveDigitalApplication's comments
    // describe: both rows look alike, the page cannot tell which one the member
    // just typed into, and the symptom is a saved draft that reads as EMPTY.
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
      return {};
    });
    const result = await saveTestingRequestDraft(TYPED);
    expect(result).toMatchObject({ ok: true, id: DRAFT_ID });
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "insert")).toHaveLength(0);
    const update = active.callsFor(TESTING_DRAFTS_TABLE, "update");
    expect(update).toHaveLength(1);
    expect(update[0].filters).toEqual([
      { col: "id", val: DRAFT_ID },
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("re-saving ten times still leaves one row", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
      return {};
    });
    for (let i = 0; i < 10; i += 1) expect((await saveTestingRequestDraft(TYPED)).ok).toBe(true);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "insert")).toHaveLength(0);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(10);
  });

  it("refuses when the UPDATE matched no row, and does not say 'saved'", async () => {
    // The zero-row case: PostgREST returns no error for it, so without the
    // `.select("id")` count this answered { ok: true } for a write that stored
    // nothing at all.
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: null };
      return {};
    });
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(TESTING_DRAFT_NOT_SAVED);
    expect(logged.join(" ")).toContain("account/testing:draft-update");
  });

  it("does NOT refuse when a row DID come back — the guard must not over-fire", async () => {
    // The other direction. A member whose draft saved perfectly well must read
    // the confirmation, not the zero-row refusal.
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
      return {};
    });
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain("could not save");
  });

  it("a failed LOOKUP is refused, never guessed at as 'no draft yet'", async () => {
    // Inserting on that assumption would hit migration 077's unique index, and
    // the member would read a database failure for a draft they do have.
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "select" ? { error: dbError() } : {}));
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(TESTING_DRAFT_SAVE_FAILED);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "insert")).toHaveLength(0);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(0);
  });

  it("an ABSENT table is refused as 'not switched on yet', not as a save failure", async () => {
    // Only a page already open when the deploy landed can reach this, and it
    // must not read as a fault that will clear if they keep pressing.
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "select" ? { error: MISSING_TABLE } : {}));
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(TESTING_DRAFT_NOT_AVAILABLE);
    expect(result.ok === false && result.error).toMatch(/still on this page/i);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "insert")).toHaveLength(0);
  });

  it("a REAL lookup failure is still the save-failure sentence", async () => {
    // The guard above must not swallow an ordinary outage.
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "select"
      ? { error: { code: "42501", message: "permission denied for table testing_request_drafts" } }
      : {}));
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok === false && result.error).toBe(TESTING_DRAFT_SAVE_FAILED);
  });

  it("a failed INSERT is masked, not printed at the member", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: null };
      if (table === TESTING_DRAFTS_TABLE && op === "insert") return { error: dbError() };
      return {};
    });
    const result = await saveTestingRequestDraft(TYPED);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(TESTING_DRAFT_SAVE_FAILED);
  });

  it("an insert that returns no row id is a failure, not a success with no id", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: null };
      if (table === TESTING_DRAFTS_TABLE && op === "insert") return { data: null };
      return {};
    });
    expect((await saveTestingRequestDraft(TYPED)).ok).toBe(false);
  });

  it("leaks no Postgres text on any failing path", async () => {
    const paths: Resolve[] = [
      (table, op) => (table === TESTING_DRAFTS_TABLE && op === "select" ? { error: dbError() } : {}),
      (table, op) => {
        if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: null };
        if (table === TESTING_DRAFTS_TABLE && op === "insert") return { error: dbError() };
        return {};
      },
      (table, op) => {
        if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID } };
        if (table === TESTING_DRAFTS_TABLE && op === "update") return { error: dbError() };
        return {};
      },
    ];
    for (const resolve of paths) {
      active = client(resolve);
      const result = await saveTestingRequestDraft(TYPED);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.error).not.toMatch(DB_WORDS);
    }
    // And the real detail is still in the log for staff.
    expect(logged.join(" ")).toContain(PG_MESSAGE);
  });
});

describe("discardTestingRequestDraft", () => {
  it("deletes the member's own draft and confirms", async () => {
    active = client();
    expect(await discardTestingRequestDraft()).toEqual({ ok: true });
    const del = active.callsFor(TESTING_DRAFTS_TABLE, "delete");
    expect(del).toHaveLength(1);
    expect(del[0].filters).toEqual([{ col: "member_id", val: MEMBER_ID }]);
  });

  it("a delete matching no row is still a success — there is no draft, as asked", async () => {
    // Not a zero-row defect: the member asked for there to be no draft, and
    // there is none. Refusing here would be the guard over-firing.
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "delete" ? { data: null } : {}));
    expect(await discardTestingRequestDraft()).toEqual({ ok: true });
  });

  it("a FAILED delete says the draft is still saved, which is what is true", async () => {
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "delete" ? { error: dbError() } : {}));
    const result = await discardTestingRequestDraft();
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_DRAFT_DISCARD_FAILED);
    expect(result.error).toMatch(/still saved/i);
    expect(result.error).not.toMatch(DB_WORDS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. FILES ON A DRAFT. Additive, member-scoped, and never falsely confirmed.
// ═══════════════════════════════════════════════════════════════════════════

describe("attachTestingDraftDocuments", () => {
  const healthy: Resolve = (table, op) => {
    if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID, supporting_documents: [] } };
    if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
    return {};
  };

  it("records a file uploaded into the member's own draft folder", async () => {
    active = client(healthy);
    expect(await attachTestingDraftDocuments(DRAFT_ID, [DRAFT_DOC])).toEqual({ ok: true });
    const update = active.callsFor(TESTING_DRAFTS_TABLE, "update");
    expect(update[0].payload).toEqual({ supporting_documents: [DRAFT_DOC] });
    expect(update[0].filters).toEqual([
      { col: "id", val: DRAFT_ID },
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("refuses a path outside the member's own draft folder, writing nothing", async () => {
    active = client(healthy);
    for (const path of [
      `${REQUEST_ID}/testing/drafts/${DRAFT_ID}/x.pdf`,
      `someone-else/testing/drafts/${DRAFT_ID}/x.pdf`,
      `${MEMBER_ID}/testing/drafts/other-draft/x.pdf`,
      "x.pdf",
    ]) {
      active = client(healthy);
      const result = await attachTestingDraftDocuments(DRAFT_ID, [{ name: "x.pdf", path }]);
      expect(result.ok, path).toBe(false);
      expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(0);
    }
  });

  it("ADDS to what is already there — an earlier visit's files are not dropped", async () => {
    const earlier = { name: "earlier.pdf", path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/zzz-earlier.pdf` };
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID, supporting_documents: [earlier] } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
      return {};
    });
    expect(await attachTestingDraftDocuments(DRAFT_ID, [DRAFT_DOC])).toEqual({ ok: true });
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")[0].payload).toEqual({
      supporting_documents: [earlier, DRAFT_DOC],
    });
  });

  it("does not write the same path twice, and never exceeds the column's limit", async () => {
    const existing = Array.from({ length: 9 }, (_, i) => ({ name: `f${i}.pdf`, path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/p${i}` }));
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID, supporting_documents: existing } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: { id: DRAFT_ID } };
      return {};
    });
    await attachTestingDraftDocuments(DRAFT_ID, [existing[0], DRAFT_DOC, { name: "b.pdf", path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/b` }]);
    const written = (active.callsFor(TESTING_DRAFTS_TABLE, "update")[0].payload as { supporting_documents: unknown[] }).supporting_documents;
    expect(written).toHaveLength(MAX_DRAFT_DOCUMENTS);
    expect(new Set(written.map((d) => (d as { path: string }).path)).size).toBe(MAX_DRAFT_DOCUMENTS);
  });

  it("a FAILED read refuses rather than overwriting the list with an empty one", async () => {
    // `data: null` on a failed query would read as "no files yet", and writing
    // that would UNATTACH real files ABCAC is holding.
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "select" ? { error: dbError() } : {}));
    const result = await attachTestingDraftDocuments(DRAFT_ID, [DRAFT_DOC]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_DRAFT_ATTACHMENT_NOT_SAVED);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(0);
  });

  it("refuses when the UPDATE matched no row", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID, supporting_documents: [] } };
      if (table === TESTING_DRAFTS_TABLE && op === "update") return { data: null };
      return {};
    });
    const result = await attachTestingDraftDocuments(DRAFT_ID, [DRAFT_DOC]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_DRAFT_ATTACHMENT_NOT_SAVED);
  });

  it("an empty list is a no-op success, not a refusal and not a write", async () => {
    active = client(healthy);
    expect(await attachTestingDraftDocuments(DRAFT_ID, [])).toEqual({ ok: true });
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(0);
  });

  it("leaks no Postgres text", async () => {
    active = client(() => ({ error: dbError() }));
    const result = await attachTestingDraftDocuments(DRAFT_ID, [DRAFT_DOC]);
    expect(result.error).not.toMatch(DB_WORDS);
  });
});

describe("attachTestingDraftAzbbheLetter", () => {
  it("records the letter and replaces an earlier one", async () => {
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "update" ? { data: { id: DRAFT_ID } } : {}));
    expect(await attachTestingDraftAzbbheLetter(DRAFT_ID, DRAFT_LETTER)).toEqual({ ok: true });
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")[0].payload).toEqual({
      azbbhe_letter_path: DRAFT_LETTER.path,
      azbbhe_letter_name: DRAFT_LETTER.name,
    });
  });

  it("refuses a letter from outside the member's own draft folder", async () => {
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "update" ? { data: { id: DRAFT_ID } } : {}));
    const result = await attachTestingDraftAzbbheLetter(DRAFT_ID, { name: "a.pdf", path: `someone-else/testing/drafts/${DRAFT_ID}/a.pdf` });
    expect(result.ok).toBe(false);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "update")).toHaveLength(0);
  });

  it("refuses when the UPDATE matched no row, and confirms when it did", async () => {
    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "update" ? { data: null } : {}));
    expect((await attachTestingDraftAzbbheLetter(DRAFT_ID, DRAFT_LETTER)).error).toBe(TESTING_DRAFT_ATTACHMENT_NOT_SAVED);

    active = client((table, op) => (table === TESTING_DRAFTS_TABLE && op === "update" ? { data: { id: DRAFT_ID } } : {}));
    expect(await attachTestingDraftAzbbheLetter(DRAFT_ID, DRAFT_LETTER)).toEqual({ ok: true });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. SUBMITTING A DRAFT. The files come with it; the draft stops existing.
// ═══════════════════════════════════════════════════════════════════════════

describe("createTestingRequest — carrying a draft's uploads onto the registration", () => {
  const withDraft = (draftRow: unknown): Resolve => (table, op) => {
    if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: draftRow };
    if (table === "testing_requests" && op === "select") return { data: [] };
    if (table === "testing_requests" && op === "insert") return { data: { id: REQUEST_ID } };
    return {};
  };

  it("does not touch the drafts table at all when no draft was involved", async () => {
    // A member who never saved one must not pay for a read they do not need,
    // and the submit path must behave exactly as it did before this feature.
    active = client(withDraft(null));
    expect(await createTestingRequest(SUBMIT)).toEqual({ ok: true, id: REQUEST_ID });
    expect(active.callsFor(TESTING_DRAFTS_TABLE)).toHaveLength(0);
  });

  it("copies the draft's files into the INSERT, so the row is never briefly missing them", async () => {
    active = client(withDraft({
      id: DRAFT_ID,
      supporting_documents: [DRAFT_DOC],
      azbbhe_letter_path: DRAFT_LETTER.path,
      azbbhe_letter_name: DRAFT_LETTER.name,
    }));
    const result = await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    expect(result).toEqual({ ok: true, id: REQUEST_ID });
    expect(active.callsFor("testing_requests", "insert")[0].payload).toMatchObject({
      supporting_documents: [DRAFT_DOC],
      azbbhe_letter_path: DRAFT_LETTER.path,
      azbbhe_letter_name: DRAFT_LETTER.name,
    });
  });

  it("reads the draft scoped to the signed-in member, never by id alone", async () => {
    active = client(withDraft({ id: DRAFT_ID, supporting_documents: [] }));
    await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "select")[0].filters).toEqual([
      { col: "id", val: DRAFT_ID },
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("deletes the draft once it has become a registration", async () => {
    active = client(withDraft({ id: DRAFT_ID, supporting_documents: [DRAFT_DOC] }));
    await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    const del = active.callsFor(TESTING_DRAFTS_TABLE, "delete");
    expect(del).toHaveLength(1);
    expect(del[0].filters).toEqual([
      { col: "id", val: DRAFT_ID },
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("writes no empty document keys when the draft carried no files", async () => {
    // Writing `supporting_documents: []` would be harmless but writing
    // `azbbhe_letter_path: null` over a column nothing set is noise; neither key
    // should appear.
    active = client(withDraft({ id: DRAFT_ID, supporting_documents: [] }));
    await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    const payload = active.callsFor("testing_requests", "insert")[0].payload as Record<string, unknown>;
    expect(payload).not.toHaveProperty("supporting_documents");
    expect(payload).not.toHaveProperty("azbbhe_letter_path");
  });

  it("tells the member when the files could NOT be carried, and still registers them", async () => {
    // The registration is real and payable; the attachments are not on it, and
    // the form had shown them as attached. Both halves have to be true.
    active = client(withDraft(null));
    const result = await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    expect(result).toEqual({ ok: true, id: REQUEST_ID, draftCarryFailed: true });
    expect(active.callsFor("testing_requests", "insert")).toHaveLength(1);
    // A draft it could not read is NOT deleted — nothing on it may be lost.
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "delete")).toHaveLength(0);
  });

  it("a FAILED draft read never blocks the registration", async () => {
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE) return { error: dbError() };
      if (table === "testing_requests" && op === "select") return { data: [] };
      if (table === "testing_requests" && op === "insert") return { data: { id: REQUEST_ID } };
      return {};
    });
    const result = await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    expect(result).toEqual({ ok: true, id: REQUEST_ID, draftCarryFailed: true });
    expect(logged.join(" ")).toContain("createTestingRequest:draft-carry");
  });

  it("does NOT flag a carry failure when the carry worked — the guard must not over-fire", async () => {
    active = client(withDraft({ id: DRAFT_ID, supporting_documents: [DRAFT_DOC] }));
    const result = await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID });
    expect(result).toEqual({ ok: true, id: REQUEST_ID });
    expect(result).not.toHaveProperty("draftCarryFailed");
  });

  it("a failed draft DELETE is logged with both ids and does not refuse the member", async () => {
    // The thing they asked for happened: the registration is written and
    // payable. A refusal here would be false, and the duplicate they might then
    // create is already guarded by findDuplicateTestingRequest.
    active = client((table, op) => {
      if (table === TESTING_DRAFTS_TABLE && op === "select") return { data: { id: DRAFT_ID, supporting_documents: [] } };
      if (table === TESTING_DRAFTS_TABLE && op === "delete") return { error: dbError() };
      if (table === "testing_requests" && op === "select") return { data: [] };
      if (table === "testing_requests" && op === "insert") return { data: { id: REQUEST_ID } };
      return {};
    });
    expect(await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID })).toEqual({ ok: true, id: REQUEST_ID });
    const line = logged.find((entry) => entry.includes("createTestingRequest:draft-consume")) ?? "";
    expect(line).toContain(REQUEST_ID);
    expect(line).toContain(DRAFT_ID);
  });

  it("an empty or whitespace draftId is treated as no draft", async () => {
    for (const draftId of ["", "   ", null, undefined]) {
      active = client(withDraft({ id: DRAFT_ID, supporting_documents: [DRAFT_DOC] }));
      expect(await createTestingRequest({ ...SUBMIT, draftId })).toEqual({ ok: true, id: REQUEST_ID });
      expect(active.callsFor(TESTING_DRAFTS_TABLE)).toHaveLength(0);
    }
  });

  it("validation still refuses an incomplete submit, draft or no draft", async () => {
    // A draft is allowed to be unfinished. A SUBMIT is not, and nothing stored
    // in a draft is trusted to stand in for a rule.
    active = client(withDraft({ id: DRAFT_ID, supporting_documents: [DRAFT_DOC] }));
    const result = await createTestingRequest({ ...SUBMIT, draftId: DRAFT_ID, examCode: "NOT-AN-EXAM" });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toMatch(/valid exam/i);
    expect(active.callsFor("testing_requests", "insert")).toHaveLength(0);
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "delete")).toHaveLength(0);
  });
});

describe("attachTestingDocuments is additive, so a carried draft file is not unattached", () => {
  it("keeps the files already on the registration and adds the new ones", async () => {
    const carried = { name: "carried.pdf", path: `${MEMBER_ID}/testing/drafts/${DRAFT_ID}/carried.pdf` };
    const fresh = { name: "new.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/new.pdf` };
    active = client((table, op) => {
      if (table === "testing_requests" && op === "select") return { data: { id: REQUEST_ID, supporting_documents: [carried] } };
      if (table === "testing_requests" && op === "update") return { data: { id: REQUEST_ID } };
      return {};
    });
    expect(await attachTestingDocuments(REQUEST_ID, [fresh])).toEqual({ ok: true });
    expect(active.callsFor("testing_requests", "update")[0].payload).toEqual({
      supporting_documents: [carried, fresh],
    });
  });

  it("a FAILED read refuses rather than replacing the list with only the new files", async () => {
    active = client((table, op) => (table === "testing_requests" && op === "select" ? { error: dbError() } : {}));
    const result = await attachTestingDocuments(REQUEST_ID, [{ name: "n.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/n.pdf` }]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_ATTACHMENT_NOT_SAVED);
    expect(active.callsFor("testing_requests", "update")).toHaveLength(0);
    // And the error is the one that was LOGGED. The member-facing sentence is
    // the same for a failed read and for a row that is genuinely gone, so the
    // log is the only place the two are distinguishable — and staff need the
    // Postgres detail to tell "the table was unreadable" from "that request is
    // not yours". A read whose `error` is never looked at reaches this refusal
    // through the no-row branch instead and logs the wrong cause.
    const line = logged.find((entry) => entry.includes("attachTestingDocuments:read")) ?? "";
    expect(line).toContain(PG_MESSAGE);
    expect(line).not.toContain("read matched no row");
  });

  it("a row that is genuinely gone logs THAT, not a database failure", async () => {
    // The other side of the pair above: same sentence to the member, different
    // cause in the log, so neither can be reported as the other.
    active = client((table, op) => (table === "testing_requests" && op === "select" ? { data: null } : {}));
    const result = await attachTestingDocuments(REQUEST_ID, [{ name: "n.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/n.pdf` }]);
    expect(result.ok).toBe(false);
    const line = logged.find((entry) => entry.includes("attachTestingDocuments:read")) ?? "";
    expect(line).toContain("read matched no row");
    expect(line).not.toContain(PG_MESSAGE);
  });

  it("still refuses when the UPDATE itself matched no row", async () => {
    active = client((table, op) => {
      if (table === "testing_requests" && op === "select") return { data: { id: REQUEST_ID, supporting_documents: [] } };
      if (table === "testing_requests" && op === "update") return { data: null };
      return {};
    });
    const result = await attachTestingDocuments(REQUEST_ID, [{ name: "n.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/n.pdf` }]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_ATTACHMENT_NOT_SAVED);
  });

  it("still confirms an ordinary attach — the new read must not over-fire", async () => {
    active = client((table, op) => {
      if (table === "testing_requests" && op === "select") return { data: { id: REQUEST_ID, supporting_documents: [] } };
      if (table === "testing_requests" && op === "update") return { data: { id: REQUEST_ID } };
      return {};
    });
    expect(await attachTestingDocuments(REQUEST_ID, [{ name: "n.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/n.pdf` }])).toEqual({ ok: true });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE PAGE. A draft it could not read is never presented as no draft.
// ═══════════════════════════════════════════════════════════════════════════

describe("/account/testing restores the draft", () => {
  const PROFILE = {
    first_name: "Robin", last_name: "Takahashi", email: "robin.takahashi@example.invalid",
    phone: "480-555-0101", date_of_birth: "1988-02-11",
    address_line1: "900 Imaginary Rd", city: "Tempe", state: "AZ", zip_code: "85281",
  };
  const page = (resolve: Resolve): Resolve => (table, op) => {
    if (table === "profiles") return { data: PROFILE };
    const given = resolve(table, op);
    return given.data !== undefined || given.error !== undefined ? given : { data: [] };
  };

  it("says so when it is continuing a saved draft", async () => {
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { data: { id: DRAFT_ID, details: TYPED, supporting_documents: [DRAFT_DOC], updated_at: "2026-12-11T18:04:00.000Z" } }
      : {})));
    const printed = await printedByPage();
    expect(printed).toContain("Continue your pre-registration request");
    expect(printed).toContain("Nothing has been submitted to ABCAC and nothing has been charged yet.");
  });

  it("offers a NEW request when there genuinely is no draft, and says nothing about a failure", async () => {
    // The other direction: a member with no draft must not read a warning.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { data: null } : {})));
    const printed = await printedByPage();
    expect(printed).toContain("New pre-registration request");
    expect(printed).not.toContain("Continue your pre-registration request");
    expect(printed).not.toContain(TESTING_DRAFT_LOAD_FAILED);
  });

  it("a FAILED draft read says it could not check — never 'you have no draft'", async () => {
    // The two look identical on the page (a blank form), and the wrong one is
    // the one that gets acted on, by typing the whole registration again.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { error: dbError() } : {})));
    const printed = await printedByPage();
    expect(printed).toContain(TESTING_DRAFT_LOAD_FAILED);
    expect(printed).not.toContain("Continue your pre-registration request");
    expect(logged.join(" ")).toContain("account/testing:draft-load");
  });

  it("a read that failed is a failure even when a row came back with it", async () => {
    // Order matters, and `data: null` alone cannot prove it: toTestingDraftView
    // answers null for a missing row anyway, so a draft built from a row the
    // page was NOT entitled to trust looks identical. Here the resolver hands
    // back both, the way a partially-failed query can, and the page must still
    // refuse to present it as a restored draft.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { data: { id: DRAFT_ID, details: TYPED, supporting_documents: [DRAFT_DOC] }, error: dbError() }
      : {})));
    const printed = await printedByPage();
    expect(printed).toContain(TESTING_DRAFT_LOAD_FAILED);
    expect(printed).not.toContain("Continue your pre-registration request");
    expect(printed).toContain("New pre-registration request");
  });

  it("leaks no Postgres text when the draft read fails", async () => {
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { error: dbError() } : {})));
    expect(await printedByPage()).not.toMatch(DB_WORDS);
  });

  it("reads the member's own draft only", async () => {
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { data: null } : {})));
    await printedByPage();
    expect(active.callsFor(TESTING_DRAFTS_TABLE, "select")[0].filters).toEqual([
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("an ABSENT table prints no banner and hides the draft controls", async () => {
    // Migration 077 applied by hand means this deploy can be live before the
    // table is. A banner on every load, about a draft that could not exist and
    // that nothing the member does will clear, is worse than silence.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { error: MISSING_TABLE }
      : {})));
    const printed = await printedByPage();
    expect(printed).not.toContain(TESTING_DRAFT_LOAD_FAILED);
    // The form is still there and still registers people — with drafts off.
    expect(printed).toContain("New pre-registration request");
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { error: MISSING_TABLE } : {})));
    const props = await formProps();
    expect(props.draftsEnabled).toBe(false);
    expect(props.draft).toBeNull();
  });

  it("but a REAL read failure still says so, and still offers drafts", async () => {
    // The other direction: "not switched on" must not become the excuse that
    // swallows a genuine fault.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { error: { code: "42501", message: "permission denied for table testing_request_drafts" } }
      : {})));
    const printed = await printedByPage();
    expect(printed).toContain(TESTING_DRAFT_LOAD_FAILED);
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { error: { code: "42501", message: "permission denied for table testing_request_drafts" } }
      : {})));
    expect((await formProps()).draftsEnabled).toBe(true);
  });

  it("offers the draft controls on an ordinary visit", async () => {
    // And the plain case, so hiding them cannot become the default.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { data: null } : {})));
    expect((await formProps()).draftsEnabled).toBe(true);
  });

  it("confirms a discard only once the read agrees the draft is gone", async () => {
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { data: null } : {})));
    expect(await printedByPage({ discarded: "1" })).toContain(TESTING_DRAFT_DISCARDED);
  });

  it("does NOT claim a discard when the draft is still there, or when the read failed", async () => {
    // Both over-fire directions. `?discarded=1` is just a URL — anyone can type
    // it — so the sentence is only true if this page's own read found no draft.
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { data: { id: DRAFT_ID, details: TYPED, supporting_documents: [] } }
      : {})));
    expect(await printedByPage({ discarded: "1" })).not.toContain(TESTING_DRAFT_DISCARDED);

    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { error: dbError() } : {})));
    const printed = await printedByPage({ discarded: "1" });
    expect(printed).not.toContain(TESTING_DRAFT_DISCARDED);
    expect(printed).toContain(TESTING_DRAFT_LOAD_FAILED);
  });

  it("says nothing about a discard on an ordinary visit", async () => {
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE ? { data: null } : {})));
    expect(await printedByPage()).not.toContain(TESTING_DRAFT_DISCARDED);
  });

  it("the draft is not listed among 'Your testing requests' — it is not a registration", async () => {
    // It has no status, no stage and nothing to pay, and memberTestingStatus
    // would describe it as "Contact ABCAC for the current status".
    active = client(page((table) => (table === TESTING_DRAFTS_TABLE
      ? { data: { id: DRAFT_ID, details: TYPED, supporting_documents: [] } }
      : {})));
    const printed = await printedByPage();
    expect(printed).not.toContain("Contact ABCAC for the current status");
    expect(printed).not.toContain("Your testing requests");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. THE FORM, read as source (no jsdom in this suite).
// ═══════════════════════════════════════════════════════════════════════════

describe("the pre-registration form restores and re-saves without lying", () => {
  const text = () => code(FORM);

  it("Save draft is a plain button, so a half-filled form is not blocked by `required`", () => {
    // A submit button would be stopped by the browser's own validation before
    // any of this code ran — i.e. the draft could only ever be saved once the
    // form was already complete, which is the opposite of the point.
    expect(text()).toMatch(/type="button"\s+onClick=\{saveDraft\}/);
    expect(text()).not.toMatch(/type="submit"[^>]*onClick=\{saveDraft\}/);
  });

  it("restores every field from the draft, preferring it over the stale profile", () => {
    const source = text();
    for (const field of [
      "purchaserFirstName", "purchaserLastName", "purchaserEmail", "purchaserPhone",
      "purchaserAddress", "purchaserDateOfBirth", "examCode", "testingLocation",
      "credentialLevel", "azbbheReference", "testerFirstName", "testerLastName",
      "testerEmail", "testerAddress", "testerDateOfBirth",
    ]) {
      expect(source, `${field} is not restored from the draft`).toContain(`saved?.${field}`);
    }
    // And the toggles, which are React state rather than defaultValue.
    for (const state of ["testingMode", "payingForOther", "azbbheApproved", "seeksAbcacCredential", "accommodationsRequested"]) {
      expect(source, `${state} is not restored from the draft`).toContain(`saved?.${state}`);
    }
    // The ticked accommodations come back too.
    expect(source).toContain("saved?.accommodationsDetail.includes(option)");
  });

  it("the AZBBHE letter guard asks what ABCAC HOLDS, not only what is selected", () => {
    // The file input is empty after every reload. Gating on it alone refuses a
    // member whose letter is already on their draft and tells them to upload
    // the thing they have already uploaded.
    expect(text()).toContain("if (!azbbheLetter && !hasStoredLetter)");
    expect(text()).toMatch(/hasStoredLetter\s*=\s*attachedLetter !== null \|\| draftHasAzbbheLetter\(draft\)/);
    // And the input stops being `required` once a letter is held.
    expect(text()).toContain("required={!hasStoredLetter}");
  });

  it("sends the draft id on submit so the server can carry the files over", () => {
    // Pinned INSIDE the TestingRequestInput literal: a bare /draftId,/ also
    // matches `const [draftId, setDraftId] = useState(...)`, so it stayed green
    // with the property deleted from what is actually posted.
    const source = text();
    const start = source.indexOf("const input: TestingRequestInput = {");
    expect(start).toBeGreaterThan(-1);
    const literal = source.slice(start, source.indexOf("\n    };", start));
    expect(literal, "draftId is not in what the submit posts").toMatch(/^\s*draftId,\s*$/m);
    expect(source).toContain("if (result.draftCarryFailed)");
  });

  it("hides the draft controls entirely when the page says drafts are off", () => {
    // Migration 077 applied by hand: a Save draft button that cannot work is
    // worse than no button, and the form must still register people without it.
    const source = text();
    expect(source).toMatch(/\{draftsEnabled && <div[^>]*>\s*<Button type="button" onClick=\{saveDraft\}/);
    expect(source).toContain("draftsEnabled = true");
  });

  it("clears a file input once its file is attached, so Save draft cannot upload it twice", () => {
    expect(text()).toContain("letterInput.current.value = \"\"");
    expect(text()).toContain("documentsInput.current.value = \"\"");
  });

  it("still refuses a second submit while one is in flight", () => {
    const source = read(FORM);
    expect(source).toContain("const submitting = useRef(false)");
    expect(source).toMatch(/if \(submitting\.current\) return;\s*\n\s*submitting\.current = true;/);
    expect(source).toContain("submitting.current = false;");
  });

  it("disables both buttons while either is working", () => {
    // Saving a draft under a submit, or two saves at once, would race two
    // writes at the one row this feature is built around.
    expect(text()).toMatch(/const busy = loading \|\| savingDraft;/);
    expect(text()).toContain("disabled={busy}");
  });

  it("the draft confirmation and an error are never printed together", () => {
    expect(text()).toContain("{!error && notice && ");
    expect(text()).toContain('role="status"');
    expect(text()).toContain('role="alert"');
  });

  it("uses no alert() and no toLocaleDateString", () => {
    expect(read(FORM)).not.toMatch(/\balert\(/);
    expect(read(FORM)).not.toContain("toLocaleDateString");
  });

  it("saves the registration BEFORE Stripe, so abandoning Checkout loses nothing", () => {
    // This was already true and is the reason a backed-out Checkout is
    // recoverable. Pinned here because the draft work moves code around it.
    const source = text();
    expect(source.indexOf("await createTestingRequest(input)")).toBeGreaterThan(-1);
    expect(source.indexOf("await createTestingRequest(input)")).toBeLessThan(source.indexOf("/api/stripe/checkout"));
  });

  it("names no payment guard of its own — /api/stripe/checkout still decides", () => {
    const source = text();
    expect(source).not.toContain("hasPaidSubmissionForRecord");
    expect(source).not.toContain("awaiting_payment");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. THE SENTENCES, and the two files that must not print raw database text.
// ═══════════════════════════════════════════════════════════════════════════

describe("the copy says what happened and names a next step that exists", () => {
  it("every sentence is plain English, with no database words in it", () => {
    for (const sentence of [
      TESTING_DRAFT_SAVED, TESTING_DRAFT_SAVE_FAILED, TESTING_DRAFT_NOT_SAVED,
      TESTING_DRAFT_LOAD_FAILED, TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
      TESTING_DRAFT_DOCUMENTS_NOT_CARRIED, TESTING_DRAFT_DISCARD_FAILED,
    ]) {
      expect(sentence).not.toMatch(DB_WORDS);
      expect(sentence).not.toMatch(/testing_request|supabase|postgrest|jsonb|null/i);
      expect(sentence.length).toBeGreaterThan(40);
    }
  });

  it("'Draft saved' says that nothing was submitted and nothing was charged", () => {
    expect(TESTING_DRAFT_SAVED).toMatch(/nothing has been submitted/i);
    expect(TESTING_DRAFT_SAVED).toMatch(/nothing has been charged/i);
  });

  it("every failure sentence promises that the typing is not lost", () => {
    for (const sentence of [TESTING_DRAFT_SAVE_FAILED, TESTING_DRAFT_NOT_SAVED]) {
      expect(sentence).toMatch(/still on this page|has been lost/i);
    }
    expect(TESTING_DRAFT_LOAD_FAILED).toMatch(/nothing you saved has been lost/i);
  });

  it("the zero-row sentence names the button that actually fixes it", () => {
    // The next save finds no draft and inserts one, so pressing Save again is
    // the real way out — and it must not claim the draft was stored.
    expect(TESTING_DRAFT_NOT_SAVED).toMatch(/nothing was stored/i);
    expect(TESTING_DRAFT_NOT_SAVED).toMatch(/Save draft again/i);
    expect(TESTING_DRAFT_NOT_SAVED).not.toMatch(/saved\./i);
  });

  it("the carry failure keeps the member OFF the form, because retyping it costs $225", () => {
    expect(TESTING_DRAFT_DOCUMENTS_NOT_CARRIED).toMatch(/do not start a new registration/i);
    expect(TESTING_DRAFT_DOCUMENTS_NOT_CARRIED).toMatch(/second exam fee/i);
    expect(TESTING_DRAFT_DOCUMENTS_NOT_CARRIED).toMatch(/contact ABCAC/i);
    expect(TESTING_DRAFT_DOCUMENTS_NOT_CARRIED).toMatch(/registration was saved/i);
  });
});

describe("every draft read and write binds its error", () => {
  // The project-wide sweep in tests/member-silent-failures.test.ts covers the
  // portal, but the rule is load-bearing enough here to assert directly: a
  // failed supabase-js query RESOLVES, so an unbound `error` is a silent
  // swallow and a zero-row UPDATE is not an error at all.
  for (const file of [DRAFT_ACTIONS, ACTIONS, PAGE]) {
    it(`${file} destructures no bare { data } from an await`, () => {
      const source = code(file);
      const bare = [...source.matchAll(/const\s*\{\s*data(?:\s*:\s*\w+)?\s*\}\s*=\s*await/g)].map((m) => m[0]);
      expect(bare, `an unbound error in ${file}`).toEqual([]);
    });
  }

  it("every draft UPDATE asks for the row back, and every one is counted", () => {
    const source = code(DRAFT_ACTIONS);
    const updates = (source.match(/\.update\(/g) ?? []).length;
    expect(updates).toBeGreaterThan(0);
    expect((source.match(/\.select\("id"\)/g) ?? []).length).toBeGreaterThanOrEqual(updates);
    expect((source.match(/rowsChanged\(/g) ?? []).length).toBeGreaterThanOrEqual(updates);
  });

  it("no member-facing sentence is built out of an error object", () => {
    for (const file of [DRAFT_ACTIONS, ACTIONS]) {
      const source = code(file);
      expect(source, file).not.toMatch(/error:\s*\w*[Ee]rror\.message/);
      expect(source, file).not.toMatch(/error:\s*String\(\w*[Ee]rror\)/);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. THE MIGRATION. Additive, idempotent, and it leaves the money alone.
// ═══════════════════════════════════════════════════════════════════════════

describe("migration 077", () => {
  const sql = () => read(MIGRATION);

  it("creates the drafts table with one row per member, enforced", () => {
    expect(sql()).toContain("CREATE TABLE IF NOT EXISTS public.testing_request_drafts");
    expect(sql()).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uniq_testing_request_draft_per_member\s*\n\s*ON public\.testing_request_drafts \(member_id\)/);
  });

  it("is safe to re-run: every statement is guarded", () => {
    const statements = sql()
      .split("\n")
      .filter((line) => /^\s*(CREATE|ALTER|DROP)\b/i.test(line) && !/^\s*--/.test(line));
    expect(statements.length).toBeGreaterThan(4);
    for (const statement of statements) {
      expect(statement, `not re-runnable: ${statement.trim()}`).toMatch(
        /IF NOT EXISTS|IF EXISTS|OR REPLACE|ENABLE ROW LEVEL SECURITY|^\s*CREATE POLICY|^\s*CREATE TRIGGER/i,
      );
    }
  });

  it("turns RLS on and lets a member read only their own draft", () => {
    expect(sql()).toContain("ALTER TABLE public.testing_request_drafts ENABLE ROW LEVEL SECURITY");
    expect(sql()).toContain("FOR SELECT USING (auth.uid() = member_id)");
  });

  it("changes NOTHING on testing_requests or any payment table", () => {
    // The whole reason this is a separate table: no status CHECK to widen, no
    // NOT NULL to relax, and nothing for a draft to leak into.
    const body = sql().replace(/^\s*--.*$/gm, "");
    for (const table of ["testing_requests", "payment_submissions", "checkout_reservations", "payments", "invoices"]) {
      expect(body, `migration 077 touches ${table}`).not.toMatch(new RegExp(`(ALTER|DROP|UPDATE|INSERT)[^;]*\\b${table}\\b`, "i"));
    }
    expect(body).not.toMatch(/testing_requests_status_check/i);
  });

  it("adds no 'draft' status to testing_requests anywhere in the application", () => {
    // If a later change does add one, every status filter in the app has to be
    // revisited — /admin/testing and the accommodations picker do not filter at
    // all. This test is the reminder.
    expect(code("src/lib/testing-requests.ts")).not.toMatch(/['"]draft['"]/);
  });

  it("the owner's pre-test checklist lists it among the migrations to run", () => {
    // docs/OWNER-PRE-TEST-CHECKLIST.md is what the owner works through before a
    // real candidate registers. A migration this branch needs, missing from
    // that list, is a feature that silently does not work on the day.
    const checklist = read("docs/OWNER-PRE-TEST-CHECKLIST.md");
    expect(checklist).toContain("testing_request_drafts");
    // IN THE RUN LIST, not merely mentioned somewhere in the document. The
    // heading is matched WITHOUT its count: this test used to assert "four
    // migrations to run", which made an unrelated number load-bearing here and
    // broke the moment 078 was added to that same list. The count is the
    // checklist's business; what this test is entitled to is that 077 appears
    // under the heading rather than only in prose elsewhere.
    const heading = checklist.search(/## \d+\. The \w+ migrations to run, in this order/i);
    expect(heading).toBeGreaterThan(-1);
    const row = checklist.indexOf("supabase/migrations/077_testing_registration_drafts.sql");
    expect(row).toBeGreaterThan(heading);
  });

  it("its header names itself, as the numbering test requires", () => {
    expect(sql().split("\n")[0]).toBe("-- 077_testing_registration_drafts.sql");
  });

  it("takes the next free number, and does not reuse 076 or the reserved 067/069", () => {
    // 076 is application_threads, which landed on main while this branch was
    // open; 067 and 069 were reserved by streams that needed no database change
    // and were never used. tests/migration-numbering.test.ts catches a genuine
    // collision — this says which number this work is entitled to and why.
    const names = readdirSync(path.join(ROOT, "supabase", "migrations")).filter((n) => n.endsWith(".sql"));
    expect(names).toContain("077_testing_registration_drafts.sql");
    expect(names.filter((n) => n.startsWith("077_"))).toHaveLength(1);
    for (const taken of ["067", "069"]) {
      expect(names.filter((n) => n.startsWith(`${taken}_`))).toHaveLength(0);
    }
    // "Next free" is a claim about what preceded 077, not a promise that no
    // migration will ever follow it: asserting 077 is the highest number in the
    // directory would fail the moment anything lands after it (078 did).
    const numbers = names.map((n) => Number(n.slice(0, 3)));
    expect(Math.max(...numbers.filter((n) => n < 77))).toBe(76);
  });

  it("the owner's paste-in script carries this migration VERBATIM, not a stale copy", () => {
    // tests/migration-076-contract.test.ts already requires the `BEGIN <name>`
    // marker to be present. Presence is not the whole contract: the block is
    // what the owner actually pastes into the SQL editor, so a block that has
    // drifted from the file is SQL nobody reviewed being run on production.
    const catalogue = read("APPLY-PENDING-MIGRATIONS.sql");
    const begin = "-- BEGIN 077_testing_registration_drafts.sql\n";
    const end = "-- --- END 077_testing_registration_drafts.sql ---";
    expect(catalogue).toContain(begin);
    expect(catalogue).toContain(end);
    const block = catalogue.slice(catalogue.indexOf(begin), catalogue.indexOf(end));
    // Every statement of the file, in order, byte for byte.
    for (const line of sql().split("\n")) {
      if (/^\s*(--)?\s*$/.test(line)) continue;
      expect(block, `the catalogue block is missing: ${line.trim().slice(0, 70)}`).toContain(line);
    }
    // And the header still says this one has not been applied.
    expect(catalogue).toMatch(/077\s+testing_request_drafts/);
    expect(catalogue).toMatch(/077\s+exam registration drafts\s+— \*\* NOT APPLIED/);
  });
});
