import { createHash, randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";
import {
  PAPER_EXTRACTION_MODEL_VERSION,
  PaperExtractionError,
  paperScanMediaType,
  runPaperExtraction,
  summarizeExtraction,
  type ExtractionSummary,
  type PaperExtractionErrorCode,
  type PaperExtractionResult,
} from "@/lib/paper-extraction";
import { flaggedFields, type FlaggedField } from "@/lib/paper-extraction-apply";

// ABCAC — the extraction JOB: one row the member can watch, one worker that
// does the reading.
//
// WHY A JOB AND NOT A REQUEST. Reading a 15-30 page scan takes minutes. A
// Vercel serverless function has a request timeout well under that, and the
// member's upload must not sit on a spinner that dies. So the upload writes a
// 'queued' row and returns at once; a worker route
// (src/app/api/account/paper-extraction/route.ts) runs `runPaperExtractionJob`
// with a longer `maxDuration`; the packet page polls this row. A failure leaves
// the row 'failed' with a CODE and the uploaded file exactly where it was, so
// retrying costs the member nothing.
//
// WHY A NEXT ROUTE AND NOT A SUPABASE EDGE FUNCTION. The three Edge Functions
// this repo has (supabase/functions/*) are small Deno webhooks for notification
// fan-out. The extractor needs (a) Chunk 2's extraction schema, which is DERIVED
// at runtime from the TypeScript form definitions under src/lib/native-schemas,
// and (b) the Anthropic SDK and the key handling in src/lib/assistant/anthropic.
// An Edge Function would have to re-declare the field contract in Deno — exactly
// the drift Chunk 2 exists to prevent — so the worker stays in the Next app
// beside the schema it reads, which is also where every other model call in this
// repo already lives (src/lib/automation/vision.ts, src/app/api/assistant).
//
// NOTHING IN THIS FILE LOGS A FIELD VALUE, A MODEL RESPONSE OR DOCUMENT BYTES.
// The only things written to the server log are a job id, a status, a count and
// a short error code; Supabase's own errors go through `describeError` (which a
// member never sees) and the member gets one plain sentence from the maps below.

export type PaperExtractionStatus = "queued" | "running" | "done" | "failed";

/** Codes that can end up on a row: the extractor's, plus the job's own. */
export type PaperExtractionJobErrorCode =
  | PaperExtractionErrorCode
  | "download_error"
  | "job_error";

export type PaperExtractionJobRow = {
  id: string;
  member_id: string;
  application_id: string | null;
  workflow_key: string;
  form_keys: string[] | null;
  storage_bucket: string;
  storage_path: string;
  file_name: string | null;
  status: PaperExtractionStatus;
  error_code: string | null;
  attempts: number | null;
  model_version: string | null;
  result: PaperExtractionResult | null;
  usage: PaperExtractionResult["usage"] | null;
  started_at: string | null;
  finished_at: string | null;
  applied_at: string | null;
  applied_fields: number | null;
  created_at: string;
};

export const PAPER_EXTRACTION_TABLE = "paper_extraction_jobs";

/** A job left 'running' this long lost its worker and may be retried. */
export const STALE_RUNNING_MS = 10 * 60 * 1000;

/** What the member reads at each status. Never a database or provider error. */
export const PAPER_EXTRACTION_STATUS_COPY: Record<PaperExtractionStatus, string> = {
  queued: "Your packet is uploaded and queued. Reading starts in a moment — you can leave this page and come back.",
  running:
    "Reading your pages now. A full packet usually takes a minute or two. You can leave this page; your progress is saved.",
  done: "We read your packet. Check the answers below — especially the ones we flagged — then put them into your application.",
  failed: "We could not finish reading your packet.",
};

/** One plain sentence per failure. The uploaded file is never lost. */
export const PAPER_EXTRACTION_ERROR_COPY: Record<PaperExtractionJobErrorCode, string> = {
  not_configured:
    "Reading uploaded packets is not switched on yet. Your file is saved and ABCAC can see it, so nothing is lost — you can also fill the digital forms in yourself.",
  unsupported_media_type:
    "We can only read a PDF, JPG or PNG scan. Your file is still saved — upload it in one of those formats and we will read it.",
  download_error:
    "We could not open your uploaded file just now. It is still saved — please try reading it again in a moment.",
  unknown_form:
    "We could not match your upload to this application's forms. Your file is saved — please contact ABCAC and staff will enter it.",
  model_error:
    "We could not finish reading your packet. Your upload is safe — please try again, and contact ABCAC if it keeps happening.",
  model_refusal:
    "We could not finish reading your packet. Your upload is safe — please try again, or fill the digital forms in yourself and ABCAC will check them against your pages.",
  model_truncated:
    "Your packet was too long to finish reading in one go. Your upload is safe — please try again, and contact ABCAC if it keeps happening.",
  invalid_model_response:
    "We could not finish reading your packet. Your upload is safe — please try again, and contact ABCAC if it keeps happening.",
  job_error:
    "Something went wrong while reading your packet. Your upload is safe — please try again, and contact ABCAC if it keeps happening.",
};

/**
 * What a member reads when the JOB TABLE ITSELF could not be read.
 *
 * Not one of the maps above: those are statuses and failure codes read OFF a
 * row, and this is the case where there is no row to read anything off. The
 * shape is THREAD_LOAD_ERROR_STAFF's (src/lib/application-threads-server.ts),
 * in the member's voice: say that nothing is being shown rather than
 * everything, say IN SO MANY WORDS what must not be concluded from it, and
 * give the one safe next step.
 *
 * It must never tell the member to upload their packet again. That sentence is
 * what the three actions below used to print over a read that did not answer,
 * and a member who follows it files a SECOND extraction job against the same
 * scan — a second full model read of a 15-30 page packet, paid for, for a file
 * that was sitting there the whole time.
 */
export const PAPER_EXTRACTION_READ_ERROR =
  "We could not check on the reading of your uploaded packet just now, so this is showing nothing about it "
  + "rather than where it got to. This is not a statement that your upload is missing — your file is still "
  + "saved exactly as you left it. Please refresh in a moment rather than uploading your packet again, and "
  + "contact ABCAC if it keeps happening.";

/**
 * Said when a REFRESH read did not answer, beside the status that was read
 * earlier in the same request.
 *
 * The two refresh reads below re-read a row this request has already read once,
 * to pick up a change made in between. Falling back to the row already in hand
 * is honest — it came out of the database on this request — but it may predate
 * that change, and a panel that is a moment stale must not be presented as
 * fresh.
 */
export const PAPER_EXTRACTION_STALE_REFRESH =
  "What you see here may be a moment out of date: we could not re-check your packet after that. "
  + "Refresh this page to catch it up — your upload is saved either way.";

/** Failures worth offering a retry for (the rest need ABCAC or a new file). */
export const PAPER_EXTRACTION_RETRYABLE: PaperExtractionJobErrorCode[] = [
  "download_error",
  "model_error",
  "model_refusal",
  "model_truncated",
  "invalid_model_response",
  "job_error",
];

export function paperExtractionErrorCopy(code: string | null): string {
  if (!code) return PAPER_EXTRACTION_ERROR_COPY.job_error;
  const known = PAPER_EXTRACTION_ERROR_COPY[code as PaperExtractionJobErrorCode];
  return known ?? PAPER_EXTRACTION_ERROR_COPY.job_error;
}

export function isRetryablePaperExtractionError(code: string | null): boolean {
  return PAPER_EXTRACTION_RETRYABLE.includes((code ?? "job_error") as PaperExtractionJobErrorCode);
}

// --- The single-use worker token ---------------------------------------------
//
// Hashed exactly like application_signer_requests.token_hash: the plaintext
// lives only in the fire-and-forget request that starts the worker, and the row
// keeps the hash, which the worker clears as it starts. No new environment
// variable, and a token cannot be replayed to re-run somebody's job.

export function newRunToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashRunToken(token) };
}

