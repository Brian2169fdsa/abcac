-- ===========================================================================
-- ABCAC — the migration catalogue, with each file's LIVE status measured
-- against production, in dependency order.
--
-- Generated 2026-12-12 from main at fe7a920.
--
-- ADDED SINCE GENERATION: 076 application threads, 077 testing-registration
-- drafts and 078 the signup trigger's search_path are at the end of this file.
-- 078 is security hardening rather than a feature — no part of the portal waits
-- on it — so it is last and can be run at any time. 074 through 077 are what
-- the member-facing flow needs.
--
-- REGENERATED. The previous version of this file was cut at af9b359 and
-- stopped at 072. Three migrations landed on main after it was written and
-- are now included at the end: 073 change requests, 074 the duplicate-exam-
-- payment guard, 075 checkout reservations. If you already ran the earlier
-- version, you can run this whole file again — every statement in it is
-- written to be safe to re-run — or skip to BEGIN 073 and run from there.
--
-- WHAT THIS IS
--   The eighteen migration files below are every migration on main from 058
--   onward. The earlier version of this file asserted that production had
--   had NONE of them. That was an inference from the file headers, and it was
--   wrong — see the measured status below.
--
-- MEASURED, NOT INFERRED  (2026-12-12, against the live project, read-only)
--   Each file below was checked by asking production's own REST schema for a
--   table or column that file adds. The method was calibrated first: a column
--   that does not exist answers 400 (42703), a table that does not exist
--   answers 404 (PGRST205), and a real one answers 200.
--
--   ALREADY APPLIED — running these again does nothing:
--     055 invoices.invoice_number                     200
--     057 payment_events, payments.amount_refunded_cents  200
--     058 documents.request_id                        200   (column only; see below)
--     059 testing_requests.azbbhe_reference, .exam_result   200
--     060 paper_extraction_jobs                       200
--     061 documents.request_id                        200
--     062 certifications.revoked_at, directory_credentials  200
--     063 contact_messages.attachments                200
--     064 profiles.portal_role                        200
--     065 reminder_log.mode                           200
--     066 all three CEU columns, and the whole        200
--         CERT_SCHEDULE_SELECT the app asks for
--     068 applications.stripe_session_id,             200
--         invoices.stripe_session_id
--     070 content_items, content_settings, abcac_facts,     200
--         content_topics, content_images
--     071 content_cadence                             200
--     073 change_requests, change_request_messages    200
--
--   NOT APPLIED:
--     075 checkout_reservations                       404
--     076 application_messages                        added after the probe;
--         new in this file, so production cannot have it
--     077 testing_request_drafts                     added after the probe;
--         new in this file, so production cannot have it
--
--   COULD NOT BE CHECKED THIS WAY, so treat as unknown:
--     056 and 074 add INDEXES, which the REST schema does not expose.
--     058's CHECK CONSTRAINTS likewise (only its one column was visible).
--     071 and 072 SEED ROWS: cert_schedules and the content tables are
--         readable only to the `authenticated` role, and the check was made
--         with the public anon key, so every table answered with zero rows.
--         Zero rows here means "not visible to anon", NOT "empty".
--
-- WHAT THIS MEANS FOR YOU
--   You need 075, 076 and 077, plus 074 after running the duplicate-seat
--   SELECT in its own header. Everything else is already in place.
--
--   What 075's absence costs today: src/lib/checkout-reservation.ts detects
--   the missing table, logs "migration 075 unapplied", and proceeds WITHOUT
--   the one-session guard — deliberately, so a member who has not paid is
--   never blocked by it. Nothing is broken; the protection against opening two
--   Checkout sessions for the same record is simply switched off, so one
--   record can be paid for twice. 074 is the database-level half of that same
--   protection and could not be checked from here.
--
--   Running the whole file is still safe if you would rather be certain: every
--   statement in it is written to be re-runnable, so the files production
--   already has are no-ops. The ONE thing to do first is 074's check.
--
-- HOW TO RUN IT
--   Paste the whole file into the Supabase SQL editor and run it once. It is
--   in dependency order, and each file is written to be safe to re-run, so a
--   second run is a no-op rather than an error.
--
-- BEFORE YOU RUN IT
--   Take a backup, or run it on a staging project first if you have one.
--   None of this SQL has been executed anywhere — not by me, not in CI. It is
--   reviewed and unit-tested as text, which is not the same as having run.
--   Two files rebuild a view that other things read (062 the public directory
--   view, 066 cert_renewal_candidates_v); those are the two worth watching.
--
--   074 is the one file that can fail on existing data: it creates a unique
--   index over paid exam-seat rows, which cannot be built if a seat has
--   somehow been paid for twice. Its own header carries the SELECT that
--   checks. If it fails, nothing else in this file is affected — refund the
--   duplicate in Stripe and run 074 again on its own.
--
-- WHAT IT DOES NOT TOUCH
--   No member profile, certification, payment, document or application row is
--   created, changed or deleted by any of these, with the one exception
--   below. Your 288 profiles, 260 certifications and 183 Stripe charges are
--   not read or written here.
--
-- THE ONLY DELETE IN THIS FILE
--   065 deletes notification rows whose member no longer exists — the ones
--   the demo purge left behind. It is bounded by
--   "WHERE NOT EXISTS (a profile with this member_id)", so it cannot touch a
--   notification belonging to a real member; such rows are unreachable
--   anyway, since row-level security matches them to no signed-in user.
--   065 then adds the ON DELETE CASCADE foreign key that was supposed to
--   exist and never did, so this cannot happen again. If the key is already
--   correct, the delete matches nothing and the block returns early.
--
-- AFTER YOU RUN IT — two environment variables, both still needed
--   ANTHROPIC_API_KEY  in Vercel, or the paper-application upload (060)
--                      cannot call Claude and the feature does nothing.
--   CRON_SECRET        in Vercel, or the renewal reminder engine never runs.
--                      Set it and leave REMINDER_SEND_MODE unset: the first
--                      runs deliver nothing to anybody and only record what
--                      they would have sent. See PR #191 for the four steps.
--
-- ORDER (do not reorder), with each file's measured live status
--   058  check constraints + invoice numbers    — column APPLIED; constraints unknown
--   059  exam registration, AZBBHE, exam results — APPLIED
--   060  paper-extraction jobs                  — APPLIED
--   061  documents linked to staff requests     — APPLIED
--   062  certification revocation               — APPLIED (view present)
--   063  board-application attachments          — APPLIED
--   064  limited staff role                     — APPLIED
--   065  notifications, reminders, request rules — APPLIED (contains the one delete)
--   066  per-credential CEU requirements        — APPLIED
--   068  Stripe checkout session linkage        — APPLIED
--   070  content engine schema                  — APPLIED
--   071  content engine seed                    — tables APPLIED; rows unknown
--   072  ABCAC facts seed                       — table APPLIED; rows unknown
--   073  member change requests                 — APPLIED
--   074  duplicate exam-payment guard           — UNKNOWN (index). READ ITS HEADER FIRST
--   075  checkout reservations                  — ** NOT APPLIED. This is the gap. **
--   076  application message threads             — ** NOT APPLIED. New. **
--   077  exam registration drafts               — ** NOT APPLIED. New. **
--
--   The gaps are real: 067 and 069 were reserved by streams that needed no
--   database change, and were never used.
-- ===========================================================================



-- ===========================================================================
-- BEGIN 058_align_check_constraints_and_invoice_numbers.sql
-- ===========================================================================

-- ABCAC — ALIGN LIVE CHECK CONSTRAINTS WITH WHAT THE APP WRITES
--                + make invoice_number a database concern again
--
-- The December 11 end-to-end run (docs 05-live-test-results.md) failed five
-- tests on Postgres rejections, not on application logic:
--
--   test 1  applications_app_type_check        member submits an initial packet
--   test 1  POST /rest/v1/documents 400        initial packet's paper upload
--   test 10 POST /rest/v1/documents 400        "Upload this" on a staff request
--   test 12 documents_status_check             staff press Approve
--   test 19 verification_requests_status_check staff press "Not Verified"
--   test 21 invoices.invoice_number NOT NULL   staff create an invoice
--
-- IMPORTANT, read before trusting the lists below.
--
-- None of these CHECK constraints exists in ANY repo migration — 001 declares
-- every one of these columns as plain TEXT. They are pre-repo constraints that
-- live only in the deployed database, the same class of drift that 044
-- (profiles_cert_status_check) and 045 (certifications_cert_type_check) had to
-- clear. PostgREST exposes no pg_constraint / information_schema, and the
-- service key cannot read the OpenAPI schema endpoint, so their exact
-- definitions COULD NOT BE DUMPED. The allowed sets below are therefore
-- reconstructed from (a) every value the application code writes, (b) which
-- December 11 writes were accepted and which were rejected, and (c) the values
-- actually present in the live tables. They are inferred, not confirmed.
--
-- Because of that, each constraint is DROPped and then re-ADDed from the full
-- set of values the app legitimately writes. That makes this migration
-- idempotent, correct on a database where the constraint never existed (a
-- fresh `supabase db reset`), and — for the first time — puts the allowed set
-- in the repo where it can be reviewed.
--
-- Values present in the live tables when this was written (so the re-ADD
-- validates): applications.app_type {'renewal'}, applications.status
-- {'under_review'}, documents.document_type {'Other'}, documents.status
-- {'rejected'}, verification_requests.status {'completed'}, invoices: 0 rows.

-- ───────────────────────────────────────────────────────────
-- 1. applications.app_type
-- ───────────────────────────────────────────────────────────
-- Written by: src/lib/form-library.ts FORM_WORKFLOWS (appType) — 'initial',
-- 'renewal', 'board_member', 'ceu_workshop', 'testing_accommodations' — plus
-- 'cert_sync' (account/certification-sync/save-certification-sync.ts) and the
-- legacy spelling 'initial_certification', which imported rows still carry and
-- which form-library.ts, certificate-issuance.ts and the admin pages all still
-- read. 'renewal' was accepted on December 11 (test 5) and 'initial' rejected
-- (test 1), which is what this widens.
ALTER TABLE public.applications DROP CONSTRAINT IF EXISTS applications_app_type_check;
ALTER TABLE public.applications ADD CONSTRAINT applications_app_type_check
  CHECK (app_type IN (
    'initial',
    'initial_certification',   -- legacy/imported spelling of 'initial'
    'renewal',
    'board_member',
    'ceu_workshop',
    'testing_accommodations',
    'cert_sync'
  ));

-- ───────────────────────────────────────────────────────────
-- 2. applications.status
-- ───────────────────────────────────────────────────────────
-- PRECAUTIONARY, not a reported failure. The packet workflow writes 'draft'
-- (account/forms/actions.ts, saved before submit) and 'submitted'; the admin
-- control writes 'submitted' | 'under_review' | 'approved' | 'rejected'
-- (components/admin/app-status-control.tsx) and the Stripe webhook writes
-- 'under_review'. 'draft' is newer than the live constraint, so if the live
-- definition predates the draft feature it would reject every Save draft — a
-- plausible contributor to test 2. Set explicitly so the question is closed.
ALTER TABLE public.applications DROP CONSTRAINT IF EXISTS applications_status_check;
ALTER TABLE public.applications ADD CONSTRAINT applications_status_check
  CHECK (status IN ('draft', 'submitted', 'under_review', 'approved', 'rejected'));

-- ───────────────────────────────────────────────────────────
-- 3. documents.status
-- ───────────────────────────────────────────────────────────
-- Written by: components/admin/review-actions.tsx (Approve -> 'approved',
-- Reject -> 'rejected', Reopen -> 'pending') and every member upload path,
-- which inserts 'pending' (and is pinned to 'pending' anyway by the 046
-- guard_document_write trigger). Reject worked on December 11 (test 13) and
-- Approve did not (test 12), so the live set almost certainly carries a
-- different spelling for the positive decision (e.g. 'verified'). The member
-- portal and the admin panels only ever render 'approved'
-- (account/documents/page.tsx badgeClass, planning-tools.ts doc counts), so the
-- app's spelling is the one to keep.
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_status_check;
ALTER TABLE public.documents ADD CONSTRAINT documents_status_check
  CHECK (status IN ('pending', 'approved', 'rejected'));

