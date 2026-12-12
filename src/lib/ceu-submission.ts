/**
 * CEU SUBMISSION — validation, duplicate detection and the two-write sequence
 * that logs a member's CEU hours.
 *
 * ── Why this is a module and not inline in the form ─────────────────────────
 * Logging CEU hours is TWO writes against two different services: a file into
 * the `ceu-certificates` Storage bucket and a row into `public.ceu_records`.
 * There is no transaction across them, so the order decides what a half-done
 * submission looks like. The form used to upload FIRST and insert second:
 *
 *   • upload ok, insert fails  → the certificate file sits in the bucket with
 *     no row pointing at it. Nothing of the member's hours survives, so they
 *     have to type the whole entry again, and the file is orphaned where only
 *     the service role can reach it.
 *   • update of the row fails after a good upload → a row whose
 *     `certificate_url` names a file that is not there, which a reviewer opens
 *     and gets nothing from.
 *
 * The order here is the other way round and the difference is which half
 * survives. The ROW goes in first, with `certificate_url` null, and the file is
 * attached to it afterwards:
 *
 *   • insert fails            → nothing was uploaded, nothing is orphaned, and
 *                               the member is told their hours were not saved.
 *   • upload fails            → the hours ARE saved and in the review queue;
 *                               the member is told only the certificate did not
 *                               attach and that they can add it by editing the
 *                               record.
 *   • the attaching UPDATE fails → same sentence. `certificate_url` stays null,
 *                               so no row ever points at a file that is not
 *                               there.
 *
 * A certificate is optional on this form (migration 001 has
 * `certificate_url TEXT` nullable), so "row now, file in a moment" is a state
 * the schema and the review queue already understand — it is not a new one.
 *
 * ── Submitting twice ────────────────────────────────────────────────────────
 * A disabled button is not a guard: the member can submit, lose the response to
 * a dropped connection, and try again, and nothing in the database stops the
 * second row. `findDuplicateCeuRecord` looks for an entry the member has
 * already logged for the same course, provider, date and hours before writing,
 * and a REJECTED record never blocks — resubmitting a corrected entry after a
 * rejection is the one case where two rows for one certificate are right.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logAndMask } from "@/lib/member-safe-error";
import { writeLanded } from "@/lib/scoped-write";

/** The private Storage bucket members' CEU certificates live in (migration 002). */
export const CEU_CERTIFICATE_BUCKET = "ceu-certificates";

/** Matches the bucket's own `file_size_limit` (migration 054). */
export const MAX_CERTIFICATE_BYTES = 10 * 1024 * 1024;

/** Matches the bucket's own `allowed_mime_types` (migration 054). */
export const ALLOWED_CERTIFICATE_EXTENSIONS = ["pdf", "jpg", "jpeg", "png"] as const;

/**
 * `hours` is NUMERIC(4,1): four digits total, one after the point. Anything
 * larger is rejected by Postgres with a numeric-overflow error, which is not a
 * sentence to put in front of a member.
 */
export const MAX_CERTIFICATE_HOURS = 999.9;

// ── The sentences a member reads ────────────────────────────────────────────
// Module constants so the copy is reviewable in one place, and so `logAndMask`
// can never be handed a provider's own wording by accident.

export const CEU_INCOMPLETE = "Please complete all fields.";
export const CEU_HOURS_INVALID =
  "Enter the course hours as a number greater than zero, for example 3 or 6.5.";
export const CEU_FILE_TOO_LARGE = "Certificate must be under 10MB.";
export const CEU_FILE_WRONG_TYPE = "Use a PDF, JPG, or PNG.";
export const CEU_SESSION_EXPIRED = "Session expired — please sign in again.";

export const CEU_DUPLICATE =
  "You have already logged this course for that date, so nothing was added. Check “Your CEU records” below — if that entry is wrong you can edit it while it is still pending.";

export const CEU_SAVE_FAILED =
  "We could not save that CEU record just now. Your entries are still on this page — please try again, and contact ABCAC if it keeps happening.";

/**
 * The record IS saved and queued for review; only the certificate file is not
 * attached. Says both halves, because "could not save" would be wrong and
 * would send the member to type the entry again — producing the duplicate row
 * this module exists to prevent.
 */