export function hashRunToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Mint a fresh single-use worker token for a job and set it back to 'queued'.
 *
 * Used when an upload's first worker invocation never arrived (the row is still
 * 'queued' when the member comes back), when a 'running' row has gone stale,
 * and on an explicit retry after a failure. The uploaded file and the row are
 * untouched — only the token and the status move.
 */
export async function armPaperExtractionJob(
  admin: SupabaseClient,
  jobId: string,
): Promise<string | null> {
  const { token, hash } = newRunToken();
  const { error } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .update({ status: "queued", error_code: null, started_at: null, finished_at: null, run_token_hash: hash })
    .eq("id", jobId);
  if (error) {
    console.error(`[paper-extraction:arm-job] job=${jobId} ${describeError(error)}`);
    return null;
  }
  return token;
}

// --- What the member's page is given -----------------------------------------

/** The serializable view of a job handed to the packet page and its panel. */
export type PaperExtractionJobView = {
  id: string;
  status: PaperExtractionStatus;
  /** Plain-language status line. Never a database or provider error. */
  message: string;
  fileName: string | null;
  createdAt: string;
  appliedAt: string | null;
  appliedFields: number | null;
  canRetry: boolean;
  summary: ExtractionSummary | null;
  flagged: FlaggedField[];
  /** Model id + prompt version that produced the result, for support calls. */
  modelVersion: string | null;
};

