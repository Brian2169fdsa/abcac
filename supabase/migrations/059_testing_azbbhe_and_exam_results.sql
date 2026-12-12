-- ABCAC exam pre-registration — AZBBHE approval evidence and exam results.
--
-- Two gaps in the IC&RC / SMT pre-registration flow, both additive and nullable
-- so every existing testing_requests row stays valid:
--
-- 1. AZBBHE approval was self-reported. A candidate ticked "Yes, AZBBHE
--    approved me to test" and nothing else was captured, so staff had no way to
--    confirm the approval before pre-registering a licensure candidate with
--    Schroeder Measurement Technologies (SMT). The request now carries the
--    AZBBHE applicant or license number and the uploaded approval-to-test
--    letter (private `member-documents` bucket, viewed by signed URL — never a
--    public object), plus the staff confirmation that the two were checked.
--
-- 2. Exam results were never recorded. Both AZBBHE licensure and ABCAC
--    certification turn on pass or fail, so the result belongs on the request
--    the exam was registered under, visible to the member.
--
-- No score scale, passing threshold or exam code is introduced here: the score
-- is stored verbatim as text exactly as SMT reports it, and pass/fail is the
-- only interpreted value, entered by staff from the SMT score report.

ALTER TABLE public.testing_requests
  -- AZBBHE applicant or license number as the candidate reports it.
  ADD COLUMN IF NOT EXISTS azbbhe_reference        TEXT,
  -- Uploaded AZBBHE approval-to-test letter (member-documents bucket).
  ADD COLUMN IF NOT EXISTS azbbhe_letter_path      TEXT,
  ADD COLUMN IF NOT EXISTS azbbhe_letter_name      TEXT,
  -- Staff confirmation that the letter and number were checked. NULL means
  -- "not yet confirmed", which blocks pre-registration for an AZBBHE
  -- candidate (enforced in the staff action, not by a constraint, so an
  -- ABCAC-certification-only candidate is unaffected).
  ADD COLUMN IF NOT EXISTS azbbhe_verified_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS azbbhe_verified_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Exam result, recorded by staff from the SMT score report.
  ADD COLUMN IF NOT EXISTS exam_date               DATE,
  ADD COLUMN IF NOT EXISTS exam_score              TEXT,
  ADD COLUMN IF NOT EXISTS exam_result             TEXT,
  ADD COLUMN IF NOT EXISTS exam_score_report_path  TEXT,
  ADD COLUMN IF NOT EXISTS exam_score_report_name  TEXT,
  ADD COLUMN IF NOT EXISTS exam_result_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS exam_result_recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Only pass or fail (or not yet recorded). Added separately so re-running the
-- migration on a database that already has the column is safe.
ALTER TABLE public.testing_requests
  DROP CONSTRAINT IF EXISTS testing_requests_exam_result_check;
ALTER TABLE public.testing_requests
  ADD CONSTRAINT testing_requests_exam_result_check
  CHECK (exam_result IS NULL OR exam_result IN ('pass', 'fail'));

-- Staff look for "paid but no result yet" when chasing SMT; members look for
-- their own most recent result. The existing member/queue indexes cover the
-- rest of the reads.
CREATE INDEX IF NOT EXISTS idx_testing_requests_exam_result
  ON public.testing_requests (exam_result, exam_date DESC)
  WHERE exam_result IS NOT NULL;

-- RLS is unchanged: migration 038's members_read_own_testing_requests still
-- lets a member READ their own row (so the result and letter show in the
-- portal) and gives them no UPDATE path, so only staff actions running on the
-- service-role client can write a result or a confirmation.
