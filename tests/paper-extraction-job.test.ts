import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// ---------------------------------------------------------------------------
// The extraction JOB: the row the member watches, and the worker that runs it.
//
// The model is mocked (tests/paper-extraction.test.ts covers the request
// itself); what is proved here is the job contract around it:
//
//   * a failure NEVER loses the upload — the row ends 'failed' with a short
//     code, the storage path untouched, and a retry offered where it helps;
//   * the member is shown one plain sentence per status, never a database or
//     provider error;
//   * the worker cannot be driven by anyone without the job's single-use token
//     (or the cron secret), and a token runs a job once.
// ---------------------------------------------------------------------------

// `vi.mock` is hoisted above this file's body, so the spy is hoisted with it.
const { runPaperExtraction } = vi.hoisted(() => ({ runPaperExtraction: vi.fn() }));

vi.mock("@/lib/paper-extraction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/paper-extraction")>();
  return { ...actual, runPaperExtraction };
});

import { PaperExtractionError, summarizeExtraction, type PaperExtractionResult } from "@/lib/paper-extraction";
import {
  PAPER_EXTRACTION_ERROR_COPY,
  PAPER_EXTRACTION_JOB_NOT_READ,
  PAPER_EXTRACTION_READ_ERROR,
  PAPER_EXTRACTION_STATUS_COPY,
  PAPER_EXTRACTION_TABLE,
  hashRunToken,
  isRetryablePaperExtractionError,
  isStartable,
  latestPaperExtractionJob,
  loadPaperExtractionJob,
  newRunToken,
  paperExtractionErrorCopy,
  paperExtractionJobUnreadable,
  runPaperExtractionJob,
  toPaperExtractionJobView,
  type PaperExtractionJobRow,
} from "@/lib/paper-extraction-jobs";
import {
  blankExtraction,
  blankSignatures,
  getPaperExtractionSchema,
  paperSignatureValue,
} from "@/lib/paper-extraction-schema";

const GENERAL = getPaperExtractionSchema("initial-general")!;
const JOB_ID = "11111111-2222-4333-8444-555555555555";
const TOKEN = newRunToken();

/** A result with one clear answer, one shaky answer and one paper signature. */
function sampleResult(): PaperExtractionResult {
  const values = blankExtraction(GENERAL);
  values[0] = { ...values[0], value: "Reinhart", confidence: 0.99 };
  values[1] = { ...values[1], value: "Maybe", confidence: 0.3 };
  const signatures = blankSignatures(GENERAL);
  signatures[0] = { ...signatures[0], signed: true };
  return {
    modelVersion: "claude-opus-5-5/paper-extract-1",
    forms: [{ formKey: GENERAL.formKey, title: GENERAL.title, values, signatures }],
    usage: { calls: 3, inputTokens: 90000, outputTokens: 6000, cacheWriteTokens: 30000, cacheReadTokens: 60000, costCents: 180 },
  };
}

function jobRow(overrides: Partial<PaperExtractionJobRow> = {}): PaperExtractionJobRow & { run_token_hash?: string | null } {
  return {
    id: JOB_ID,
    member_id: "m1",
    application_id: "app-1",
    workflow_key: "initial:cac",
    form_keys: ["initial-general"],
    storage_bucket: "member-documents",
    storage_path: "m1/applications/1700000000000_packet.pdf",
    file_name: "packet.pdf",
    status: "queued",
    error_code: null,
    attempts: 0,
    model_version: null,
    result: null,
    usage: null,
    started_at: null,
    finished_at: null,
    applied_at: null,
    applied_fields: null,
    created_at: "2026-12-01T00:00:00.000Z",
    run_token_hash: TOKEN.hash,
    ...overrides,
  };
}

/**
 * A real PostgREST failure shape. `message` is the string a member must never
 * read, and is distinctive enough that finding it in one can only mean a leak.
 */
const dbError = () => ({ code: "42P01", message: 'relation "paper_extraction_jobs" does not exist', details: null, hint: null });

