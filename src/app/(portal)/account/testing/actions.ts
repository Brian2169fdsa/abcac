"use server";

import { requireUserId } from "@/lib/auth/current-user";
import { describeError, logAndMask } from "@/lib/member-safe-error";
import {
  duplicateTestingRequestMessage,
  findDuplicateTestingRequest,
  isCredentialLevel,
  isExamCode,
  isTestingMode,
  TESTING_ATTACHMENT_NOT_SAVED,
} from "@/lib/testing-requests";
import {
  MAX_DRAFT_DOCUMENTS,
  TESTING_DRAFTS_TABLE,
  normalizeTestingDraftDocuments,
  type TestingDraftDocument,
} from "@/lib/testing-draft";
import { rowsChanged } from "@/lib/write-outcome";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export type TestingRequestInput = {
  purchaserFirstName: string;
  purchaserLastName: string;
  purchaserEmail: string;
  purchaserPhone: string;
  purchaserAddress: string;
  purchaserDateOfBirth: string;
  examCode: string;
  testingMode: string;
  testingLocation: string;
  seeksAbcacCredential: boolean;
  credentialLevel: string;
  azbbheApproved: boolean;
  /** AZBBHE applicant or license number — required when azbbheApproved. */
  azbbheReference?: string;
  payingForOther: boolean;
  testerFirstName: string;
  testerLastName: string;
  testerEmail: string;
  testerAddress: string;
  testerDateOfBirth: string;
  accommodationsRequested: boolean;
  accommodationsDetail?: string[];
  /**
   * The draft this submit came from, when the member restored one. Sent by the
   * form only when /account/testing actually read a draft back, so a submit
   * that never involved one does not read the drafts table at all.
   *
   * It is safe to take from the client because it is only ever used scoped to
   * `member_id` below: the worst a forged id can do is name a draft of the
   * member's own, and the files on it are already theirs.
   */
  draftId?: string | null;
};

type Result =
  | {
      ok: true;
      id: string;
      /**
       * Set when the registration was created but the files from the member's
       * draft could not be moved onto it. The registration is real and payable;
       * the attachments are not on it, which the member has to be told because
       * the form showed them as attached. Absent means there was nothing to
       * carry or the carry landed.
       */
      draftCarryFailed?: true;
    }
  /** `duplicateId` is set when the submit matched a saved, unpaid registration
   *  for the same seat, so the form can offer to resume payment on that one. */
  | { ok: false; error: string; duplicateId?: string };
type SupportingDocument = { name: string; path: string };

function clean(value: string) {
  return value.trim();
}

