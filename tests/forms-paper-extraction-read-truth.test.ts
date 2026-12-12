// ABCAC — a paper-extraction job read that did not answer is never rendered,
// or answered, as "there is no reading for this packet".
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// Both readers in src/lib/paper-extraction-jobs.ts bound their Supabase error,
// logged it, and then `return null` — which is the SAME value they return when
// the member genuinely has no job. supabase-js RESOLVES a failed query:
// `const { data } = await admin.from(...).select(...)` throws nothing and
// discards `error` entirely (postgrest-js only throws under `throwOnError`,
// which this repo never sets), a failed select answers `data: null` rather than
// `[]`, and `maybeSingle()` with zero rows answers `data: null, error: null`.
// So the bound error was the only thing that separated the two, and it was
// thrown away one line after being logged.
//
// What that produced, on origin/main:
//
//   * /account/forms showed the panel's opening offer, "Read my uploaded
//     packet", over a reading that may already have been running. Pressing it
//     files a SECOND job against the same scan — a second paid model read of a
//     15-30 page packet.
//   * getPaperExtractionStatus, retryPaperExtraction and applyPaperExtraction
//     all answered a failed read with "We could not find that upload. Please
//     upload your packet again." — telling a member to re-upload a packet that
//     was sitting there, which is the same second job by the other route.
//
// ── THE SHAPE ───────────────────────────────────────────────────────────────
// Both readers now return `{ row, unreadable: string[] }` — always present,
// `[]` when the read answered, the entry being the exported
// PAPER_EXTRACTION_TABLE so the key and the table cannot drift. The same shape
// as `ThreadReadReport` (src/lib/application-threads-server.ts) and
// src/lib/admin-read-truth.ts.
//
// ── BOTH DIRECTIONS ─────────────────────────────────────────────────────────
// EVERY refusal below is paired with the ordinary empty state it must leave
// alone. Almost every member of ABCAC has no extraction job at all, so a guard
// that fired on that would turn the one warning that matters into the one
// members learn to scroll past. `data: null` with an error and `data: null`
// without one are different facts, and only the second may read as "none".
//
// No real member data: every id, name and row below is synthetic.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type QueryResult, type ResultFor } from "./helpers/supabase-fake";
import { landedPacketRow } from "./helpers/packet-write-echo";
import { deepCollapsed, deepCollapsedStrictAsync, findElement } from "./helpers/element-walk";

const MEMBER_ID = "m1";
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => adminRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER_ID }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import {
  applyPaperExtraction,
  getPaperExtractionStatus,
  retryPaperExtraction,
  startPaperExtraction,
} from "@/app/(portal)/account/forms/actions";
import FormsPage from "@/app/(portal)/account/forms/page";
import { DigitalApplicationWorkspace } from "@/components/digital-application-workspace";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import {
  PAPER_EXTRACTION_READ_ERROR,
  PAPER_EXTRACTION_STALE_REFRESH,
  PAPER_EXTRACTION_STATUS_COPY,
} from "@/lib/paper-extraction-jobs";
import { blankExtraction, blankSignatures, getPaperExtractionSchema } from "@/lib/paper-extraction-schema";
import type { PaperExtractionResult } from "@/lib/paper-extraction";
import type { DigitalFormDocument } from "@/lib/digital-form-types";

const WORKFLOW = getFormWorkflow("initial:cac")!;
const FORM_KEYS = getWorkflowForms(WORKFLOW).map((form) => form.key);
const GENERAL = getPaperExtractionSchema("initial-general")!;
const SUPPLEMENT = getPaperExtractionSchema("initial-cac-supplement")!;
const JOB_ID = "11111111-2222-4333-8444-555555555555";
const PATH = `${MEMBER_ID}/applications/1700000000000_packet.pdf`;

/** A real PostgREST failure shape; `message` must never reach a member. */
const PG_MESSAGE = 'relation "paper_extraction_jobs" does not exist';
const dbError = () => ({ code: "42P01", message: PG_MESSAGE, details: "Failing statement: select 1", hint: null });
/** Words only a database writes. */
const DB_WORDS = /relation "|does not exist|constraint|PGRST|42P01|Failing statement/i;

/** The sentence this whole file exists to keep off a readable upload. */
const BLAME_THE_MEMBER = "We could not find that upload. Please upload your packet again.";

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    member_id: MEMBER_ID,
    application_id: null,
    workflow_key: WORKFLOW.key,
    form_keys: FORM_KEYS,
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

/** A finished reading with one answer on the General form. */
function doneResult(): PaperExtractionResult {
  const build = (schema: typeof GENERAL, fill: boolean) => {
    const values = blankExtraction(schema);
    if (fill) values[2] = { ...values[2], value: "Reinhart", confidence: 0.96 };
    return { formKey: schema.formKey, title: schema.title, values, signatures: blankSignatures(schema) };
  };
  return {
    modelVersion: "paper-extract-1",
    forms: [build(GENERAL, true), build(SUPPLEMENT, false)],
    usage: { calls: 4, inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, costCents: 240 },
  };
}