/** The fake admin client: the shared chainable fake plus a Storage stub. */
function setup(row: ReturnType<typeof jobRow> | null, download?: ReturnType<typeof vi.fn>) {
  const resultFor: ResultFor = (table, op) => {
    if (table !== "paper_extraction_jobs") return { data: null };
    // A select reads the row; an update is the compare-and-swap claim (and the
    // later status writes), which returns the id of the row it matched.
    return op === "select" ? { data: row } : { data: row ? { id: row.id } : null };
  };
  const base = makeClient({ id: "m1" }, resultFor);
  const storageDownload =
    download ?? vi.fn().mockResolvedValue({ data: new Blob([Uint8Array.from([37, 80, 68, 70])]), error: null });
  const admin = {
    ...base.client,
    storage: { from: vi.fn().mockReturnValue({ download: storageDownload }) },
  } as unknown as SupabaseClient;
  return { admin, base, storageDownload };
}

beforeEach(() => {
  runPaperExtraction.mockReset();
});

// --- Member-facing copy ------------------------------------------------------

describe("what the member is told", () => {
  it("has a plain sentence for every status", () => {
    for (const status of ["queued", "running", "done", "failed"] as const) {
      const copy = PAPER_EXTRACTION_STATUS_COPY[status];
      expect(copy.length).toBeGreaterThan(20);
      expect(copy).not.toMatch(/error|exception|constraint|null value|supabase|anthropic/i);
    }
  });

  it("maps every failure to a sentence that says the upload is safe", () => {
    for (const [code, copy] of Object.entries(PAPER_EXTRACTION_ERROR_COPY)) {
      expect(copy).not.toMatch(/violates|constraint|stack|status code|401|500/i);
      // Every failure tells the member their file is still there, or what to do.
      expect(copy.toLowerCase()).toMatch(/saved|safe|upload/);
      expect(paperExtractionErrorCopy(code)).toBe(copy);
    }
  });

  it("falls back to one safe sentence for a code it does not know", () => {
    expect(paperExtractionErrorCopy("something_new")).toBe(PAPER_EXTRACTION_ERROR_COPY.job_error);
    expect(paperExtractionErrorCopy(null)).toBe(PAPER_EXTRACTION_ERROR_COPY.job_error);
  });

  it("offers a retry for a transient failure, not for one a retry cannot fix", () => {
    expect(isRetryablePaperExtractionError("model_error")).toBe(true);
    expect(isRetryablePaperExtractionError("download_error")).toBe(true);
    expect(isRetryablePaperExtractionError("not_configured")).toBe(false);
    expect(isRetryablePaperExtractionError("unsupported_media_type")).toBe(false);
  });
});

describe("toPaperExtractionJobView", () => {
  it("shows counts and flagged lines for a finished reading", () => {
    const result = sampleResult();
    const view = toPaperExtractionJobView(jobRow({ status: "done", result, model_version: result.modelVersion }));
    expect(view.status).toBe("done");
    expect(view.message).toBe(PAPER_EXTRACTION_STATUS_COPY.done);
    expect(view.summary).toEqual(summarizeExtraction(result));
    expect(view.summary!.filled).toBe(2);
    expect(view.summary!.signaturesFound).toBe(1);
    expect(view.flagged.map((field) => field.value)).toEqual(["Maybe"]);
    expect(view.canRetry).toBe(false);
    expect(view.modelVersion).toBe("claude-opus-5-5/paper-extract-1");
  });

  it("shows a failed reading as one sentence plus a retry, never the code", () => {
    const view = toPaperExtractionJobView(jobRow({ status: "failed", error_code: "model_error" }));
    expect(view.message).toBe(PAPER_EXTRACTION_ERROR_COPY.model_error);
    expect(view.message).not.toContain("model_error");
    expect(view.canRetry).toBe(true);
    expect(view.summary).toBeNull();
    expect(view.flagged).toEqual([]);
  });

  it("withholds a half-written result from a job that is still running", () => {
    const view = toPaperExtractionJobView(jobRow({ status: "running", result: sampleResult() }));
    expect(view.summary).toBeNull();
    expect(view.flagged).toEqual([]);
    expect(view.message).toBe(PAPER_EXTRACTION_STATUS_COPY.running);
  });
});

describe("isStartable", () => {
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  it("starts a queued job, leaves a live one alone, and rescues a stale one", () => {
    expect(isStartable({ status: "queued", started_at: null }, now)).toBe(true);
    expect(isStartable({ status: "running", started_at: "2026-12-01T11:59:00.000Z" }, now)).toBe(false);
    // A worker that was dropped mid-run must not strand the upload forever.
    expect(isStartable({ status: "running", started_at: "2026-12-01T11:30:00.000Z" }, now)).toBe(true);
    expect(isStartable({ status: "running", started_at: null }, now)).toBe(true);
    expect(isStartable({ status: "done", started_at: null }, now)).toBe(false);
    expect(isStartable({ status: "failed", started_at: null }, now)).toBe(false);
  });
});

