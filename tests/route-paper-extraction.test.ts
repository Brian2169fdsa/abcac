import { describe, expect, it, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// The paper-extraction worker route.
//
// This is the one endpoint that may run for minutes, so it must be impossible
// to drive without proof: either the single-use token minted with the job row,
// or the cron secret. Its responses carry a status and counts — never a field
// value, never a provider message.
// ---------------------------------------------------------------------------

const { runPaperExtractionJob } = vi.hoisted(() => ({ runPaperExtractionJob: vi.fn() }));

vi.mock("@/lib/paper-extraction-jobs", () => ({ runPaperExtractionJob }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseAdminClient: () => ({ marker: "admin" }) }));

import { POST } from "@/app/api/account/paper-extraction/route";

const JOB_ID = "11111111-2222-4333-8444-555555555555";

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/account/paper-extraction", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  runPaperExtractionJob.mockReset();
  runPaperExtractionJob.mockResolvedValue({ ok: true, jobId: JOB_ID, summary: { filled: 12, blank: 72, lowConfidence: 3 } });
  delete process.env.CRON_SECRET;
});

describe("POST /api/account/paper-extraction", () => {
  it("rejects an unparseable body and a job id that is not a job id", async () => {
    expect((await POST(post("not json"))).status).toBe(400);
    expect((await POST(post({ jobId: "../../etc/passwd", token: "t" }))).status).toBe(400);
    expect((await POST(post({ token: "t" }))).status).toBe(400);
    expect(runPaperExtractionJob).not.toHaveBeenCalled();
  });

  it("refuses an anonymous request with no token at all", async () => {
    const response = await POST(post({ jobId: JOB_ID }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(runPaperExtractionJob).not.toHaveBeenCalled();
  });

  it("refuses a wrong cron secret, and will not fall open when none is set", async () => {
    process.env.CRON_SECRET = "s3cret";
    expect((await POST(post({ jobId: JOB_ID }, { authorization: "Bearer nope" }))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await POST(post({ jobId: JOB_ID }, { authorization: "Bearer " }))).status).toBe(401);
    expect(runPaperExtractionJob).not.toHaveBeenCalled();
  });

  it("runs the job for the single-use token the upload minted", async () => {
    const response = await POST(post({ jobId: JOB_ID, token: "the-token" }));
    expect(response.status).toBe(200);
    expect(runPaperExtractionJob).toHaveBeenCalledWith({ marker: "admin" }, { jobId: JOB_ID, token: "the-token" });
    expect(await response.json()).toEqual({
      ok: true,
      jobId: JOB_ID,
      summary: { filled: 12, blank: 72, lowConfidence: 3 },
    });
  });

  it("lets an operator holding the cron secret re-run a dropped job", async () => {
    process.env.CRON_SECRET = "s3cret";
    const response = await POST(post({ jobId: JOB_ID }, { authorization: "Bearer s3cret" }));
    expect(response.status).toBe(200);
    // No token in the call: the secret already proved the caller.
    expect(runPaperExtractionJob).toHaveBeenCalledWith({ marker: "admin" }, { jobId: JOB_ID });
  });

  it("passes a refusal and a missing job through as a status, with only a code", async () => {
    runPaperExtractionJob.mockResolvedValue({ ok: false, jobId: JOB_ID, code: "forbidden" });
    const forbidden = await POST(post({ jobId: JOB_ID, token: "wrong" }));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ ok: false, jobId: JOB_ID, error: "forbidden" });

    runPaperExtractionJob.mockResolvedValue({ ok: false, jobId: JOB_ID, code: "not_found" });
    expect((await POST(post({ jobId: JOB_ID, token: "t" }))).status).toBe(404);

    // A reading that failed is a recorded outcome, not a transport error: the
    // member's page reads the row and shows one plain sentence.
    runPaperExtractionJob.mockResolvedValue({ ok: false, jobId: JOB_ID, code: "download_error" });
    const failed = await POST(post({ jobId: JOB_ID, token: "t" }));
    expect(failed.status).toBe(200);
    expect(await failed.json()).toEqual({ ok: false, jobId: JOB_ID, error: "download_error" });
  });
});