/** One of the member's `applications` rows, with a digital packet in its notes. */
function draftRow(documents: DigitalFormDocument[] = [], id = "app-saved") {
  return {
    id,
    status: "draft",
    submitted_at: null,
    member_notes: JSON.stringify({
      version: 1,
      requestKind: "digital_application_packet",
      submissionMode: "digital",
      workflowKey: WORKFLOW.key,
      workflowTitle: WORKFLOW.title,
      credential: WORKFLOW.certType,
      documents,
      paperDocumentPath: PATH,
      paperFileName: "packet.pdf",
      savedAt: "2026-12-11T20:00:00.000Z",
    }),
  };
}

/**
 * A resolver whose `paper_extraction_jobs` SELECTs answer IN CALL ORDER.
 *
 * tests/helpers/supabase-fake.ts keys its resolver on (table, op) only, so two
 * reads of one table in a single action can be split only by counting calls.
 * Several actions here read the job row twice — once to decide, once to refresh
 * after a write — and the whole point of these tests is that those two reads
 * fail independently. The last answer repeats, so a resolver can be given one
 * answer and still serve both reads.
 */
function jobSelects(answers: QueryResult[], rest: ResultFor = () => ({ data: null })): ResultFor {
  let n = 0;
  return (table, op) => {
    if (table === "paper_extraction_jobs" && op === "select") {
      return answers[Math.min(n++, answers.length - 1)];
    }
    if (table === "paper_extraction_jobs") return { data: { id: JOB_ID } };
    return rest(table, op);
  };
}

const applicationsFor = (rows: unknown[]): ResultFor => (table, op) => {
  if (table !== "applications") return { data: null };
  return op === "select" ? { data: rows } : landedPacketRow(adminRef.current, op === "update" ? "update" : "insert", "app-new");
};

function setup(resultFor: ResultFor) {
  adminRef.current = makeClient({ id: MEMBER_ID }, resultFor);
  return adminRef.current;
}

const fetchMock = vi.fn();
let logged: string[] = [];

