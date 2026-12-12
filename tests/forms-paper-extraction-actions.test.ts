import { describe, expect, it, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { landedPacketRow } from "./helpers/packet-write-echo";

// ---------------------------------------------------------------------------
// The member's four verbs on the packet page: start a reading, check it, put
// the answers in my application, try again.
//
// These drive the real server actions over the chainable Supabase fake, with
// the worker route's fetch stubbed, so what is proved is the member-facing
// contract rather than the model:
//
//   * a storage path is only ever accepted inside the member's OWN folder —
//     the browser supplies it, so it is never trusted;
//   * the job row is written private-bucket, queued, with a HASHED single-use
//     token, and the worker is handed the plaintext one;
//   * applying a reading goes through the EXISTING draft save, so the member
//     submits with the normal Submit button and nothing new in the path.
// ---------------------------------------------------------------------------

const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => adminRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => "m1" }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import {
  applyPaperExtraction,
  getPaperExtractionStatus,
  retryPaperExtraction,
  startPaperExtraction,
} from "@/app/(portal)/account/forms/actions";
import { hashRunToken } from "@/lib/paper-extraction-jobs";
import type { PaperExtractionResult } from "@/lib/paper-extraction";
import { blankExtraction, blankSignatures, getPaperExtractionSchema, paperSignatureValue } from "@/lib/paper-extraction-schema";

const GENERAL = getPaperExtractionSchema("initial-general")!;
const SUPPLEMENT = getPaperExtractionSchema("initial-cac-supplement")!;
const JOB_ID = "11111111-2222-4333-8444-555555555555";
const PATH = "m1/applications/1700000000000_packet.pdf";

/** A finished reading: one answer and one paper signature on the General form. */
function doneResult(): PaperExtractionResult {
  const build = (schema: typeof GENERAL, fill: boolean) => {
    const values = blankExtraction(schema);
    if (fill) values[2] = { ...values[2], value: "Reinhart", confidence: 0.96 };
    const signatures = blankSignatures(schema);
    if (fill) signatures[0] = { ...signatures[0], signed: true };
    return { formKey: schema.formKey, title: schema.title, values, signatures };
  };
  return {
    modelVersion: "claude-opus-5-5/paper-extract-1",
    forms: [build(GENERAL, true), build(SUPPLEMENT, false)],
    usage: { calls: 4, inputTokens: 120000, outputTokens: 7000, cacheWriteTokens: 30000, cacheReadTokens: 90000, costCents: 240 },
  };
}

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    member_id: "m1",
    application_id: null,
    workflow_key: "initial:cac",
    form_keys: ["initial-general", "initial-cac-supplement"],
    storage_bucket: "member-documents",
    storage_path: PATH,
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
    ...overrides,
  };
}

/** `applications` reads return a LIST (the page's query); jobs return one row. */
function setup(job: Record<string, unknown> | null, applications: unknown[] = []) {
  const resultFor: ResultFor = (table, op) => {
    if (table === "paper_extraction_jobs") return op === "select" ? { data: job } : { data: { id: JOB_ID } };
    if (table === "applications")
      return op === "select"
        ? { data: applications }
        : landedPacketRow(adminRef.current, op === "update" ? "update" : "insert", "app-new");
    return { data: null };
  };
  adminRef.current = makeClient({ id: "m1" }, resultFor);
  return adminRef.current;
}

const fetchMock = vi.fn();

beforeEach(() => {
  revalidatePath.mockClear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  process.env.NEXT_PUBLIC_SITE_URL = "https://abcac.test";
});

