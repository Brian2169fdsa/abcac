// ABCAC — the unsubmitted exam-registration form, kept so a reload cannot eat it.
//
// ── WHAT THIS IS FOR ───────────────────────────────────────────────────────
// /account/testing is the longest form in the portal and the most expensive
// charge in the catalogue ($225 in person, $275 remote, +$150 for the ABCAC
// credential). Until migration 077 nothing was written until the member
// pressed "Save & Continue to Payment", so a reload lost every field and every
// attached file. This module holds the pure rules for the draft that now backs
// that form: the shape stored, the sanitizing on the way in, the form state
// read back out, and the sentences the member is shown.
//
// ── WHAT IS NOT HERE ───────────────────────────────────────────────────────
// Authority. Nothing in a draft is trusted. `createTestingRequest` re-validates
// every field on submit exactly as it does for a member who never saved one,
// and /api/stripe/checkout resolves the price from the catalogue either way.
// A draft is a text buffer, on the same footing as the stored selections in
// save-certification-sync.ts: they exist so the checkboxes can be re-ticked,
// and everything that decides anything is recomputed.
//
// Pure functions only — no Supabase, no React — so the rules are unit-tested.

import { isCredentialLevel, isExamCode, isTestingMode, type TestingMode } from "@/lib/testing-requests";

/** The table migration 077 adds. Named once so a query cannot misspell it. */
export const TESTING_DRAFTS_TABLE = "testing_request_drafts";

/** Caps, so a hostile or broken client cannot post an unbounded row. */
const MAX_TEXT = 500;
const MAX_ADDRESS = 2000;
const MAX_ACCOMMODATIONS = 20;
/** The form's own limit on supporting files, and testing_requests' too. */
export const MAX_DRAFT_DOCUMENTS = 10;

/**
 * What the member typed. Every field is optional and may be empty: that is the
 * point of a draft. `testingMode` is the one field with a real default, because
 * the form always has one of the two radio buttons selected.
 */
export type TestingDraftDetails = {
  purchaserFirstName: string;
  purchaserLastName: string;
  purchaserEmail: string;
  purchaserPhone: string;
  purchaserAddress: string;
  purchaserDateOfBirth: string;
  examCode: string;
  testingMode: TestingMode;
  testingLocation: string;
  seeksAbcacCredential: boolean;
  credentialLevel: string;
  /** "" (not answered yet), "yes" or "no" — the form's three-state select. */
  azbbheApproved: string;
  azbbheReference: string;
  payingForOther: boolean;
  testerFirstName: string;
  testerLastName: string;
  testerEmail: string;
  testerAddress: string;
  testerDateOfBirth: string;
  accommodationsRequested: boolean;
  accommodationsDetail: string[];
};

/** One file already uploaded to the draft, in the private bucket. */
export type TestingDraftDocument = { name: string; path: string };

/** A draft as the page reads it back and the form restores itself from. */
export type TestingDraftView = {
  id: string;
  details: TestingDraftDetails;
  azbbheLetterName: string | null;
  azbbheLetterPath: string | null;
  supportingDocuments: TestingDraftDocument[];
  savedAt: string | null;
};

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

/** An empty draft — also what a row with unreadable `details` reads back as. */
export function emptyTestingDraftDetails(): TestingDraftDetails {
  return {
    purchaserFirstName: "",
    purchaserLastName: "",
    purchaserEmail: "",
    purchaserPhone: "",
    purchaserAddress: "",
    purchaserDateOfBirth: "",
    examCode: "",
    testingMode: "in_person",
    testingLocation: "",
    seeksAbcacCredential: false,
    credentialLevel: "",
    azbbheApproved: "",
    azbbheReference: "",
    payingForOther: false,
    testerFirstName: "",
    testerLastName: "",
    testerEmail: "",
    testerAddress: "",
    testerDateOfBirth: "",
    accommodationsRequested: false,
    accommodationsDetail: [],
  };
}

/**
 * Sanitize whatever the client posted into the stored shape.
 *
 * Deliberately NOT a validator: an unrecognized exam code or credential level
 * is dropped rather than refused, because refusing a draft is refusing to keep
 * the member's work — the submit path is where "select a valid exam" belongs,
 * and it still says so. What this does is bound the lengths, keep the booleans
 * boolean, and make sure the three vocabulary fields can only ever come back as
 * something the form's own controls can display.
 */