// --- The worker --------------------------------------------------------------

describe("runPaperExtractionJob", () => {
  it("refuses a job that does not exist", async () => {
    const { admin } = setup(null);
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toEqual({
      ok: false,
      jobId: JOB_ID,
      code: "not_found",
    });
  });

  it("does not call a job that could not be READ a job that does not exist", async () => {
    // 'not_found' is a claim about the row, and the worker route turns it into
    // a 404. The row is almost certainly there, still 'queued', with the
    // member's scan beside it — so this answers `job_error`, which leaves the
    // row alone for the member's next status poll to re-arm.
    const resultFor: ResultFor = (table, op) =>
      table === "paper_extraction_jobs" && op === "select" ? { data: null, error: dbError() } : { data: null };
    const base = makeClient({ id: "m1" }, resultFor);
    const admin = {
      ...base.client,
      storage: { from: vi.fn().mockReturnValue({ download: vi.fn() }) },
    } as unknown as SupabaseClient;
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toEqual({
      ok: false,
      jobId: JOB_ID,
      code: "job_error",
    });
    // Nothing was claimed, nothing was stamped 'failed', and no model was paid.
    expect(base.callsFor("paper_extraction_jobs", "update").length).toBe(0);
    expect(runPaperExtraction).not.toHaveBeenCalled();
  });

  it("refuses a wrong token, and a job whose token was already used", async () => {
    const { admin, base } = setup(jobRow());
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: "not-the-token" })).toMatchObject({ code: "forbidden" });
    const used = setup(jobRow({ run_token_hash: null }));
    expect(await runPaperExtractionJob(used.admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({ code: "forbidden" });
    // Nothing was claimed or changed.
    expect(base.callsFor("paper_extraction_jobs", "update").length).toBe(0);
    expect(runPaperExtraction).not.toHaveBeenCalled();
  });

  it("will not re-run a job that is already finished", async () => {
    const { admin } = setup(jobRow({ status: "done", result: sampleResult() }));
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID })).toMatchObject({ code: "not_startable" });
    expect(runPaperExtraction).not.toHaveBeenCalled();
  });

  it("claims the job, clears the single-use token and counts the attempt", async () => {
    runPaperExtraction.mockResolvedValue(sampleResult());
    const { admin, base } = setup(jobRow({ attempts: 1 }));
    const outcome = await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token });
    expect(outcome.ok).toBe(true);
    const claim = base.callsFor("paper_extraction_jobs", "update")[0].payload as Record<string, unknown>;
    expect(claim.status).toBe("running");
    expect(claim.run_token_hash).toBeNull();
    expect(claim.attempts).toBe(2);
    expect(claim.error_code).toBeNull();
  });

  it("stores the result, the usage and the model version when it finishes", async () => {
    const result = sampleResult();
    runPaperExtraction.mockResolvedValue(result);
    const { admin, base, storageDownload } = setup(jobRow());
    const outcome = await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token });

    expect(outcome).toMatchObject({ ok: true, jobId: JOB_ID });
    expect(storageDownload).toHaveBeenCalledWith("m1/applications/1700000000000_packet.pdf");
    // The scan is read server-side with the service-role client: no signed URL,
    // no public object.
    expect(runPaperExtraction).toHaveBeenCalledWith(
      expect.objectContaining({ formKeys: ["initial-general"], scan: expect.objectContaining({ mediaType: "application/pdf" }) }),
    );
    const saved = base.callsFor("paper_extraction_jobs", "update").at(-1)!.payload as Record<string, unknown>;
    expect(saved.status).toBe("done");
    expect(saved.result).toBe(result);
    expect(saved.usage).toBe(result.usage);
    expect(saved.model_version).toBe(result.modelVersion);
    expect(saved.error_code).toBeNull();
    // The signature literal in the stored result is Chunk 2's own.
    expect((saved.result as PaperExtractionResult).forms[0].signatures[0].value).toBe(
      paperSignatureValue(GENERAL.fields.find((field) => field.notExtractable === "signature")!.page),
    );
  });

  it("records a model failure as a code and keeps the uploaded file", async () => {
    runPaperExtraction.mockRejectedValue(new PaperExtractionError("model_refusal"));
    const { admin, base } = setup(jobRow());
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({
      ok: false,
      code: "model_refusal",
    });
    const failed = base.callsFor("paper_extraction_jobs", "update").at(-1)!.payload as Record<string, unknown>;
    expect(failed.status).toBe("failed");
    expect(failed.error_code).toBe("model_refusal");
    // The upload is referenced by storage_path and is never touched here.
    expect(Object.keys(failed)).not.toContain("storage_path");
    expect(Object.keys(failed)).not.toContain("result");
  });

  it("turns an unexpected throw into a safe code, not a crash", async () => {
    runPaperExtraction.mockRejectedValue(new Error("TypeError: cannot read property of undefined"));
    const { admin, base } = setup(jobRow());
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({ code: "job_error" });
    const failed = base.callsFor("paper_extraction_jobs", "update").at(-1)!.payload as Record<string, unknown>;
    expect(failed.error_code).toBe("job_error");
  });

  it("fails closed when the scan cannot be downloaded", async () => {
    const download = vi.fn().mockResolvedValue({ data: null, error: { message: "Object not found" } });
    const { admin, base } = setup(jobRow(), download);
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({ code: "download_error" });
    expect(runPaperExtraction).not.toHaveBeenCalled();
    const failed = base.callsFor("paper_extraction_jobs", "update").at(-1)!.payload as Record<string, unknown>;
    expect(failed.error_code).toBe("download_error");
  });

  it("refuses a file type the model cannot be given", async () => {
    const { admin } = setup(jobRow({ storage_path: "m1/applications/packet.docx" }));
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({
      code: "unsupported_media_type",
    });
    expect(runPaperExtraction).not.toHaveBeenCalled();
  });

  it("refuses a job with no forms to read into", async () => {
    const { admin } = setup(jobRow({ form_keys: [] }));
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({ code: "unknown_form" });
  });
});

