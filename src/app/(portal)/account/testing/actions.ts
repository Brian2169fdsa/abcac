"use server";

import { requireUserId } from "@/lib/auth/current-user";
import { logAndMask } from "@/lib/member-safe-error";
import {
  duplicateTestingRequestMessage,
  findDuplicateTestingRequest,
  isCredentialLevel,
  isExamCode,
  isTestingMode,
  TESTING_ATTACHMENT_NOT_SAVED,
} from "@/lib/testing-requests";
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
};

type Result =
  | { ok: true; id: string }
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
  }).select("id").single();

  if (error || !data) return { ok: false, error: logAndMask("createTestingRequest", error ?? "insert returned no row") };
  return { ok: true, id: data.id };
}

export async function attachTestingDocuments(id: string, documents: SupportingDocument[]): Promise<{ ok: boolean; error?: string }> {
  const memberId = await requireUserId();
  const cleanDocuments = documents
    .filter((document) => document.name.trim() && document.path.startsWith(`${memberId}/testing/${id}/`))
    .slice(0, 10)
    .map((document) => ({ name: document.name.trim().slice(0, 255), path: document.path }));
  if (cleanDocuments.length !== documents.length) return { ok: false, error: "Invalid supporting document." };

  const admin = createSupabaseAdminClient();
  // `.select("id")` is the whole point: a PostgREST UPDATE that matches no row
  // returns no error, so a wrong id, another member's id or a row removed in
  // the meantime all used to answer { ok: true } — the member was told their
  // documents were attached and staff never saw them.
  const { data: updated, error } = await admin
    .from("testing_requests")
    .update({ supporting_documents: cleanDocuments })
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