export function normalizeTestingDraftDetails(input: unknown): TestingDraftDetails {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const mode = text(raw.testingMode);
  const azbbhe = text(raw.azbbheApproved, 8);
  const examCode = text(raw.examCode, 16);
  const credentialLevel = text(raw.credentialLevel, 16);
  return {
    purchaserFirstName: text(raw.purchaserFirstName),
    purchaserLastName: text(raw.purchaserLastName),
    purchaserEmail: text(raw.purchaserEmail),
    purchaserPhone: text(raw.purchaserPhone),
    purchaserAddress: text(raw.purchaserAddress, MAX_ADDRESS),
    purchaserDateOfBirth: text(raw.purchaserDateOfBirth, 40),
    examCode: isExamCode(examCode) ? examCode : "",
    testingMode: isTestingMode(mode) ? mode : "in_person",
    testingLocation: text(raw.testingLocation),
    seeksAbcacCredential: flag(raw.seeksAbcacCredential),
    credentialLevel: isCredentialLevel(credentialLevel) ? credentialLevel : "",
    azbbheApproved: azbbhe === "yes" || azbbhe === "no" ? azbbhe : "",
    azbbheReference: text(raw.azbbheReference, 120),
    payingForOther: flag(raw.payingForOther),
    testerFirstName: text(raw.testerFirstName),
    testerLastName: text(raw.testerLastName),
    testerEmail: text(raw.testerEmail),
    testerAddress: text(raw.testerAddress, MAX_ADDRESS),
    testerDateOfBirth: text(raw.testerDateOfBirth, 40),
    accommodationsRequested: flag(raw.accommodationsRequested),
    accommodationsDetail: Array.isArray(raw.accommodationsDetail)
      ? raw.accommodationsDetail.map((item) => text(item, 120)).filter(Boolean).slice(0, MAX_ACCOMMODATIONS)
      : [],
  };
}

/** Sanitize a stored `[{ name, path }, …]` list, dropping anything malformed. */
export function normalizeTestingDraftDocuments(input: unknown): TestingDraftDocument[] {
  if (!Array.isArray(input)) return [];
  const out: TestingDraftDocument[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const { name, path } = item as Record<string, unknown>;
    const cleanName = text(name, 255);
    const cleanPath = typeof path === "string" ? path.trim() : "";
    if (cleanName && cleanPath) out.push({ name: cleanName, path: cleanPath });
    if (out.length === MAX_DRAFT_DOCUMENTS) break;
  }
  return out;
}

/**
 * True when the error means `testing_request_drafts` is not in this database
 * yet, i.e. migration 077 has not been applied.
 *
 * WHY THIS EXISTS. The code and the migration do not ship together: the owner
 * applies migrations by hand (CLAUDE.md), so there is a window — possibly days,
 * and possibly across the day a real candidate is registering — where this
 * deploy is live and the table is not. Without this check, every single load of
 * /account/testing would read a 404 from PostgREST, call it a failed read, and
 * print "we could not check whether you have a saved draft" above the form. The
 * banner would be true in the narrow sense and useless in every other: there is
 * no draft to lose, nothing is wrong, and nothing the member does will clear it.
 *
 * So an absent table is not a failure, it is the feature not being switched on
 * yet: the page hides the draft controls and behaves exactly as it did before
 * this work, which is the same promise migration 075 makes for
 * checkout_reservations (`missingTable` in src/lib/checkout-reservation.ts).
 * A real failure — permission denied, a dropped connection — is still a
 * failure and still says so.
 */
export function testingDraftsTableMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === "42P01"
    || code === "PGRST205"
    || /does not exist|schema cache/i.test(typeof message === "string" ? message : "")
  );
}

/**
 * Where a draft's uploads live: the member's own folder, under `testing/drafts`
 * so they can never be confused with a submitted registration's files (which
 * sit at `<member>/testing/<requestId>/`). The member id is the first segment
 * for the same reason it is on the request path — a member can only ever write
 * inside their own folder in the private bucket.
 */
export function testingDraftDocumentPrefix(memberId: string, draftId: string): string {
  return `${memberId}/testing/drafts/${draftId}/`;
}

/**
 * The row a page read, as the form wants it. A row whose `details` is not a
 * usable object comes back as an EMPTY draft rather than as no draft at all,
 * because the uploads on that row are real and the member has to be able to see
 * them — "your files are attached, your typing is not" is the truth in that
 * case, and it is the only case this function invents anything for.
 */
export function toTestingDraftView(row: {
  id?: unknown;
  details?: unknown;
  azbbhe_letter_name?: unknown;
  azbbhe_letter_path?: unknown;
  supporting_documents?: unknown;
  updated_at?: unknown;
} | null | undefined): TestingDraftView | null {
  if (!row || typeof row.id !== "string" || !row.id) return null;
  return {
    id: row.id,
    details: normalizeTestingDraftDetails(row.details),
    azbbheLetterName: text(row.azbbhe_letter_name, 255) || null,
    azbbheLetterPath: typeof row.azbbhe_letter_path === "string" && row.azbbhe_letter_path.trim()
      ? row.azbbhe_letter_path.trim()
      : null,
    supportingDocuments: normalizeTestingDraftDocuments(row.supporting_documents),
    savedAt: typeof row.updated_at === "string" && row.updated_at ? row.updated_at : null,
  };
}

