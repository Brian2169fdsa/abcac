// ABCAC — close the document-request fulfillment loop.
//
// When a member uploads a document, the OPEN document_requests row it answers
// should flip to 'fulfilled' (the same vocabulary the admin "Fulfill" button
// uses), so the request disappears from the member's open-requests banner AND
// from the admin's "Open Document Requests" table.
//
// HOW THE LINK IS MADE. This used to be string equality on the request's
// descriptive label: the upload form wrote whatever free text a staff member
// typed into the request into `documents.document_type`, and fulfillment
// matched on it. That is why a request reading "TEST Claude review - sample
// document" produced an upload with that as its document type. Migration 058
// added `documents.request_id` (nullable, FK to document_requests) so an upload
// can point AT the request instead. The link is now:
//
//   1. `documents.request_id` when the member used "Upload this" — exact, and
//      independent of what either row's document_type says;
//   2. normalized document_type equality, for rows uploaded before request_id
//      existed (and for the plain upload form, where the member picks a type
//      rather than a request).
//
// This runs from the member's own session (the upload form is client-side and
// members may UPDATE their own document_requests under RLS — see migration 010
// policy "members_update_docreq"). It is best-effort: callers must never let a
// fulfillment failure break the upload itself.

import type { SupabaseClient } from "@supabase/supabase-js";
import { writeLanded } from "@/lib/scoped-write";

/** The status an open request is flipped to — matches fulfill-request-button.tsx. */
export const FULFILLED_STATUS = "fulfilled" as const;
/** The status an unfulfilled request carries — matches request-document.tsx. */
export const OPEN_STATUS = "open" as const;