-- ───────────────────────────────────────────────────────────
-- 4. documents.document_type — DROPPED, DELIBERATELY NOT REPLACED
-- ───────────────────────────────────────────────────────────
-- This one is NOT widened into a new enum, because the column is free text in
-- the application as it stands today and no honest enum can be written for it:
--
--   * components/document-upload.tsx offers eight long human labels
--     ("Education Verification (Degree/Transcript)" ... "Other") AND, in a
--     "Requested by ABCAC" optgroup, the raw document_type of any open
--     document_requests row — i.e. whatever free text a staff member typed
--     into the request form (the live request reads "TEST Claude review -
--     sample document"). That is the exact write that 400s in test 10.
--   * components/digital-application-workspace.tsx inserts
--     `${workflowTitle} Paper Packet`, e.g. "CAC Initial Certification Paper
--     Packet" — the test-1 paper upload, which 400s while the UI says
--     "Uploaded" because that insert's error is never checked.
--   * account/certification-sync/certification-sync-form.tsx inserts
--     "Certification Synchronization Request".
--   * components/assistant/chat-widget.tsx inserts "Uploaded via assistant".
--   * components/account/document-actions.tsx lets a MEMBER rename
--     document_type to arbitrary text after the fact.
--
-- Dropping the constraint makes the repo and the live database agree with 001,
-- which declares document_type as plain TEXT, and unblocks tests 1 and 10.
-- It is not the right end state: a staff-requested document should be stored
-- as a FIXED type plus a reference to the request it fulfills, as the fix plan
-- says. That needs an application change (see the report). The column below
-- exists so that change needs no further migration.
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_document_type_check;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_type_check;

-- Additive and nullable: lets an upload point at the document_requests row it
-- fulfills instead of smuggling the request's name through document_type.
-- Nothing reads it yet.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS request_id UUID
    REFERENCES public.document_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_documents_request
  ON public.documents (request_id)
  WHERE request_id IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 5. verification_requests.status
-- ───────────────────────────────────────────────────────────
-- Written by: admin/requests/decide-verification.ts and the automation
-- registry's set_verification_result, which both map the decision onto the
-- queue status — verified -> 'completed', not_verified -> 'rejected' — plus
-- 'pending' on insert (portal-forms.tsx, api/verification/route.ts) and on
-- Reopen (components/admin/request-review-actions.tsx). 'completed' was
-- accepted on December 11 (test 18) and 'rejected' was not (test 19).
-- verification_result ('verified' | 'not_verified', added in 015) is a separate,
-- unconstrained column and is not touched here.
ALTER TABLE public.verification_requests DROP CONSTRAINT IF EXISTS verification_requests_status_check;
ALTER TABLE public.verification_requests ADD CONSTRAINT verification_requests_status_check
  CHECK (status IN ('pending', 'completed', 'rejected'));

-- ───────────────────────────────────────────────────────────
-- 6. invoices.invoice_number — generated in the database
-- ───────────────────────────────────────────────────────────
-- invoice_number is TEXT UNIQUE NOT NULL (001). Migration 055 already moved its
-- generation into a sequence + BEFORE INSERT trigger, and both callers were
-- updated to stop computing it: components/admin/create-invoice-form.tsx and
-- lib/assistant/admin-tools.ts insert member_id + description + amount_cents +
-- status only. Test 21 still failed with "null value in column invoice_number
-- ... violates not-null constraint", which can only mean the trigger is not
-- present in the deployed database — 055 was written but never applied, the
-- same drift that left 049/050/051 unapplied. (This could not be confirmed by
-- query: PostgREST does not expose functions that return `trigger`, so a
-- /rpc/set_invoice_number probe 404s whether or not the function exists.)
--
-- Re-applying it here, with two changes:
--   * the format follows the "INV-2026-1001" shape used in the member-facing
--     notifications and across the test suite ("INV-2026-0042"), rather than
--     055's "INV-001000";
--   * the trigger also fires on UPDATE, so clearing invoice_number cannot
--     leave a row that fails its own NOT NULL on the next write.
--
-- Callers that still supply their own number keep working: the automation
-- registry's create_invoice writes "INV-AUTO-..." for de-duplication and the
-- scheduled-reminders edge function writes its own, and the trigger only fills
-- a NULL or empty value.
-- Unlike 055 the function is SECURITY DEFINER: the admin Create Invoice form
-- inserts through the browser client as the `authenticated` role (allowed by
-- the admin_all_invoices RLS policy from 002), and nextval() on a sequence that
-- role has no USAGE on would turn the old NOT NULL failure into a permission
-- failure. The GRANT below covers the same ground for any non-definer caller.
CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq START WITH 1001;
GRANT USAGE, SELECT ON SEQUENCE public.invoice_number_seq TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_invoice_number()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR btrim(NEW.invoice_number) = '' THEN
    NEW.invoice_number :=
      'INV-' || to_char(COALESCE(NEW.created_at, NOW()), 'YYYY')
             || '-' || LPAD(nextval('public.invoice_number_seq')::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_set_invoice_number ON public.invoices;
CREATE TRIGGER tr_set_invoice_number
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.set_invoice_number();


-- --- END 058_align_check_constraints_and_invoice_numbers.sql ---


-- ===========================================================================
-- BEGIN 059_testing_azbbhe_and_exam_results.sql
-- ===========================================================================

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


-- --- END 059_testing_azbbhe_and_exam_results.sql ---


-- ===========================================================================
-- BEGIN 060_paper_extraction_jobs.sql
-- ===========================================================================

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


-- --- END 060_paper_extraction_jobs.sql ---


-- ===========================================================================
-- BEGIN 061_documents_request_link.sql
-- ===========================================================================

-- ABCAC — make the documents/document_requests link a database fact
--
-- Migration 058 added documents.request_id and tried to clear the live CHECK
-- constraint that was rejecting the descriptive labels the app writes into
-- documents.document_type. It did that by name:
--
--   ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_document_type_check;
--   ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_type_check;
--
-- Both names were GUESSES — the constraint exists only in the deployed
-- database, PostgREST exposes no pg_constraint, and every DROP there carries
-- IF EXISTS, so if the live constraint is called something else both statements
-- silently did nothing and the 400s on POST /rest/v1/documents remain. This
-- migration drops it by DEFINITION instead of by name: any CHECK constraint on
-- public.documents that mentions document_type goes, whatever it is called.
--
-- document_type stays plain TEXT, as 001 declares and as 058 explains: the
-- column carries human labels, and a staff-requested upload now identifies what
-- it answers through request_id (below) rather than through its wording.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     WHERE ns.nspname = 'public'
       AND rel.relname = 'documents'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%document_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.documents DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'dropped CHECK constraint % on public.documents (document_type is free text)', c.conname;
  END LOOP;
END $$;

-- Re-assert 058's additive column and index. Both are IF NOT EXISTS, so this is
-- a no-op where 058 has already been applied and closes the gap where it has
-- not: the application now WRITES documents.request_id when a member uploads
-- against a staff request (see src/lib/document-fulfillment.ts), so the column
-- has to exist wherever that code runs.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS request_id UUID
    REFERENCES public.document_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_documents_request
  ON public.documents (request_id)
  WHERE request_id IS NOT NULL;

-- A member may only point an upload at one of their OWN open requests. RLS on
-- documents already restricts the row to auth.uid() = member_id (009/014), but
-- nothing stopped a crafted insert from naming another member's request id and
-- flipping it closed. Enforced in the database so it holds for every writer.
CREATE OR REPLACE FUNCTION public.guard_document_request_link() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_owner UUID;
BEGIN
  IF NEW.request_id IS NULL THEN RETURN NEW; END IF;
  SELECT member_id INTO v_owner FROM public.document_requests WHERE id = NEW.request_id;
  IF v_owner IS NULL OR v_owner IS DISTINCT FROM NEW.member_id THEN
    RAISE EXCEPTION 'documents.request_id must reference a document request belonging to the same member';
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS tr_guard_document_request_link ON public.documents;
CREATE TRIGGER tr_guard_document_request_link
  BEFORE INSERT OR UPDATE OF request_id, member_id ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_request_link();


-- --- END 061_documents_request_link.sql ---


-- ===========================================================================
-- BEGIN 062_certification_revocation.sql
-- ===========================================================================

-- ───────────────────────────────────────────────────────────
-- 062_certification_revocation.sql
--
-- ABCAC — make revocation an auditable, reversible-by-record fact, and give
-- the certificate/wallet-card PDFs generated at issue a place to live.
--
-- 1. REVOCATION IS NOT JUST A STATUS STRING
--    `certifications.status` is plain TEXT (001) and the admin lifecycle
--    control (components/admin/member-cert-manage.tsx) could already write
--    'revoked' into it. But a bare status flip keeps no history: set a row to
--    'revoked' and back to 'active' and the record itself shows no trace that
--    the credential was ever pulled, who pulled it, or why. The audit log is a
--    separate table that another workstream owns; the certification row must
--    carry the fact too, because every consumer of a credential reads the row.
--
--    So: revoked_at / revoked_reason / revoked_by, all nullable and additive.
--    Nothing is ever deleted — a revoked credential stays on the member's
--    record (and in the admin's list) with its dates and number intact, which
--    is what "reversible by record" means: reinstating it clears the three
--    revocation columns and leaves the credential's own history untouched.
--
-- 2. THE PUBLIC DIRECTORY VIEW GETS A SECOND LOCK
--    public.directory_credentials (035) is the privacy AND validity boundary
--    for the public /verify and /directory pages: it already filters
--    `c.status = 'active'`, so a revoked credential drops out of public
--    verification the moment its status changes. Re-asserted here with
--    `AND c.revoked_at IS NULL` so the two facts cannot disagree — a row whose
--    status is written back to 'active' by any other path while it still
--    carries a revocation stamp stays OUT of public verification until the
--    revocation is explicitly cleared. The projection (column list) is
--    unchanged, so no app code or grant changes.
--
--    Every existing row has revoked_at IS NULL (the column is new), so this
--    narrowing changes nothing about the 260 certifications already on file.
--
-- 3. THE GENERATED CERTIFICATE + WALLET CARD
--    src/lib/certificate-pdf.ts already renders both documents with pdf-lib
--    (an existing dependency). Issuing a credential now generates them and
--    stores them in the EXISTING PRIVATE `member-documents` bucket under
--    <member_id>/certs/<cert_id>/, served only through short-lived signed
--    URLs — no new bucket, nothing public. `certificate_url` (024) keeps its
--    meaning: the scan of a paper certificate an admin uploaded. These two
--    columns hold the documents ABCAC generated, so the member's page can show
--    the certificate that actually exists instead of "ABCAC will attach it
--    here when issued".
--
-- Additive + idempotent: safe to re-run, no data backfill required.
-- NOT APPLIED TO ANY DATABASE by this change.
-- ───────────────────────────────────────────────────────────

ALTER TABLE public.certifications
  ADD COLUMN IF NOT EXISTS revoked_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT,
  ADD COLUMN IF NOT EXISTS revoked_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.certifications
  ADD COLUMN IF NOT EXISTS generated_certificate_path TEXT,
  ADD COLUMN IF NOT EXISTS generated_wallet_card_path TEXT;

-- Revoked credentials are the set staff review; keep the index off the 260
-- live rows that are not revoked.
CREATE INDEX IF NOT EXISTS idx_certifications_revoked
  ON public.certifications (revoked_at)
  WHERE revoked_at IS NOT NULL;

-- Re-assert the public verification view with the revocation lock. Same
-- columns, same grants — only the WHERE clause narrows.
CREATE OR REPLACE VIEW public.directory_credentials AS
  SELECT
    c.cert_number,
    c.cert_type,
    c.status,
    c.issued_date,
    c.expiration_date,
    btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) AS full_name,
    p.last_name
  FROM public.certifications c
  JOIN public.profiles p ON p.id = c.member_id
  WHERE c.status = 'active'
    AND c.revoked_at IS NULL
    AND p.directory_opt_out = false
    AND c.cert_number IS NOT NULL
    AND btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) <> '';

GRANT SELECT ON public.directory_credentials TO anon, authenticated;


-- --- END 062_certification_revocation.sql ---


-- ===========================================================================
-- BEGIN 063_board_application_attachments.sql
-- ===========================================================================

-- ABCAC — keep a board applicant's resume with the application in the Inbox.
--
-- A board member application arrives through the public /board-application
-- form, which attaches a resume (required) and optional letters of reference.
-- Those files were ONLY ever sent out as Resend email attachments; the durable
-- record written to public.contact_messages listed their filenames in its text
-- summary and nothing more. So staff reading the admin Inbox could see that a
-- resume had been submitted but had no way to open it — the one document the
-- application is actually judged on lived in an inbox the console cannot read,
-- and was lost entirely whenever the email send failed (the route treats email
-- as best-effort by design).
--
-- This migration gives those files a home:
--   1. a PRIVATE 'board-applications' storage bucket, written only by the API
--      route's service-role client (a board applicant is not a signed-in
--      member, so there is no member-folder policy to lean on) and readable by
--      admins,
--   2. contact_messages.attachments — [{ "name": "resume.pdf", "path": "..." }]
--      — so the Inbox can mint a signed URL per file.
--
-- Nothing here changes existing rows: the column defaults to an empty array,
-- and a submission whose upload fails still persists its text summary.

-- ───────────────────────────────────────────────────────────
-- 1. Attachment index on the durable record
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.contact_messages
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.contact_messages.attachments IS
  'Files submitted with this message: [{"name": <original filename>, "path": <object path in the board-applications bucket>}]. Written by /api/board-application with the service-role key.';

-- ───────────────────────────────────────────────────────────
-- 2. Private bucket for the submitted documents
--    8MB matches the form's own per-file limit; the MIME list matches its
--    accept=".pdf,.doc,.docx".
-- ───────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'board-applications',
  'board-applications',
  false,
  8388608,
  ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 8388608,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Admins read these files from the console (the Inbox signs a URL per file).
-- There is deliberately no INSERT policy: uploads come from the public API
-- route using the service-role key, which bypasses RLS, and no browser
-- session — member or admin — may write into this bucket.
DROP POLICY IF EXISTS "admin_read_board_applications" ON storage.objects;
CREATE POLICY "admin_read_board_applications" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'board-applications'
    AND public.is_admin()
  );


-- --- END 063_board_application_attachments.sql ---


-- ===========================================================================
-- BEGIN 064_limited_staff_role.sql
-- ===========================================================================

-- ABCAC — LIMITED STAFF ROLE (workstream O: admin safety)
--
-- Adds a fourth portal_role tier, 'staff', between 'member' and 'admin':
--
--   member     own rows only, no admin console
--   staff      MAY OPEN the admin console and READ the queues and member
--              records. MAY NOT change anything.
--   admin      full staff write access
--   superadmin admin, plus minting/demoting roles
--
-- ── Why this is enforced here and not only in the UI ─────────────────────────
-- A role that only hides buttons is not a safety feature. A staff user holds a
-- real Supabase session and can send their JWT straight to /rest/v1/<table>
-- with the public anon key, so the boundary has to live in the database. It
-- does, in two layers:
--
--   1. `public.is_admin()` is NOT widened. It stays true for exactly
--      'admin' and 'superadmin'. Every existing write policy in migrations
--      002/004/009 is `USING (is_admin()) WITH CHECK (is_admin())`, so the new
--      tier is locked out of every one of them by construction — this
--      migration cannot accidentally grant a write it did not think about.
--   2. `public.is_staff()` is new and is used ONLY in FOR SELECT policies.
--      There is deliberately no staff INSERT, UPDATE or DELETE policy
--      anywhere, so a staff JWT reads and nothing more.
--
-- The application layer mirrors this split: src/lib/auth/roles.ts keeps
-- `isAdminRole()` at admin|superadmin (gating every mutating server action) and
-- adds `isStaffRole()`, used only by the middleware and the admin layout to let
-- the tier through the door.
--
-- NOT INCLUDED, on purpose: `admin_audit_log` gets no staff read policy. The
-- audit trail names who did what and is being reworked in another workstream;
-- staff read access to it is a separate decision. A staff user opening the
-- Audit page therefore sees an empty table rather than other people's actions.
--
-- IMPORTANT: this migration must be applied to the live database via the
-- Supabase Management API. It is NOT run against production from this PR.
-- Idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).

-- ───────────────────────────────────────────────────────────
-- 1. ALLOW THE 'staff' VALUE
--    The CHECK constraint from 026 permits only member|admin|superadmin, so
--    without this widening every attempt to assign the tier is rejected (the
--    same trap that silently broke the 025 superadmin seed).
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_portal_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_portal_role_check
  CHECK (portal_role = ANY (ARRAY['member'::text, 'staff'::text, 'admin'::text, 'superadmin'::text]));

-- ───────────────────────────────────────────────────────────
-- 2. STAFF HELPER  (SECURITY DEFINER bypasses RLS → no recursion)
--    True for staff AND the tiers above it, so a single predicate covers
--    "may read the console". Mirrors the shape of is_admin() / is_superadmin().
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND portal_role IN ('staff', 'admin', 'superadmin')
  );
$$;

COMMENT ON FUNCTION public.is_staff() IS
  'True for portal_role staff|admin|superadmin. Use in FOR SELECT policies only; writes gate on is_admin().';

-- is_admin() is intentionally left exactly as migration 025 defined it
-- (admin|superadmin). Re-stated here as the contract this migration depends on:
-- if a later migration widens it to include 'staff', the limited tier silently
-- becomes a full admin everywhere.

-- ───────────────────────────────────────────────────────────
-- 3. READ-ONLY POLICIES FOR STAFF
--    SELECT only, on the tables the admin console renders. Each is created only
--    if the table actually exists, so the migration is safe to run against a
--    database that is behind on optional tables.
-- ───────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  readable text[] := ARRAY[
    -- member records
    'profiles', 'certifications', 'employment_records', 'other_certifications',
    'supervision_records', 'legacy_members',
    -- review queues
    'ceu_records', 'documents', 'document_requests', 'applications',
    'name_change_requests', 'verification_requests', 'reciprocity_requests',
    'testing_requests',
    -- correspondence + money (read-only; refunds stay admin-only)
    'messages', 'notifications', 'invoices', 'payments', 'payment_submissions',
    'payment_events', 'member_tasks',
    -- automation visibility (the kill switch and config stay admin-only)
    'automation_runs'
  ];
BEGIN
  FOREACH t IN ARRAY readable LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'staff_read_' || t, t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT USING (public.is_staff())',
        'staff_read_' || t, t
      );
    END IF;
  END LOOP;
END
$$;

-- ───────────────────────────────────────────────────────────
-- 4. BELT AND BRACES — the role-immutability guard
--    guard_profile_update() (025, hardened in 036) already pins portal_role for
--    every caller that is not a superadmin or the service role, and a staff
--    user is not is_admin(), so they fall through to the member branch. Staff
--    also have no UPDATE policy on profiles, so they cannot reach another
--    member's row at all. No change to the trigger is needed; stated here so a
--    reviewer does not have to re-derive it.
-- ───────────────────────────────────────────────────────────

-- ───────────────────────────────────────────────────────────
-- 5. NO SEED
--    This migration creates the tier; it promotes nobody. A superadmin assigns
--    it from Admin → Members → (member) → Role management. Assigning 'staff' is
--    a de-escalation from admin and needs no confirmation step; granting admin
--    or superadmin does (enforced in changeMemberRole).
-- ───────────────────────────────────────────────────────────


-- --- END 064_limited_staff_role.sql ---


-- ===========================================================================
-- BEGIN 065_notifications_reminders_requests.sql
-- ===========================================================================

-- ABCAC — 065: orphaned notifications, reminder-send safety, request integrity.
--
-- NOT APPLIED to any database by this branch. Review, then apply through the
-- Supabase SQL editor / Management API like 058–061. Idempotent: every
-- statement is safe to run twice.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 1. ORPHANED NOTIFICATIONS — the cause, not the 45 rows
-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 034 declares the right thing:
--     member_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE
-- so a notification pointing at a deleted member should be impossible. It
-- declares it inside CREATE TABLE IF NOT EXISTS, which is a no-op if a
-- `notifications` table was created by hand first — in that case the column
-- exists and the constraint never does, and nothing then removes a member's
-- notifications when the member is deleted. That is the only way the rows left
-- behind by the demo purge can exist, so this block makes the constraint true
-- in whatever database it is run against instead of deleting those rows by
-- hand: it clears the notifications that no longer have a member (they are
-- unreachable — RLS matches them to no auth.uid() and no member page can show
-- them), then (re)creates the foreign key WITH ON DELETE CASCADE so the next
-- member deletion takes its notifications with it.
--
-- The DELETE is bounded to rows whose member_id has no profiles row. It cannot
-- touch a notification that belongs to a member.

DELETE FROM public.notifications n
 WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = n.member_id);

DO $$
DECLARE
  v_constraint TEXT;
  v_cascades   BOOLEAN := FALSE;
BEGIN
  SELECT c.conname, c.confdeltype = 'c'
    INTO v_constraint, v_cascades
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
   WHERE c.conrelid = 'public.notifications'::regclass
     AND c.contype  = 'f'
     AND a.attname  = 'member_id'
   LIMIT 1;

  IF v_constraint IS NOT NULL AND v_cascades THEN
    RETURN; -- already correct
  END IF;

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_constraint);
  END IF;

  ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_member_id_fkey
    FOREIGN KEY (member_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. REMINDER SENDS — record the mode, and make the daily-cap count cheap
-- ─────────────────────────────────────────────────────────────────────────────
-- reminder_log already carries the once-only guard for the engine: the runner
-- INSERTs the row BEFORE it delivers, and uq_reminder_dedupe (028) is UNIQUE on
-- dedupe_key, so a second attempt at the same reminder for the same person
-- fails to claim and is never delivered. Every dedupe_key embeds the id of a
-- row that belongs to exactly one member (renewal:<cert>:<tier>,
-- docreq:<request>:<week>, task:<task>:<due>), which is what makes a globally
-- unique key a per-person-per-event guard.
--
-- `mode` records which sender wrote the row, so a dry run is auditable and is
-- never mistaken for a delivery. Dry-run rows claim a 'dryrun:'-prefixed key,
-- which keeps the real key free for the live send that follows.
ALTER TABLE public.reminder_log
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'live';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.reminder_log'::regclass AND conname = 'reminder_log_mode_check'
  ) THEN
    ALTER TABLE public.reminder_log
      ADD CONSTRAINT reminder_log_mode_check CHECK (mode IN ('live', 'test', 'dry_run'));
  END IF;