beforeEach(() => {
  revalidatePath.mockClear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  process.env.NEXT_PUBLIC_SITE_URL = "https://abcac.test";
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 — Checking on a reading
// ═══════════════════════════════════════════════════════════════════════════

describe("getPaperExtractionStatus when the job row could not be read", () => {
  it("says so, and does not send the member back to the file picker", async () => {
    const client = setup(jobSelects([{ data: null, error: dbError() }]));
    const result = await getPaperExtractionStatus(JOB_ID);
    expect(result).toEqual({ ok: false, error: PAPER_EXTRACTION_READ_ERROR });
    if (!result.ok) {
      expect(result.error).not.toContain(BLAME_THE_MEMBER);
      expect(result.error).toContain("not a statement that your upload is missing");
    }
    // And it re-arms NOTHING: `isStartable` has no status to decide on, and a
    // re-kick would be a model read of the whole packet on a row nobody saw.
    expect(client.callsFor("paper_extraction_jobs", "update").length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    // The database's own words go to the log and no further.
    expect(logged.join("\n")).toContain("does not exist");
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });

  it("still says plainly that there is no such upload when there is not", async () => {
    // The over-firing twin. `maybeSingle()` answers `data: null, error: null`
    // for zero rows, and that sentence is TRUE of it — a guard that swallowed
    // this case would leave a member staring at a dead job id.
    const client = setup(jobSelects([{ data: null, error: null }]));
    expect(await getPaperExtractionStatus(JOB_ID)).toEqual({ ok: false, error: BLAME_THE_MEMBER });
    expect(client.callsFor("paper_extraction_jobs", "update").length).toBe(0);
  });

  it("still re-arms and re-kicks a job whose read answered", async () => {
    // The second over-firing twin: the self-healing path must be untouched.
    const client = setup(jobSelects([{ data: jobRow({ status: "queued" }) }]));
    const result = await getPaperExtractionStatus(JOB_ID);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toBeUndefined();
    expect((client.callsFor("paper_extraction_jobs", "update")[0].payload as Record<string, unknown>).status).toBe("queued");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("flags the status as a moment stale when only the REFRESH read failed", async () => {
    // The first read answered, so there is a real row to report; the refresh
    // after the arm did not. Falling back to that row is honest — it came out
    // of the database on this request — but it predates the arm, so the
    // staleness is said rather than passed off as fresh.
    setup(jobSelects([{ data: jobRow({ status: "queued" }) }, { data: null, error: dbError() }]));
    const result = await getPaperExtractionStatus(JOB_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.id).toBe(JOB_ID);
    expect(result.message).toBe(PAPER_EXTRACTION_STALE_REFRESH);
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — Trying a reading again
// ═══════════════════════════════════════════════════════════════════════════

describe("retryPaperExtraction when the job row could not be read", () => {
  it("refuses without arming a retry, and without blaming the upload", async () => {
    const client = setup(jobSelects([{ data: null, error: dbError() }]));
    const result = await retryPaperExtraction(JOB_ID);
    expect(result).toEqual({ ok: false, error: PAPER_EXTRACTION_READ_ERROR });
    // The expensive half: re-queueing a job whose status nobody could read
    // re-runs the model over the whole packet.
    expect(client.callsFor("paper_extraction_jobs", "update").length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });

  it("still says plainly that there is no such upload when there is not", async () => {
    const client = setup(jobSelects([{ data: null, error: null }]));
    expect(await retryPaperExtraction(JOB_ID)).toEqual({ ok: false, error: BLAME_THE_MEMBER });
    expect(client.callsFor("paper_extraction_jobs", "update").length).toBe(0);
  });

  it("still re-queues a failed reading whose read answered, with the ordinary message", async () => {
    const client = setup(jobSelects([{ data: jobRow({ status: "failed", error_code: "model_error" }) }]));
    const result = await retryPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    // Exactly the queued sentence, with no staleness note bolted on: the
    // over-firing direction for the note itself.
    if (result.ok) expect(result.message).toBe(PAPER_EXTRACTION_STATUS_COPY.queued);
    expect((client.callsFor("paper_extraction_jobs", "update")[0].payload as Record<string, unknown>).status).toBe("queued");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says the panel is behind when the retry landed and the refresh read did not answer", async () => {
    // `row` here is the PRE-retry row, which is 'failed': the panel shows the
    // failure and its retry button, and stops polling, because it only polls a
    // job that is queued or running. Without this the member presses retry a
    // second time over a reading that is already going.
    setup(jobSelects([{ data: jobRow({ status: "failed", error_code: "model_error" }) }, { data: null, error: dbError() }]));
    const result = await retryPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.message).toContain(PAPER_EXTRACTION_STATUS_COPY.queued);
    expect(result.message).toContain(PAPER_EXTRACTION_STALE_REFRESH);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — Putting a finished reading into the draft
// ═══════════════════════════════════════════════════════════════════════════

describe("applyPaperExtraction when the job row could not be read", () => {
  it("refuses without writing, and without telling the member to upload again", async () => {
    const client = setup(jobSelects([{ data: null, error: dbError() }], applicationsFor([])));
    const result = await applyPaperExtraction(JOB_ID);
    expect(result).toEqual({ ok: false, error: PAPER_EXTRACTION_READ_ERROR });
    expect(client.callsFor("applications", "insert").length).toBe(0);
    expect(client.callsFor("applications", "update").length).toBe(0);
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });

  it("still says plainly that there is no such upload when there is not", async () => {
    setup(jobSelects([{ data: null, error: null }], applicationsFor([])));
    expect(await applyPaperExtraction(JOB_ID)).toEqual({ ok: false, error: BLAME_THE_MEMBER });
  });

  it("still applies a finished reading whose read answered", async () => {
    const client = setup(jobSelects([{ data: jobRow({ status: "done", result: doneResult() }) }], applicationsFor([])));
    const result = await applyPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.appliedFields).toBe(1);
    expect(client.callsFor("applications", "insert").length).toBe(1);
  });

  it("still applies when only the applied_at REFRESH read failed", async () => {
    // The answers are already in the draft — `saveDigitalApplication` proved
    // its own write — so this read only picks up a bookkeeping stamp. Refusing
    // here would deny a save that went through.
    setup(
      jobSelects(
        [{ data: jobRow({ status: "done", result: doneResult() }) }, { data: null, error: dbError() }],
        applicationsFor([]),
      ),
    );
    const result = await applyPaperExtraction(JOB_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.appliedFields).toBe(1);
    expect(result.message).toMatch(/filled in 1 answer/i);
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — Starting a reading
// ═══════════════════════════════════════════════════════════════════════════

describe("startPaperExtraction when the read-back after the insert did not answer", () => {
  it("says the reading has started, and not that it has not", async () => {
    // The insert asked `.select("id").single()` back, which errors on zero
    // rows, so by this point the job EXISTS and the worker has been kicked.
    // "please try again" here files a second job over the same scan.
    const client = setup(jobSelects([{ data: null, error: dbError() }]));
    const result = await startPaperExtraction({ workflowKey: WORKFLOW.key, storagePath: PATH, fileName: "packet.pdf" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("We have started reading your packet");
    expect(result.error).toContain("do not upload your packet again");
    expect(result.error).not.toMatch(/please try again/i);
    // One job filed, one worker kicked — and the member is told to refresh.
    expect(client.callsFor("paper_extraction_jobs", "insert").length).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(DB_WORDS);
  });

  it("still reports the queued job when the read-back answered", async () => {
    setup(jobSelects([{ data: jobRow() }]));
    const result = await startPaperExtraction({ workflowKey: WORKFLOW.key, storagePath: PATH, fileName: "packet.pdf" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.status).toBe("queued");
    expect(result.message).toBe(PAPER_EXTRACTION_STATUS_COPY.queued);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 — The packet page
// ═══════════════════════════════════════════════════════════════════════════

describe("/account/forms when the extraction job read did not answer", () => {
  const render = (resultFor: ResultFor, searchParams: Record<string, string> = { workflow: WORKFLOW.key }) => {
    setup(resultFor);
    return FormsPage({ searchParams } as never);
  };

  const LABEL = "the reading of the packet you uploaded";

  it("names the surface and tells the member not to upload again", async () => {
    const tree = await render((table, op) => {
      if (table === "applications") return op === "select" ? { data: [draftRow()] } : { data: null };
      if (table === "paper_extraction_jobs") return { data: null, error: dbError() };
      return { data: [] };
    });
    // Positive assertions on the STRICT walk: only text a component really
    // printed counts, so this cannot be satisfied by a string handed to a
    // client component that never ran.
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain(LABEL);
    expect(printed).toContain("do not upload your packet again");
    expect(printed).toContain("not a statement that your upload is missing");
    // Negative assertions are strongest in the LENIENT walk, which also walks
    // the props of components it cannot render.
    expect(deepCollapsed(tree)).not.toMatch(DB_WORDS);
    // The packet itself read fine, so the form is still there to work in — and
    // the panel is handed no job, because there is none to hand it.
    const workspace = findElement(tree, DigitalApplicationWorkspace);
    expect(workspace).not.toBeNull();
    expect(workspace?.props.extractionJob).toBeNull();
    expect(logged.join("\n")).toContain("does not exist");
  });

  it("says nothing at all when the member simply has no reading", async () => {
    // THE twin that matters most: almost every member is in this state. A
    // notice here would be the one members learn to scroll past, and the panel
    // must keep its ordinary "Read my uploaded packet" offer.
    const tree = await render((table, op) => {
      if (table === "applications") return op === "select" ? { data: [draftRow()] } : { data: null };
      return { data: [] };
    });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).not.toContain(LABEL);
    expect(printed).not.toContain("could not load");
    const workspace = findElement(tree, DigitalApplicationWorkspace);
    expect(workspace?.props.extractionJob).toBeNull();
  });

  it("still shows the reading it did read", async () => {
    // The third direction: a job that IS there must still reach the panel.
    const tree = await render((table, op) => {
      if (table === "applications") return op === "select" ? { data: [draftRow()] } : { data: null };
      if (table === "paper_extraction_jobs") return { data: [jobRow({ status: "running" })] };
      return { data: [] };
    });
    const workspace = findElement(tree, DigitalApplicationWorkspace);
    expect(workspace?.props.extractionJob).toMatchObject({ id: JOB_ID, status: "running" });
    expect(await deepCollapsedStrictAsync(tree)).not.toContain(LABEL);
  });

  it("names BOTH surfaces, and both cautions, when two reads did not answer", async () => {
    // The joined sentence. The old two-surface conditional printed only the
    // first name as soon as a third read could fail, and a notice that names
    // the wrong thing is worse than none.
    const tree = await render((table, op) => {
      if (table === "applications") return op === "select" ? { data: [draftRow()] } : { data: null };
      if (table === "application_signer_requests") return { data: null, error: dbError() };
      if (table === "paper_extraction_jobs") return { data: null, error: dbError() };
      return { data: [] };
    });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain("the outside signers invited on this packet");
    expect(printed).toContain(LABEL);
    expect(printed).toContain("do not re-invite a signer you have already invited");
    expect(printed).toContain("do not upload your packet again");
    expect(deepCollapsed(tree)).not.toMatch(DB_WORDS);
  });

  it("names only the signer list, with only its caution, when only that read failed", async () => {
    // The over-firing twin for the join and for the caution table: an
    // unreadable signer list must not drag "do not upload your packet again"
    // onto the screen with it.
    const tree = await render((table, op) => {
      if (table === "applications") return op === "select" ? { data: [draftRow()] } : { data: null };
      if (table === "application_signer_requests") return { data: null, error: dbError() };
      return { data: [] };
    });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain("the outside signers invited on this packet");
    expect(printed).not.toContain(LABEL);
    expect(printed).not.toContain("do not upload your packet again");
  });
});