/** Normalize a document_type for comparison: trimmed + lower-cased. */
export function normalizeDocType(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Pure predicate: does an uploaded document of `uploadedType` satisfy an open
 * request of `requestType`? Equality on the normalized (trimmed, case-folded)
 * document_type. Empty/blank types never match (a blank upload type must not
 * sweep up unrelated requests).
 */
export function requestMatchesUpload(
  requestType: string | null | undefined,
  uploadedType: string | null | undefined,
): boolean {
  const req = normalizeDocType(requestType);
  const up = normalizeDocType(uploadedType);
  if (!req || !up) return false;
  return req === up;
}

/** The fields of a `document_requests` row the matcher reads. */
export interface RequestLike {
  id: string;
  document_type?: string | null;
}

/** The fields of a `documents` row the matcher reads. */
export interface UploadedDocumentLike {
  /** Set when the upload was made against a specific request (migration 058). */
  request_id?: string | null;
  document_type?: string | null;
}

/**
 * Pure predicate: does `doc` fulfill `request`?
 *
 * An explicit `request_id` is authoritative — it matches that request and only
 * that request, whatever the two document_types say. A document with no
 * request_id (uploaded before 058, or through the plain upload form) falls back
 * to normalized document_type equality.
 */
export function documentFulfillsRequest(
  request: RequestLike,
  doc: UploadedDocumentLike,
): boolean {
  const linked = (doc.request_id ?? "").trim();
  if (linked) return linked === request.id;
  return requestMatchesUpload(request.document_type, doc.document_type);
}

interface OpenRequestRow {
  id: string;
  document_type: string | null;
}

export interface FulfillResult {
  /** ids of the requests that were flipped to fulfilled. */
  fulfilledIds: string[];
}

/** What was just uploaded: the request it answers, and/or its document type. */
export interface UploadedDocumentRef {
  /** document_requests.id, when the member used "Upload this". */
  requestId?: string | null;
  /** The document_type stored on the new `documents` row. */
  documentType?: string | null;
}

/** Accept either a bare document_type (legacy callers) or the full reference. */
function toRef(upload: string | null | undefined | UploadedDocumentRef): UploadedDocumentRef {
  if (upload === null || upload === undefined || typeof upload === "string") return { documentType: upload };
  return upload;
}

/**
 * Best-effort: mark the member's OPEN document_requests fulfilled for an upload
 * that just succeeded.
 *
 * - With a `requestId`, exactly that request is flipped — the upload said which
 *   request it answers, so no string matching is involved.
 * - Without one, the member's open requests are read and matched on normalized
 *   document_type, which is how documents uploaded before `request_id` existed
 *   (and plain, unrequested uploads) still close a request.
 * - Every write is scoped to `memberId` and status = OPEN, so an already
 *   fulfilled request is never touched and never reopened.
 * - Never throws: any error resolves to an empty result so the surrounding
 *   upload flow always succeeds.
 */
export async function fulfillMatchingDocumentRequests(
  supabase: SupabaseClient,
  memberId: string,
  upload: string | null | undefined | UploadedDocumentRef,
): Promise<FulfillResult> {
  const empty: FulfillResult = { fulfilledIds: [] };
  try {
    if (!memberId) return empty;
    const ref = toRef(upload);
    const requestId = (ref.requestId ?? "").trim();
    const uploadedType = ref.documentType;
    if (!requestId && !normalizeDocType(uploadedType)) return empty;

    const fulfilledAt = new Date().toISOString();

    // 1 ─ Explicit link: flip the one request this upload answers.
    if (requestId) {
      const { data, error } = await supabase
        .from("document_requests")
        .update({ status: FULFILLED_STATUS, fulfilled_at: fulfilledAt })
        .eq("id", requestId)
        .eq("member_id", memberId)
        .eq("status", OPEN_STATUS)
        .select("id");
      // `fulfilledIds` is this function's whole contract — the requests it
      // CLOSED. The `status = open` scope means a zero-row match is ordinary
      // (the request was already fulfilled, or is not this member's), and a
      // zero-row UPDATE is not an error, so the id used to be reported as
      // closed either way. Nothing reads the list today; a caller that branches
      // on it would have been given a request that is still open.
      return error || !writeLanded(data) ? empty : { fulfilledIds: [requestId] };
    }

    // 2 ─ Fallback: match the member's open requests on document_type.
    const { data, error } = await supabase
      .from("document_requests")
      .select("id,document_type")
      .eq("member_id", memberId)
      .eq("status", OPEN_STATUS);
    if (error || !data) return empty;

    const matches = (data as OpenRequestRow[]).filter((r) =>
      documentFulfillsRequest({ id: r.id, document_type: r.document_type }, { document_type: uploadedType }),
    );
    if (matches.length === 0) return empty;

    const fulfilledIds: string[] = [];
    for (const row of matches) {
      const { data: closed, error: upErr } = await supabase
        .from("document_requests")
        .update({ status: FULFILLED_STATUS, fulfilled_at: fulfilledAt })
        .eq("id", row.id)
        .eq("member_id", memberId)
        .eq("status", OPEN_STATUS)
        .select("id");
      if (!upErr && writeLanded(closed)) fulfilledIds.push(row.id);
    }
    return { fulfilledIds };
  } catch {
    return empty;
  }
}

// ── Inserting the documents row ──────────────────────────────────────────────

/** A new `documents` row for a member upload. */
export interface MemberDocumentInsert {
  member_id: string;
  document_type: string;
  file_name: string;
  file_path: string;
  file_size_kb: number;
  related_cert?: string | null;
  /** The request this upload answers (migration 058). */
  request_id?: string | null;
}

/**
 * True when Postgres/PostgREST rejected the write because `request_id` is not a
 * column it knows about — i.e. migration 058 has not been applied to this
 * database yet. PostgREST reports an unknown column as PGRST204.
 */
export function isMissingRequestIdColumn(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; message?: unknown };
  const code = String(e.code ?? "");
  const message = String(e.message ?? "").toLowerCase();
  if (!message.includes("request_id")) return false;
  return code === "PGRST204" || code === "42703" || message.includes("column") || message.includes("schema cache");
}

export interface InsertDocumentResult {
  ok: boolean;
  error?: unknown;
  /** True when the row had to be written without request_id (058 not applied). */
  degraded?: boolean;
}

/**
 * Insert the `documents` row for an upload, checking the error — the member is
 * told the truth either way, never a bare "Uploaded".
 *
 * If the database does not yet have `request_id` (058 unapplied), the row is
 * written once more without it, storing `requestLabel` as the document_type so
 * the document_type fallback above can still close the request. Any other
 * failure is returned to the caller to mask and show.
 */
export async function insertMemberDocument(
  supabase: SupabaseClient,
  row: MemberDocumentInsert,
  requestLabel?: string | null,
): Promise<InsertDocumentResult> {
  const payload: Record<string, unknown> = {
    member_id: row.member_id,
    document_type: row.document_type,
    related_cert: row.related_cert ?? null,
    file_name: row.file_name,
    file_path: row.file_path,
    file_size_kb: row.file_size_kb,
    status: "pending",
  };
  if (row.request_id) payload.request_id = row.request_id;

  const { error } = await supabase.from("documents").insert(payload);
  if (!error) return { ok: true };

  if (row.request_id && isMissingRequestIdColumn(error)) {
    const { request_id: _drop, ...rest } = payload as { request_id?: unknown };
    const retry = { ...rest, document_type: requestLabel?.trim() || row.document_type };
    const { error: retryError } = await supabase.from("documents").insert(retry);
    if (!retryError) return { ok: true, degraded: true };
    return { ok: false, error: retryError, degraded: true };
  }

  return { ok: false, error };
}