export async function createTestingRequest(input: TestingRequestInput): Promise<Result> {
  const memberId = await requireUserId();
  const purchaser = {
    firstName: clean(input.purchaserFirstName),
    lastName: clean(input.purchaserLastName),
    email: clean(input.purchaserEmail).toLowerCase(),
    phone: clean(input.purchaserPhone),
    address: clean(input.purchaserAddress),
    dob: input.purchaserDateOfBirth,
  };
  const tester = input.payingForOther
    ? {
        firstName: clean(input.testerFirstName),
        lastName: clean(input.testerLastName),
        email: clean(input.testerEmail).toLowerCase(),
        address: clean(input.testerAddress),
        dob: input.testerDateOfBirth,
      }
    : { firstName: purchaser.firstName, lastName: purchaser.lastName, email: purchaser.email, address: purchaser.address, dob: purchaser.dob };

  if (!purchaser.firstName || !purchaser.lastName || !purchaser.email || !purchaser.phone || !purchaser.address || !purchaser.dob) {
    return { ok: false, error: "Complete all purchaser fields." };
  }
  if (!tester.firstName || !tester.lastName || !tester.email || !tester.address || !tester.dob) {
    return { ok: false, error: "Complete all tester fields." };
  }
  if (!isExamCode(input.examCode) || !isTestingMode(input.testingMode)) {
    return { ok: false, error: "Select a valid exam and testing mode." };
  }
  if (input.seeksAbcacCredential && !isCredentialLevel(input.credentialLevel)) {
    return { ok: false, error: "Select the ABCAC credential you are pursuing." };
  }
  if (input.testingMode === "in_person" && !clean(input.testingLocation)) {
    return { ok: false, error: "Enter your preferred in-person testing area." };
  }
  // AZBBHE approval can no longer be purely self-reported: ABCAC has to be able
  // to confirm it before pre-registering a licensure candidate with SMT. The
  // approval letter itself is uploaded by attachAzbbheLetter below, once this
  // row exists and the upload has a request id to live under.
  const azbbheReference = clean(input.azbbheReference ?? "");
  if (input.azbbheApproved && !azbbheReference) {
    return { ok: false, error: "Enter your AZBBHE applicant or license number." };
  }

  const admin = createSupabaseAdminClient();

  // One exam seat, one saved request. A resubmit — after backing out of Stripe,
  // or after the form's own "your request was saved" error — used to leave two
  // awaiting_payment rows for one seat, each with its own live Complete payment
  // button, and paying both is paying twice for one exam. The match is narrow
  // (same exam, same mode, same tester, saved recently) so a second candidate
  // or a second exam is never refused, and the member is offered the saved row
  // rather than told "no". A failed lookup never blocks the registration: it is
  // logged and the insert goes ahead, and /api/stripe/checkout still refuses to
  // charge any single row twice.
  const { data: saved, error: savedError } = await admin
    .from("testing_requests")
    .select("id,exam_code,testing_mode,tester_email,status,created_at")
    .eq("member_id", memberId)
    .eq("status", "awaiting_payment")
    .order("created_at", { ascending: false })
    .limit(20);
  if (savedError) {
    logAndMask("createTestingRequest:duplicate-check", savedError);
  } else {
    const duplicate = findDuplicateTestingRequest(saved, {
      examCode: input.examCode,
      testingMode: input.testingMode,
      testerEmail: tester.email,
    });
    if (duplicate) {
      return {
        ok: false,
        error: duplicateTestingRequestMessage(input.examCode, input.testingMode),
        duplicateId: duplicate.id,
      };
    }
  }

  // ── The draft's attachments come with it ──────────────────────────────────
  // A member who uploaded their AZBBHE approval letter and three transcripts
  // to a draft was shown those files as attached, so they have to end up on
  // the registration the draft becomes. They are copied into the INSERT rather
  // than written afterwards, so the row is never briefly a registration with
  // the files missing, and the paths come off the member's OWN draft row — the
  // client never gets to name a storage path here.
  //
  // A read that did not happen is not an empty draft. It cannot block the
  // registration either (that would stop the member paying at all over a
  // scratchpad), so it is logged, the insert goes ahead without the files, and
  // `draftCarryFailed` tells the form to say so instead of letting the member
  // believe ABCAC has documents it does not.
  let carriedDocuments: TestingDraftDocument[] = [];
  let carriedLetter: { path: string; name: string } | null = null;
  let draftCarryFailed = false;
  let draftToConsume: string | null = null;
  const draftId = (input.draftId ?? "").trim();
  if (draftId) {
    const { data: draft, error: draftError } = await admin
      .from(TESTING_DRAFTS_TABLE)
      .select("id,azbbhe_letter_path,azbbhe_letter_name,supporting_documents")
      .eq("id", draftId)
      .eq("member_id", memberId)
      .maybeSingle();
    if (draftError || !draft?.id) {
      draftCarryFailed = true;
      logAndMask(
        "createTestingRequest:draft-carry",
        draftError ?? `draft ${draftId} is not on this account, so its uploads were not carried over`,
      );
    } else {
      draftToConsume = draft.id;
      carriedDocuments = normalizeTestingDraftDocuments(draft.supporting_documents);
      const letterPath = typeof draft.azbbhe_letter_path === "string" ? draft.azbbhe_letter_path.trim() : "";
      const letterName = typeof draft.azbbhe_letter_name === "string" ? draft.azbbhe_letter_name.trim() : "";
      if (letterPath && letterName) carriedLetter = { path: letterPath, name: letterName.slice(0, 255) };
    }
  }

  const { data, error } = await admin.from("testing_requests").insert({
    member_id: memberId,
    purchaser_first_name: purchaser.firstName,
    purchaser_last_name: purchaser.lastName,
    purchaser_email: purchaser.email,
    purchaser_phone: purchaser.phone,
    purchaser_address: purchaser.address,
    purchaser_date_of_birth: purchaser.dob,
    exam_code: input.examCode,
    testing_mode: input.testingMode,
    testing_location: input.testingMode === "in_person" ? clean(input.testingLocation) : "Remote proctored",
    seeks_abcac_credential: input.seeksAbcacCredential,
    credential_level: input.seeksAbcacCredential ? input.credentialLevel : null,
    azbbhe_approved: input.azbbheApproved,
    azbbhe_reference: input.azbbheApproved ? azbbheReference : null,
    paying_for_other: input.payingForOther,
    tester_first_name: tester.firstName,
    tester_last_name: tester.lastName,
    tester_email: tester.email,
    tester_address: tester.address,
    tester_date_of_birth: tester.dob,
    accommodations_requested: input.accommodationsRequested,
    accommodations_detail: input.accommodationsRequested && input.accommodationsDetail?.length
      ? input.accommodationsDetail.map((item) => clean(item)).filter(Boolean).slice(0, 20).join("; ")
      : null,
    ...(carriedDocuments.length ? { supporting_documents: carriedDocuments } : {}),
    ...(carriedLetter ? { azbbhe_letter_path: carriedLetter.path, azbbhe_letter_name: carriedLetter.name } : {}),
  }).select("id").single();

  if (error || !data) return { ok: false, error: logAndMask("createTestingRequest", error ?? "insert returned no row") };

  // The draft has become a registration, so it stops existing: leaving it would
  // reload into the form as unfinished work the member has in fact finished,
  // and the obvious next thing to do with it is register the same seat twice.
  //
  // A failed delete is LOGGED AND NOT REPORTED, on the same reasoning as the
  // orphaned staff review task in save-certification-sync.ts. What the member
  // asked for happened: the row above is written, it is listed on
  // /account/testing and it is payable. Nothing they could be told here has an
  // action attached to it, and the duplicate they might be pushed into is
  // already guarded — findDuplicateTestingRequest refuses an identical second
  // registration and /api/stripe/checkout refuses a second charge on any one
  // row. So the id goes to the log for ABCAC to tidy.
  if (draftToConsume) {
    const { error: discardError } = await admin
      .from(TESTING_DRAFTS_TABLE)
      .delete()
      .eq("id", draftToConsume)
      .eq("member_id", memberId);
    if (discardError) {
      logAndMask(
        "createTestingRequest:draft-consume",
        `registration ${data.id} was created from draft ${draftToConsume}, but the draft was not`
        + ` deleted and will reload into the form: ${describeError(discardError)}`,
      );
    }
  }

  return { ok: true, id: data.id, ...(draftCarryFailed ? { draftCarryFailed: true as const } : {}) };
}