/**
 * Is there an AZBBHE approval letter on file for this draft?
 *
 * The form requires that letter before it will submit an AZBBHE-approved
 * candidate. A draft that already carries one satisfies that requirement, and
 * this is the question the form asks instead of looking only at the file input
 * — which is empty after every reload, so asking the input alone would refuse a
 * member who HAS uploaded their letter and tell them to upload it again.
 */
export function draftHasAzbbheLetter(draft: TestingDraftView | null | undefined): boolean {
  return Boolean(draft?.azbbheLetterPath && draft.azbbheLetterName);
}

/* ───────────────────────────────────────────────────────────────────────────
 * THE SENTENCES
 *
 * Kept here beside the rules so the wording is reviewed in one place, and so a
 * "use server" action — which may export only async functions — can import them
 * rather than declare them.
 *
 * Each one names a cause the caller has actually established. In particular,
 * supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing thrown,
 * no enclosing try/catch reached) and a PostgREST UPDATE that matches zero rows
 * returns NO error at all — so "saved" and "we could not save" are different
 * sentences only if the caller binds `error` AND counts the rows that came
 * back. TESTING_DRAFT_NOT_SAVED below is the zero-row case, which used to be
 * indistinguishable from success everywhere this pattern appears in the repo.
 * ─────────────────────────────────────────────────────────────────────────── */

/** The draft was written. Says what it does and does not mean. */
export const TESTING_DRAFT_SAVED =
  "Draft saved. You can safely leave this page and come back to finish your registration — "
  + "nothing has been submitted to ABCAC and nothing has been charged yet.";

/** The write failed outright (a bound `error` from Supabase). */
export const TESTING_DRAFT_SAVE_FAILED =
  "We could not save your draft just now. Everything you have typed is still on this page — "
  + "please try again, and contact ABCAC if it keeps happening.";

/**
 * The UPDATE ran and matched no row: the draft is gone (another tab discarded
 * it, or the account's row was removed). Nothing was stored, so the member must
 * not be told it was — and the way out is the Save button they just pressed,
 * because the next save finds no draft and inserts one.
 */
export const TESTING_DRAFT_NOT_SAVED =
  "We could not save your draft — the saved draft this page was holding is no longer on your account, "
  + "so nothing was stored. Everything you have typed is still on this page. Press Save draft again to "
  + "store it as a new draft, and contact ABCAC if it keeps happening.";

/** The page could not read the draft. Never shown as "you have no draft". */
export const TESTING_DRAFT_LOAD_FAILED =
  "We could not check whether you have a saved exam registration draft just now, so this form has "
  + "started blank. Nothing you saved has been lost — refresh this page in a moment before filling it "
  + "in again, so you do not have to type it twice.";

/**
 * The registration was created, but the files attached to the draft it came
 * from could not be moved onto it.
 *
 * This is the one case where the member has to hear about a partial success:
 * the form showed them those files as attached, and they are not on the
 * registration ABCAC will work from. It points at ABCAC rather than at the
 * form, because re-filling the form is a SECOND registration and a second
 * $225-$275 exam fee — the same reason TESTING_ATTACHMENT_NOT_SAVED does.
 */
export const TESTING_DRAFT_DOCUMENTS_NOT_CARRIED =
  "Your registration was saved, but the files you had attached to your draft could not be moved onto "
  + "it, so ABCAC cannot see them yet. Do not start a new registration — a second registration is a "
  + "second exam fee. Contact ABCAC and staff will attach them to the registration you already have.";

/** An upload landed in storage but could not be recorded on the draft. */
export const TESTING_DRAFT_ATTACHMENT_NOT_SAVED =
  "Your file was uploaded but could not be attached to your draft, so it will not be part of your "
  + "registration. Your draft itself is saved. Try attaching the file again before you submit, and "
  + "contact ABCAC if it keeps happening.";

/**
 * Reached a draft action while migration 077 is unapplied. The controls are
 * hidden in that state, so this is only for a page that was already open when
 * the deploy landed — it must not read as "your work was lost", because there
 * was never anywhere to put it.
 */
export const TESTING_DRAFT_NOT_AVAILABLE =
  "Saving a draft is not switched on yet, so nothing was stored. Everything you have typed is still "
  + "on this page — complete the form and submit it, or refresh this page to see the current version.";

/** The member pressed Discard and the row really went. */
export const TESTING_DRAFT_DISCARDED =
  "Draft discarded. This form is now blank, and nothing was submitted to ABCAC.";

/** Discard failed; the draft is still there, which is what the member must hear. */
export const TESTING_DRAFT_DISCARD_FAILED =
  "We could not discard your draft just now, so it is still saved. Try again, and contact ABCAC if it "
  + "keeps happening.";
