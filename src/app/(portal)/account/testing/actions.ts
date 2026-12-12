"use server";

import { requireUserId } from "@/lib/auth/current-user";
import { logAndMask } from "@/lib/member-safe-error";
import { isCredentialLevel, isExamCode, isTestingMode } from "@/lib/testing-requests";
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

type Result = { ok: true; id: string } | { ok: false; error: string };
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
  const { error } = await admin.from("testing_requests").update({ supporting_documents: cleanDocuments }).eq("id", id).eq("member_id", memberId);
  return error ? { ok: false, error: logAndMask("attachTestingDocuments", error) } : { ok: true };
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
  const { error } = await admin
    .from("testing_requests")
    .update({ azbbhe_letter_path: letter.path, azbbhe_letter_name: name })
    .eq("id", id)
    .eq("member_id", memberId);
  return error ? { ok: false, error: logAndMask("attachAzbbheLetter", error) } : { ok: true };
}
