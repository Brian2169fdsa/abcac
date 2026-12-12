import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { runPaperExtractionJob } from "@/lib/paper-extraction-jobs";

// ABCAC — the paper-extraction WORKER.
//
// The member's upload does not wait for this: the server action writes a
// 'queued' job row and fire-and-forget POSTs here with that job's single-use
// token, then returns so the browser gets its response immediately. This route
// is the one request that is allowed to take minutes.
//
// AUTH — two ways in, no new environment variable required:
//   * `{ jobId, token }` — the single-use token minted with the job row and
//     hashed into it (the same pattern as a signer invitation link). The worker
//     clears the hash as it claims the job, so a token runs a job once.
//   * `Authorization: Bearer $CRON_SECRET` with `{ jobId }` and no token — for
//     an operator or cron re-run of a job whose worker was dropped.
// An unauthenticated request can do nothing: without a matching token the job
// is refused, and the response says only "forbidden".
//
// The response carries a status and counts only — never a field value, never a
// provider message. Everything the member reads comes from the job row via
// src/lib/paper-extraction-jobs.ts.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Reading a full packet is several model calls over a 15-30 page scan. 300s is
// the serverless ceiling; the job row means a timeout here leaves a retryable
// row rather than a lost upload.
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request): Promise<Response> {
  let body: { jobId?: unknown; token?: unknown };
  try {
    body = (await request.json()) as { jobId?: unknown; token?: unknown };
  } catch {
    return Response.json({ ok: false, error: "bad_request" }, { status: 400 });
  }

  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  if (!UUID.test(jobId)) return Response.json({ ok: false, error: "bad_request" }, { status: 400 });

  const token = typeof body.token === "string" && body.token.length > 0 ? body.token : undefined;
  if (!token) {
    // No job token: the caller must be an operator holding the cron secret.
    const secret = process.env.CRON_SECRET;
    if (!secret) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    if (request.headers.get("authorization") !== `Bearer ${secret}`) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
  }

  const admin = createSupabaseAdminClient();
  const outcome = await runPaperExtractionJob(admin, { jobId, ...(token ? { token } : {}) });
  if (outcome.ok) {
    return Response.json({ ok: true, jobId: outcome.jobId, summary: outcome.summary });
  }
  const status = outcome.code === "forbidden" ? 403 : outcome.code === "not_found" ? 404 : 200;
  return Response.json({ ok: false, jobId: outcome.jobId, error: outcome.code }, { status });
}