export function toPaperExtractionJobView(row: PaperExtractionJobRow): PaperExtractionJobView {
  const result = row.status === "done" ? row.result : null;
  return {
    id: row.id,
    status: row.status,
    message:
      row.status === "failed"
        ? paperExtractionErrorCopy(row.error_code)
        : PAPER_EXTRACTION_STATUS_COPY[row.status],
    fileName: row.file_name,
    createdAt: row.created_at,
    appliedAt: row.applied_at,
    appliedFields: row.applied_fields,
    canRetry: row.status === "failed" && isRetryablePaperExtractionError(row.error_code),
    summary: result ? summarizeExtraction(result) : null,
    flagged: result ? flaggedFields(result) : [],
    modelVersion: row.model_version,
  };
}

/**
 * A job read, with the one bit a bare `PaperExtractionJobRow | null` throws
 * away: WHETHER THE READ ANSWERED.
 *
 * supabase-js RESOLVES a failed query. `const { data } = await
 * admin.from(...).select(...)` throws nothing and discards `error` entirely —
 * postgrest-js only throws under `throwOnError`, which this repo never sets —
 * so an enclosing try/catch never sees it either. A failed select answers
 * `data: null`, and `maybeSingle()` with zero rows answers `data: null, error:
 * null`. Both readers below used to log their bound error and then `return
 * null`, which is the SAME value they return when the member genuinely has no
 * job: every caller was told "there is no reading for this packet" when the
 * truth was "nobody could read the jobs table".
 *
 * `unreadable: string[]` is this repo's shape for that (src/lib/admin-read-truth.ts,
 * `ThreadReadReport` in src/lib/application-threads-server.ts, `unreadable` in
 * src/lib/assistant/member-tools.ts): ALWAYS present, `[]` when the read
 * answered, never optional — because a field a caller can forget to look at
 * defaults to "probably fine", which is the exact mistake this type exists to
 * stop.
 */
export type PaperExtractionJobRead = {
  /**
   * The job row, or null. Null means "there is no such job" ONLY when
   * `unreadable` is empty.
   */
  row: PaperExtractionJobRow | null;
  /**
   * The surfaces whose read did not answer: `[]` or `[PAPER_EXTRACTION_TABLE]`.
   * The entry IS the exported table name, so the key a caller matches on and
   * the table it names cannot drift — the same reason
   * `listThreadMessages` reports `[APPLICATION_MESSAGES_TABLE]`.
   */
  unreadable: string[];
};

/**
 * What a caller that never read the table must be handed.
 *
 * The default is the REFUSING state, not an empty-but-fine one, so a future
 * caller that forgets to do the read cannot be handed "this member has no
 * reading" as though it had been checked. Same reason as `CYCLE_NOT_READ` in
 * src/components/admin/issue-cert-form.tsx.
 *
 * Both readers return this one object, so nothing may MUTATE its `unreadable`
 * — a caller that merges surfaces pushes onto its own list, as
 * /account/forms/page.tsx does.
 */
export const PAPER_EXTRACTION_JOB_NOT_READ: PaperExtractionJobRead = {
  row: null,
  unreadable: [PAPER_EXTRACTION_TABLE],
};

/** True when the jobs table could not be READ — not "there is no such job". */
export function paperExtractionJobUnreadable(read: { unreadable: string[] }): boolean {
  return read.unreadable.includes(PAPER_EXTRACTION_TABLE);
}

const JOB_COLUMNS =
  "id,member_id,application_id,workflow_key,form_keys,storage_bucket,storage_path,file_name,status,error_code,attempts,model_version,result,usage,started_at,finished_at,applied_at,applied_fields,created_at";