describe("the worker token", () => {
  it("is hashed, never stored in the clear, and matches only itself", () => {
    const { token, hash } = newRunToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashRunToken(token)).toBe(hash);
    expect(hashRunToken(`${token}x`)).not.toBe(hash);
  });
});

describe("two workers on one job", () => {
  it("stands down when another worker already claimed the row", async () => {
    // The claim is a compare-and-swap on the status just read: no matching row
    // means somebody else got there first, so this worker must not read — and
    // bill for — the same packet again.
    const resultFor: ResultFor = (table, op) => {
      if (table !== "paper_extraction_jobs") return { data: null };
      return op === "select" ? { data: jobRow() } : { data: null };
    };
    const base = makeClient({ id: "m1" }, resultFor);
    const admin = {
      ...base.client,
      storage: { from: vi.fn().mockReturnValue({ download: vi.fn() }) },
    } as unknown as SupabaseClient;
    expect(await runPaperExtractionJob(admin, { jobId: JOB_ID, token: TOKEN.token })).toMatchObject({
      code: "not_startable",
    });
    expect(runPaperExtraction).not.toHaveBeenCalled();
  });
});

describe("latestPaperExtractionJob", () => {
  function clientWith(result: { data?: unknown; error?: unknown }) {
    const resultFor: ResultFor = (table) => (table === "paper_extraction_jobs" ? result : { data: null });
    return makeClient({ id: "m1" }, resultFor).client as unknown as SupabaseClient;
  }
  const find = (admin: SupabaseClient) =>
    latestPaperExtractionJob(admin, { memberId: "m1", applicationId: "app-1", workflowKey: "initial:cac" });

  it("prefers the reading linked to this packet", async () => {
    const admin = clientWith({ data: [jobRow({ id: "other", application_id: "app-2" }), jobRow({ application_id: "app-1" })] });
    const read = await find(admin);
    expect(read.row?.id).toBe(JOB_ID);
    expect(read.unreadable).toEqual([]);
  });

  it("falls back to a reading started before the draft was saved", async () => {
    const admin = clientWith({ data: [jobRow({ id: "other", application_id: "app-2" }), jobRow({ application_id: null })] });
    const read = await find(admin);
    expect(read.row?.application_id).toBeNull();
    expect(read.unreadable).toEqual([]);
  });

  it("never shows a reading that belongs to another packet", async () => {
    const admin = clientWith({ data: [jobRow({ id: "other", application_id: "app-2" })] });
    expect(await find(admin)).toEqual({ row: null, unreadable: [] });
  });

  it("reports the table as unreadable when the read did not answer", async () => {
    // supabase-js RESOLVES a failed select with `data: null` — not `[]` — and
    // this used to come back as the same bare `null` the three cases above
    // return, so every caller was told the member has no reading.
    const admin = clientWith({ data: null, error: dbError() });
    expect(await find(admin)).toEqual({ row: null, unreadable: [PAPER_EXTRACTION_TABLE] });
  });

  it("reports NOTHING unreadable when the member simply has no reading", async () => {
    // The over-firing twin, and the one that matters: every member who has not
    // uploaded a scan is in this state, and a guard that fired here would make
    // the warning meaningless. `[]` and `data: null` are different facts.
    expect(await find(clientWith({ data: [] }))).toEqual({ row: null, unreadable: [] });
    // A select that answered with an unexpected non-array is still an answer.
    expect((await find(clientWith({ data: null }))).unreadable).toEqual([]);
  });
});