export const CEU_CERTIFICATE_NOT_ATTACHED =
  "Your hours were saved and are waiting for ABCAC review, but the certificate file did not upload. Open that record below and attach the certificate again, or email it to ABCAC — your hours are not lost.";

export type CeuSubmissionFields = {
  course: string;
  provider: string;
  hours: string;
  category: string;
  date: string;
};

/** Just enough of a browser File for the checks here to be unit-testable. */
export type CertificateFileLike = { name: string; size: number };

/** The extension of a filename, lowercased, or "" when it has none. */
export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Validate what the member typed. Returns the sentence to show, or null when
 * the entry is fit to write. Every branch is a sentence ABCAC wrote: no
 * validation failure here ever reaches Postgres, so none of them can come back
 * as provider text.
 */
export function validateCeuSubmission(
  fields: CeuSubmissionFields,
  file?: CertificateFileLike | null,
): string | null {
  const { course, provider, hours, category, date } = fields;
  if (!course || !provider || !hours || !category || !date) return CEU_INCOMPLETE;
  const parsed = Number(hours);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_CERTIFICATE_HOURS) {
    return CEU_HOURS_INVALID;
  }
  if (file) {
    if (file.size > MAX_CERTIFICATE_BYTES) return CEU_FILE_TOO_LARGE;
    if (!(ALLOWED_CERTIFICATE_EXTENSIONS as readonly string[]).includes(fileExtension(file.name))) {
      return CEU_FILE_WRONG_TYPE;
    }
  }
  return null;
}

/**
 * Where a member's certificate is stored. The FIRST path segment must be the
 * member's own uid or the bucket's RLS policy (migration 001,
 * `member_upload_ceu`) refuses the upload, so the uploaded name is reduced to
 * one safe segment: a name carrying "/" would otherwise push the file into a
 * sub-folder, and spaces and other characters make a path that is awkward to
 * hand to a reviewer.
 */
export function ceuCertificatePath(
  memberId: string,
  fileName: string,
  now: number = Date.now(),
): string {
  const ext = fileExtension(fileName);
  const base = fileName
    .slice(0, ext ? fileName.lastIndexOf(".") : undefined)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  const safe = base || "certificate";
  return `${memberId}/${now}_${safe}${ext ? `.${ext}` : ""}`;
}

/** The columns `findDuplicateCeuRecord` compares. */
export type CeuRecordKey = {
  id?: string | null;
  course_name?: string | null;
  provider?: string | null;
  hours?: number | string | null;
  completion_date?: string | null;
  status?: string | null;
};

/** Trim + case-fold, so "Ethics In Practice " and "ethics in practice" match. */
function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

/**
 * The record the member has already logged for this course, if any.
 *
 * A rejected record is NOT a duplicate: ABCAC turned it down and resubmitting a
 * corrected entry is the intended next step.
 */
export function findDuplicateCeuRecord(
  existing: CeuRecordKey[],
  fields: CeuSubmissionFields,
): CeuRecordKey | null {
  const hours = Number(fields.hours);
  return (
    existing.find(
      (r) =>
        String(r.status ?? "").trim().toLowerCase() !== "rejected" &&
        sameText(r.course_name, fields.course) &&
        sameText(r.provider, fields.provider) &&
        String(r.completion_date ?? "") === fields.date &&
        Number(r.hours ?? NaN) === hours,
    ) ?? null
  );
}

/**
 * What became of a submission.
 *
 * `saved_without_certificate` is deliberately a SUCCESS: the hours are in the
 * review queue and must not be typed again. The two failures are told apart
 * because only one of them leaves the member with work to redo.
 */
export type CeuSubmissionResult =
  | { status: "saved"; recordId: string }
  | { status: "saved_without_certificate"; recordId: string; notice: string }
  /** Nothing was written and nothing needs to be: the entry was not fit to send. */
  | { status: "rejected"; error: string }
  /** The record itself could not be written — the member's entry is not saved. */
  | { status: "failed"; error: string };

/** The subset of a Supabase client this module uses. */
type CeuClient = Pick<SupabaseClient, "from" | "storage">;

/**
 * Write one CEU record, then attach its certificate.
 *
 * `logContext` prefixes the console lines so a member's report ("I submitted it
 * and it did not appear") can be matched to the real provider error.
 */
