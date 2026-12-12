"use server";

// ABCAC — the exam-registration form's draft, saved and read back honestly.
//
// Every read and every write below BINDS its `error`, and every UPDATE asks for
// the affected row back with `.select("id")` and counts it. That is not
// defensive habit, it is the only way these answers can be true:
//
//   * supabase-js RESOLVES a failed query as `{ data: null, error }` and throws
//     nothing, so an enclosing try/catch never sees it and `const { data } =
//     await …` is a complete, silent swallow;
//   * a PostgREST UPDATE that matches ZERO rows is not an error either — it
//     resolves with no error at all, so "saved" would be printed for a write
//     that stored nothing.
//
// The sentences are in src/lib/testing-draft.ts, beside the rules, and each one
// names a cause established here. Raw Postgres text never crosses the boundary:
// CLAUDE.md, via logAndMask.

import { requireUserId } from "@/lib/auth/current-user";
import { logAndMask } from "@/lib/member-safe-error";
import { rowsChanged } from "@/lib/write-outcome";
import {
  MAX_DRAFT_DOCUMENTS,
  TESTING_DRAFTS_TABLE,
  TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
  TESTING_DRAFT_DISCARD_FAILED,
  TESTING_DRAFT_NOT_AVAILABLE,
  TESTING_DRAFT_NOT_SAVED,
  TESTING_DRAFT_SAVE_FAILED,
  testingDraftsTableMissing,
  normalizeTestingDraftDetails,
  normalizeTestingDraftDocuments,
  testingDraftDocumentPrefix,
  type TestingDraftDocument,
} from "@/lib/testing-draft";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export type SaveTestingDraftResult =
  | { ok: true; id: string; savedAt: string }
  | { ok: false; error: string };

export type TestingDraftWriteResult = { ok: boolean; error?: string };

/**
 * Store what the member has typed so far, reusing their existing draft.
 *
 * Reuse rather than insert, for the reason saveDigitalApplication spells out
 * for the application packet: two drafts for one form both look alike, the page
 * cannot tell which one the member just typed into, and the symptom is a saved
 * draft that reads as EMPTY after a reload. Migration 077's unique index on
 * member_id is the backstop for the same rule, so even two tabs racing cannot
 * produce a second row.
 *
 * Nothing here validates the registration. A draft is allowed to be as
 * incomplete as the member left it — refusing to store an unfinished form is
 * refusing to do the one thing this action exists for. createTestingRequest
 * still applies every rule on submit.
 */
export async function saveTestingRequestDraft(details: unknown): Promise<SaveTestingDraftResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const clean = normalizeTestingDraftDetails(details);

  // Which row this write lands on. A failed lookup is NOT "the member has no
  // draft": inserting on that assumption would hit the unique index (or, if it
  // somehow did not, leave two rows), so a read that did not happen is refused
  // here rather than guessed at.
  const { data: existing, error: lookupError } = await admin
    .from(TESTING_DRAFTS_TABLE)
    .select("id")
    .eq("member_id", memberId)
    .maybeSingle();
  if (lookupError) {
    // Migration 077 unapplied: the controls are hidden for that, so only a page
    // already open when the deploy landed reaches here. "Not switched on yet"
    // is what happened; "we could not save your draft" would imply a fault and
    // invite them to keep pressing a button that cannot work.
    if (testingDraftsTableMissing(lookupError)) {
      return { ok: false, error: logAndMask("account/testing:draft-lookup", lookupError, TESTING_DRAFT_NOT_AVAILABLE) };
    }
    return { ok: false, error: logAndMask("account/testing:draft-lookup", lookupError, TESTING_DRAFT_SAVE_FAILED) };
  }

  const savedAt = new Date().toISOString();
  if (existing?.id) {
    const { data: updated, error } = await admin
      .from(TESTING_DRAFTS_TABLE)
      .update({ details: clean })
      .eq("id", existing.id)
      .eq("member_id", memberId)
      .select("id")
      .maybeSingle();
    if (error) {
      return { ok: false, error: logAndMask("account/testing:draft-update", error, TESTING_DRAFT_SAVE_FAILED) };
    }
    // The zero-row case. The row was there a moment ago and is not now, so
    // nothing was stored and the member must not read "Draft saved."
    if (rowsChanged(updated) === 0) {
      return {
        ok: false,
        error: logAndMask(
          "account/testing:draft-update",
          `draft update matched no row — draft ${existing.id} is no longer on this account`,
          TESTING_DRAFT_NOT_SAVED,
        ),
      };
    }
    return { ok: true, id: existing.id, savedAt };
  }

  const { data: inserted, error: insertError } = await admin
    .from(TESTING_DRAFTS_TABLE)
    .insert({ member_id: memberId, details: clean })
    .select("id")
    .single();
  if (insertError || !inserted?.id) {
    return {
      ok: false,
      error: logAndMask(
        "account/testing:draft-insert",
        insertError ?? "draft insert returned no row id",
        TESTING_DRAFT_SAVE_FAILED,
      ),
    };
  }
  return { ok: true, id: inserted.id, savedAt };
}