END $$;

COMMENT ON COLUMN public.reminder_log.mode IS
  'live = delivered to the member; test = delivered to an allowlisted test address; dry_run = nothing was sent, the row records what would have been.';

-- The cap counts rows delivered in the last 24 hours (mode <> 'dry_run').
CREATE INDEX IF NOT EXISTS idx_reminder_log_sent_at ON public.reminder_log (sent_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. NAME CHANGE — the record carries the name the portal holds today
-- ─────────────────────────────────────────────────────────────────────────────
-- current_name arrived from the browser, so it was whatever the form had
-- rendered (empty when the profile had no name yet, stale when the profile had
-- changed since the page loaded). Staff compare "current" against the ID
-- document, so it has to be the name the portal actually holds. Replaces
-- 029's guard_name_change_write, keeping its column pinning verbatim and
-- adding the current_name resolution.
CREATE OR REPLACE FUNCTION public.guard_name_change_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_legal TEXT;
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
    -- The current legal name is read from the profile, never trusted from the
    -- client. Left as submitted only when the profile holds no name at all.
    SELECT NULLIF(TRIM(BOTH ' ' FROM CONCAT_WS(' ', NULLIF(TRIM(p.first_name), ''), NULLIF(TRIM(p.middle_name), ''), NULLIF(TRIM(p.last_name), ''))), '')
      INTO v_legal
      FROM public.profiles p
     WHERE p.id = NEW.member_id;
    IF v_legal IS NOT NULL THEN
      NEW.current_name := v_legal;
    END IF;
  ELSE
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
    NEW.current_name := OLD.current_name;
  END IF;
  RETURN NEW;
END; $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. VERIFICATION — a member may only ask us to verify their own credential
-- ─────────────────────────────────────────────────────────────────────────────
-- cert_id came from a <select> built in the browser, and nothing checked that
-- the chosen certification belongs to the member submitting the request. A
-- member could verify a credential that is not theirs. Replaces 029's
-- guard_verification_write, keeping its column pinning verbatim.
--
-- cert_id is NULL for a credential the member only recorded themselves
-- (other_certifications has no FK into certifications); the application layer
-- checks ownership of those (src/lib/request-rules.ts).
CREATE OR REPLACE FUNCTION public.guard_verification_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- A signed-in member's request is always a pending portal request.
    NEW.status              := 'pending';
    NEW.source              := 'portal';
    NEW.verification_result := NULL;
    NEW.verified_at         := NULL;
    NEW.completed_at        := NULL;
    IF NEW.cert_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.certifications c
       WHERE c.id = NEW.cert_id AND c.member_id = NEW.member_id
    ) THEN
      RAISE EXCEPTION 'verification_requires_own_credential';
    END IF;
  ELSE
    NEW.status              := OLD.status;
    NEW.source              := OLD.source;
    NEW.verification_result := OLD.verification_result;
    NEW.verified_at         := OLD.verified_at;
    NEW.completed_at        := OLD.completed_at;
  END IF;
  RETURN NEW;
END; $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. RECIPROCITY OUT OF ARIZONA — only a credential holder may transfer one out
-- ─────────────────────────────────────────────────────────────────────────────
-- An out-of-Arizona transfer moves an ABCAC-issued credential to another IC&RC
-- board and carries the $150 fee, so the member has to hold one. An INTO-
-- Arizona notice is the opposite case (the credential is another board's) and
-- is deliberately left open to everyone. Replaces 017's
-- guard_reciprocity_write, keeping its pinning verbatim.
CREATE OR REPLACE FUNCTION public.guard_reciprocity_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;

  NEW.member_id := auth.uid();

  IF TG_OP = 'INSERT' THEN
    NEW.status        := COALESCE(NEW.status, 'pending');
    NEW.reviewed_at   := NULL;
    NEW.reviewed_by   := NULL;
    NEW.decided_at    := NULL;
    NEW.admin_notes   := NULL;
    IF NEW.payment_status = 'paid' THEN
      NEW.payment_status := 'unpaid';
    END IF;
    IF NEW.direction = 'out_of_az' AND NOT EXISTS (
      SELECT 1 FROM public.certifications c WHERE c.member_id = NEW.member_id
    ) THEN
      RAISE EXCEPTION 'reciprocity_out_requires_credential';
    END IF;
  ELSE
    NEW.status        := OLD.status;
    NEW.reviewed_at   := OLD.reviewed_at;
    NEW.reviewed_by   := OLD.reviewed_by;
    NEW.decided_at    := OLD.decided_at;
    NEW.admin_notes   := OLD.admin_notes;
    IF NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid' THEN
      NEW.payment_status := OLD.payment_status;
    END IF;
  END IF;

  RETURN NEW;
END; $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. AUTOMATION CONSOLE — the `reminders` row reflects that reminders run
-- ─────────────────────────────────────────────────────────────────────────────
-- `reminders` is the one OBSERVATIONAL workflow (src/lib/automation/catalog.ts):
-- it has no executor and no sweep, and enabling it does not send anything. It
-- only lets src/lib/automation/reminders-bridge.ts mirror each reminder the
-- reminder engine actually delivered into automation_runs, so the console's run
-- history stops being silent about reminders. Seeded FALSE in 031; what the
-- sender does is governed by REMINDER_SEND_MODE, not by this flag.
UPDATE public.automation_config SET enabled = TRUE WHERE workflow = 'reminders';


-- --- END 065_notifications_reminders_requests.sql ---


-- ===========================================================================
-- BEGIN 066_ceu_schedule_requirements.sql
-- ===========================================================================

-- ABCAC — 066_ceu_schedule_requirements.sql
--
-- WORKSTREAM I (CEU rules). Make public.cert_schedules the ONE place a
-- credential's continuing-education requirement lives, so that when ABCAC
-- settles an open number it is one UPDATE here — not a code change in the
-- admin Compliance screen, the member CEU tracker, the renewals page and the
-- reminder engine.
--
-- Three things change, all additive:
--
--   1. A requirement may now be UNKNOWN. Until this migration the CEU columns
--      were NOT NULL DEFAULT 40/3/3, so a credential nobody had measured yet
--      silently claimed the counselor schedule and a member could be told they
--      were "Compliant" against a number ABCAC has never approved. The columns
--      become nullable with no default: NULL means "ABCAC has not set this
--      yet", and src/lib/ceu-compliance.ts renders that as "not yet set" and
--      never as 0 hours and never as compliant.
--
--   2. Two more measured requirements: ceu_clinical_supervision_required (CCS
--      needs 6 hours of clinical supervision CE — the one hard number the fix
--      plan supplies) and ceu_in_service_max (a ceiling on how many of the
--      total hours may be in-service training, which the CPS application
--      schema in src/lib/native-schemas/initial-cps.ts puts at 20).
--
--   3. ceu_requirements_confirmed. DEFAULT true so the seven rows seeded by
--      016/041 keep rendering exactly as they do today, then set false on the
--      rows whose numbers this repo invented as placeholders. An unconfirmed
--      row still shows its numbers, labelled provisional — it does not blank
--      the screen for a live member.
--
-- NOT TOUCHED: public.ceu_records. No member's logged hours are rewritten,
-- re-categorised or re-scored by this migration. 288 member profiles and 260
-- certifications are live; every statement below is either additive DDL, a
-- constraint being relaxed, or an UPDATE restricted to public.cert_schedules.
--
-- Idempotent: safe to re-run.

-- ───────────────────────────────────────────────────────────
-- 1. A requirement may be unknown (NULL), not 40/3/3 by accident
-- ───────────────────────────────────────────────────────────
-- Relaxing NOT NULL and dropping the DEFAULT cannot invalidate an existing
-- row. The seven seeded rows keep the numbers they already hold; only a NEW
-- credential inserted without numbers now reads as unmeasured instead of
-- inheriting the counselor schedule.
ALTER TABLE public.cert_schedules
  ALTER COLUMN ceu_total_required    DROP NOT NULL,
  ALTER COLUMN ceu_ethics_required   DROP NOT NULL,
  ALTER COLUMN ceu_cultural_required DROP NOT NULL,
  ALTER COLUMN ceu_total_required    DROP DEFAULT,
  ALTER COLUMN ceu_ethics_required   DROP DEFAULT,
  ALTER COLUMN ceu_cultural_required DROP DEFAULT;

COMMENT ON COLUMN public.cert_schedules.ceu_total_required IS
  'Total CE hours per renewal cycle. NULL = ABCAC has not set this yet; the portal shows "not yet set", never 0 and never compliant.';
COMMENT ON COLUMN public.cert_schedules.ceu_ethics_required IS
  'Ethics hours within the total. NULL = not yet set by ABCAC.';
COMMENT ON COLUMN public.cert_schedules.ceu_cultural_required IS
  'Cultural Diversity hours within the total. NULL = not yet set by ABCAC.';

-- ───────────────────────────────────────────────────────────
-- 2. Clinical supervision hours + the in-service ceiling
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.cert_schedules
  ADD COLUMN IF NOT EXISTS ceu_clinical_supervision_required integer,
  ADD COLUMN IF NOT EXISTS ceu_in_service_max integer,
  ADD COLUMN IF NOT EXISTS ceu_requirements_confirmed boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.cert_schedules.ceu_clinical_supervision_required IS
  'Hours of Clinical Supervision CE required within the total. 0 = not required for this credential. NULL = not yet set by ABCAC.';
COMMENT ON COLUMN public.cert_schedules.ceu_in_service_max IS
  'Ceiling on how many of the total hours may be category "In-Service". NULL = no ceiling configured (all in-service hours count).';
COMMENT ON COLUMN public.cert_schedules.ceu_requirements_confirmed IS
  'FALSE while this row''s CEU numbers are a placeholder this repo chose rather than a figure ABCAC ratified. The portal labels such a row provisional.';

-- Credentials with no supervisory CE requirement: state the 0 explicitly so
-- "not required" is a fact in the table rather than an absence.
UPDATE public.cert_schedules
   SET ceu_clinical_supervision_required = 0
 WHERE ceu_clinical_supervision_required IS NULL
   AND credential_type IN ('CAC', 'CADAC', 'AADC', 'CCJP', 'CPS', 'CPRS');

-- CCS — the one clinical-supervision number the fix plan supplies.
-- src/lib/native-schemas/initial-ccs.ts: "at least 6 hours of continuing
-- education in Clinical Supervision, 3 hours of Ethics, and 3 hours of
-- Cultural Diversity every 2 years (may be part of the 40 hours obtained for
-- the prerequisite credential)". The 6/3/3 go in; the parenthetical means the
-- 40-hour TOTAL for a CCS is still an open question, so the row is left
-- unconfirmed and its existing total untouched.
UPDATE public.cert_schedules
   SET ceu_clinical_supervision_required = 6,
       ceu_ethics_required   = COALESCE(ceu_ethics_required, 3),
       ceu_cultural_required = COALESCE(ceu_cultural_required, 3),
       ceu_requirements_confirmed = false,
       notes = 'Certified Clinical Supervisor. 6 hrs Clinical Supervision + 3 Ethics + 3 Cultural Diversity per ABCAC. OPEN: whether the 40-hour total is its own requirement or may be shared with the prerequisite CADAC cycle.'
 WHERE credential_type = 'CCS';

-- CPS — in-service ceiling of 20 hours, from the CPS recertification text in
-- src/lib/native-schemas/initial-cps.ts ("a maximum of twenty (20) hours of
-- related in-service training is acceptable").
UPDATE public.cert_schedules
   SET ceu_in_service_max = 20
 WHERE credential_type = 'CPS'
   AND ceu_in_service_max IS NULL;

-- CPRS — the ethics and cultural-diversity hours are an OPEN ABCAC decision.
-- Migration 016 seeded 20/2/2 for this row as an admitted placeholder
-- ("confirm against real schedule"). Nothing here rewrites those numbers: the
-- member keeps seeing whatever is on the row today, now labelled provisional
-- so neither staff nor the member reads it as ratified.
UPDATE public.cert_schedules
   SET ceu_requirements_confirmed = false,
       notes = 'Certified Peer Recovery Specialist. PLACEHOLDER numbers from migration 016 — total, Ethics and Cultural Diversity hours are an open ABCAC decision. Do not quote to members as final.'
 WHERE credential_type = 'CPRS';

-- CPRS-A — no row existed, so every CPRS-A holder was being measured against
-- the counselor 40/3/3 by the LEFT JOIN fallbacks below and in the app. The
-- row goes in with its CEU requirements NULL: the portal will say "not yet
-- set" instead of inventing a schedule. The 24-month cycle is the one part
-- that is not in question (every ABCAC credential renews every two years).
INSERT INTO public.cert_schedules
  (credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required,
   ceu_cultural_required, ceu_clinical_supervision_required, grace_period_days,
   ceu_requirements_confirmed, notes)
VALUES
  ('CPRS-A', 24, NULL, NULL, NULL, NULL, 0, false,
   'Certified Peer Recovery Specialist — Associate. CE requirements NOT YET SET by ABCAC; the portal shows "not yet set" rather than a guess. 24-month cycle only.')
ON CONFLICT (credential_type) DO NOTHING;

-- ───────────────────────────────────────────────────────────
-- 3. The two new CEU categories must be fileable
-- ───────────────────────────────────────────────────────────
-- 001 declares ceu_records.category as plain TEXT with no CHECK, but a CHECK
-- may have been added straight to the deployed database under a name these
-- migrations never recorded — exactly the situation 058/061 hit on
-- documents.document_type. So drop by DEFINITION, not by a guessed name: any
-- CHECK constraint on public.ceu_records that mentions `category` goes,
-- whatever it is called. Without this, a member filing "Clinical Supervision"
-- or "In-Service" gets a 400 and the new requirement can never be satisfied.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel     ON rel.oid = con.conrelid
      JOIN pg_namespace ns  ON ns.oid = rel.relnamespace
     WHERE ns.nspname = 'public'
       AND rel.relname = 'ceu_records'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE public.ceu_records DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'dropped CHECK constraint % on public.ceu_records (category is free text; the app supplies the list)', c.conname;
  END LOOP;
END $$;

COMMENT ON COLUMN public.ceu_records.category IS
  'CE category label. The allowed list lives in CEU_CATEGORIES in src/lib/ceu-compliance.ts: General, Ethics, Cultural Diversity, HIV/AIDS, Clinical Supervision, In-Service. Free text in the database so adding a category is not a migration.';

-- ───────────────────────────────────────────────────────────
-- 4. The renewal-candidate view must stop inventing 40/3/3
-- ───────────────────────────────────────────────────────────
-- 022 built this view with COALESCE(s.ceu_total_required, 40) etc., which is
-- the same hard-coded schedule in SQL: a credential with no row, or with a
-- requirement ABCAC has not set, came out of here as ceu_compliant = true the
-- moment the member had 40 hours. Now the requirement columns pass through as
-- NULL when unset, ceu_compliant is FALSE whenever any requirement is unknown
-- (unknown is not met), and the three new facts are appended so the reminder
-- engine can tell "behind" from "we do not know yet".
--
-- CREATE OR REPLACE VIEW keeps the leading columns' names and types exactly as
-- 022 declared them and only appends; the RPC is rebound afterwards because its
-- return type is this view's row type.
-- The RPC below returns SETOF this view's row type, so drop it first: the
-- replacement adds columns to that row type. Rebuilt verbatim from 022 at the
-- end of this file, same body and same grants.
DROP FUNCTION IF EXISTS public.cert_renewal_candidates(integer);

CREATE OR REPLACE VIEW public.cert_renewal_candidates_v
WITH (security_invoker = true) AS
WITH ceu_progress AS (
  SELECT
    member_id,
    COALESCE(SUM(hours), 0)                                                AS ceu_total_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Ethics'), 0)              AS ceu_ethics_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Cultural Diversity'), 0)  AS ceu_cultural_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Clinical Supervision'), 0) AS ceu_supervision_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'In-Service'), 0)          AS ceu_in_service_approved
  FROM public.ceu_records
  WHERE status = 'approved'
  GROUP BY member_id
)
SELECT
  c.id                                   AS certification_id,
  c.member_id,
  p.email,
  p.first_name,
  p.last_name,
  c.cert_type                            AS credential_type,
  c.cert_number,
  c.expiration_date,
  -- Renewal cycle and grace still have safe universal defaults (every ABCAC
  -- credential renews every two years); the CEU requirements do NOT.
  COALESCE(s.renewal_cycle_months, 24)   AS renewal_cycle_months,
  s.ceu_total_required                   AS ceu_total_required,
  s.ceu_ethics_required                  AS ceu_ethics_required,
  s.ceu_cultural_required                AS ceu_cultural_required,
  COALESCE(s.grace_period_days, 0)       AS grace_period_days,
  c.expiration_date                      AS next_due_date,
  (c.expiration_date + COALESCE(s.grace_period_days, 0)) AS grace_end_date,
  (c.expiration_date - CURRENT_DATE)     AS days_until_due,
  (CURRENT_DATE > c.expiration_date
    AND CURRENT_DATE <= c.expiration_date + COALESCE(s.grace_period_days, 0)) AS in_grace_period,
  (CURRENT_DATE > c.expiration_date + COALESCE(s.grace_period_days, 0))       AS lapsed,
  CASE
    WHEN (c.expiration_date - CURRENT_DATE) < 0  THEN 'overdue'
    WHEN (c.expiration_date - CURRENT_DATE) = 0  THEN 'due'
    WHEN (c.expiration_date - CURRENT_DATE) <= 7  THEN '7-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 30 THEN '30-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 60 THEN '60-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 90 THEN '90-day'
    ELSE 'ok'
  END                                    AS tier,
  COALESCE(cp.ceu_total_approved, 0)     AS ceu_total_approved,
  COALESCE(cp.ceu_ethics_approved, 0)    AS ceu_ethics_approved,
  COALESCE(cp.ceu_cultural_approved, 0)  AS ceu_cultural_approved,
  -- NULL requirement → NULL remaining. "We do not know" is not "0 to go".
  GREATEST(s.ceu_total_required - COALESCE(cp.ceu_total_approved, 0), 0)      AS ceu_total_remaining,
  -- Unknown is never compliant.
  (s.ceu_total_required    IS NOT NULL
    AND s.ceu_ethics_required   IS NOT NULL
    AND s.ceu_cultural_required IS NOT NULL
    AND COALESCE(cp.ceu_total_approved, 0)     >= s.ceu_total_required
    AND COALESCE(cp.ceu_ethics_approved, 0)    >= s.ceu_ethics_required
    AND COALESCE(cp.ceu_cultural_approved, 0)  >= s.ceu_cultural_required
    AND COALESCE(s.ceu_clinical_supervision_required, 0) <= COALESCE(cp.ceu_supervision_approved, 0)
  )                                      AS ceu_compliant,
  COALESCE(np.renewal_reminders, TRUE)   AS renewal_reminders_opt_in,
  COALESCE(np.ceu_deadline_alerts, TRUE) AS ceu_deadline_alerts_opt_in,
  -- Appended by 066.
  s.ceu_clinical_supervision_required    AS ceu_clinical_supervision_required,
  COALESCE(cp.ceu_supervision_approved, 0) AS ceu_supervision_approved,
  s.ceu_in_service_max                   AS ceu_in_service_max,
  COALESCE(cp.ceu_in_service_approved, 0) AS ceu_in_service_approved,
  -- FALSE when this credential has no schedule row at all, or a requirement
  -- ABCAC has not set. Callers must not present a number when this is false.
  (s.credential_type IS NOT NULL
    AND s.ceu_total_required    IS NOT NULL
    AND s.ceu_ethics_required   IS NOT NULL
    AND s.ceu_cultural_required IS NOT NULL)  AS ceu_requirements_known,
  COALESCE(s.ceu_requirements_confirmed, false) AS ceu_requirements_confirmed