export async function attachTestingDocuments(id: string, documents: SupportingDocument[]): Promise<{ ok: boolean; error?: string }> {
  const memberId = await requireUserId();
  const cleanDocuments = documents
    .filter((document) => document.name.trim() && document.path.startsWith(`${memberId}/testing/${id}/`))
    .slice(0, 10)
    .map((document) => ({ name: document.name.trim().slice(0, 255), path: document.path }));
  if (cleanDocuments.length !== documents.length) return { ok: false, error: "Invalid supporting document." };
  if (!cleanDocuments.length) return { ok: true };

  const admin = createSupabaseAdminClient();
  // ADDITIVE, not replacing. A registration can already carry files before this
  // runs: createTestingRequest copies across whatever the member attached to
  // their draft, so writing only the files uploaded during THIS submit would
  // silently unattach the ones they uploaded on an earlier visit — files the
  // form had shown them as attached and that staff need in order to
  // pre-register them.
  //
  // Which means reading the existing list, and a FAILED read refuses rather
  // than falling back to `[]`: supabase-js resolves a failed query as
  // `{ data: null, error }`, and treating that as "there are no files yet" is
  // how a write deletes real documents ABCAC is holding.
  const { data: current, error: readError } = await admin
    .from("testing_requests")
    .select("id,supporting_documents")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: logAndMask("attachTestingDocuments:read", readError, TESTING_ATTACHMENT_NOT_SAVED) };
  if (!current) {
    return {
      ok: false,
      error: logAndMask(
        "attachTestingDocuments:read",
        "read matched no row — wrong request id, another member's request, or the request is gone",
        TESTING_ATTACHMENT_NOT_SAVED,
      ),
    };
  }
  const kept = normalizeTestingDraftDocuments(current.supporting_documents);
  const keptPaths = new Set(kept.map((document) => document.path));
  const merged = [...kept, ...cleanDocuments.filter((document) => !keptPaths.has(document.path))]
    .slice(0, MAX_DRAFT_DOCUMENTS);

  // `.select("id")` is the whole point: a PostgREST UPDATE that matches no row
  // returns no error, so a wrong id, another member's id or a row removed in
  // the meantime all used to answer { ok: true } — the member was told their
  // documents were attached and staff never saw them.
  const { data: updated, error } = await admin
    .from("testing_requests")
    .update({ supporting_documents: merged })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: logAndMask("attachTestingDocuments", error) };
  if (!updated) {
    return {
      ok: false,
      error: logAndMask(
        "attachTestingDocuments",
        "update matched no row — wrong request id, another member's request, or the request is gone",
        TESTING_ATTACHMENT_NOT_SAVED,
      ),
    };
  }
  return { ok: true };
}

/**
 * Record the member's uploaded AZBBHE approval-to-test letter on their own
 * request. The file lives in the private `member-documents` bucket under the
 * member's own folder, so staff view it by signed URL and nothing is ever
 * served publicly. Scoped to the signed-in member and to a path inside their
 * own folder, so one member can never attach a file to another's request.
 */
export async function attachAzbbheLetter(id: string, letter: SupportingDocument): Promise<{ ok: boolean; error?: string }> {
  const memberId = await requireUserId();
  const name = letter.name.trim().slice(0, 255);
  if (!name || !letter.path.startsWith(`${memberId}/testing/${id}/`)) {
    return { ok: false, error: "Invalid AZBBHE approval letter upload." };
  }

  const admin = createSupabaseAdminClient();
  // Returning the row is what makes the answer honest: an UPDATE matching zero
  // rows is not an error in PostgREST, so this used to report success for a
  // letter it had written nowhere. The member believed ABCAC held their
  // approval-to-test letter and the request stalled, unexplained, at exactly
  // the step they had completed.
  const { data: updated, error } = await admin
    .from("testing_requests")
    .update({ azbbhe_letter_path: letter.path, azbbhe_letter_name: name })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: logAndMask("attachAzbbheLetter", error) };
  if (!updated) {
    return {
      ok: false,
      error: logAndMask(
        "attachAzbbheLetter",
        "update matched no row — wrong request id, another member's request, or the request is gone",
        TESTING_ATTACHMENT_NOT_SAVED,
      ),
    };
  }
  return { ok: true };
}