/**
 * Record supporting files the member uploaded to their draft.
 *
 * Scoped twice over: to the signed-in member's row, and to paths inside that
 * member's own draft folder in the private bucket, so one member can never
 * attach a file to another's draft — the same rule attachTestingDocuments
 * applies to a submitted registration.
 *
 * ADDITIVE, deliberately. The member may come back more than once and add a
 * file each time, and a replacing write would quietly drop the files they
 * attached on the earlier visit. Because that means reading what is already
 * there, a FAILED read refuses rather than falling back to an empty list:
 * "we could not read your existing files" must never be acted on as "there are
 * none", which would unattach real files ABCAC is holding.
 */
export async function attachTestingDraftDocuments(
  draftId: string,
  documents: TestingDraftDocument[],
): Promise<TestingDraftWriteResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const prefix = testingDraftDocumentPrefix(memberId, draftId);
  const incoming = (documents ?? [])
    .filter((document) => document.name?.trim() && document.path?.startsWith(prefix))
    .map((document) => ({ name: document.name.trim().slice(0, 255), path: document.path }));
  if (incoming.length !== (documents ?? []).length) return { ok: false, error: "Invalid supporting document." };
  if (!incoming.length) return { ok: true };

  const { data: current, error: readError } = await admin
    .from(TESTING_DRAFTS_TABLE)
    .select("id,supporting_documents")
    .eq("id", draftId)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) {
    return { ok: false, error: logAndMask("account/testing:draft-documents-read", readError, TESTING_DRAFT_ATTACHMENT_NOT_SAVED) };
  }
  if (!current) {
    return {
      ok: false,
      error: logAndMask(
        "account/testing:draft-documents-read",
        `draft ${draftId} is not on this account`,
        TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
      ),
    };
  }

  const kept = normalizeTestingDraftDocuments(current.supporting_documents);
  const seen = new Set(kept.map((document) => document.path));
  const merged = [...kept, ...incoming.filter((document) => !seen.has(document.path))].slice(0, MAX_DRAFT_DOCUMENTS);

  const { data: updated, error } = await admin
    .from(TESTING_DRAFTS_TABLE)
    .update({ supporting_documents: merged })
    .eq("id", draftId)
    .eq("member_id", memberId)
    .select("id")
    .maybeSingle();
  if (error) {
    return { ok: false, error: logAndMask("account/testing:draft-documents", error, TESTING_DRAFT_ATTACHMENT_NOT_SAVED) };
  }
  if (rowsChanged(updated) === 0) {
    return {
      ok: false,
      error: logAndMask(
        "account/testing:draft-documents",
        `update matched no row — draft ${draftId} is gone or is not this member's`,
        TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
      ),
    };
  }
  return { ok: true };
}

/**
 * Record the AZBBHE approval-to-test letter uploaded to a draft. One letter per
 * registration, so this one replaces rather than appends — a member who uploads
 * a second letter means the second one.
 */
export async function attachTestingDraftAzbbheLetter(
  draftId: string,
  letter: TestingDraftDocument,
): Promise<TestingDraftWriteResult> {
  const memberId = await requireUserId();
  const name = letter?.name?.trim().slice(0, 255) ?? "";
  if (!name || !letter.path?.startsWith(testingDraftDocumentPrefix(memberId, draftId))) {
    return { ok: false, error: "Invalid AZBBHE approval letter upload." };
  }

  const admin = createSupabaseAdminClient();
  const { data: updated, error } = await admin
    .from(TESTING_DRAFTS_TABLE)
    .update({ azbbhe_letter_path: letter.path, azbbhe_letter_name: name })
    .eq("id", draftId)
    .eq("member_id", memberId)
    .select("id")
    .maybeSingle();
  if (error) {
    return { ok: false, error: logAndMask("account/testing:draft-letter", error, TESTING_DRAFT_ATTACHMENT_NOT_SAVED) };
  }
  if (rowsChanged(updated) === 0) {
    return {
      ok: false,
      error: logAndMask(
        "account/testing:draft-letter",
        `update matched no row — draft ${draftId} is gone or is not this member's`,
        TESTING_DRAFT_ATTACHMENT_NOT_SAVED,
      ),
    };
  }
  return { ok: true };
}

/**
 * Throw the member's draft away because they asked to.
 *
 * A DELETE that matches no row is not a failure here: the member asked for
 * there to be no draft, and there is none. Only a bound `error` is a failure,
 * and it is reported as "it is still saved", which is what is true.
 */
export async function discardTestingRequestDraft(): Promise<TestingDraftWriteResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const { error } = await admin.from(TESTING_DRAFTS_TABLE).delete().eq("member_id", memberId);
  if (error) {
    return { ok: false, error: logAndMask("account/testing:draft-discard", error, TESTING_DRAFT_DISCARD_FAILED) };
  }
  return { ok: true };
}