FROM public.certifications c
JOIN public.profiles p                ON p.id = c.member_id
LEFT JOIN public.cert_schedules s     ON lower(btrim(s.credential_type)) = lower(btrim(c.cert_type))
LEFT JOIN ceu_progress cp             ON cp.member_id = c.member_id
LEFT JOIN public.notification_preferences np ON np.member_id = c.member_id
WHERE c.status = 'active'
  AND c.expiration_date IS NOT NULL;

COMMENT ON VIEW public.cert_renewal_candidates_v IS
  'Active certifications enriched with cert_schedules rules, CEU progress (incl. Clinical Supervision and In-Service), due-date tier, and member opt-in. A requirement ABCAC has not set comes through as NULL with ceu_requirements_known = false; such a row is never ceu_compliant. Admin-gated via security_invoker.';

-- Rebind the RPC against the widened view row type.
CREATE FUNCTION public.cert_renewal_candidates(max_days_until_due integer DEFAULT 90)
RETURNS SETOF public.cert_renewal_candidates_v
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN QUERY
      SELECT *
      FROM public.cert_renewal_candidates_v
      WHERE days_until_due <= max_days_until_due
      ORDER BY days_until_due ASC;
  ELSE
    RAISE EXCEPTION 'not authorized';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.cert_renewal_candidates(integer) IS
  'Renewal-alert candidates within max_days_until_due (default 90), past-due included. Called by n8n ABCAC-01-RENEWAL-ALERTS via /rest/v1/rpc/cert_renewal_candidates (service-role key). Admin/service-role only.';