/**
 * This member's most recent reading for a packet.
 *
 * A job started before the draft was ever saved has no application_id yet, so
 * the lookup is by workflow and then narrowed: a job linked to THIS packet
 * wins, otherwise the newest unlinked one for the same workflow (which is the
 * reading the member just started on this page). A job linked to a different
 * packet is never shown here.
 *
 * `{ row: null, unreadable: [] }` is "this member has no reading for this
 * packet" and `{ row: null, unreadable: [PAPER_EXTRACTION_TABLE] }` is "nobody
 * could read the jobs table". The caller must tell those apart: the first is
 * the ordinary state of every member who has not uploaded a scan, and the
 * second must never be rendered as it.
 */
export async function latestPaperExtractionJob(
  admin: SupabaseClient,
  { memberId, applicationId, workflowKey }: { memberId: string; applicationId?: string | null; workflowKey: string },
): Promise<PaperExtractionJobRead> {
  const { data, error } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .select(JOB_COLUMNS)
    .eq("member_id", memberId)
    .eq("workflow_key", workflowKey)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) {
    console.error(`[paper-extraction:latest-job] ${describeError(error)}`);
    return PAPER_EXTRACTION_JOB_NOT_READ;
  }
  // `data ?? []` ONLY on the success branch. A failed select answers
  // `data: null`, and coalescing that to an empty list is where a refused read
  // becomes "you have uploaded nothing".
  const rows = (Array.isArray(data) ? data : []) as PaperExtractionJobRow[];
  return {
    row:
      (applicationId ? rows.find((row) => row.application_id === applicationId) : undefined) ??
      rows.find((row) => !row.application_id) ??
      null,
    unreadable: [],
  };
}

/**
 * One job by id, scoped to its owner.
 *
 * `maybeSingle()` answers `data: null, error: null` for zero rows and
 * `data: null, error` for a failure, so the bound error is the ONLY thing that
 * separates "this member has no such job" from "the read did not answer". The
 * caller gets both halves and cannot collapse them by accident.
 */
export async function loadPaperExtractionJob(
  admin: SupabaseClient,
  jobId: string,
  memberId?: string,
): Promise<PaperExtractionJobRead> {
  let query = admin.from(PAPER_EXTRACTION_TABLE).select(JOB_COLUMNS).eq("id", jobId);
  if (memberId) query = query.eq("member_id", memberId);
  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error(`[paper-extraction:load-job] ${describeError(error)}`);
    return PAPER_EXTRACTION_JOB_NOT_READ;
  }
  return { row: (data as PaperExtractionJobRow | null) ?? null, unreadable: [] };
}

/** `true` when this job has no worker on it and may be (re)started. */
export function isStartable(row: Pick<PaperExtractionJobRow, "status" | "started_at">, now = Date.now()): boolean {
  if (row.status === "queued") return true;
  if (row.status !== "running") return false;
  const started = row.started_at ? Date.parse(row.started_at) : NaN;
  // A 'running' row whose worker died (a dropped invocation) is startable again
  // once it is clearly stale, so an upload is never stuck forever.
  return Number.isNaN(started) || now - started > STALE_RUNNING_MS;
}

// --- Running the job ---------------------------------------------------------

export type RunJobOutcome =
  | { ok: true; jobId: string; summary: ExtractionSummary }
  | { ok: false; jobId: string; code: PaperExtractionJobErrorCode | "not_found" | "forbidden" | "not_startable" };

/** Convert a Blob from Storage `.download()` into base64 (no newlines). */
async function blobToBase64(blob: Blob): Promise<string> {
  return Buffer.from(await blob.arrayBuffer()).toString("base64");
}

async function failJob(admin: SupabaseClient, jobId: string, code: PaperExtractionJobErrorCode) {
  // Status + code only. The member sees PAPER_EXTRACTION_ERROR_COPY[code]; the
  // uploaded file and the row stay exactly as they are.
  const { error } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .update({ status: "failed", error_code: code, finished_at: new Date().toISOString() })
    .eq("id", jobId);
  if (error) console.error(`[paper-extraction:fail-job] job=${jobId} ${describeError(error)}`);
}

/**
 * Do the reading for one job: claim it, fetch the scan from the PRIVATE bucket
 * with the service-role client (no public URL, no signed URL handed out), call
 * the model, and store the result.
 *
 * Never throws: every exit writes a status, so a member is never left watching
 * a job that silently stopped.
 */
