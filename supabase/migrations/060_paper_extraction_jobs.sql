-- ABCAC — paper packet extraction jobs (paper-to-digital, Chunk 3).
--
-- A member who filled their application in on PAPER uploads the scan and the
-- model reads it back into their digital packet. Reading a 15-30 page scan
-- takes far longer than a Vercel serverless request may run, so the upload and
-- the reading are separated by this job row: the upload creates a 'queued' row
-- and returns immediately, a worker route moves it to 'running' and then to
-- 'done' or 'failed', and the member's packet page polls the row for status.
--
-- Properties this table has to carry, from the program brief:
--
--   * THE UPLOAD IS NEVER LOST. The scan lives in the private
--     `member-documents` bucket under the member's own folder (bucket + path
--     below); a failed read leaves the row at 'failed' with an error CODE and
--     the file untouched, so the member can retry without uploading again.
--   * THE RESULT IS AUDITABLE. `result` holds the extracted values with a
--     per-field confidence and the page each value was read from, `model_version`
--     records the model id + prompt version that produced it, and `usage`
--     records tokens so the cost of a packet is measurable.
--   * NOTHING IS APPLIED BEHIND THE MEMBER'S BACK. A finished job is not a
--     filled-in application: `applied_at` is set only when the member presses
--     "Put these answers in my application", and the digital packet remains
--     theirs to check and submit through the normal flow.
--   * NO ERROR TEXT FROM POSTGRES OR THE PROVIDER REACHES THE MEMBER.
--     `error_code` is a short machine code (download_error, model_error,
--     not_configured, ...), never a provider message; the page maps it to one
--     plain sentence (see src/lib/paper-extraction-jobs.ts).
--
-- `run_token_hash` is the single-use credential the upload hands the worker
-- route, hashed exactly as application_signer_requests.token_hash is: the
-- plaintext token never lands in the database, and the worker clears the hash
-- once it starts so a token cannot be replayed.

CREATE TABLE IF NOT EXISTS public.paper_extraction_jobs (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  member_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- The packet these answers belong to. Null only while a member uploads
  -- before their draft has ever been saved.
  application_id    UUID REFERENCES public.applications(id) ON DELETE SET NULL,
  workflow_key      TEXT NOT NULL,
  -- Which forms of the packet were read, in order (schema form keys).
  form_keys         JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- The uploaded scan. Private bucket, member-owned folder, signed URLs only.
  storage_bucket    TEXT NOT NULL DEFAULT 'member-documents',
  storage_path      TEXT NOT NULL,
  file_name         TEXT,
  status            TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  -- Short machine code only — never provider or Postgres error text.
  error_code        TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  model_version     TEXT,
  -- { forms: [{ formKey, values: [{fieldId, value, confidence, page}],
  --             signatures: [{fieldId, signed, page, value}] }] }
  result            JSONB,
  -- { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, calls, costCents }
  usage             JSONB,
  run_token_hash    TEXT,
  started_at        TIMESTAMPTZ,
  finished_at       TIMESTAMPTZ,
  -- When the member chose to put these answers into their draft.
  applied_at        TIMESTAMPTZ,
  applied_fields    INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paper_extraction_jobs_member_created
  ON public.paper_extraction_jobs(member_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_paper_extraction_jobs_application
  ON public.paper_extraction_jobs(application_id, created_at DESC);
-- Lets the worker route pick up jobs left 'queued' (a dropped invocation)
-- without scanning the table.
CREATE INDEX IF NOT EXISTS idx_paper_extraction_jobs_status_created
  ON public.paper_extraction_jobs(status, created_at);

ALTER TABLE public.paper_extraction_jobs ENABLE ROW LEVEL SECURITY;

-- A member may read their own jobs (the packet page polls status and shows the
-- flagged fields). Every write goes through the service role: the member never
-- writes a status, a result, or another member's row.
DROP POLICY IF EXISTS "members_read_own_paper_extraction_jobs" ON public.paper_extraction_jobs;
CREATE POLICY "members_read_own_paper_extraction_jobs" ON public.paper_extraction_jobs
  FOR SELECT USING (auth.uid() = member_id);

DROP POLICY IF EXISTS "admin_all_paper_extraction_jobs" ON public.paper_extraction_jobs;
CREATE POLICY "admin_all_paper_extraction_jobs" ON public.paper_extraction_jobs
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE OR REPLACE FUNCTION public.touch_paper_extraction_job()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_touch_paper_extraction_job ON public.paper_extraction_jobs;
CREATE TRIGGER tr_touch_paper_extraction_job
  BEFORE UPDATE ON public.paper_extraction_jobs
  FOR EACH ROW EXECUTE FUNCTION public.touch_paper_extraction_job();