describe("loadPaperExtractionJob", () => {
  function clientWith(result: { data?: unknown; error?: unknown }) {
    const resultFor: ResultFor = (table) => (table === "paper_extraction_jobs" ? result : { data: null });
    return makeClient({ id: "m1" }, resultFor).client as unknown as SupabaseClient;
  }

  it("hands back the row, with nothing unreadable", async () => {
    const read = await loadPaperExtractionJob(clientWith({ data: jobRow() }), JOB_ID, "m1");
    expect(read.row?.id).toBe(JOB_ID);
    expect(read.unreadable).toEqual([]);
  });

  it("tells a failed read apart from a member who has no such job", async () => {
    // `maybeSingle()` sets BOTH data and error to null for zero rows, so the
    // bound error is the only thing that separates these two.
    expect(await loadPaperExtractionJob(clientWith({ data: null, error: dbError() }), JOB_ID, "m1")).toEqual({
      row: null,
      unreadable: [PAPER_EXTRACTION_TABLE],
    });
    expect(await loadPaperExtractionJob(clientWith({ data: null, error: null }), JOB_ID, "m1")).toEqual({
      row: null,
      unreadable: [],
    });
  });

  it("logs the database's own words and never returns them", async () => {
    const seen: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      seen.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
    const read = await loadPaperExtractionJob(clientWith({ data: null, error: dbError() }), JOB_ID, "m1");
    spy.mockRestore();
    // console.error JSON-escapes quotes, so the fragment asserted on is unquoted.
    expect(seen.join("\n")).toContain("does not exist");
    expect(JSON.stringify(read)).not.toMatch(/does not exist|42P01|constraint/i);
  });
});

describe("the read report's shape", () => {
  it("defaults to REFUSING, so a caller that never read cannot be handed a guess", () => {
    expect(PAPER_EXTRACTION_JOB_NOT_READ.row).toBeNull();
    expect(paperExtractionJobUnreadable(PAPER_EXTRACTION_JOB_NOT_READ)).toBe(true);
    // The entry IS the exported table name, so it cannot drift from the table.
    expect(PAPER_EXTRACTION_JOB_NOT_READ.unreadable).toEqual([PAPER_EXTRACTION_TABLE]);
  });

  it("says nothing is unreadable for a read that answered", () => {
    expect(paperExtractionJobUnreadable({ unreadable: [] })).toBe(false);
    // A different surface is not this one.
    expect(paperExtractionJobUnreadable({ unreadable: ["applications"] })).toBe(false);
  });
});

describe("what a member reads when the job table could not be read", () => {
  it("never sends them back to the file picker", () => {
    // The defect this copy replaces: "We could not find that upload. Please
    // upload your packet again." A member who follows it files a SECOND
    // extraction job over the same scan.
    expect(PAPER_EXTRACTION_READ_ERROR).not.toMatch(/upload (your|it|the) packet again|upload it again|try again\b/i);
  });

  it("says in so many words that the upload is not missing", () => {
    expect(PAPER_EXTRACTION_READ_ERROR).toContain("not a statement that your upload is missing");
    expect(PAPER_EXTRACTION_READ_ERROR).toContain("still saved");
  });

  it("carries no database or provider words", () => {
    for (const copy of [PAPER_EXTRACTION_READ_ERROR, ...Object.values(PAPER_EXTRACTION_ERROR_COPY)]) {
      expect(copy).not.toMatch(/relation "|does not exist|constraint|PGRST|supabase|postgres/i);
    }
  });
});