export async function runPaperExtractionJob(
  admin: SupabaseClient,
  { jobId, token }: { jobId: string; token?: string },
): Promise<RunJobOutcome> {
  // 'not_found' is a CLAIM about the row, and the worker route turns it into a
  // 404. A read that did not answer is not that claim: the row is very likely
  // there, still 'queued', with the member's scan beside it. So the two part
  // here — `job_error` leaves the row exactly as it is, which is what lets the
  // member's next status poll re-arm and re-kick it instead of the upload being
  // declared non-existent.
  const read = await loadPaperExtractionJob(admin, jobId);
  if (paperExtractionJobUnreadable(read)) return { ok: false, jobId, code: "job_error" };
  const row = read.row;
  if (!row) return { ok: false, jobId, code: "not_found" };

  // The worker is reached over HTTP, so it authenticates the job: either the
  // single-use token minted with the row, or (for an admin/cron drain) the
  // caller already proved itself with CRON_SECRET and passes no token.
  if (token !== undefined) {
    const { data: tokenRow } = await admin
      .from(PAPER_EXTRACTION_TABLE)
      .select("run_token_hash")
      .eq("id", jobId)
      .maybeSingle();
    const expected = (tokenRow as { run_token_hash?: string | null } | null)?.run_token_hash ?? "";
    if (!expected || expected !== hashRunToken(token)) return { ok: false, jobId, code: "forbidden" };
  }

  if (!isStartable(row)) return { ok: false, jobId, code: "not_startable" };

  // Claim it as a compare-and-swap on the status we just read: if a second
  // worker (a re-kick from a status poll, say) got here first, the row is no
  // longer in that status, no row matches, and this worker stands down instead
  // of reading — and paying for — the same packet twice.
  const { data: claimed, error: claimError } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .update({
      status: "running",
      error_code: null,
      started_at: new Date().toISOString(),
      finished_at: null,
      attempts: (row.attempts ?? 0) + 1,
      // Single use: the token cannot start this job a second time.
      run_token_hash: null,
    })
    .eq("id", jobId)
    .eq("status", row.status)
    .select("id")
    .maybeSingle();
  if (claimError) {
    console.error(`[paper-extraction:claim-job] job=${jobId} ${describeError(claimError)}`);
    return { ok: false, jobId, code: "job_error" };
  }
  if (!claimed) return { ok: false, jobId, code: "not_startable" };

  const mediaType = paperScanMediaType(row.storage_path);
  if (!mediaType) {
    await failJob(admin, jobId, "unsupported_media_type");
    return { ok: false, jobId, code: "unsupported_media_type" };
  }

  let base64: string;
  try {
    const { data, error } = await admin.storage.from(row.storage_bucket).download(row.storage_path);
    if (error || !data) {
      if (error) console.error(`[paper-extraction:download] job=${jobId} ${describeError(error)}`);
      await failJob(admin, jobId, "download_error");
      return { ok: false, jobId, code: "download_error" };
    }
    base64 = await blobToBase64(data as Blob);
  } catch {
    await failJob(admin, jobId, "download_error");
    return { ok: false, jobId, code: "download_error" };
  }

  const formKeys = Array.isArray(row.form_keys) ? row.form_keys.filter((key): key is string => typeof key === "string") : [];
  if (!formKeys.length) {
    await failJob(admin, jobId, "unknown_form");
    return { ok: false, jobId, code: "unknown_form" };
  }

  let result: PaperExtractionResult;
  try {
    result = await runPaperExtraction({ scan: { base64, mediaType }, formKeys });
  } catch (err) {
    // Only the code is kept. A provider error can quote the request, and the
    // request is the member's own pages.
    const code: PaperExtractionJobErrorCode =
      err instanceof PaperExtractionError ? err.code : "job_error";
    console.error(`[paper-extraction:model] job=${jobId} code=${code}`);
    await failJob(admin, jobId, code);
    return { ok: false, jobId, code };
  }

  const summary = summarizeExtraction(result);
  const { error: saveError } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .update({
      status: "done",
      error_code: null,
      result,
      usage: result.usage,
      model_version: result.modelVersion ?? PAPER_EXTRACTION_MODEL_VERSION,
      finished_at: new Date().toISOString(),
    })
    .eq("id", jobId);
  if (saveError) {
    console.error(`[paper-extraction:save-result] job=${jobId} ${describeError(saveError)}`);
    await failJob(admin, jobId, "job_error");
    return { ok: false, jobId, code: "job_error" };
  }

  // Counts only — never a field value.
  console.info(
    `[paper-extraction:done] job=${jobId} forms=${result.forms.length} filled=${summary.filled} blank=${summary.blank} flagged=${summary.lowConfidence} calls=${result.usage.calls}`,
  );
  return { ok: true, jobId, summary };
}