describe("startPaperExtraction", () => {
  it("refuses a storage path that is not in this member's own folder", async () => {
    const admin = setup(null);
    const result = await startPaperExtraction({
      workflowKey: "initial:cac",
      storagePath: "m2/applications/someone-elses-packet.pdf",
      fileName: "packet.pdf",
    });
    expect(result.ok).toBe(false);
    expect(admin.callsFor("paper_extraction_jobs", "insert").length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a file the model cannot be given, and an unknown workflow", async () => {
    const admin = setup(null);
    expect(await startPaperExtraction({ workflowKey: "initial:cac", storagePath: "m1/applications/p.docx" })).toMatchObject({ ok: false });
    expect(await startPaperExtraction({ workflowKey: "nope", storagePath: PATH })).toMatchObject({ ok: false });
    expect(admin.callsFor("paper_extraction_jobs", "insert").length).toBe(0);
  });

  it("queues a private-bucket job for both packet forms and hands the worker a single-use token", async () => {
    const admin = setup(jobRow());
    const result = await startPaperExtraction({ workflowKey: "initial:cac", storagePath: PATH, fileName: "packet.pdf" });
    expect(result.ok).toBe(true);

    const insert = admin.callsFor("paper_extraction_jobs", "insert")[0].payload as Record<string, unknown>;
    expect(insert.member_id).toBe("m1");
    expect(insert.workflow_key).toBe("initial:cac");
    expect(insert.form_keys).toEqual(["initial-general", "initial-cac-supplement"]);
    // Private bucket, member-owned folder. Nothing public, no signed URL.
    expect(insert.storage_bucket).toBe("member-documents");
    expect(insert.storage_path).toBe(PATH);
    expect(insert.status).toBe("queued");
    // The row keeps only the hash.
    expect(insert.run_token_hash).toMatch(/^[0-9a-f]{64}$/);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://abcac.test/api/account/paper-extraction");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as { jobId: string; token: string };
    expect(body.jobId).toBe(JOB_ID);
    expect(hashRunToken(body.token)).toBe(insert.run_token_hash);
  });

  it("still queues the job when the worker cannot be reached", async () => {
    // A dropped kick must not cost the member their upload: the row is already
    // queued and the next status poll re-arms it.
    fetchMock.mockRejectedValue(new Error("aborted"));
    const admin = setup(jobRow());
    expect(await startPaperExtraction({ workflowKey: "initial:cac", storagePath: PATH })).toMatchObject({ ok: true });
    expect(admin.callsFor("paper_extraction_jobs", "insert").length).toBe(1);
  });

  it("only links a packet that belongs to this member", async () => {
    // The ownership lookup (member_id = me AND id = app-9) finds nothing, so
    // the action refuses instead of linking the reading to somebody's packet.
    const resultFor: ResultFor = (table, op) => {
      if (table === "paper_extraction_jobs") return op === "select" ? { data: jobRow() } : { data: { id: JOB_ID } };
      return { data: null };
    };
    adminRef.current = makeClient({ id: "m1" }, resultFor);
    expect(await startPaperExtraction({ applicationId: "app-9", workflowKey: "initial:cac", storagePath: PATH })).toMatchObject({
      ok: false,
    });
    expect(adminRef.current.callsFor("paper_extraction_jobs", "insert").length).toBe(0);
  });
});

describe("getPaperExtractionStatus", () => {
  it("re-arms and re-kicks a job whose worker never arrived", async () => {
    const admin = setup(jobRow({ status: "queued" }));
    const result = await getPaperExtractionStatus(JOB_ID);
    expect(result.ok).toBe(true);
    const arm = admin.callsFor("paper_extraction_jobs", "update")[0].payload as Record<string, unknown>;
    expect(arm.status).toBe("queued");
    expect(arm.run_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves a job that is being read alone", async () => {
    const admin = setup(jobRow({ status: "running", started_at: new Date().toISOString() }));
    expect(await getPaperExtractionStatus(JOB_ID)).toMatchObject({ ok: true });
    expect(admin.callsFor("paper_extraction_jobs", "update").length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so plainly when the upload cannot be found", async () => {
    setup(null);
    const result = await getPaperExtractionStatus(JOB_ID);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).not.toMatch(/null|undefined|constraint/i);
  });
});

describe("retryPaperExtraction", () => {
  it("re-queues a failed reading without asking for the file again", async () => {
    const admin = setup(jobRow({ status: "failed", error_code: "model_error" }));
    const result = await retryPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    const arm = admin.callsFor("paper_extraction_jobs", "update")[0].payload as Record<string, unknown>;
    expect(arm.status).toBe("queued");
    expect(arm.error_code).toBeNull();
    // The uploaded file is never re-uploaded or moved.
    expect(Object.keys(arm)).not.toContain("storage_path");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("will not pile a retry onto a reading that is still running", async () => {
    setup(jobRow({ status: "running", started_at: new Date().toISOString() }));
    expect(await retryPaperExtraction(JOB_ID)).toMatchObject({ ok: false });
  });
});

describe("applyPaperExtraction", () => {
  it("will not apply a reading that has not finished", async () => {
    setup(jobRow({ status: "running" }));
    expect(await applyPaperExtraction(JOB_ID)).toMatchObject({ ok: false });
  });

  it("writes the read answers into the member's draft through the normal save", async () => {
    const admin = setup(jobRow({ status: "done", result: doneResult() }), []);
    const result = await applyPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.appliedFields).toBe(1);
    expect(result.appliedSignatures).toBe(1);
    expect(result.applicationId).toBe("app-new");

    // The draft write is the SAME applications row save the workspace uses.
    const save = admin.callsFor("applications", "insert")[0].payload as Record<string, unknown>;
    expect(save.status).toBe("draft");
    const details = JSON.parse(String(save.member_notes)) as {
      submissionMode: string;
      documents: Array<{ formKey: string; annotations: Array<{ fieldId: string; value: string }> }>;
      paperDocumentPath: string;
    };
    // The packet becomes a digital application the member checks and submits,
    // with the uploaded scan still attached to it.
    expect(details.submissionMode).toBe("digital");
    expect(details.paperDocumentPath).toBe(PATH);
    const general = details.documents.find((document) => document.formKey === "initial-general")!;
    const written = general.annotations.find((annotation) => annotation.fieldId === GENERAL.fields[2].fieldId)!;
    expect(written.value).toBe("Reinhart");
    const signatureField = GENERAL.fields.find((field) => field.notExtractable === "signature")!;
    expect(general.annotations.find((annotation) => annotation.fieldId === signatureField.fieldId)!.value).toBe(
      paperSignatureValue(signatureField.page),
    );
    // Nothing invented: only the one answer and the one signature.
    expect(general.annotations.length).toBe(2);
    expect(details.documents.find((document) => document.formKey === "initial-cac-supplement")!.annotations.length).toBe(0);

    // The member is told what happened in plain language, and the job is stamped.
    expect(result.message).toMatch(/filled in 1 answer/i);
    const stamp = admin.callsFor("paper_extraction_jobs", "update").at(-1)!.payload as Record<string, unknown>;
    expect(stamp.applied_fields).toBe(2);
    expect(String(stamp.applied_at)).toMatch(/^\d{4}-/);
    expect(revalidatePath).toHaveBeenCalledWith("/account/forms");
  });

  it("says there was nothing to add rather than saving an empty change", async () => {
    const empty = doneResult();
    empty.forms = empty.forms.map((form) => ({
      ...form,
      values: form.values.map((value) => ({ ...value, value: null, confidence: null })),
      signatures: form.signatures.map((signature) => ({ ...signature, signed: false })),
    }));
    const admin = setup(jobRow({ status: "done", result: empty }), []);
    const result = await applyPaperExtraction(JOB_ID);
    expect(result).toMatchObject({ ok: false });
    expect(admin.callsFor("applications", "insert").length).toBe(0);
    expect(admin.callsFor("applications", "update").length).toBe(0);
  });
});