REVOKE ALL ON FUNCTION public.cert_renewal_candidates(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cert_renewal_candidates(integer) TO authenticated, service_role;


-- --- END 066_ceu_schedule_requirements.sql ---


-- ===========================================================================
-- BEGIN 068_checkout_session_linkage.sql
-- ===========================================================================

-- ABCAC — one Checkout session id on every record a payment settles.
--
-- The owner's operations review names matching a payment to the paperwork it
-- belongs to as the single biggest manual task in the office. The portal had
-- the pieces but not the link: `testing_requests` and `reciprocity_requests`
-- carry `stripe_session_id`, `payment_submissions` carries it, but the two
-- record types that take the most money — `applications` (initial packet fee,
-- renewal fee, CEU workshop endorsement, certification sync) and `invoices`
-- (staff-issued) — had nowhere to put it. Staff looking at an application or
-- an invoice had no Stripe reference at all, and the webhook could only find
-- the record through Stripe metadata: if that metadata was ever lost or
-- truncated, the payment arrived with no paperwork attached to it.
--
-- This migration adds that column to the two tables that lack it and indexes
-- the column on every table that has it, so `checkout.session.completed` can
-- resolve "which record does this session pay for?" directly from the session
-- id — the lookup /api/stripe/webhook now falls back to when metadata is
-- incomplete.
--
-- Additive and idempotent. Adds columns and indexes only; writes no data and
-- changes no existing value.

-- ───────────────────────────────────────────────────────────
-- 1. APPLICATIONS — packet fee / renewal fee / CEU workshop / cert sync
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_applications_stripe_session
  ON public.applications(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 2. INVOICES — staff-issued invoice paid from the member portal
--
-- `invoices` already has `stripe_payment_intent` (001_initial_schema), which
-- the webhook stamps when the invoice is marked paid. That is the CHARGE
-- reference and it only exists after the money lands; the SESSION id exists
-- from the moment the member clicks "Pay invoice", which is what staff need in
-- order to see an invoice as in-flight rather than simply unpaid.
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_invoices_stripe_session
  ON public.invoices(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 3. INDEX the session column on the tables that already have it
--
-- These are point lookups by session id from the webhook's recovery path, so
-- they need an index to stay a point lookup as the tables grow.
-- ───────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_testing_requests_stripe_session
  ON public.testing_requests(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reciprocity_requests_stripe_session
  ON public.reciprocity_requests(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_submissions_stripe_session
  ON public.payment_submissions(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_stripe_session
  ON public.payments(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

COMMENT ON COLUMN public.applications.stripe_session_id IS
  'Stripe Checkout session that paid this application fee. Stamped when checkout opens and re-written by the webhook on checkout.session.completed.';

COMMENT ON COLUMN public.invoices.stripe_session_id IS
  'Stripe Checkout session a member opened to pay this invoice. Stamped when checkout opens; stripe_payment_intent is stamped when the money lands.';


-- --- END 068_checkout_session_linkage.sql ---


-- ===========================================================================
-- BEGIN 070_content_engine.sql
-- ===========================================================================

-- ABCAC — CONTENT ENGINE, PART 1: DATA MODEL (ships fully inert)
--
-- Plans, writes, illustrates, schedules and publishes blog + social content.
-- This migration creates ONLY the tables, constraints, RLS and the storage
-- bucket. Nothing in it generates, schedules or publishes anything: the writer
-- (Chunk 3), images (Chunk 4), the publisher (Chunk 5) and the social
-- connectors (Chunks 6-7) land later. Every row this chunk's planner creates is
-- status 'planned'.
--
-- Shape notes (adapted to ABCAC's existing schema):
--   • There is no members/admins table — both are public.profiles keyed by
--     portal_role, so every actor FK points at profiles(id), as in 031.
--   • The public blog at /blog is currently FILE-BASED (content/blog/*.md plus
--     three legacy posts inlined in src/lib/blog.ts — 13 articles, 8
--     categories). content_items carries the same frontmatter fields as those
--     files (slug/excerpt/tags/target_reader/author/reading_time/
--     regulatory_review) so Chunk 5 can merge published rows into
--     getKnowledgePosts() instead of standing up a second blog system.
--   • Social tokens are encrypted in the APPLICATION layer (AES-256-GCM, see
--     src/lib/content/crypto.ts) because this project installs no pgcrypto /
--     pgsodium. The DB only ever sees ciphertext.
--
-- Applied to the live DB via the Supabase Management API. Idempotent.
-- Production is at 057; 058-069 are reserved for work in flight elsewhere.

-- ═══════════════════════════════════════════════════════════════════
-- 1. content_settings — single-row global switchboard
--    Singleton pattern copied from automation_global (031).
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_settings (
  id                    BOOLEAN PRIMARY KEY DEFAULT TRUE,
  -- All cadence times are interpreted in this zone. Arizona does not observe
  -- DST, but the planner resolves the offset through the IANA database rather
  -- than assuming -07:00, so changing this value keeps working.
  timezone              TEXT    NOT NULL DEFAULT 'America/Phoenix',
  -- Chunk 8 pause switch: when TRUE, no due item may be generated or published.
  paused                BOOLEAN NOT NULL DEFAULT FALSE,
  -- Chunk 5/8: publish approved items automatically at scheduled_at.
  auto_publish          BOOLEAN NOT NULL DEFAULT FALSE,
  -- No two items may share a topic inside this window (either direction).
  min_topic_gap_days    INTEGER NOT NULL DEFAULT 30,
  -- How far ahead the planner fills the calendar.
  planning_horizon_days INTEGER NOT NULL DEFAULT 90,
  -- Chunk 8 failure alerts. NULL until staff supply an address.
  alert_email           TEXT,
  -- Chunk 4 image style guide, fed to the image prompt builder.
  image_style_guide     TEXT,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by            UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT content_settings_singleton CHECK (id = TRUE),
  CONSTRAINT content_settings_gap_sane  CHECK (min_topic_gap_days BETWEEN 0 AND 365),
  CONSTRAINT content_settings_horizon_sane CHECK (planning_horizon_days BETWEEN 1 AND 730)
);

ALTER TABLE public.content_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_settings" ON public.content_settings;
CREATE POLICY "admin_all_content_settings" ON public.content_settings
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

INSERT INTO public.content_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 2. content_cadence — per-platform schedule staff can change
--    Deviation from the build spec's table list: the spec folds cadence into
--    content_settings, but cadence is per-platform and staff-editable, so a
--    relational row per platform beats a JSON blob (queryable, constrainable,
--    one RLS policy). Defaults are seeded in 071.
--
--    Two shapes:
--      weekly          → days_of_week, e.g. {1,3,5} for Mon/Wed/Fri
--      monthly_nth_dow → nth_occurrences + weekday, e.g. {1,3} + 4 for the
--                        1st and 3rd Thursday
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_cadence (
  platform        TEXT PRIMARY KEY,
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  frequency       TEXT    NOT NULL,
  -- ISO-ish day numbering, 0 = Sunday … 6 = Saturday (matches JS getDay()).
  days_of_week    SMALLINT[] NOT NULL DEFAULT '{}',
  nth_occurrences SMALLINT[] NOT NULL DEFAULT '{}',
  weekday         SMALLINT,
  -- Local wall-clock time in content_settings.timezone.
  time_of_day     TIME    NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT content_cadence_platform_valid CHECK (
    platform IN ('blog', 'facebook', 'linkedin_post', 'linkedin_article')
  ),
  CONSTRAINT content_cadence_frequency_valid CHECK (
    frequency IN ('weekly', 'monthly_nth_dow')
  ),
  -- Each shape must carry the fields it actually uses.
  CONSTRAINT content_cadence_shape_complete CHECK (
    (frequency = 'weekly'          AND array_length(days_of_week, 1) >= 1)
    OR
    (frequency = 'monthly_nth_dow' AND array_length(nth_occurrences, 1) >= 1 AND weekday IS NOT NULL)
  ),
  CONSTRAINT content_cadence_weekday_range CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6)
);

ALTER TABLE public.content_cadence ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_cadence" ON public.content_cadence;
CREATE POLICY "admin_all_content_cadence" ON public.content_cadence
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 3. abcac_facts — the ONLY permitted source for ABCAC specifics
--    Fees, CE hours, credential requirements and timelines may come from here
--    and nowhere else. The writer (Chunk 3) is forbidden from stating an ABCAC
--    number that is not a row in this table, and the accuracy check blocks a
--    draft that does. Every row seeded in 072 is verified = FALSE until staff
--    confirm it.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.abcac_facts (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  -- 'fee' | 'ce_hours' | 'credential_requirement' | 'timeline' | 'exam' | 'contact' | 'other'
  fact_type   TEXT NOT NULL DEFAULT 'other',
  label       TEXT,
  source_url  TEXT,
  notes       TEXT,
  verified    BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT abcac_facts_type_valid CHECK (
    fact_type IN ('fee', 'ce_hours', 'credential_requirement', 'timeline', 'exam', 'contact', 'other')
  ),
  -- A fact cannot claim to be verified without a human attached to it.
  CONSTRAINT abcac_facts_verified_has_actor CHECK (
    verified = FALSE OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_abcac_facts_unverified ON public.abcac_facts (verified, fact_type);

ALTER TABLE public.abcac_facts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_abcac_facts" ON public.abcac_facts;
CREATE POLICY "admin_all_abcac_facts" ON public.abcac_facts
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- A changed value loses its verification: staff must re-confirm the new number
-- before any article may quote it. Without this a verified $150 could be edited
-- to $950 and keep its green check.
CREATE OR REPLACE FUNCTION public.guard_abcac_fact_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value AND NEW.verified = OLD.verified AND NEW.verified THEN
    NEW.verified    := FALSE;
    NEW.verified_by := NULL;
    NEW.verified_at := NULL;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_abcac_fact_update ON public.abcac_facts;
CREATE TRIGGER trg_guard_abcac_fact_update
  BEFORE UPDATE ON public.abcac_facts
  FOR EACH ROW EXECUTE FUNCTION public.guard_abcac_fact_update();

-- ═══════════════════════════════════════════════════════════════════
-- 4. content_topics — the topic pool the planner draws from
--    Sources: the 8 existing blog categories, ABCAC's services, and a backlog
--    staff can add to. Seeded in 071.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_topics (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  topic      TEXT NOT NULL,
  -- 'blog_category' | 'service' | 'backlog'
  source     TEXT NOT NULL DEFAULT 'backlog',
  -- Maps onto an existing /blog category when there is a natural home.
  category   TEXT,
  -- Lower sorts first when several topics are equally stale.
  priority   INTEGER NOT NULL DEFAULT 100,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  notes      TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_topics_source_valid CHECK (source IN ('blog_category', 'service', 'backlog'))
);
-- Topic text is the planner's dedupe key, so it must be unique.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_topics_topic ON public.content_topics (lower(topic));
CREATE INDEX IF NOT EXISTS idx_content_topics_active ON public.content_topics (active, priority);

ALTER TABLE public.content_topics ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_topics" ON public.content_topics;
CREATE POLICY "admin_all_content_topics" ON public.content_topics
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 5. content_images — one row per generated/uploaded illustration
--    Chunk 4 fills these. storage_path points into the content-images bucket.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_images (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  storage_path TEXT NOT NULL,
  alt_text     TEXT NOT NULL,
  prompt       TEXT,
  -- 'openai' | 'upload' | 'stock'
  source       TEXT NOT NULL DEFAULT 'openai',
  width        INTEGER,
  height       INTEGER,
  mime_type    TEXT,
  created_by   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_images_source_valid CHECK (source IN ('openai', 'upload', 'stock')),
  -- Alt text is an accessibility requirement on the public blog, not optional.
  CONSTRAINT content_images_alt_present CHECK (length(btrim(alt_text)) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_images_path ON public.content_images (storage_path);

ALTER TABLE public.content_images ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_images" ON public.content_images;
CREATE POLICY "admin_all_content_images" ON public.content_images
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 6. content_items — the calendar. One row per planned/drafted/published post
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_items (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  platform         TEXT NOT NULL,
  -- `topic` is the free text the no-repeat rule dedupes on, and survives the
  -- topic row being retired. `topic_id` links back to the pool entry it was
  -- drawn from, so staff can see which backlog entries are in play.
  topic            TEXT,
  topic_id         UUID REFERENCES public.content_topics(id) ON DELETE SET NULL,
  category         TEXT,
  title            TEXT,
  body             TEXT,
  image_id         UUID REFERENCES public.content_images(id) ON DELETE SET NULL,
  scheduled_at     TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'planned',

  -- Promotion link: a Facebook / LinkedIn post promoting a blog article points
  -- at that article. NULL for a standalone post.
  parent_item_id   UUID REFERENCES public.content_items(id) ON DELETE CASCADE,

  -- The slot the planner created this row for. Immutable once set, so
  -- rescheduling (which moves scheduled_at) never makes the planner re-create
  -- the slot on its next run. This is the idempotency key.
  planned_slot     TIMESTAMPTZ,

  -- ── Blog frontmatter mirror (matches src/lib/blog.ts Article) ──
  slug             TEXT,
  excerpt          TEXT,
  tags             TEXT[] NOT NULL DEFAULT '{}',
  target_reader    TEXT,
  author           TEXT,
  reading_time     TEXT,
  regulatory_review BOOLEAN NOT NULL DEFAULT FALSE,

  -- ── Accuracy enforcement (rules live here even though the writer is Chunk 3) ──
  -- Public sources cited by the body. [{ "url": ..., "title": ... }, ...]
  sources          JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- abcac_facts keys this body relies on. Chunk 3 populates it; the check below
  -- refuses to let an item advance while a key is missing from abcac_facts.
  fact_keys        TEXT[] NOT NULL DEFAULT '{}',
  -- Set when the accuracy check has actually run against this body.
  accuracy_checked_at TIMESTAMPTZ,
  -- Non-empty means the check found a problem (unsourced fee, invented stat...).
  accuracy_flags   TEXT[] NOT NULL DEFAULT '{}',
  -- Clinical or legal advice: must cite a public source and always get a human.
  requires_source  BOOLEAN NOT NULL DEFAULT FALSE,

  -- ── Publication / failure bookkeeping ──
  external_post_id TEXT,
  external_url     TEXT,
  error            TEXT,
  skip_reason      TEXT,
  created_by       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT content_items_platform_valid CHECK (
    platform IN ('blog', 'facebook', 'linkedin_post', 'linkedin_article')
  ),
  CONSTRAINT content_items_status_valid CHECK (
    status IN ('planned', 'drafting', 'needs_review', 'approved', 'scheduled',
               'published', 'failed', 'skipped')
  ),
  -- A row may not be its own parent.
  CONSTRAINT content_items_not_self_parent CHECK (parent_item_id IS NULL OR parent_item_id <> id),
  -- Only a social post can promote something; a blog article is never a promo.
  CONSTRAINT content_items_promo_platform CHECK (
    parent_item_id IS NULL OR platform IN ('facebook', 'linkedin_post')
  ),
  -- sources must be a JSON array so the length checks below are meaningful.
  CONSTRAINT content_items_sources_is_array CHECK (jsonb_typeof(sources) = 'array'),
  -- Published rows must carry their timestamp, and vice versa.
  CONSTRAINT content_items_published_has_time CHECK (
    (status = 'published') = (published_at IS NOT NULL)
  ),
  -- A skipped row must say why.
  CONSTRAINT content_items_skip_has_reason CHECK (
    status <> 'skipped' OR length(btrim(coalesce(skip_reason, ''))) > 0
  ),
  -- ACCURACY GATE: nothing may reach an outward-facing state until the accuracy
  -- check has run clean. This is the schema-level half of the Chunk 3 rules —
  -- it holds even if a future code path forgets to call the checker.
  CONSTRAINT content_items_accuracy_gate CHECK (
    status NOT IN ('approved', 'scheduled', 'published')
    OR (accuracy_checked_at IS NOT NULL AND coalesce(array_length(accuracy_flags, 1), 0) = 0)
  ),
  -- Clinical / legal advice must cite at least one public source before it can
  -- be approved, and must have been signed off by a human.
  CONSTRAINT content_items_advice_needs_source CHECK (
    status NOT IN ('approved', 'scheduled', 'published')
    OR requires_source = FALSE
    OR (jsonb_array_length(sources) > 0 AND approved_by IS NOT NULL)
  ),
  -- Nothing is approved/scheduled/published without a named human approver.
  CONSTRAINT content_items_approval_has_actor CHECK (
    status NOT IN ('approved', 'scheduled', 'published') OR approved_by IS NOT NULL
  ),
  -- A blog article needs a slug before it can be scheduled onto /blog.
  CONSTRAINT content_items_blog_needs_slug CHECK (
    platform <> 'blog'
    OR status NOT IN ('scheduled', 'published')
    OR length(btrim(coalesce(slug, ''))) > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_content_items_calendar  ON public.content_items (scheduled_at, platform);
CREATE INDEX IF NOT EXISTS idx_content_items_status    ON public.content_items (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_content_items_topic     ON public.content_items (lower(topic), scheduled_at);
CREATE INDEX IF NOT EXISTS idx_content_items_topic_id  ON public.content_items (topic_id);
CREATE INDEX IF NOT EXISTS idx_content_items_parent    ON public.content_items (parent_item_id);
-- Idempotency: the planner may run as often as it likes without duplicating a
-- slot. Partial, so hand-created items (planned_slot NULL) are unconstrained.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_slot
  ON public.content_items (platform, planned_slot)
  WHERE planned_slot IS NOT NULL;
-- One promo per platform per article.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_one_promo_per_platform
  ON public.content_items (parent_item_id, platform)
  WHERE parent_item_id IS NOT NULL;
-- A published blog slug must be unique across the engine (it becomes a URL).
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_blog_slug
  ON public.content_items (slug)
  WHERE platform = 'blog' AND slug IS NOT NULL;

ALTER TABLE public.content_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_items" ON public.content_items;
CREATE POLICY "admin_all_content_items" ON public.content_items
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Write guard: keeps planned_slot immutable, refuses a fact key that is not a
-- real abcac_facts row, and stamps updated_at. The CHECK constraints above
-- cover the per-row invariants; this covers the ones that need a lookup or the
-- previous value.
CREATE OR REPLACE FUNCTION public.guard_content_item_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  missing TEXT[];
BEGIN
  -- planned_slot is the planner's idempotency key: it may be set once and
  -- never moved. Rescheduling changes scheduled_at instead.
  IF TG_OP = 'UPDATE'
     AND OLD.planned_slot IS NOT NULL
     AND NEW.planned_slot IS DISTINCT FROM OLD.planned_slot THEN
    RAISE EXCEPTION 'content_items.planned_slot is immutable (reschedule via scheduled_at)';
  END IF;

  -- Every fact key an outward-facing item leans on must exist in abcac_facts.
  -- This is the hard floor under "ABCAC facts may come ONLY from abcac_facts":
  -- a body citing a fee key that was never seeded cannot be approved.
  IF NEW.status IN ('approved', 'scheduled', 'published')
     AND coalesce(array_length(NEW.fact_keys, 1), 0) > 0 THEN
    SELECT array_agg(k) INTO missing
    FROM unnest(NEW.fact_keys) AS k
    WHERE NOT EXISTS (SELECT 1 FROM public.abcac_facts f WHERE f.key = k);

    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'content_items references unknown abcac_facts keys: %', missing;
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_content_item_write ON public.content_items;
CREATE TRIGGER trg_guard_content_item_write
  BEFORE INSERT OR UPDATE ON public.content_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_content_item_write();

-- ═══════════════════════════════════════════════════════════════════
-- 7. social_connections — Facebook Page / LinkedIn org tokens
--    Ciphertext only. The plaintext token never exists in the database and
--    never leaves the server: src/lib/content/crypto.ts seals it with
--    AES-256-GCM under CONTENT_TOKEN_ENCRYPTION_KEY.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.social_connections (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  platform              TEXT NOT NULL,
  -- Human label for the admin UI ("ABCAC Facebook Page").
  account_label         TEXT,
  -- Facebook Page id, or LinkedIn organization URN.
  external_account_id   TEXT,
  -- AES-256-GCM sealed blob (version.iv.tag.ciphertext, base64url).
  access_token_cipher   TEXT,
  refresh_token_cipher  TEXT,
  -- Non-secret SHA-256 prefix of the plaintext, so staff can tell two tokens
  -- apart in the UI without the UI ever receiving one.
  token_fingerprint     TEXT,
  expires_at            TIMESTAMPTZ,
  scopes                TEXT[] NOT NULL DEFAULT '{}',
  connected_by          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  connected_at          TIMESTAMPTZ,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT social_connections_platform_valid CHECK (platform IN ('facebook', 'linkedin'))
);
-- One live connection per platform.
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_connections_platform
  ON public.social_connections (platform);

ALTER TABLE public.social_connections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_social_connections" ON public.social_connections;
CREATE POLICY "admin_all_social_connections" ON public.social_connections
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Defence in depth on top of RLS: strip the cipher columns from the roles a
-- browser can ever hold. Admins keep full metadata access through the portal,
-- but a stolen admin JWT cannot select the sealed token — only the server's
-- service_role key can, and that never reaches the client. Column-level grants
-- require dropping the table-wide SELECT first.
REVOKE SELECT ON public.social_connections FROM anon, authenticated;
GRANT SELECT (
  id, platform, account_label, external_account_id, token_fingerprint,
  expires_at, scopes, connected_by, connected_at, updated_at
) ON public.social_connections TO authenticated;

-- ═══════════════════════════════════════════════════════════════════
-- 8. Storage bucket for generated illustrations
--    Public read: these are blog images on a public site. Writes are admin-only
--    and size/type capped at the storage layer, as in 054.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO storage.buckets (id, name, public)
VALUES ('content-images', 'content-images', TRUE)
ON CONFLICT (id) DO NOTHING;

UPDATE storage.buckets
SET file_size_limit    = 10485760, -- 10MB
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
WHERE id = 'content-images';

DROP POLICY IF EXISTS "public_read_content_images" ON storage.objects;
CREATE POLICY "public_read_content_images" ON storage.objects
  FOR SELECT USING (bucket_id = 'content-images');

DROP POLICY IF EXISTS "admin_write_content_images" ON storage.objects;
CREATE POLICY "admin_write_content_images" ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'content-images' AND public.is_admin());

DROP POLICY IF EXISTS "admin_update_content_images" ON storage.objects;
CREATE POLICY "admin_update_content_images" ON storage.objects
  FOR UPDATE USING (bucket_id = 'content-images' AND public.is_admin());

DROP POLICY IF EXISTS "admin_delete_content_images" ON storage.objects;
CREATE POLICY "admin_delete_content_images" ON storage.objects
  FOR DELETE USING (bucket_id = 'content-images' AND public.is_admin());


-- --- END 070_content_engine.sql ---


-- ===========================================================================
-- BEGIN 071_content_engine_seed.sql
-- ===========================================================================

-- ABCAC — CONTENT ENGINE, PART 2: DEFAULT CADENCE + TOPIC POOL
--
-- Cadence defaults come from the build spec, all times America/Phoenix:
--   blog             1/week, Tuesday            08:00
--   facebook         3/week, Mon/Wed/Fri        11:30
--   linkedin_post    3/week, Tue/Thu/Sat        09:00
--   linkedin_article 2/month, 1st + 3rd Thursday 09:00
-- Staff can change any of this from the settings screen (Chunk 2); these are
-- only the starting values. days_of_week / weekday use 0 = Sunday … 6 = Saturday.
--
-- Topic pool. The spec names three sources — the existing /blog categories,
-- ABCAC's services, and a staff backlog — under a hard rule that no two items
-- may share a topic inside 30 days. At the default cadence that is ~30 items a
-- month, of which ~8 are promos of a blog article (same topic by design), so
-- the planner needs roughly 25 DISTINCT topics in rotation at all times to fill
-- 90 days without repeating. The 8 categories and 7 services alone cannot do
-- it, so a starter backlog is seeded to make the calendar fillable on day one.
--
-- Every seeded topic is a neutral SUBJECT LINE, never a claim: no fee, hour
-- count, deadline or statistic appears here. Those live only in abcac_facts
-- (072) and must be verified before any article may quote them. Staff are
-- expected to curate, re-prioritise and replace this backlog.
--
-- Applied to the live DB via the Supabase Management API. Idempotent.

-- ═══════════════════════════════════════════════════════════════════
-- 1. Default cadence, one row per platform
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_cadence
  (platform, frequency, days_of_week, nth_occurrences, weekday, time_of_day)
VALUES
  -- 1/week, Tuesday 8:00 AM
  ('blog',             'weekly',          '{2}',     '{}',   NULL, '08:00'),
  -- 3/week, Mon/Wed/Fri 11:30 AM
  ('facebook',         'weekly',          '{1,3,5}', '{}',   NULL, '11:30'),
  -- 3/week, Tue/Thu/Sat 9:00 AM
  ('linkedin_post',    'weekly',          '{2,4,6}', '{}',   NULL, '09:00'),
  -- 2/month, 1st + 3rd Thursday 9:00 AM
  ('linkedin_article', 'monthly_nth_dow', '{}',      '{1,3}', 4,   '09:00')
ON CONFLICT (platform) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 2. Source topics — the 8 categories already live on /blog
--    (7 from content/blog/*.md plus "ABCAC Updates" from the legacy posts
--    inlined in src/lib/blog.ts)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority) VALUES
  ('ABCAC Updates',                            'blog_category', 'ABCAC Updates',                            10),
  ('Arizona Local Landscape',                  'blog_category', 'Arizona Local Landscape',                  10),
  ('Certification & Licensure Fundamentals',   'blog_category', 'Certification & Licensure Fundamentals',   10),
  ('Clinical & Treatment',                     'blog_category', 'Clinical & Treatment',                     10),
  ('Current Changes, Policy & Compliance',     'blog_category', 'Current Changes, Policy & Compliance',     10),
  ('Exams & Testing',                          'blog_category', 'Exams & Testing',                          10),
  ('Reciprocity & Interstate Mobility',        'blog_category', 'Reciprocity & Interstate Mobility',        10),
  ('Technology & AI',                          'blog_category', 'Technology & AI',                          10)
ON CONFLICT DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 3. Service topics — the seven ABCAC services named in the build spec
--    CPRS-A: staff confirmed this is the credential's current short name, so
--    it is the label the engine uses. Note that the public site still
--    publishes it as CPRS (Certified Peer Recovery Specialist) on
--    /initial-certification — that page is outside this feature's scope, so
--    the wording there is left for staff to reconcile separately.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority, notes) VALUES
  ('Initial certification', 'service', 'Certification & Licensure Fundamentals', 20, NULL),
  ('Certification renewal', 'service', 'Certification & Licensure Fundamentals', 20, NULL),
  ('Exams',                 'service', 'Exams & Testing',                        20, NULL),
  ('Reciprocity',           'service', 'Reciprocity & Interstate Mobility',      20, NULL),
  ('CEU',                   'service', 'Current Changes, Policy & Compliance',   20, NULL),
  ('Certification Sync',    'service', 'ABCAC Updates',                          20, NULL),
  ('CPRS-A',                'service', 'Certification & Licensure Fundamentals', 20,
   'Short name confirmed by staff as CPRS-A. The public site still says CPRS on /initial-certification; reconcile that page separately. The credential''s full expanded name is not yet confirmed — see credential.cprs_a.name in abcac_facts.')
ON CONFLICT DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 4. Starter backlog — enough distinct subjects to fill 90 days under the
--    30-day no-repeat rule. Subject lines only; no numbers, no claims.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority) VALUES
  -- Certification & licensure
  ('Choosing between the CAC and CADAC credential',          'backlog', 'Certification & Licensure Fundamentals', 50),
  ('What the AADC credential adds for licensed clinicians',  'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Clinical Supervisor path',                 'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Criminal Justice Professional path',        'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Prevention Specialist path',               'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Documenting supervised work experience',                 'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Common reasons an application is returned',              'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Reading your credential requirements before you apply',  'backlog', 'Certification & Licensure Fundamentals', 50),

  -- Exams & testing
  ('What the ADC examination covers',                        'backlog', 'Exams & Testing',                        50),
  ('Remote proctoring vs. an in-person testing centre',      'backlog', 'Exams & Testing',                        50),
  ('Preparing your space for a remote-proctored exam',       'backlog', 'Exams & Testing',                        50),
  ('Using the IC&RC candidate guide to study',               'backlog', 'Exams & Testing',                        50),
  ('What happens after you sit the exam',                    'backlog', 'Exams & Testing',                        50),

  -- CEU & renewal compliance
  ('Building a CEU plan across your renewal cycle',          'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Which CEU activities count toward renewal',              'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Ethics and cultural-diversity CEU categories explained', 'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Becoming an ABCAC-endorsed CEU provider',                'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Keeping renewal documentation audit-ready',              'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Uploading CEU certificates in the member portal',        'backlog', 'ABCAC Updates',                           50),

  -- Reciprocity & mobility
  ('Transferring an IC&RC credential into Arizona',          'backlog', 'Reciprocity & Interstate Mobility',       50),
  ('Taking your ABCAC credential to another state',          'backlog', 'Reciprocity & Interstate Mobility',       50),
  ('How IC&RC member boards recognise each other',           'backlog', 'Reciprocity & Interstate Mobility',       50),

  -- Arizona landscape
  ('Where ABCAC certification fits in Arizona behavioural health', 'backlog', 'Arizona Local Landscape',           50),
  ('Working with AZBBHE as a certified counsellor',          'backlog', 'Arizona Local Landscape',                 50),
  ('Rural and tribal practice in Arizona',                   'backlog', 'Arizona Local Landscape',                 50),
  ('Employer expectations for Arizona addiction counsellors', 'backlog', 'Arizona Local Landscape',                50),

  -- Clinical & treatment
  ('Supervision as a professional development tool',         'backlog', 'Clinical & Treatment',                    50),
  ('Peer recovery support in the treatment team',            'backlog', 'Clinical & Treatment',                    50),
  ('Documentation habits that protect your clients',         'backlog', 'Clinical & Treatment',                    50),

  -- Technology & AI
  ('Choosing clinical software that respects confidentiality', 'backlog', 'Technology & AI',                       50),
  ('Telehealth practicalities for addiction counselling',    'backlog', 'Technology & AI',                         50),

  -- ABCAC service / portal
  ('Getting the most out of the ABCAC member portal',        'backlog', 'ABCAC Updates',                           50),
  ('Finding a certified counsellor in the public directory', 'backlog', 'ABCAC Updates',                           50),
  ('Requesting a credential verification letter',            'backlog', 'ABCAC Updates',                           50)
ON CONFLICT DO NOTHING;


-- --- END 071_content_engine_seed.sql ---


-- ===========================================================================
-- BEGIN 072_abcac_facts_seed.sql
-- ===========================================================================

-- ABCAC — CONTENT ENGINE, PART 3: SEED abcac_facts (ALL UNVERIFIED)
--
-- The content engine may state an ABCAC fee, CE-hour count, credential
-- requirement or timeline ONLY by quoting a row in this table. Nothing here is
-- invented: every row is transcribed from what the site publishes today, with
-- source_url pointing at the page (or the data file) it came from:
--   fees              → src/data/products.json via src/lib/catalog.ts, the
--                       single source of truth the public pages render from
--   CE hours          → src/lib/ceu-compliance.ts + migration 041
--   credential reqs   → the credential cards on /initial-certification
--   exam formats      → the exam table and FAQ on /testing
--   contact / org     → src/lib/site-config.ts
--
-- EVERY ROW LANDS verified = FALSE, which is the point: the writer will refuse
-- to publish an unverified number, so no article can quote any of this until
-- ABCAC staff confirm each entry on the facts screen (Chunk 2). Transcription
-- is not verification — several of these values were last reviewed when the
-- marketing site was built, and the CPRS-A expanded name is known to still
-- need confirming (see credential.cprs_a.name below).
--
-- Applied to the live DB via the Supabase Management API. Idempotent.
-- ON CONFLICT DO NOTHING deliberately: re-running must never overwrite — or
-- silently re-verify — a value staff have already reviewed or corrected.

-- ═══════════════════════════════════════════════════════════════════
-- FEES  (US dollars; source of truth is products.json / Stripe price map)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('fee.initial_certification_application_and_exam', '$375', 'fee',
   'Initial certification — full application + exam fee', '/initial-certification', NULL),
  ('fee.initial_certification_application_and_exam_remote', '$425', 'fee',
   'Initial certification — full application + exam fee, remote-proctored', '/initial-certification', NULL),
  ('fee.certification_only_already_passed_icrc_exam', '$150', 'fee',
   'Certification only, where the IC&RC exam is already passed', '/initial-certification', NULL),
  ('fee.certification_renewal_two_year', '$150', 'fee',
   'Two-year credential renewal fee', '/certification-renewal', NULL),
  ('fee.certification_sync_per_month_moved', '$15', 'fee',
   'Certification Sync — one-time fee per month moved forward', '/certification-sync',
   'Charged per month of alignment, not once per request.'),
  ('fee.printed_certificate_copy', '$25', 'fee',
   'Printed certificate copy — processing and mailing', '/blog/digital-certificates', NULL),
  ('fee.icrc_reciprocity_transfer', '$150', 'fee',
   'IC&RC reciprocity transfer', '/reciprocity', NULL),
  ('fee.testing_azbbhe_licensure', '$225', 'fee',
   'Testing for licensure with AZBBHE', '/testing', NULL),
  ('fee.testing_azbbhe_licensure_remote', '$275', 'fee',
   'Testing for licensure with AZBBHE, remote-proctored', '/testing', NULL),
  ('fee.remote_proctoring_surcharge', '$50', 'fee',
   'Remote proctoring fee, in addition to the exam cost', '/testing',
   'Stated on /testing as an add-on. Cross-check against the $425/$275 remote prices so the two are not double-counted in an article.'),
  ('fee.ceu_endorsement_up_to_8_contact_hours', '$250', 'fee',
   'CEU workshop endorsement, up to 8 contact hours', '/ceu', NULL),
  ('fee.ceu_endorsement_9_to_15_contact_hours', '$375', 'fee',
   'CEU workshop endorsement, 9-15 contact hours', '/ceu', NULL),
  ('fee.ceu_endorsement_over_15_contact_hours', '$500', 'fee',
   'CEU workshop endorsement, more than 15 contact hours', '/ceu', NULL),
  ('fee.ceu_provider_annual_credential', '$500 per year', 'fee',
   'Annual credential fee for approved CEU providers', '/ceu', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- CONTINUING EDUCATION  (src/lib/ceu-compliance.ts; per-credential overrides
-- may exist in cert_schedules, so an article must not imply these are universal
-- without checking that table)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('ce.renewal_total_hours', '40', 'ce_hours',
   'Total CE hours required per renewal cycle', '/ceu',
   'ABCAC default. cert_schedules can override per credential; confirm before stating as universal.'),
  ('ce.renewal_ethics_hours', '3', 'ce_hours',
   'Ethics CE hours required per renewal cycle', '/ceu', NULL),
  ('ce.renewal_cultural_diversity_hours', '3', 'ce_hours',
   'Cultural diversity CE hours required per renewal cycle', '/ceu', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- TIMELINES
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('timeline.renewal_cycle', 'every two years (24 months)', 'timeline',
   'ABCAC credential renewal cycle', '/certification-renewal', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- CREDENTIAL REQUIREMENTS  (verbatim from the /initial-certification cards)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('credential.cac.name', 'Certified Addiction Counselor', 'credential_requirement',
   'CAC — credential name', '/initial-certification', NULL),
  ('credential.cac.requirements',
   'High school diploma or GED, 200-250 hours of addiction and behavioral sciences education, and 2 years or 4,000 hours of work experience.',
   'credential_requirement', 'CAC — eligibility requirements', '/initial-certification', NULL),

  ('credential.cadac.name', 'Certified Alcohol & Drug Abuse Counselor', 'credential_requirement',
   'CADAC — credential name', '/initial-certification', NULL),
  ('credential.cadac.requirements',
   'Bachelor''s degree, 200 hours of addiction and counseling studies, and 3 years or 6,000 hours of work experience.',
   'credential_requirement', 'CADAC — eligibility requirements', '/initial-certification', NULL),

  ('credential.aadc.name', 'Advanced Alcohol & Drug Counselor', 'credential_requirement',
   'AADC — credential name', '/initial-certification', NULL),
  ('credential.aadc.requirements',
   'Master''s degree, 180 hours of education in alcohol and drug counseling, and 2,000 hours of supervised work experience.',
   'credential_requirement', 'AADC — eligibility requirements', '/initial-certification', NULL),

  ('credential.cprs_a.name', 'Certified Peer Recovery Specialist', 'credential_requirement',
   'CPRS-A — credential name', '/initial-certification',
   'Short name confirmed by staff as CPRS-A. The value here is the EXPANDED name exactly as /initial-certification publishes it, which has no "-A" in it — deliberately not altered, since the correct expanded form is not something this seed can invent. Staff must supply or confirm it before any article states the credential''s full name.'),
  ('credential.cprs_a.requirements',
   'High school diploma or GED, 46 hours of education in advocacy, mentoring, recovery support, and ethics, and 500 hours of supervised practical experience.',
   'credential_requirement', 'CPRS-A — eligibility requirements', '/initial-certification', NULL),

  ('credential.ccs.name', 'Certified Clinical Supervisor', 'credential_requirement',
   'CCS — credential name', '/initial-certification', NULL),
  ('credential.ccs.requirements',
   'A current reciprocal-level AODA credential, qualifying counseling experience, 4,000 hours of clinical supervisory experience, and 30 hours of clinical-supervision education.',
   'credential_requirement', 'CCS — eligibility requirements', '/initial-certification', NULL),

  ('credential.ccjp.name', 'Certified Criminal Justice Professional', 'credential_requirement',
   'CCJP — credential name', '/initial-certification', NULL),
  ('credential.ccjp.requirements',
   'Education and experience aligned with criminal justice and substance-use treatment. Contact ABCAC for credential-specific guidance.',
   'credential_requirement', 'CCJP — eligibility requirements', '/initial-certification',
   'The site deliberately does not publish numeric CCJP requirements. An article must not fill that gap with a number.'),

  ('credential.cps.name', 'Certified Prevention Specialist', 'credential_requirement',
   'CPS — credential name', '/initial-certification', NULL),
  ('credential.cps.requirements',
   'High school diploma or GED, 120 hours of prevention-specific education including 6 ethics hours, 2,000 hours of supervised prevention experience, and 120 hours of direct supervision.',
   'credential_requirement', 'CPS — eligibility requirements', '/initial-certification', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- EXAMS  (IC&RC designations, from the /testing table and FAQ)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('exam.adc.format',  '150 questions, 3 hours', 'exam', 'ADC exam format (CAC / CADAC)', '/testing', NULL),
  ('exam.aadc.format', '150 questions, 3 hours', 'exam', 'AADC exam format (AADC / LAAC / LIAC)', '/testing', NULL),
  ('exam.cs.format',   '150 questions, 3 hours', 'exam', 'CS exam format (CCS)', '/testing', NULL),
  ('exam.ccjp.format', '60 questions, 1.5 hours', 'exam', 'CCJP exam format', '/testing', NULL),
  ('exam.pr.format',   '75 questions, 2 hours', 'exam', 'PR exam format (CPRS-A)', '/testing', NULL),
  ('exam.ps.format',   '150 questions, 3 hours', 'exam', 'PS exam format (CPS)', '/testing', NULL),
  ('exam.delivery_vendor', 'Prometric', 'exam',
   'IC&RC exam delivery partner', '/testing', NULL),
  ('exam.scored_question_split', '125 scored questions plus 25 pretest questions', 'exam',
   'ADC scored/pretest split', '/blog/icrc-exam-prep',
   'Stated in the legacy "Preparing for your IC&RC certification exam" post. Confirm against the current IC&RC candidate guide; IC&RC owns this number, not ABCAC.')
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- ORGANISATION / CONTACT  (src/lib/site-config.ts)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('org.legal_name', 'Arizona Board for Certification of Addiction Counselors', 'contact',
   'Organisation legal name', '/', NULL),
  ('org.short_name', 'ABCAC', 'contact', 'Organisation short name', '/', NULL),
  ('org.icrc_membership',
   'ABCAC is an independent member board of the International Certification & Reciprocity Consortium (IC&RC).',
   'contact', 'IC&RC membership statement', '/ic-rc', NULL),
  ('contact.email', 'abcac@abcac.org', 'contact', 'Public contact email', '/contact', NULL),
  ('contact.phone', '480-980-1770', 'contact', 'Public contact phone', '/contact', NULL),
  ('contact.mailing_address', 'PO Box 83165, Phoenix, AZ 85071', 'contact',
   'Public mailing address', '/contact', NULL),
  ('org.trust_line', 'Trusted by 1,200+ certified addictions counselors', 'other',
   'Marketing trust line', '/',
   'A COUNT CLAIM. The engine is forbidden from inventing statistics; this one is already published but unsubstantiated here. Verify against the real member count or retire it before any article repeats it.')
ON CONFLICT (key) DO NOTHING;


-- --- END 072_abcac_facts_seed.sql ---


-- ===========================================================================
-- BEGIN 073_change_requests.sql
-- ===========================================================================

-- 073_change_requests.sql
--
-- In-app change requests: the "Request a change" pop-out that staff and admins
-- see on every signed-in page, plus the triage thread the owner answers in.
--
-- WHY A SEPARATE TABLE FROM `messages` / `notifications`
--   `messages` is member↔staff correspondence about a member's own file, and
--   `notifications` is a one-way bell. A change request is neither: it is a
--   product request about a PAGE, it carries where it was raised from, and it
--   ends in a decision ("shipped", "declined", "needs more information") that
--   somebody has to answer in writing. Folding it into either table would mean
--   nullable columns on both and a status vocabulary that means two things.
--
-- WHAT IS CAPTURED
--   Every request records the route it was raised from (`page_path`), what that
--   page is called in the console (`page_label`), the document title, the
--   surface (admin / portal / site) and the browser viewport. That is what lets
--   a request be acted on without a back-and-forth about which screen it was.
--
-- PRIVACY
--   `page_path` is a route, and a route can contain a member id (e.g.
--   /admin/members/<uuid>). That is an id, not member data — no names, no email
--   addresses, no certification details are written here by the application.
--   The AI triage column stores the assistant's own reading of the request
--   (which files it believes are involved, how large the change looks); it is
--   never a copy of member data.
--
-- NO EXISTING OBJECT IS CHANGED. This migration only adds.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. REQUESTS
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who raised it. ON DELETE CASCADE: if the account goes, so does its thread.
  requester_id    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  requester_name  text,
  requester_email text,

  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  body            text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 8000),

  -- Where it was raised from.
  page_path       text NOT NULL CHECK (length(page_path) <= 512),
  page_label      text CHECK (page_label IS NULL OR length(page_label) <= 160),
  page_title      text CHECK (page_title IS NULL OR length(page_title) <= 300),
  surface         text NOT NULL DEFAULT 'admin'
                    CHECK (surface IN ('admin', 'portal', 'site')),
  viewport        text CHECK (viewport IS NULL OR length(viewport) <= 32),

  -- Triage.
  status          text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'needs_info', 'accepted', 'in_progress',
                                      'shipped', 'declined')),
  priority        text NOT NULL DEFAULT 'normal'
                    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  category        text CHECK (category IS NULL OR length(category) <= 48),

  -- The assistant's structured reading of the request. Shape:
  --   { "summary": text, "category": text, "files": [text], "effort": text,
  --     "questions": [text], "model": text, "at": timestamptz }
  -- Null when the assistant was unavailable — a request is never blocked on it.
  ai_triage       jsonb,

  -- The decision.
  decided_by      uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR length(decision_note) <= 4000),

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS change_requests_requester_idx
  ON public.change_requests (requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS change_requests_status_idx
  ON public.change_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS change_requests_page_idx
  ON public.change_requests (page_path);

COMMENT ON TABLE public.change_requests IS
  'Change requests raised from the in-app pop-out. One row per request; the conversation lives in change_request_messages.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. THREAD
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.change_request_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id   uuid NOT NULL REFERENCES public.change_requests(id) ON DELETE CASCADE,

  -- Null for 'assistant' turns, which have no account behind them.
  author_id    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  author_name  text,

  -- 'requester'  — the staff member who raised it
  -- 'owner'      — ABCAC answering (why it can or cannot be done)
  -- 'assistant'  — the AI turn captured while the request was being written
  -- 'system'     — a status change, written by the application
  author_role  text NOT NULL CHECK (author_role IN ('requester', 'owner', 'assistant', 'system')),

  body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 8000),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS change_request_messages_request_idx
  ON public.change_request_messages (request_id, created_at);

COMMENT ON TABLE public.change_request_messages IS
  'Conversation on a change request: requester, ABCAC owner, assistant turns, and system status notes.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. updated_at
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.touch_change_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS change_requests_touch ON public.change_requests;
CREATE TRIGGER change_requests_touch
  BEFORE UPDATE ON public.change_requests
  FOR EACH ROW EXECUTE FUNCTION public.touch_change_request();

-- A reply bumps the parent so the queue sorts by real activity.
CREATE OR REPLACE FUNCTION public.touch_change_request_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.change_requests SET updated_at = now() WHERE id = NEW.request_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS change_request_messages_touch_parent ON public.change_request_messages;
CREATE TRIGGER change_request_messages_touch_parent
  AFTER INSERT ON public.change_request_messages
  FOR EACH ROW EXECUTE FUNCTION public.touch_change_request_parent();

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. RLS
--
--   requester : reads and writes their OWN requests and replies
--   staff     : read-only on everything (the limited tier from migration 064)
--   admin     : full write
--
-- A requester may not change `status`, `priority`, `decided_by`, `decided_at`
-- or `decision_note` — the UPDATE policy below is admin-only, so a requester
-- gets no UPDATE grant at all. They add to the thread instead, which is what
-- the pop-out offers them.
-- ─────────────────────────────────────────────────────────────────────────────
-- The two predicates below come from earlier migrations: is_admin() from 025
-- and is_staff() from 064. Both of those are APPLIED BY HAND, and 064 is still
-- in the pending pile alongside this file, so "run them in order" is a rule
-- nothing enforces. Running 073 first would fail on every policy that mentions
-- is_staff(), and in the Supabase SQL editor one failed statement aborts the
-- whole paste. So create either predicate if it is not already there, with the
-- exact body its own migration uses. CREATE is conditional rather than CREATE
-- OR REPLACE: if 064 has already run, its definition is the one that stands and
-- this file does not touch it.
DO $guard$
BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.is_admin()
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
      AS 'SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND portal_role IN (''admin'', ''superadmin''))';
    $fn$;
  END IF;

  IF to_regprocedure('public.is_staff()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.is_staff()
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
      AS 'SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND portal_role IN (''staff'', ''admin'', ''superadmin''))';
    $fn$;
  END IF;
END
$guard$;

ALTER TABLE public.change_requests          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.change_request_messages  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS change_requests_select_own   ON public.change_requests;
DROP POLICY IF EXISTS change_requests_select_staff ON public.change_requests;
DROP POLICY IF EXISTS change_requests_insert_own   ON public.change_requests;
DROP POLICY IF EXISTS change_requests_update_admin ON public.change_requests;
DROP POLICY IF EXISTS change_requests_delete_admin ON public.change_requests;

CREATE POLICY change_requests_select_own ON public.change_requests
  FOR SELECT USING (requester_id = auth.uid());

CREATE POLICY change_requests_select_staff ON public.change_requests
  FOR SELECT USING (public.is_staff());

CREATE POLICY change_requests_insert_own ON public.change_requests
  FOR INSERT WITH CHECK (requester_id = auth.uid());

CREATE POLICY change_requests_update_admin ON public.change_requests
  FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY change_requests_delete_admin ON public.change_requests
  FOR DELETE USING (public.is_admin());

DROP POLICY IF EXISTS change_request_messages_select   ON public.change_request_messages;
DROP POLICY IF EXISTS change_request_messages_insert   ON public.change_request_messages;
DROP POLICY IF EXISTS change_request_messages_delete   ON public.change_request_messages;

CREATE POLICY change_request_messages_select ON public.change_request_messages
  FOR SELECT USING (
    public.is_staff()
    OR EXISTS (
      SELECT 1 FROM public.change_requests r
       WHERE r.id = change_request_messages.request_id
         AND r.requester_id = auth.uid()
    )
  );

-- A requester may reply on their own thread; an admin may reply anywhere.
-- `author_role` is checked so a requester cannot post a turn that reads as
-- ABCAC's answer.
CREATE POLICY change_request_messages_insert ON public.change_request_messages
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR (
      author_role IN ('requester', 'assistant')
      AND EXISTS (
        SELECT 1 FROM public.change_requests r
         WHERE r.id = change_request_messages.request_id
           AND r.requester_id = auth.uid()
      )
    )
  );

CREATE POLICY change_request_messages_delete ON public.change_request_messages
  FOR DELETE USING (public.is_admin());

-- --- END 073_change_requests.sql ---


-- ===========================================================================
-- BEGIN 074_guard_duplicate_testing_payments.sql
-- ===========================================================================

-- ABCAC — stop a member being charged twice for the same exam seat.
--
-- Migration 056 put a partial unique index on payment_submissions so at most
-- ONE settled ('paid') intake row can exist per linked record, for the three
-- flows that settle a record exactly once:
--
--   form_type 'reciprocity_request'  -> one IC&RC transfer fee per request
--   form_type 'certification_sync'   -> one sync purchase per cert_sync request
--   form_type 'application_fee'      -> one packet fee per application
--
-- It left out 'testing_preregistration', and that one is in the same shape: a
-- testing_requests row is one exam seat, paid for exactly once ($225 in person,
-- $275 remote, +$150 when the candidate also wants the ABCAC credential — the
-- most expensive single charge in the catalog). Nothing but the request's own
-- `status = 'awaiting_payment'` stood in the way, and that status is written by
-- the Stripe webhook: in the window between the member paying and the webhook
-- landing, /account/testing still offered "Complete payment" and a second
-- Checkout session could be opened and paid for the same seat.
--
-- /api/stripe/checkout now also refuses a second session when a settled intake
-- row already exists for the request (hasPaidSubmissionForRecord). That is a
-- read-then-create check, so two near-simultaneous clicks can still both reach
-- Stripe; this index is the DB-level backstop, exactly as 056 is for the other
-- three.
--
-- Deliberately a SEPARATE index rather than a rewrite of 056's: 056's index
-- stays untouched, so applying this cannot disturb the guard already live on
-- the other three flows.
--
-- Scope notes (intentional, and the same as 056's):
--   * status = 'paid' only. In-flight 'checkout_created' rows are NOT
--     constrained: a member who abandons Stripe Checkout must be able to start
--     a new session, and the abandoned row is only moved to 'cancelled' when
--     Stripe expires the session (up to 24h later).
--   * A refunded seat is not constrained either — a refund moves the intake row
--     to 'refunded', so a member who re-pays a refunded request is not blocked.
--
-- What this does NOT close: two sessions created in the same instant can still
-- both be paid at Stripe. The second one's public.payments row is still
-- recorded (the webhook writes it first and independently), while its
-- payment_submissions row stays 'checkout_created' because this index rejects
-- the second 'paid' write. Finance therefore sees a payment with no settled
-- intake form — which, per 056, is the signal to refund it.
--
-- BEFORE APPLYING: a unique index cannot be created over data that already
-- violates it. If any exam request has somehow been paid for twice, this
-- statement fails loudly (nothing else in the migration is affected). Check
-- first, and refund the duplicate in Stripe before re-running:
--
--   SELECT linked_record_id, count(*)
--     FROM public.payment_submissions
--    WHERE status = 'paid'
--      AND form_type = 'testing_preregistration'
--      AND linked_record_type = 'testing_requests'
--      AND linked_record_id IS NOT NULL
--    GROUP BY linked_record_id
--   HAVING count(*) > 1;
--
-- Additive and idempotent. Adds one index; writes no data.

CREATE UNIQUE INDEX IF NOT EXISTS uniq_paid_submission_per_testing_request
  ON public.payment_submissions (linked_record_id)
  WHERE status = 'paid'
    AND form_type = 'testing_preregistration'
    AND linked_record_type = 'testing_requests'
    AND linked_record_id IS NOT NULL;

-- --- END 074_guard_duplicate_testing_payments.sql ---


-- ===========================================================================
-- BEGIN 075_checkout_reservations.sql
-- ===========================================================================

-- 075_checkout_reservations.sql
--
-- ABCAC — ONE payable Checkout session per workflow record, decided by the
-- database rather than by a read-then-create check in the route.
--
-- ── THE DEFECT ───────────────────────────────────────────────────────────────
-- /api/stripe/checkout refuses a second session for the four flows that settle
-- one record exactly once (exam seat, IC&RC transfer, certification sync,
-- application packet fee) by READING payment_submissions for a settled row
-- (hasPaidSubmissionForRecord) and then creating the session. Two requests in
-- the same instant both read "nothing paid yet" and both reach Stripe.
--
-- Migrations 056 and 074 are the backstop for the SETTLED state only: they
-- constrain payment_submissions WHERE status = 'paid', so the second payment's
-- intake row is rejected and stays 'checkout_created' — which is the signal
-- staff read in /admin/finance ("a payment with no settled intake form") — but
-- the money has already been taken. Nothing stopped the second SESSION from
-- existing, because in-flight rows are deliberately unconstrained there: a
-- member who abandons Stripe Checkout must be able to start again, and 056's
-- own notes say constraining 'checkout_created' is what a full fix would need.
--
-- ── WHY A RESERVATION TABLE AND NOT A UNIQUE INDEX ON THE IN-FLIGHT ROWS ─────
-- Adding `status = 'checkout_created'` to 056's / 074's predicate is the
-- obvious move and it is the wrong one, twice over:
--
--   1. It cannot be created. Abandoned-then-retried checkouts are NORMAL and
--      expected in the live data (056 says so explicitly), so production
--      already holds several 'checkout_created' rows for the same record. A
--      unique index cannot be built over data that violates it: the owner's
--      apply would simply fail.
--   2. It has no expiry. A `payment_submissions` row only leaves
--      'checkout_created' when Stripe expires the session and the webhook
--      hears about it — up to 24 hours. A member who abandoned Checkout would
--      be unable to pay AT ALL until then, which is far worse than the rare
--      double charge it prevents.
--
-- So the reservation lives in its own, initially EMPTY table, where a unique
-- constraint can be created with no risk to existing data, and it carries its
-- own `expires_at`.
--
-- ── WHAT RUNS THE EXPIRY: NOTHING HAS TO ────────────────────────────────────
-- The expiry is evaluated when it matters — on the next attempt to pay the
-- same record. A reservation whose `expires_at` has passed is TAKEN OVER by
-- that attempt with a conditional UPDATE (`WHERE id = … AND expires_at < now()`),
-- which is itself atomic, so a lapsed reservation never needs a sweep, a cron
-- entry or a background job to release it. (`CRON_SECRET` is not set in Vercel
-- and vercel.json deliberately holds its cron count at two, so a fix that
-- needed a scheduler would not run today.) Three further paths release it
-- EARLY, all in src/app/api/stripe/webhook/route.ts and the checkout route:
--
--   • the payment settles                        → reservation deleted
--   • Stripe expires or fails the session        → reservation deleted
--   • stripe.checkout.sessions.create() throws   → reservation deleted
--
-- ── AND A MEMBER IS NEVER LOCKED OUT ────────────────────────────────────────
-- While a reservation is live the route does NOT refuse the member: it returns
-- the Checkout URL the reservation is holding, so a second click, a second tab
-- or a reload lands in the SAME Stripe session instead of opening a second one.
-- `checkout_url` is on the row for exactly that reason. The member can always
-- pay; they simply cannot open two sessions for one record.
--
-- The lifetime is the SESSION's own lifetime: the route creates sessions with
-- `expires_at` 30 minutes out (Stripe's minimum) and copies that timestamp
-- here, so a reservation can never outlive the session it protects (which
-- would block a member whose session is already dead) and a session can never
-- outlive its reservation (which would let a second one open while the first
-- is still payable).
--
-- ── SCOPE ───────────────────────────────────────────────────────────────────
-- One row per (linked_record_type, linked_record_id) — the same key 056 and
-- 074 constrain. Repeatable purchases (printed certificate copies, ad-hoc
-- catalog items) carry no linked record and are never reserved; a renewal in a
-- later cycle or a further CEU workshop is a NEW applications row, so a new
-- key, and is not blocked.
--
-- NO EXISTING OBJECT IS CHANGED. This migration only adds, over an empty
-- table, and is idempotent. The application treats this table as OPTIONAL: if
-- it is not there yet, reserveCheckoutRecord logs once and lets the checkout
-- proceed exactly as it does today, so this migration can be applied whenever
-- the owner is ready without a coordinated deploy.

CREATE TABLE IF NOT EXISTS public.checkout_reservations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who holds it. The route only ever hands a held URL back to the member it
  -- belongs to; ON DELETE CASCADE because a reservation outliving its account
  -- would pin a record nobody can pay for.
  member_id             uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,

  -- What is reserved. Same vocabulary as payment_submissions: the form_type
  -- the route set, and the workflow record the payment will settle.
  form_type             text NOT NULL,
  linked_record_type    text NOT NULL,
  linked_record_id      uuid NOT NULL,

  -- The intake row and the Stripe session this reservation is holding. Both
  -- are null for the moment between taking the reservation and Stripe
  -- answering; `checkout_url` is what a second attempt is redirected to.
  payment_submission_id uuid REFERENCES public.payment_submissions(id) ON DELETE SET NULL,
  stripe_session_id     text,
  checkout_url          text,

  -- When this reservation stops holding anything. Copied from the Stripe
  -- session's own expiry once it exists; until then a short placeholder, so a
  -- process that dies between the two writes releases the record in minutes.
  expires_at            timestamptz NOT NULL,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- THE guard. At most one reservation per workflow record, enforced by Postgres,
-- so two requests in the same instant cannot both proceed to Stripe however
-- they are interleaved.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_checkout_reservation_per_record
  ON public.checkout_reservations (linked_record_type, linked_record_id);

-- Supports the takeover read and any later housekeeping of lapsed rows.
CREATE INDEX IF NOT EXISTS checkout_reservations_expires_idx
  ON public.checkout_reservations (expires_at);

-- Supports releasing a reservation by the session Stripe names in a webhook.
CREATE INDEX IF NOT EXISTS checkout_reservations_session_idx
  ON public.checkout_reservations (stripe_session_id);

COMMENT ON TABLE public.checkout_reservations IS
  'One live Stripe Checkout session per workflow record. Self-expiring (expires_at = the session''s own expiry); a lapsed row is taken over by the next attempt, so nothing has to sweep it. Service role only.';

-- RLS on, no policies: only the service role (the two Stripe routes and the
-- webhook) ever touches this table. A member reads their own payment state
-- from payment_submissions, which has its own policies.
ALTER TABLE public.checkout_reservations ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.touch_checkout_reservation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS checkout_reservations_touch ON public.checkout_reservations;
CREATE TRIGGER checkout_reservations_touch
  BEFORE UPDATE ON public.checkout_reservations
  FOR EACH ROW EXECUTE FUNCTION public.touch_checkout_reservation();

-- --- END 075_checkout_reservations.sql ---


-- ===========================================================================
-- BEGIN 076_application_threads.sql
-- ===========================================================================

-- 076_application_threads.sql
--
-- A message thread attached to one application (or one exam registration), so
-- a member can ask ABCAC for help about THAT piece of work and staff can
-- answer in the same place they review it.
--
-- WHY A SEPARATE TABLE FROM `messages`
--   `public.messages` is already two-way member↔staff correspondence: 001
--   created it and a later migration added `sender_role`, so a member can
--   post and `/admin/messaging` counts what they post. What it has no notion
--   of is a SUBJECT. Every row is scoped to `member_id` and nothing else, so
--   "about my renewal packet" and "about my exam seat" land in one
--   undifferentiated list, and neither side can see a thread beside the record
--   it is about.
--
--   Adding `application_id` to `messages` was the alternative. It was not
--   taken for the reason 073 gives for keeping `change_requests` out of
--   `messages`: the column would be null on the overwhelming majority of rows
--   (announcements, renewal reminders, the assistant's notes, every
--   broadcast), every existing reader would have to learn to ignore it, and
--   the unread counts already built on `messages` would silently start
--   mixing two different questions. A thread about a record also needs unread
--   state for BOTH sides, which `messages.is_read` cannot express.
--
-- WHY TWO SUBJECT COLUMNS
--   A member's "application" is an `applications` row, except for an exam,
--   which is a `testing_requests` row. Both are things a member is waiting on
--   and wants help with, so both need threads. Rather than a polymorphic
--   `linked_record_type` + `linked_record_id` pair, which cannot be a foreign
--   key and so cannot be cascaded or trusted, this uses one nullable FK per
--   record type with a CHECK that exactly one is set. Referential integrity is
--   kept, a deleted record takes its thread with it, and adding a third record
--   type later is one more nullable column and one more OR branch.
--
-- UNREAD IS PER SIDE
--   `read_by_member_at` and `read_by_admin_at`, not one boolean. A single
--   `is_read` cannot answer "has the member seen ABCAC's reply" and "has
--   anyone at ABCAC seen the member's question" at once, and the second of
--   those is the one that decides whether a member is waiting on a human.
--   Timestamps rather than booleans so "unread" and "read at 09:12" are the
--   same column, and a reader that only needs the boolean asks IS NULL.
--
-- AUTHOR ROLE IS CHECKED IN THE POLICY, NOT ONLY THE COLUMN
--   A member must not be able to post a turn that reads as ABCAC's answer, so
--   the INSERT policy pins `author_role = 'member'` for anyone who is not an
--   admin — the same guard 073 puts on `change_request_messages`.
--
-- SERVICE ROLE BYPASSES ALL OF THIS
--   Row-level security does not apply to the service-role client, which is
--   what server actions use. The ownership checks below are the database's
--   backstop for a member's own session; a server action that writes here
--   must still establish that the member owns the record it is writing
--   against. The trigger below makes `member_id` impossible to mis-attribute
--   even from service role, because it is derived rather than supplied.
--
-- NO EXISTING OBJECT IS CHANGED. This migration only adds, and every
-- statement is written to be safe to re-run.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. THE THREAD
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.application_messages (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Exactly one of these is set; see the CHECK below.
  application_id     uuid REFERENCES public.applications(id)      ON DELETE CASCADE,
  testing_request_id uuid REFERENCES public.testing_requests(id)  ON DELETE CASCADE,

  -- Whose thread this is. DERIVED by the trigger below from the parent
  -- record, never trusted from the caller, so it cannot disagree with the
  -- record it hangs off even when written through the service role.
  member_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,

  -- Null when the account is gone, or for a 'system' turn with nobody behind it.
  author_id          uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  author_name        text,

  -- 'member' — the certificate holder asking
  -- 'admin'  — ABCAC answering
  -- 'system' — a status change or similar, written by the application
  author_role        text NOT NULL CHECK (author_role IN ('member', 'admin', 'system')),

  body               text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 8000),

  read_by_member_at  timestamptz,
  read_by_admin_at   timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT application_messages_one_subject CHECK (
    (application_id IS NOT NULL AND testing_request_id IS NULL)
    OR
    (application_id IS NULL AND testing_request_id IS NOT NULL)
  )
);

-- Reading a thread, oldest first, is the only read shape the UI has.
CREATE INDEX IF NOT EXISTS application_messages_application_idx
  ON public.application_messages (application_id, created_at)
  WHERE application_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS application_messages_testing_idx
  ON public.application_messages (testing_request_id, created_at)
  WHERE testing_request_id IS NOT NULL;

-- "Which of my threads have a reply I have not seen" and, for staff, "who is
-- waiting on a human" — the two unread counts, each off its own partial index
-- so neither scans the whole table.
CREATE INDEX IF NOT EXISTS application_messages_member_unread_idx
  ON public.application_messages (member_id)
  WHERE read_by_member_at IS NULL AND author_role <> 'member';

CREATE INDEX IF NOT EXISTS application_messages_admin_unread_idx
  ON public.application_messages (created_at)
  WHERE read_by_admin_at IS NULL AND author_role = 'member';

COMMENT ON TABLE public.application_messages IS
  'Member<->ABCAC thread about ONE application or exam registration. Separate from public.messages, which is member-wide correspondence with no subject. Exactly one of application_id / testing_request_id is set.';
COMMENT ON COLUMN public.application_messages.member_id IS
  'Derived from the parent record by the application_messages_set_member trigger. Never trusted from the caller.';
COMMENT ON COLUMN public.application_messages.read_by_admin_at IS
  'Null on a member turn means somebody at ABCAC still has to look at it. This is the column that says a member is waiting on a human.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. member_id IS DERIVED, NOT SUPPLIED
-- ─────────────────────────────────────────────────────────────────────────────
-- Without this, a caller holding the service role could file a message under
-- their own member_id against somebody else's application, and the member-side
-- thread read (which filters on member_id) would show it to the wrong person.
-- Deriving it removes that whole class of mistake, including an honest one.
CREATE OR REPLACE FUNCTION public.application_messages_set_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_member uuid;
BEGIN
  IF NEW.application_id IS NOT NULL THEN
    SELECT a.member_id INTO v_member
      FROM public.applications a
     WHERE a.id = NEW.application_id;
  ELSE
    SELECT t.member_id INTO v_member
      FROM public.testing_requests t
     WHERE t.id = NEW.testing_request_id;
  END IF;

  IF v_member IS NULL THEN
    RAISE EXCEPTION
      'application_messages: the record this message is filed against does not exist, or has no member';
  END IF;

  NEW.member_id := v_member;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS application_messages_set_member ON public.application_messages;
CREATE TRIGGER application_messages_set_member
  BEFORE INSERT OR UPDATE OF application_id, testing_request_id
  ON public.application_messages
  FOR EACH ROW EXECUTE FUNCTION public.application_messages_set_member();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. ROW-LEVEL SECURITY
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.application_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS application_messages_select        ON public.application_messages;
DROP POLICY IF EXISTS application_messages_insert        ON public.application_messages;
DROP POLICY IF EXISTS application_messages_update_member ON public.application_messages;
DROP POLICY IF EXISTS application_messages_update_admin  ON public.application_messages;
DROP POLICY IF EXISTS application_messages_delete        ON public.application_messages;

-- Staff read every thread; a member reads only threads on their own records.
-- The ownership test goes through the PARENT record rather than member_id, so
-- it holds even if member_id were ever wrong.
CREATE POLICY application_messages_select ON public.application_messages
  FOR SELECT USING (
    public.is_staff()
    OR EXISTS (
      SELECT 1 FROM public.applications a
       WHERE a.id = application_messages.application_id
         AND a.member_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.testing_requests t
       WHERE t.id = application_messages.testing_request_id
         AND t.member_id = auth.uid()
    )
  );

-- A member may ask on their own record's thread, and only as 'member', so a
-- member cannot post a turn that reads as ABCAC's answer. An admin may post
-- anywhere, in any role.
CREATE POLICY application_messages_insert ON public.application_messages
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR (
      author_role = 'member'
      AND author_id = auth.uid()
      AND (
        EXISTS (
          SELECT 1 FROM public.applications a
           WHERE a.id = application_messages.application_id
             AND a.member_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1 FROM public.testing_requests t
           WHERE t.id = application_messages.testing_request_id
             AND t.member_id = auth.uid()
        )
      )
    )
  );

-- Marking as read is the only update either side makes. A member may mark
-- their own thread read; nothing in this policy lets them edit a body, because
-- a member-side UPDATE is only reachable on rows they can already see and the
-- application never issues one that touches `body`.
--
-- Postgres has no column-level WITH CHECK, so the body is protected by the
-- separate guard below rather than by this policy.
CREATE POLICY application_messages_update_member ON public.application_messages
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.applications a
       WHERE a.id = application_messages.application_id
         AND a.member_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.testing_requests t
       WHERE t.id = application_messages.testing_request_id
         AND t.member_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.applications a
       WHERE a.id = application_messages.application_id
         AND a.member_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.testing_requests t
       WHERE t.id = application_messages.testing_request_id
         AND t.member_id = auth.uid()
    )
  );

CREATE POLICY application_messages_update_admin ON public.application_messages
  FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY application_messages_delete ON public.application_messages
  FOR DELETE USING (public.is_admin());

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. NOBODY REWRITES WHAT SOMEBODY ELSE SAID
-- ─────────────────────────────────────────────────────────────────────────────
-- A thread is a record of a conversation, and a conversation that can be
-- edited after the fact is not one. `body`, `author_role`, `author_id` and
-- both subject columns are fixed once written; the read stamps are the only
-- thing an UPDATE may change. This holds for the service role too, which is
-- the point: it is the one guard above that RLS cannot provide.
CREATE OR REPLACE FUNCTION public.application_messages_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.body             IS DISTINCT FROM OLD.body
     OR NEW.author_role   IS DISTINCT FROM OLD.author_role
     OR NEW.author_id     IS DISTINCT FROM OLD.author_id
     OR NEW.author_name   IS DISTINCT FROM OLD.author_name
     OR NEW.application_id     IS DISTINCT FROM OLD.application_id
     OR NEW.testing_request_id IS DISTINCT FROM OLD.testing_request_id
     OR NEW.created_at    IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION
      'application_messages: a posted message cannot be edited. Only read_by_member_at and read_by_admin_at may change.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS application_messages_immutable ON public.application_messages;
CREATE TRIGGER application_messages_immutable
  BEFORE UPDATE ON public.application_messages
  FOR EACH ROW EXECUTE FUNCTION public.application_messages_immutable();

-- --- END 076_application_threads.sql ---


-- ===========================================================================
-- BEGIN 077_testing_registration_drafts.sql
-- ===========================================================================

-- 077_testing_registration_drafts.sql
--
-- ABCAC — a half-finished exam registration survives a reload.
--
-- ── THE DEFECT ───────────────────────────────────────────────────────────────
-- /account/testing holds the longest form a member fills in anywhere in the
-- portal: purchaser identity, exam, mode, AZBBHE authorization (with a letter
-- upload), a second tester's identity when someone is paying for another
-- candidate, and up to ten supporting files. Nothing is written anywhere until
-- the member presses "Save & Continue to Payment". A reload, a dead battery, a
-- phone call, a "required field" they have to go and look up — and every field
-- and every attached file is gone. It is also the single most expensive charge
-- in the catalogue ($225 in person, $275 remote, +$150 for the ABCAC
-- credential), so the member who gives up is the one ABCAC most wants back.
--
-- NOTE on what was NOT broken, because it reads like it: abandoning Stripe
-- Checkout does NOT lose the registration today and never did. The form calls
-- createTestingRequest FIRST, uploads the files, and only then opens Checkout,
-- so a backed-out Checkout leaves an `awaiting_payment` row with a live
-- "Complete payment" link on /account/testing (and src/lib/testing-requests.ts
-- findDuplicateTestingRequest stops that becoming a second row for one seat).
-- The gap this migration closes is the one BEFORE the first submit.
--
-- ── WHY A SEPARATE TABLE AND NOT status = 'draft' ON testing_requests ────────
-- The obvious move is to add 'draft' to testing_requests_status_check and let
-- a draft be a row of that table, which is how `applications` carries the
-- digital packet drafts (status 'draft' | 'submitted'). It is the wrong move
-- here, for two independent reasons.
--
--   1. THIRTEEN NOT NULL COLUMNS. A draft is by definition incomplete, and
--      testing_requests declares purchaser_first_name, purchaser_last_name,
--      purchaser_email, purchaser_phone, purchaser_address,
--      purchaser_date_of_birth, exam_code, testing_mode, tester_first_name,
--      tester_last_name, tester_email, tester_address and
--      tester_date_of_birth all NOT NULL (migration 038), with CHECK
--      constraints pinning exam_code and testing_mode to a fixed vocabulary.
--      A draft row can satisfy none of that. Storing '' in the text columns is
--      a falsehood in the database and is impossible for the two DATE columns
--      and the two CHECKed columns anyway, so the honest version of that
--      design relaxes thirteen NOT NULL constraints on a live table holding
--      real registrations and then re-imposes them with a conditional CHECK.
--      That is a large, hand-applied change to the table the money is keyed
--      on, to buy a scratchpad.
--
--   2. A DRAFT WOULD LEAK WHEREVER A REGISTRATION IS LISTED. testing_requests
--      is read by eight surfaces, and three of them do not filter on status:
--      /admin/testing lists every row of the table in the queue staff work
--      from (an all-NULL draft would appear there as a phantom candidate with
--      no name and no exam), /account/testing lists the member's own requests
--      (memberTestingStatus has no 'draft' case, so it would fall through to
--      "Contact ABCAC for the current status"), and the testing:accommodations
--      picker on /account/forms would offer a half-typed draft as an exam
--      registration to attach an accommodations packet to. Each is a sentence
--      shown to someone that is not true.
--
-- A draft is not a registration. It is the form's own scratchpad, and it gets
-- its own table, where it cannot be mistaken for one. testing_requests keeps
-- meaning exactly what it means today, so every status filter, payment guard
-- and queue read in the application is correct without being touched.
--
-- ── ONE DRAFT PER MEMBER, ENFORCED BY POSTGRES ──────────────────────────────
-- saveDigitalApplication's comments (src/app/(portal)/account/forms/actions.ts)
-- are explicit about why two drafts for one thing is a bug: both rows look
-- alike, the page cannot tell which one the member just typed into, and the
-- symptom is a saved draft that reads as EMPTY after a reload. The server
-- action here reuses the member's existing draft rather than inserting a
-- second one, exactly as that one does. The unique index below is the backstop
-- for the same rule, and it can be created with no risk at all because this
-- table starts empty — the same reasoning migration 075 sets out for
-- checkout_reservations.
--
-- ── WHAT IS IN `details` AND WHAT IS NOT ────────────────────────────────────
-- `details` holds only what the member typed, so the form can put it back:
-- names, email, phone, address, dates of birth, the exam and mode they picked,
-- the AZBBHE answer and reference, the accommodations they ticked. NOTHING is
-- trusted out of it. Every field is re-validated by createTestingRequest on
-- submit, exactly as it is for a member who never saved a draft, and the price
-- is resolved from the catalogue by /api/stripe/checkout as it is today. It is
-- a text buffer, not a source of truth — the same footing as the stored
-- selections in save-certification-sync.ts, which exist so the checkboxes can
-- be re-ticked and are recomputed from the database on every save.
--
-- The uploads are columns rather than `details` keys because they name real
-- objects in the private `member-documents` bucket, and because the submit
-- path copies them onto the new testing_requests row: a file the member
-- attached to a draft is attached to the registration that draft becomes.
--
-- ── NO EXISTING OBJECT IS CHANGED ───────────────────────────────────────────
-- This migration only adds, over a table that does not exist yet. It does not
-- touch testing_requests, its status CHECK, its columns, its indexes or its
-- policies; it does not touch payment_submissions, checkout_reservations or
-- any payment guard (056, 074 and 075 are untouched and still decide what may
-- be charged). Every statement is IF NOT EXISTS / OR REPLACE / DROP … IF
-- EXISTS, so the whole file is safe to re-run.

CREATE TABLE IF NOT EXISTS public.testing_request_drafts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Whose scratchpad. ON DELETE CASCADE because a draft that outlived its
  -- account would be unreachable form state nobody can finish or clear.
  member_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,

  -- What the member typed, as a JSON object. Re-validated on submit; never
  -- read as authority for anything (see the header).
  details              jsonb NOT NULL DEFAULT '{}'::jsonb
                         CHECK (jsonb_typeof(details) = 'object'),

  -- The AZBBHE approval-to-test letter, if one has been uploaded to the draft.
  -- Private bucket path + the member's own filename, the same pair
  -- testing_requests carries (migration 059).
  azbbhe_letter_path   text,
  azbbhe_letter_name   text,

  -- Supporting files uploaded to the draft: [{ name, path }, …], the same
  -- shape as testing_requests.supporting_documents.
  supporting_documents jsonb NOT NULL DEFAULT '[]'::jsonb
                         CHECK (jsonb_typeof(supporting_documents) = 'array'),

  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- THE rule: one draft per member. The server action reuses the existing row;
-- this makes a second one impossible however two tabs or two clicks interleave.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_testing_request_draft_per_member
  ON public.testing_request_drafts (member_id);

COMMENT ON TABLE public.testing_request_drafts IS
  'Unsubmitted /account/testing exam-registration form state, one row per member. Not a registration: a submitted registration is a public.testing_requests row, and this row is deleted when the draft becomes one. Nothing here is trusted — every field is re-validated on submit.';

ALTER TABLE public.testing_request_drafts ENABLE ROW LEVEL SECURITY;

-- Members may read their own draft and nothing else. There is deliberately no
-- member INSERT/UPDATE/DELETE policy and no admin policy: every write goes
-- through the server actions in src/app/(portal)/account/testing, which use the
-- service role and scope on member_id themselves, and staff have no business
-- reading a form a member has not submitted.
DROP POLICY IF EXISTS "members_read_own_testing_request_drafts" ON public.testing_request_drafts;
CREATE POLICY "members_read_own_testing_request_drafts" ON public.testing_request_drafts
  FOR SELECT USING (auth.uid() = member_id);

CREATE OR REPLACE FUNCTION public.touch_testing_request_draft()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_touch_testing_request_draft ON public.testing_request_drafts;
CREATE TRIGGER tr_touch_testing_request_draft
  BEFORE UPDATE ON public.testing_request_drafts
  FOR EACH ROW EXECUTE FUNCTION public.touch_testing_request_draft();

-- --- END 077_testing_registration_drafts.sql ---

-- BEGIN 078_handle_new_user_search_path.sql
-- Pins the signup trigger's search_path. SECURITY HARDENING, not a feature:
-- nothing in the portal waits on it, and the walkthrough works without it.
-- Safe to run at any time, and safe to re-run.
-- ---------------------------------------------------------------------------
-- 078 — Pin the signup trigger's search_path.
--
-- `public.handle_new_user()` is the trigger that runs on EVERY new account:
-- it creates the member's `profiles` row and their `notification_preferences`
-- row from the auth metadata. It is `SECURITY DEFINER`, so it executes with
-- the privileges of its owner rather than the signing-up user's — and it is
-- the only `SECURITY DEFINER` function in this directory that never set
-- `search_path`. All fifty others do (`002`, `009`, `025`, `034`, `048`,
-- `053`, `058`, `064`, `065`, `066`, `070`, `073`, `076`, …), so this is an
-- oversight carried forward unchanged through `001` → `006` → `007` → `021`
-- rather than a deliberate exception.
--
-- Why it matters: an unqualified name inside a `SECURITY DEFINER` body is
-- resolved against whatever `search_path` the CALLING session happens to
-- have. A schema earlier on that path can shadow `profiles` or
-- `notification_preferences`, and the shadowing object is then written — or
-- read — with the owner's privileges. Pinning the path removes the question.
-- Supabase's own database linter reports the same thing as
-- `function_search_path_mutable`.
--
-- WHAT THIS CHANGES: the `SET search_path` clause, and nothing else. The body
-- below is byte-for-byte the body from `021_signup_cert_numbers.sql` — same
-- columns, same `COALESCE(... 'applying')`, same `account_status` of
-- 'pending', same `ON CONFLICT ... DO NOTHING` on both inserts.
--
-- `ON CONFLICT (id) DO NOTHING` on `profiles` is deliberate and is preserved:
-- the 283 pre-created legacy accounts already hold a `profiles` row with
-- `account_status = 'approved'`, and that row must NOT be reset to 'pending'
-- when its owner signs up. Changing this clause would lock 283 real members
-- out of the portal behind the approval gate.
--
-- `public, pg_temp` rather than bare `public`: `pg_temp` is always searched
-- implicitly, so leaving it out does not remove it — naming it last puts it
-- after `public`, where a temporary table cannot shadow a real one. The same
-- two functions this repo added most recently use that form.
--
-- NOT APPLIED BY THIS COMMIT. The owner runs migrations; nothing here touches
-- the production database. Re-running it is safe: `CREATE OR REPLACE` on an
-- existing function with an unchanged signature, and no DDL on any table.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (
    id, email, first_name, last_name, phone, cert_status,
    account_status, submitted_cert_numbers
  )
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'first_name',
    NEW.raw_user_meta_data->>'last_name',
    NEW.raw_user_meta_data->>'phone',
    COALESCE(NEW.raw_user_meta_data->>'cert_status', 'applying'),
    'pending',
    NEW.raw_user_meta_data->>'cert_numbers'
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.notification_preferences (member_id)
  VALUES (NEW.id)
  ON CONFLICT (member_id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- --- END 078_handle_new_user_search_path.sql ---