export async function submitCeuRecord(
  client: CeuClient,
  input: {
    memberId: string;
    fields: CeuSubmissionFields;
    file?: CertificateFileLike | null;
    now?: number;
  },
): Promise<CeuSubmissionResult> {
  const { memberId, fields, file } = input;

  const invalid = validateCeuSubmission(fields, file);
  if (invalid) return { status: "rejected", error: invalid };

  // ── Already logged? ──
  // A failed probe must NOT stop the member submitting: being unable to check
  // for a duplicate is not a reason to refuse work. It is logged and the
  // submission goes ahead, which is the same trade the rest of the portal
  // makes — a duplicate is recoverable (either record can be edited or deleted
  // while pending), a refused submission is not.
  const probe = await client
    .from("ceu_records")
    .select("id, course_name, provider, hours, completion_date, status")
    .eq("member_id", memberId)
    .eq("completion_date", fields.date);
  if (probe.error) {
    logAndMask("account/ceus:duplicate-probe", probe.error, CEU_SAVE_FAILED);
  } else if (findDuplicateCeuRecord((probe.data as CeuRecordKey[]) ?? [], fields)) {
    return { status: "rejected", error: CEU_DUPLICATE };
  }

  // ── The row first, so a failed upload can never cost the member their hours ──
  // `status` is set by migration 046's guard trigger for a member caller
  // whatever is sent, and is passed here so a service-role or admin caller
  // reusing this helper lands in the same place.
  const inserted = await client
    .from("ceu_records")
    .insert({
      member_id: memberId,
      course_name: fields.course,
      provider: fields.provider,
      hours: Number(fields.hours),
      category: fields.category,
      completion_date: fields.date,
      certificate_url: null,
      status: "pending",
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) {
    return {
      status: "failed",
      error: logAndMask("account/ceus:insert-record", inserted.error, CEU_SAVE_FAILED),
    };
  }
  const recordId = String((inserted.data as { id: string }).id);

  if (!file) return { status: "saved", recordId };

  // ── Then the file ──
  const path = ceuCertificatePath(memberId, file.name, input.now);
  const uploaded = await client.storage.from(CEU_CERTIFICATE_BUCKET).upload(path, file as unknown as File);
  if (uploaded.error) {
    return {
      status: "saved_without_certificate",
      recordId,
      notice: logAndMask(
        "account/ceus:upload-certificate",
        uploaded.error,
        CEU_CERTIFICATE_NOT_ATTACHED,
      ),
    };
  }

  const attached = await client
    .from("ceu_records")
    .update({ certificate_url: path })
    .eq("id", recordId)
    .eq("member_id", memberId)
    .select("id");
  // A zero-row match is not an error (PostgREST reports none), so without the
  // row count this fell through to "saved" — the member told their certificate
  // was attached while `certificate_url` stayed null and the file sat in the
  // bucket with nothing pointing at it. The reviewer would read "Not attached"
  // on a submission the member believes is complete. Same honest answer as the
  // error path below: the hours are in the queue, the file is not.
  if (attached.error || !writeLanded(attached.data)) {
    // The file is up but nothing points at it. Take it back out so the bucket
    // does not accumulate files no reviewer can reach — best-effort only: the
    // bucket's policies (migrations 001/002) give members INSERT and SELECT on
    // their own folder and no DELETE, so for a member caller this is expected
    // to fail and the file is left for staff. The ROW is what matters, and it
    // keeps a null certificate_url rather than a path to nothing.
    const removed = await client.storage.from(CEU_CERTIFICATE_BUCKET).remove([path]);
    if (removed.error) {
      logAndMask("account/ceus:orphan-certificate", removed.error, CEU_CERTIFICATE_NOT_ATTACHED);
    }
    return {
      status: "saved_without_certificate",
      recordId,
      notice: logAndMask(
        "account/ceus:attach-certificate",
        // A zero-row match carries no error object, so say what happened
        // rather than logging a null.
        attached.error ?? `attach matched no row: record=${recordId} member=${memberId}`,
        CEU_CERTIFICATE_NOT_ATTACHED,
      ),
    };
  }

  return { status: "saved", recordId };
}
