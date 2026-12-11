-- ============================================================================
-- ABCAC — APPLY MIGRATIONS 046 THROUGH 060 TO THE LIVE DATABASE
-- (replaces docs/ship/apply-046-048.sql, which covered only 046–048)
--
-- WHAT THIS DOES, IN PLAIN ENGLISH
--   Brings the live database up to date with the portal code. It adds safety
--   rules, member notifications, three small columns, upload limits and
--   automatic invoice numbers. It does not delete, rewrite or renumber any
--   existing member, credential, CEU, document or invoice record.
--
--   046  Members can no longer set their own CEU / document status, admin
--        notes or review date (new rows are forced to 'pending').
--   047  Removes the old database-side daily reminder schedule so reminders
--        are sent once (by the Vercel schedule), not twice.
--   048  In-portal notifications when staff decide something: document / CEU /
--        application status, name-change / verification / reciprocity outcome,
--        account approval, credential issued or renewed.
--   049  New column certifications.source_application_id (links an issued
--        credential to the application that earned it).
--   050  New column verification_requests.letter_path (where the generated
--        verification letter PDF is stored).
--   051  New column applications.testing_request_id (links a testing
--        accommodations packet to the exam registration it is for).
--   052  Notification to the applicant when an outside signer signs.
--   053  Once ABCAC has reviewed a CEU record or document, the member can no
--        longer edit or delete it (only 'pending' ones stay editable).
--   054  Upload limits enforced by storage itself: 10 MB, PDF / JPG / PNG only,
--        on the member-documents, ceu-certificates and name-change-docs buckets.
--   055  Invoice numbers are assigned by the database (INV-001000, INV-001001 …)
--        for NEW invoices that arrive without a number. Existing invoices keep
--        the numbers they have.
--   056  Staff tasks no longer have to be attached to a member.
--   057  Two new columns (payments.refunded_cents, invoices.refunded_cents) so
--        Stripe refunds and disputes can be recorded. Apply before registering
--        the refund / dispute webhook events in Stripe.
--   058  Closes two permission holes: members can now only read and update
--        their own profile (not delete and re-create it with a staff role),
--        and can only read their own applications (all saves already go
--        through the portal's server). NOTE: the old static pages under
--        /portal/index.html can no longer submit applications after this.
--   059  Adds a staff note to verification requests (the reason shown to the
--        member when a request is "not verified"); members cannot write it.
--   060  A deactivated account can no longer put itself back in the approval
--        queue; only staff can reactivate it.
--
-- HOW TO RUN
--   Supabase → SQL Editor → New query → paste this ENTIRE file → Run. Once.
--   It should finish in a few seconds (well under a minute).
--   The result table shown at the end is the VERIFY summary: every row should
--   say OK (rows marked "info" are just counts for your records).
--
-- SAFE TO RUN MORE THAN ONCE
--   Every statement checks before it changes anything ("if not exists",
--   "drop if exists then create", "create or replace"). It does not matter
--   which of 046–056 were already applied; running it again changes nothing.
--
-- IF ANYTHING ERRORS
--   STOP. Everything between BEGIN and COMMIT is one all-or-nothing unit, so an
--   error means NONE of it was applied and the database is exactly as it was.
--   Copy the full error text and send it on. Do NOT run parts of this file by
--   hand, and do not delete lines to "get past" the error.
--   One exception: if the error says "lock timeout", the database was simply
--   busy. Nothing was changed. Wait a minute and run the whole file again.
--
-- TECHNICAL NOTES (for whoever maintains this)
--   * Body = supabase/migrations/046 … 056 concatenated verbatim, in order.
--     Added by this bundle only: BEGIN/COMMIT, SET LOCAL lock_timeout, the
--     read-only PREFLIGHT block, banners, and the read-only VERIFY block.
--   * One transaction is correct here: every statement is transaction-safe
--     (no CREATE INDEX CONCURRENTLY, no VACUUM, no ALTER TYPE … ADD VALUE,
--     no ALTER SYSTEM; cron.unschedule is an ordinary function call that just
--     deletes a row from cron.job). The transaction also means that when this is
--     re-run after 053 is live, 046's older guard functions are never visible to
--     members before 053 re-replaces them a few lines later.
--   * Order matters: 053 redefines guard_ceu_write / guard_document_write that
--     046 creates (053 must come after 046); 051 needs testing_requests (038);
--     052 needs application_signer_requests (037); 048/052 need
--     create_notification() (034). PREFLIGHT checks all pre-046 prerequisites
--     and stops with a readable list if any is missing.
--   * Locks: brief exclusive locks on certifications, verification_requests,
--     applications, member_tasks, ceu_records, documents, invoices, profiles and
--     the request tables while columns/triggers are added. No table is
--     rewritten and no rows are scanned or backfilled, so they are held for
--     milliseconds. lock_timeout makes the script give up (changing nothing)
--     instead of queueing behind a long-running query and stalling the portal.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ############################################################################
-- PREFLIGHT (read-only) — everything 046–056 relies on from migrations 001–045
-- must already exist. If anything is missing this raises one clear error and
-- the whole script is rolled back with nothing changed.
-- ############################################################################
DO $preflight$
DECLARE
  r       RECORD;
  missing TEXT := '';
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      -- table,                               column,                 needed by
      ('public.ceu_records',                  'member_id',            '046/048/053'),
      ('public.ceu_records',                  'status',               '046/048/053'),
      ('public.ceu_records',                  'admin_notes',          '046/048'),
      ('public.ceu_records',                  'reviewed_at',          '046'),
      ('public.ceu_records',                  'course_name',          '048'),
      ('public.ceu_records',                  'hours',                '048'),
      ('public.documents',                    'member_id',            '046/048/053'),
      ('public.documents',                    'status',               '046/048/053'),
      ('public.documents',                    'admin_notes',          '046/048'),
      ('public.documents',                    'reviewed_at',          '046'),
      ('public.documents',                    'document_type',        '048'),
      ('public.documents',                    'file_name',            '048'),
      ('public.applications',                 'id',                   '049/051'),
      ('public.applications',                 'member_id',            '048'),
      ('public.applications',                 'status',               '048'),
      ('public.applications',                 'cert_type',            '048'),
      ('public.applications',                 'app_type',             '048'),
      ('public.applications',                 'admin_notes',          '048'),
      ('public.name_change_requests',         'member_id',            '048'),
      ('public.name_change_requests',         'status',               '048'),
      ('public.name_change_requests',         'admin_notes',          '048'),
      ('public.name_change_requests',         'new_name',             '048'),
      ('public.verification_requests',        'member_id',            '048'),
      ('public.verification_requests',        'status',               '048'),
      ('public.verification_requests',        'recipient_name',       '048'),
      ('public.reciprocity_requests',         'member_id',            '048'),
      ('public.reciprocity_requests',         'status',               '048'),
      ('public.reciprocity_requests',         'admin_notes',          '048 (added in 017)'),
      ('public.profiles',                     'account_status',       '048 (added in 007)'),
      ('public.profiles',                     'account_review_notes', '048 (added in 007)'),
      ('public.certifications',               'member_id',            '048'),
      ('public.certifications',               'status',               '048'),
      ('public.certifications',               'cert_type',            '048'),
      ('public.certifications',               'expiration_date',      '048'),
      ('public.application_signer_requests',  'member_id',            '052 (table from 037)'),
      ('public.application_signer_requests',  'status',               '052 (table from 037)'),
      ('public.application_signer_requests',  'signer_name',          '052 (table from 037)'),
      ('public.application_signer_requests',  'signer_role',          '052 (table from 037)'),
      ('public.testing_requests',             'id',                   '051 (table from 038)'),
      ('public.invoices',                     'invoice_number',       '055'),
      ('public.member_tasks',                 'member_id',            '056 (table from 027)'),
      ('storage.buckets',                     'file_size_limit',      '054'),
      ('storage.buckets',                     'allowed_mime_types',   '054')
    ) AS t(tbl, col, needed_by)
  LOOP
    IF to_regclass(r.tbl) IS NULL THEN
      missing := missing || E'\n  - table ' || r.tbl || ' (needed by ' || r.needed_by || ')';
    ELSIF NOT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass(r.tbl) AND attname = r.col AND attnum > 0 AND NOT attisdropped
    ) THEN
      missing := missing || E'\n  - column ' || r.tbl || '.' || r.col || ' (needed by ' || r.needed_by || ')';
    END IF;
  END LOOP;

  IF to_regprocedure('public.is_admin()') IS NULL THEN
    missing := missing || E'\n  - function public.is_admin() (from 002/025; needed by 046/053)';
  END IF;
  IF to_regprocedure('public.create_notification(uuid,text,text,text,text)') IS NULL THEN
    missing := missing || E'\n  - function public.create_notification(...) (from 034; needed by 048/052)';
  END IF;
  IF to_regprocedure('auth.role()') IS NULL THEN
    missing := missing || E'\n  - function auth.role() (Supabase built-in; needed by 046/053)';
  END IF;

  IF missing <> '' THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED - nothing was changed. An earlier migration (before 046) has not been applied. Missing:%', missing;
  END IF;
END
$preflight$;

-- ############################################################################
-- MIGRATION 046 — CEU + document write guards
-- Source: supabase/migrations/046_guard_ceu_document_writes.sql (verbatim)
-- ############################################################################
-- ABCAC — CEU RECORD + DOCUMENT WRITE GUARDS (hardening)
--
-- ceu_records and documents still carried the original single FOR ALL member
-- policy from 001 (members_own_ceu / members_own_docs) with no column guard, so
-- a signed-in member could UPDATE the decision columns on their OWN rows
-- (self-set status='approved', clear admin_notes, forge reviewed_at) straight
-- through PostgREST. Approved CEU hours drive the dashboard compliance KPI,
-- renewal readiness, and the reminder engine, so this is a workflow-integrity
-- gap — the same class 029 closed for applications and the request tables.
--
-- Fix: BEFORE INSERT/UPDATE guard triggers that pin the decision columns for
-- non-admin / non-service callers. Members can still insert their own CEU and
-- document rows (forced to 'pending') and edit their own descriptive fields.
-- Admin and service-role writes are untouched. Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. CEU RECORDS
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_ceu_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
  ELSE
    NEW.member_id   := OLD.member_id;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS tr_guard_ceu_write ON public.ceu_records;
CREATE TRIGGER tr_guard_ceu_write
  BEFORE INSERT OR UPDATE ON public.ceu_records
  FOR EACH ROW EXECUTE FUNCTION public.guard_ceu_write();

-- ───────────────────────────────────────────────────────────
-- 2. DOCUMENTS
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_document_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
  ELSE
    NEW.member_id   := OLD.member_id;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS tr_guard_document_write ON public.documents;
CREATE TRIGGER tr_guard_document_write
  BEFORE INSERT OR UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_write();

-- ############################################################################
-- MIGRATION 047 — retire the pg_cron reminder schedule
-- Source: supabase/migrations/047_retire_pg_cron_reminders.sql (verbatim)
-- ############################################################################
-- ABCAC — SINGLE REMINDER PATH (retire the pg_cron → Edge Function schedule)
--
-- Two reminder engines were scheduled for the same minute (14:00 UTC daily):
--   • pg_cron job `abcac-daily-reminders` (003) → supabase/functions/scheduled-reminders
--     — emails only, no dedupe log, and it auto-inserts a $150 renewal invoice.
--   • Vercel cron (vercel.json) → /api/cron/reminders → src/lib/reminders-runner.ts
--     — deduplicated via reminder_log, delivers in-portal messages AND email,
--     also covers document-request and task reminders.
-- Both were dormant only because Resend / Vault secrets were unset. The day
-- email goes live, members would receive every reminder twice.
--
-- The Vercel runner is the supported path. This migration removes the pg_cron
-- schedule so the Edge Function can never fire on its own. Idempotent; safe when
-- pg_cron is not installed or the job was never created.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'abcac-daily-reminders') THEN
      PERFORM cron.unschedule('abcac-daily-reminders');
    END IF;
  END IF;
END $$;

-- ############################################################################
-- MIGRATION 048 — decision notifications
-- Source: supabase/migrations/048_decision_notifications.sql (verbatim)
-- ############################################################################
-- ABCAC — DECISION NOTIFICATIONS (member sees what staff decided)
--
-- 034 fans out in-app notifications for NEW invoices, document requests, member
-- tasks, and staff messages. Nothing fired when staff DECIDED something: a
-- document or CEU approved/rejected, an application moved through review, a
-- name-change / verification / reciprocity request decided, an account
-- approved, or a credential issued. Members had to keep re-opening pages to
-- find out. These AFTER UPDATE/INSERT triggers close that loop using the same
-- create_notification() helper, so human-admin and automation writes behave
-- identically. Idempotent.

-- ── Documents: status change ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_document_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','rejected','needs_revision') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'documents',
      CASE NEW.status
        WHEN 'approved' THEN 'Document accepted: ' || COALESCE(NEW.document_type, NEW.file_name, 'document')
        WHEN 'rejected' THEN 'Document not accepted: ' || COALESCE(NEW.document_type, NEW.file_name, 'document')
        ELSE 'Document needs revision: ' || COALESCE(NEW.document_type, NEW.file_name, 'document')
      END,
      NEW.admin_notes,
      '/account/documents');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_document_status ON public.documents;
CREATE TRIGGER trg_notify_document_status AFTER UPDATE OF status ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_document_status();

-- ── CEU records: status change ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_ceu_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','rejected') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'certification',
      CASE NEW.status
        WHEN 'approved' THEN 'CEU approved: ' || COALESCE(NEW.course_name, 'course') || ' (' || COALESCE(NEW.hours::text, '?') || ' hrs)'
        ELSE 'CEU not approved: ' || COALESCE(NEW.course_name, 'course')
      END,
      NEW.admin_notes,
      '/account/ceus');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_ceu_status ON public.ceu_records;
CREATE TRIGGER trg_notify_ceu_status AFTER UPDATE OF status ON public.ceu_records
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_ceu_status();

-- ── Applications: review stages ─────────────────────────────────────────────
-- (The Stripe webhook already notifies on submitted → under_review after a fee.
--  This covers staff-driven moves and the final decision.)
CREATE OR REPLACE FUNCTION public.notify_on_application_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_label TEXT;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('under_review','approved','rejected') THEN
    v_label := COALESCE(NEW.cert_type, replace(COALESCE(NEW.app_type, 'application'), '_', ' '));
    PERFORM public.create_notification(
      NEW.member_id, 'application',
      CASE NEW.status
        WHEN 'under_review' THEN 'Application under review: ' || v_label
        WHEN 'approved'     THEN 'Application approved: ' || v_label
        ELSE                     'Application decision: ' || v_label
      END,
      COALESCE(NEW.admin_notes,
        CASE NEW.status
          WHEN 'under_review' THEN 'ABCAC staff are reviewing your packet.'
          WHEN 'approved'     THEN 'Congratulations — your application was approved.'
          ELSE                     'Your application was not approved. Open Application Status for the reviewer note.'
        END),
      '/account/applications');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_application_status ON public.applications;
CREATE TRIGGER trg_notify_application_status AFTER UPDATE OF status ON public.applications
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_application_status();

-- ── Name-change requests ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_name_change_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('completed','approved','rejected') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'general',
      CASE WHEN NEW.status = 'rejected' THEN 'Name change not approved' ELSE 'Name change completed' END,
      COALESCE(NEW.admin_notes,
        CASE WHEN NEW.status = 'rejected' THEN 'ABCAC could not approve this request. See Requests for details.'
             ELSE 'Your record now shows ' || COALESCE(NEW.new_name, 'your new name') || '.' END),
      '/account/requests#name-change');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_name_change_status ON public.name_change_requests;
CREATE TRIGGER trg_notify_name_change_status AFTER UPDATE OF status ON public.name_change_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_name_change_status();

-- ── Verification requests ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_verification_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('completed','rejected') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'certification',
      'Verification request ' || CASE WHEN NEW.status = 'rejected' THEN 'declined' ELSE 'completed' END,
      CASE WHEN NEW.status = 'rejected' THEN 'ABCAC could not complete this verification. See Requests for details.'
           ELSE 'ABCAC sent a certification verification to ' || COALESCE(NEW.recipient_name, 'the recipient') || '.' END,
      '/account/requests#verification');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_verification_status ON public.verification_requests;
CREATE TRIGGER trg_notify_verification_status AFTER UPDATE OF status ON public.verification_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_verification_status();

-- ── Reciprocity requests ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_reciprocity_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','completed','rejected','denied') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'certification',
      'Reciprocity request ' || CASE WHEN NEW.status IN ('rejected','denied') THEN 'not approved' ELSE 'approved' END,
      COALESCE(NEW.admin_notes,
        CASE WHEN NEW.status IN ('rejected','denied') THEN 'ABCAC could not approve this transfer. See Requests for details.'
             ELSE 'Your IC&RC reciprocity transfer was approved.' END),
      '/account/requests#reciprocity');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_reciprocity_status ON public.reciprocity_requests;
CREATE TRIGGER trg_notify_reciprocity_status AFTER UPDATE OF status ON public.reciprocity_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_reciprocity_status();

-- ── Account approval ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_account_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.account_status IS DISTINCT FROM OLD.account_status THEN
    IF NEW.account_status = 'approved' THEN
      PERFORM public.create_notification(NEW.id, 'general',
        'Your ABCAC account is approved',
        'Welcome — every part of the member portal is now open to you.',
        '/account');
    ELSIF NEW.account_status = 'rejected' THEN
      PERFORM public.create_notification(NEW.id, 'general',
        'Account review update',
        COALESCE(NEW.account_review_notes, 'ABCAC needs more information before approving your account.'),
        '/account/onboarding');
    END IF;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_account_status ON public.profiles;
CREATE TRIGGER trg_notify_account_status AFTER UPDATE OF account_status ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_account_status();

-- ── Credential issued / renewed ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_on_certification_issued() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.status = 'active' THEN
    PERFORM public.create_notification(NEW.member_id, 'certification',
      'Credential issued: ' || COALESCE(NEW.cert_type, 'ABCAC credential'),
      'Your certificate and wallet card are ready to download.',
      '/account/certifications');
  ELSIF TG_OP = 'UPDATE' AND NEW.expiration_date IS DISTINCT FROM OLD.expiration_date
        AND NEW.status = 'active' AND NEW.expiration_date > COALESCE(OLD.expiration_date, DATE '1900-01-01') THEN
    PERFORM public.create_notification(NEW.member_id, 'certification',
      'Credential renewed: ' || COALESCE(NEW.cert_type, 'ABCAC credential'),
      'New expiration date: ' || to_char(NEW.expiration_date, 'Mon DD, YYYY') || '. Your updated certificate is ready to download.',
      '/account/certifications');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_certification_issued ON public.certifications;
CREATE TRIGGER trg_notify_certification_issued AFTER INSERT OR UPDATE OF expiration_date, status ON public.certifications
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_certification_issued();

-- ############################################################################
-- MIGRATION 049 — certifications.source_application_id
-- Source: supabase/migrations/049_certification_source_application.sql (verbatim)
-- ############################################################################
-- ABCAC — link an issued certification back to the application that earned it.
--
-- Approving an initial or renewal application never created the credential;
-- staff had to separately remember to use "Issue a certification" with no
-- link back to which application it was for. This column lets the admin UI
-- surface "this approved application still needs its certificate issued" and
-- records the traceable link once it is. Nullable and additive — every
-- existing certification row is simply untagged (issued outside this flow,
-- e.g. the legacy-member import).

ALTER TABLE public.certifications
  ADD COLUMN IF NOT EXISTS source_application_id UUID REFERENCES public.applications(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_certifications_source_application
  ON public.certifications (source_application_id)
  WHERE source_application_id IS NOT NULL;

-- ############################################################################
-- MIGRATION 050 — verification_requests.letter_path
-- Source: supabase/migrations/050_verification_letter.sql (verbatim)
-- ############################################################################
-- ABCAC — verification decision letter storage path.
--
-- Deciding a verification request (Verified / Not Verified) today only sends
-- an inline-HTML email to the requester and updates the row's status — there
-- is no downloadable artifact, and a member-submitted request never notifies
-- the member themselves (only the third-party recipient/requester email).
-- This column records where the generated PDF letter was uploaded in the
-- existing private member-documents bucket, so the member can view/download
-- it from their own Requests page (mirrors name_change_requests.doc_path).
-- Nullable and additive: public (member-less) requests have no member folder
-- to store into, so letter_path stays null for those.

ALTER TABLE public.verification_requests
  ADD COLUMN IF NOT EXISTS letter_path TEXT;

-- ############################################################################
-- MIGRATION 051 — applications.testing_request_id
-- Source: supabase/migrations/051_testing_accommodations_link.sql (verbatim)
-- ############################################################################
-- ABCAC — link a "Testing Special Accommodations Request" application back to
-- the specific exam pre-registration (testing_requests row) it is for.
--
-- testing_requests already carries its own quick accommodations_requested /
-- accommodations_detail checkboxes, but the more formal, signed PDF
-- "Testing Special Accommodations Request" is filed separately through the
-- digital application packet flow (applications.app_type = 'testing_accommodations').
-- That packet had no link back to which exam registration it applies to, so
-- staff reviewing it could not tell which upcoming exam (or testing mode) the
-- request was for. Nullable and additive: every other app_type simply leaves
-- this column null.

ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS testing_request_id UUID REFERENCES public.testing_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_applications_testing_request
  ON public.applications (testing_request_id)
  WHERE testing_request_id IS NOT NULL;

-- ############################################################################
-- MIGRATION 052 — notify applicant when an outside signer signs
-- Source: supabase/migrations/052_notify_on_signer_signed.sql (verbatim)
-- ############################################################################
-- ABCAC — notify the applicant when an outside signer completes their section.
--
-- 048 closed the loop for staff decisions, but an applicant who invited a
-- supervisor/evaluator/reference to sign a section of their packet never
-- heard back when that signer actually completed it — they had to keep
-- reopening the workspace to check. Same create_notification() helper as 034/048.

CREATE OR REPLACE FUNCTION public.notify_on_signer_signed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'signed' AND OLD.status IS DISTINCT FROM 'signed' THEN
    PERFORM public.create_notification(
      NEW.member_id, 'application',
      'Signer completed: ' || COALESCE(NEW.signer_name, 'Your signer'),
      COALESCE(NEW.signer_name, 'Your signer') || ' (' || COALESCE(NEW.signer_role, 'signer') || ') signed their section of your application packet.',
      '/account/applications');
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_notify_signer_signed ON public.application_signer_requests;
CREATE TRIGGER trg_notify_signer_signed AFTER UPDATE OF status ON public.application_signer_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_signer_signed();

-- ############################################################################
-- MIGRATION 053 — lock CEU records + documents once reviewed (redefines 046 functions; must follow 046)
-- Source: supabase/migrations/053_ceu_document_edit_delete_guard.sql (verbatim)
-- ############################################################################
-- ABCAC — lock CEU records and documents once ABCAC has reviewed them.
--
-- 046 pinned the decision columns (status/admin_notes/reviewed_at) on UPDATE
-- so a member could not self-approve their own record. It did not stop a
-- member from editing an already-decided record's OWN descriptive fields
-- (course name, hours, file name...) after approval/rejection, and there was
-- no DELETE guard at all — a member could delete an approved CEU record or
-- an accepted document outright, undermining the review trail those drive
-- (renewal compliance math, application document checklists). The member
-- portal now offers edit/delete for these two record types, scoped to
-- 'pending' only; this migration makes that the enforced rule, not just a UI
-- convention, so a stale page or a direct API call cannot bypass it.

-- ───────────────────────────────────────────────────────────
-- 1. CEU RECORDS
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_ceu_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
  ELSE
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'This CEU record has already been reviewed and can no longer be changed.';
    END IF;
    NEW.member_id   := OLD.member_id;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_ceu_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This CEU record has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;
DROP TRIGGER IF EXISTS tr_guard_ceu_delete ON public.ceu_records;
CREATE TRIGGER tr_guard_ceu_delete
  BEFORE DELETE ON public.ceu_records
  FOR EACH ROW EXECUTE FUNCTION public.guard_ceu_delete();

-- ───────────────────────────────────────────────────────────
-- 2. DOCUMENTS
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_document_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
  ELSE
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'This document has already been reviewed and can no longer be changed.';
    END IF;
    NEW.member_id   := OLD.member_id;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_document_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This document has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;
DROP TRIGGER IF EXISTS tr_guard_document_delete ON public.documents;
CREATE TRIGGER tr_guard_document_delete
  BEFORE DELETE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_delete();

-- ############################################################################
-- MIGRATION 054 — storage upload limits
-- Source: supabase/migrations/054_storage_upload_limits.sql (verbatim)
-- ############################################################################
-- ABCAC — enforce upload size/type limits at the storage layer.
--
-- Every member upload form (certificates, CEU proof, name-change ID, paper
-- application packets, testing supporting documents) already checks file
-- size (10MB) and extension (PDF/JPG/PNG) in the browser before calling
-- supabase.storage.upload(). That check is client-side only — the storage
-- RLS policies only ever verified the destination folder matched the
-- uploader's own uid, never the file's size or type, so a modified or
-- scripted client could still push an oversized file or an arbitrary MIME
-- type into these buckets. Supabase Storage enforces file_size_limit and
-- allowed_mime_types server-side per bucket, so set the same 10MB / PDF-JPG-
-- PNG limits there as the actual, unbypassable rule.

UPDATE storage.buckets
SET file_size_limit = 10485760, -- 10MB, matches every upload form's client-side check
    allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png']
WHERE id IN ('member-documents', 'ceu-certificates', 'name-change-docs');

-- ############################################################################
-- MIGRATION 055 — sequential invoice numbers
-- Source: supabase/migrations/055_sequential_invoice_numbers.sql (verbatim)
-- ############################################################################
-- ABCAC — sequential invoice numbers.
--
-- Both invoice-creation entry points (the admin Create Invoice form and the
-- AI assistant's create_invoice tool) generated invoice_number client-side as
-- "INV-" + Date.now().toString(36) — not sequential, not guaranteed collision
-- free under concurrent creation, and not the kind of numbering a finance
-- office expects. A DB sequence + BEFORE INSERT trigger makes this atomic and
-- authoritative regardless of which caller creates the row, and callers no
-- longer need to compute or supply invoice_number at all.

CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq START WITH 1000;

CREATE OR REPLACE FUNCTION public.set_invoice_number()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR NEW.invoice_number = '' THEN
    NEW.invoice_number := 'INV-' || LPAD(nextval('public.invoice_number_seq')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_set_invoice_number ON public.invoices;
CREATE TRIGGER tr_set_invoice_number
  BEFORE INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.set_invoice_number();

-- ############################################################################
-- MIGRATION 056 — general (non-member) staff tasks
-- Source: supabase/migrations/056_general_staff_tasks.sql (verbatim)
-- ############################################################################
-- ABCAC — general (non-member) staff tasks in the AI Agent task queue.
--
-- member_tasks required member_id, so every task had to be attached to a
-- member — there was no way for staff to jot down an internal to-do ("renew
-- the SSL cert", "prep board meeting agenda") that isn't about any one
-- member. member_id becomes nullable so the Agent workspace's task queue can
-- hold both kinds side by side. RLS is unaffected: admin_all_member_tasks
-- already grants admins full access regardless of member_id, and the
-- member-visibility policy (auth.uid() = member_id) naturally never matches
-- a null member_id, so a general task is never exposed to any member.

ALTER TABLE public.member_tasks
  ALTER COLUMN member_id DROP NOT NULL;

-- ############################################################################
-- 057 — supabase/migrations/057_payment_refunds_disputes.sql
-- ############################################################################
-- ABCAC — refunds and disputes on Stripe payments.
--
-- The Stripe webhook now reflects charge.refunded and charge.dispute.* on the
-- matching `payments` row (and the linked admin-issued `invoices` row), so
-- Admin → Finance shows the truth instead of a payment that still reads "paid"
-- after the money went back. That needs one number per row: how much of the
-- charge has been refunded so far (Stripe reports it cumulatively, so partial
-- refunds simply raise it).
--
-- payments.status and invoices.status are free text in the repo schema. The
-- new values the webhook writes are:
--   payments: partially_refunded, refunded, disputed, dispute_lost,
--             failed (subscription renewal charge declined),
--             subscription_cancelled (zero-amount ledger entry)
--   invoices: partially_refunded, refunded, disputed, dispute_lost
--
-- The live DB carries pre-repo CHECK constraints the repo never declared (see
-- 044, 045). If one exists on either status column it would reject these
-- values, so drop it to match the repo schema. Both statements are no-ops
-- where no such constraint exists. Safe to re-run.

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;

-- ############################################################################
-- 058 — supabase/migrations/058_member_policy_hardening.sql
-- ############################################################################
-- ABCAC — MEMBER POLICY HARDENING (profiles, applications)
--
-- Two member policies from 001 are still FOR ALL, which grants INSERT and DELETE
-- as well as SELECT and UPDATE. The guard triggers added later (009/025 on
-- profiles, 029 on applications) cover UPDATE (and INSERT on applications) only,
-- which leaves two holes:
--
-- 1. profiles: tr_guard_profile_update is BEFORE UPDATE only. A signed-in member
--    could DELETE their own profile row and INSERT it again with
--    portal_role = 'superadmin' and account_status = 'approved'. Nothing pinned
--    those columns on INSERT.
--    Members never need to insert or delete a profile: the row is created by the
--    SECURITY DEFINER signup trigger, and every member write in the app is an
--    UPDATE.
--
-- 2. applications: guard_application_write pins status / reviewed_at /
--    admin_notes / est_completion, but not member_notes, and DELETE is open. A
--    member could rewrite or delete a packet after staff reviewed it, or insert
--    or edit a Certification Sync application whose stored plan (months charged,
--    target expiration date) they chose themselves.
--    Every member write to applications in the app goes through server actions
--    using the service role (account/forms/actions.ts,
--    account/certification-sync/save-certification-sync.ts), so members only
--    need SELECT.
--
-- Admin access is unchanged (admin_all_profiles / admin_all_applications, 002).
-- Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. PROFILES — members: read and update their own row, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_profile"        ON public.profiles;
DROP POLICY IF EXISTS "members_select_own_profile" ON public.profiles;
DROP POLICY IF EXISTS "members_update_own_profile" ON public.profiles;

CREATE POLICY "members_select_own_profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

CREATE POLICY "members_update_own_profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- ───────────────────────────────────────────────────────────
-- 2. APPLICATIONS — members: read their own rows, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_applications"        ON public.applications;
DROP POLICY IF EXISTS "members_select_own_applications" ON public.applications;

CREATE POLICY "members_select_own_applications" ON public.applications
  FOR SELECT USING (auth.uid() = member_id);

-- ############################################################################
-- 059 — supabase/migrations/059_verification_staff_note.sql
-- ############################################################################
-- ABCAC — staff note on verification requests.
--
-- Staff decide a verification request as Verified / Not Verified (015) and a
-- letter is generated (050), but there was nowhere to record WHY a request was
-- not verified. name_change_requests (001) and reciprocity_requests (017)
-- already carry a member-facing `admin_notes`; this adds the same column to
-- verification_requests so the reason can be entered in the admin Requests
-- queue and shown to the member as "Note from ABCAC" on their Requests page.
--
-- Additive and idempotent. The application code works before this migration is
-- applied (it never names the column in a select list and retries the decision
-- without the note if the column is missing).

-- 1. The column.
ALTER TABLE public.verification_requests
  ADD COLUMN IF NOT EXISTS admin_notes TEXT;

-- 2. Members must not be able to write the staff note on their own request.
--    Same function as 029, with admin_notes pinned alongside the other
--    decision columns.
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
    NEW.admin_notes         := NULL;
  ELSE
    NEW.status              := OLD.status;
    NEW.source              := OLD.source;
    NEW.verification_result := OLD.verification_result;
    NEW.verified_at         := OLD.verified_at;
    NEW.completed_at        := OLD.completed_at;
    NEW.admin_notes         := OLD.admin_notes;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS tr_guard_verification_write ON public.verification_requests;
CREATE TRIGGER tr_guard_verification_write
  BEFORE INSERT OR UPDATE ON public.verification_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_verification_write();

-- 3. Put the staff note in the member's in-app notification when a request is
--    declined (same pattern 048 uses for name-change and reciprocity).
CREATE OR REPLACE FUNCTION public.notify_on_verification_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('completed','rejected') THEN
    PERFORM public.create_notification(
      NEW.member_id, 'certification',
      'Verification request ' || CASE WHEN NEW.status = 'rejected' THEN 'declined' ELSE 'completed' END,
      CASE WHEN NEW.status = 'rejected'
             THEN COALESCE(NULLIF(btrim(NEW.admin_notes), ''), 'ABCAC could not complete this verification. See Requests for details.')
           ELSE 'ABCAC sent a certification verification to ' || COALESCE(NEW.recipient_name, 'the recipient') || '.' END,
      '/account/requests#verification');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_notify_verification_status ON public.verification_requests;
CREATE TRIGGER trg_notify_verification_status AFTER UPDATE OF status ON public.verification_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_verification_status();

-- ############################################################################
-- 060 — supabase/migrations/060_deactivated_account_sticky.sql
-- ############################################################################
-- ABCAC — a deactivated account stays deactivated.
--
-- Staff can deactivate a member account (account_status = 'deactivated', plus an
-- auth ban). The profile guard from 036 lets a member move their OWN status to
-- 'pending' so they can resubmit onboarding. With a still-valid session token a
-- deactivated member could use that to put themselves back in the approval
-- queue. This re-creates the 036 function unchanged except that the move to
-- 'pending' is refused when the current status is 'deactivated'.
--
-- Idempotent. The trigger itself (tr_guard_profile_update) is unchanged.

CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Superadmins and the service role may change anything, including portal_role.
  IF public.is_superadmin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Everyone else (incl. regular admins) may never change portal_role:
  -- only a superadmin can mint or demote admins.
  NEW.portal_role := OLD.portal_role;

  -- Admins keep their other powers (edit member fields, review queues).
  IF public.is_admin() THEN
    RETURN NEW;
  END IF;

  -- ── Member (non-admin) writes ──────────────────────────────────────────────
  -- Never self-writable: review fields, billing linkage, credential standing,
  -- and the account email (identity is synced from auth, not free-edited here).
  NEW.account_review_notes := OLD.account_review_notes;
  NEW.account_reviewed_at  := OLD.account_reviewed_at;
  NEW.stripe_customer_id   := OLD.stripe_customer_id;
  NEW.cert_status          := OLD.cert_status;
  NEW.email                := OLD.email;

  -- Legal name is editable during onboarding (pre-approval data entry) but
  -- locked once the account is approved — post-approval changes must go through
  -- the name_change_requests review workflow.
  IF OLD.account_status = 'approved' THEN
    NEW.first_name  := OLD.first_name;
    NEW.middle_name := OLD.middle_name;
    NEW.last_name   := OLD.last_name;
  END IF;

  -- A member may only move their OWN account_status to 'pending' (resubmission);
  -- they can never self-approve or self-reject, and a deactivated account
  -- stays deactivated until staff reactivate it.
  IF NEW.account_status IS DISTINCT FROM OLD.account_status
     AND (NEW.account_status <> 'pending' OR OLD.account_status = 'deactivated') THEN
    NEW.account_status := OLD.account_status;
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;

-- ============================================================================
-- VERIFY (read-only — changes nothing; safe to run as often as you like)
--
-- The queries below run after COMMIT. The SQL Editor shows the result of the
-- LAST query, which is the one-table SUMMARY (V12): every row should read OK.
-- V1–V11 are the same checks one at a time, with the expected answer written
-- next to each, for when a SUMMARY row says PROBLEM — highlight just that one
-- query and press Run to see the detail.
-- ============================================================================

-- V1. Triggers from 046/048/052/053/055 — EXPECT exactly 14 rows, all enabled = 'O':
--       ceu_records:                 tr_guard_ceu_write, tr_guard_ceu_delete, trg_notify_ceu_status
--       documents:                   tr_guard_document_write, tr_guard_document_delete, trg_notify_document_status
--       applications:                trg_notify_application_status
--       name_change_requests:        trg_notify_name_change_status
--       verification_requests:       trg_notify_verification_status
--       reciprocity_requests:        trg_notify_reciprocity_status
--       profiles:                    trg_notify_account_status
--       certifications:              trg_notify_certification_issued
--       application_signer_requests: trg_notify_signer_signed
--       invoices:                    tr_set_invoice_number
SELECT c.relname AS table_name, t.tgname, t.tgenabled AS enabled
FROM pg_trigger t
JOIN pg_class c     ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname = 'public'
  AND (c.relname, t.tgname) IN (
    ('ceu_records','tr_guard_ceu_write'), ('ceu_records','tr_guard_ceu_delete'), ('ceu_records','trg_notify_ceu_status'),
    ('documents','tr_guard_document_write'), ('documents','tr_guard_document_delete'), ('documents','trg_notify_document_status'),
    ('applications','trg_notify_application_status'),
    ('name_change_requests','trg_notify_name_change_status'),
    ('verification_requests','trg_notify_verification_status'),
    ('reciprocity_requests','trg_notify_reciprocity_status'),
    ('profiles','trg_notify_account_status'),
    ('certifications','trg_notify_certification_issued'),
    ('application_signer_requests','trg_notify_signer_signed'),
    ('invoices','tr_set_invoice_number'))
ORDER BY 1, 2;

-- V2. Functions behind those triggers — EXPECT 14 rows. The two rows
--     guard_ceu_write and guard_document_write must show is_053_version = true
--     (the "locked once reviewed" rule from 053, not the older 046 body).
SELECT p.proname,
       CASE WHEN p.proname IN ('guard_ceu_write','guard_document_write')
            THEN p.prosrc LIKE '%can no longer be changed%' END AS is_053_version
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('guard_ceu_write','guard_document_write','guard_ceu_delete','guard_document_delete',
                    'notify_on_document_status','notify_on_ceu_status','notify_on_application_status',
                    'notify_on_name_change_status','notify_on_verification_status','notify_on_reciprocity_status',
                    'notify_on_account_status','notify_on_certification_issued','notify_on_signer_signed',
                    'set_invoice_number')
ORDER BY 1;

-- V3. Old pg_cron reminder job is gone (047) — EXPECT reminder_jobs = 0.
--     (Written so it also returns 0, not an error, when pg_cron is not installed.)
SELECT CASE WHEN to_regclass('cron.job') IS NULL THEN 0
            ELSE (xpath('/row/n/text()', query_to_xml(
                   'SELECT count(*) AS n FROM cron.job WHERE jobname = ''abcac-daily-reminders''',
                   false, true, '')))[1]::text::int
       END AS reminder_jobs;

-- V4. New columns from 049 / 050 / 051 — EXPECT exactly 3 rows:
--       applications.testing_request_id          uuid  nullable
--       certifications.source_application_id     uuid  nullable
--       verification_requests.letter_path        text  nullable
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('certifications','source_application_id'),
                                    ('verification_requests','letter_path'),
                                    ('applications','testing_request_id'))
ORDER BY 1, 2;

-- V5. Foreign keys + indexes for 049 / 051 — EXPECT 2 foreign-key rows
--     (certifications → applications, applications → testing_requests, both
--     ON DELETE SET NULL) and 2 index rows
--     (idx_certifications_source_application, idx_applications_testing_request).
SELECT 'foreign key' AS kind, conrelid::regclass::text AS on_table, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'f'
  AND ((conrelid = to_regclass('public.certifications') AND confrelid = to_regclass('public.applications')
        AND pg_get_constraintdef(oid) LIKE '%(source_application_id)%')
    OR (conrelid = to_regclass('public.applications')   AND confrelid = to_regclass('public.testing_requests')
        AND pg_get_constraintdef(oid) LIKE '%(testing_request_id)%'))
UNION ALL
SELECT 'index', tablename, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN ('idx_certifications_source_application','idx_applications_testing_request')
ORDER BY 1, 2;

-- V6. Every public table has row-level security on — EXPECT no rows.
SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity;

-- V7. Storage upload limits (054) — EXPECT 3 rows (ceu-certificates,
--     member-documents, name-change-docs), each with file_size_limit = 10485760
--     and allowed_mime_types = {application/pdf,image/jpeg,image/png}.
--     Fewer than 3 rows means a bucket does not exist at all.
SELECT id, file_size_limit, allowed_mime_types
FROM storage.buckets
WHERE id IN ('member-documents','ceu-certificates','name-change-docs')
ORDER BY 1;

-- V8. Invoice-number mechanism (055) — EXPECT 1 row with:
--       start_value = 1000
--       next_number >= 1000   (1000 until the first automatic invoice is created;
--                              it only ever goes up, and re-running this file
--                              never resets it)
--       trigger_present = true
--       authenticated_can_use = true and service_role_can_use = true
--         (if either is false, creating an invoice from the admin screen or the
--          automations will fail with "permission denied for sequence" — report it)
SELECT s.start_value,
       COALESCE(s.last_value + 1, s.start_value) AS next_number,
       EXISTS (SELECT 1 FROM pg_trigger
               WHERE tgname = 'tr_set_invoice_number' AND tgrelid = to_regclass('public.invoices')) AS trigger_present,
       has_sequence_privilege('authenticated', quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename), 'USAGE') AS authenticated_can_use,
       has_sequence_privilege('service_role',  quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename), 'USAGE') AS service_role_can_use
FROM pg_sequences s
WHERE s.schemaname = 'public' AND s.sequencename = 'invoice_number_seq';

-- V9. No existing invoice already holds a number the sequence has yet to hand
--     out — EXPECT no rows. (Existing invoices were numbered INV-<letters and
--     digits> by the app, which cannot clash with INV-001000-style numbers; a
--     row here means one was typed in by hand in the new style and a future
--     automatic invoice would be refused as a duplicate — report it.)
SELECT i.invoice_number
FROM public.invoices i
WHERE CASE WHEN i.invoice_number ~ '^INV-[0-9]{1,15}$'
           THEN substring(i.invoice_number FROM 5)::bigint END >=
      (SELECT COALESCE(s.last_value + 1, s.start_value) FROM pg_sequences s
       WHERE s.schemaname = 'public' AND s.sequencename = 'invoice_number_seq');

-- V10. General staff tasks (056) — EXPECT 1 row: member_id, is_nullable = YES.
SELECT column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'member_tasks' AND column_name = 'member_id';

-- V10b. Refund columns (057) and member policies (058).
--   EXPECT 2 rows from the first query (invoices.refunded_cents, payments.refunded_cents).
--   EXPECT exactly these 3 rows from the second query, and NO row named
--   members_own_profile or members_own_applications:
--     applications | members_select_own_applications | SELECT
--     profiles     | members_select_own_profile      | SELECT
--     profiles     | members_update_own_profile      | UPDATE
SELECT table_name, column_name FROM information_schema.columns
WHERE table_schema = 'public' AND column_name = 'refunded_cents'
  AND table_name IN ('payments','invoices') ORDER BY 1;

SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('profiles','applications')
  AND policyname LIKE 'members%' ORDER BY 1, 2;

-- V10c. Verification staff note (059) and deactivation guard (060).
--   EXPECT 1 row from the first query (verification_requests.admin_notes).
--   EXPECT sticky_deactivation = true from the second query.
SELECT table_name, column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'verification_requests' AND column_name = 'admin_notes';

SELECT pg_get_functiondef('public.guard_profile_update()'::regprocedure) LIKE '%OLD.account_status = ''deactivated''%' AS sticky_deactivation;

-- V11. Launch population (information only — there is no "right" answer; note
--      the numbers): approved accounts with an active credential.
SELECT
  (SELECT count(*) FROM public.profiles WHERE account_status = 'approved')                 AS approved_accounts,
  (SELECT count(*) FROM public.profiles WHERE account_status <> 'approved')                AS pending_accounts,
  (SELECT count(*) FROM public.certifications WHERE status = 'active')                     AS active_credentials,
  (SELECT count(*) FROM public.legacy_members WHERE claimed_by IS NOT NULL AND invited_at IS NULL) AS created_not_yet_emailed,
  (SELECT count(*) FROM public.legacy_members WHERE status = 'review')                     AS roster_needing_review,
  (SELECT count(*) FROM public.cert_schedules)                                             AS credential_schedules_seeded;

-- V12. SUMMARY — this is the table you see after pressing Run.
--      EXPECT: 11 rows with result = OK, then 6 rows with result = info.
--      Any row that says PROBLEM: stop and send that row (and the matching
--      V-query's output above) on. Do not try to fix it by hand.
WITH checks(n, what, expected, actual) AS (
  SELECT 1, '046-055: guard / notification / invoice triggers present and enabled', '14',
         (SELECT count(*)::text FROM pg_trigger t
          JOIN pg_class c      ON c.oid = t.tgrelid
          JOIN pg_namespace ns ON ns.oid = c.relnamespace
          WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND ns.nspname = 'public'
            AND (c.relname, t.tgname) IN (
              ('ceu_records','tr_guard_ceu_write'), ('ceu_records','tr_guard_ceu_delete'), ('ceu_records','trg_notify_ceu_status'),
              ('documents','tr_guard_document_write'), ('documents','tr_guard_document_delete'), ('documents','trg_notify_document_status'),
              ('applications','trg_notify_application_status'),
              ('name_change_requests','trg_notify_name_change_status'),
              ('verification_requests','trg_notify_verification_status'),
              ('reciprocity_requests','trg_notify_reciprocity_status'),
              ('profiles','trg_notify_account_status'),
              ('certifications','trg_notify_certification_issued'),
              ('application_signer_requests','trg_notify_signer_signed'),
              ('invoices','tr_set_invoice_number')))
  UNION ALL
  SELECT 2, '046-055: trigger functions present', '14',
         (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
          WHERE ns.nspname = 'public'
            AND p.proname IN ('guard_ceu_write','guard_document_write','guard_ceu_delete','guard_document_delete',
                              'notify_on_document_status','notify_on_ceu_status','notify_on_application_status',
                              'notify_on_name_change_status','notify_on_verification_status','notify_on_reciprocity_status',
                              'notify_on_account_status','notify_on_certification_issued','notify_on_signer_signed',
                              'set_invoice_number'))
  UNION ALL
  SELECT 3, '053: CEU + document guards are the "locked once reviewed" version', '2',
         (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
          WHERE ns.nspname = 'public' AND p.proname IN ('guard_ceu_write','guard_document_write')
            AND p.prosrc LIKE '%can no longer be changed%')
  UNION ALL
  SELECT 4, '047: old pg_cron reminder job removed', '0',
         (CASE WHEN to_regclass('cron.job') IS NULL THEN 0
               ELSE (xpath('/row/n/text()', query_to_xml(
                      'SELECT count(*) AS n FROM cron.job WHERE jobname = ''abcac-daily-reminders''',
                      false, true, '')))[1]::text::int
          END)::text
  UNION ALL
  SELECT 5, '049/050/051: new columns present', '3',
         (SELECT count(*)::text FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (table_name, column_name) IN (('certifications','source_application_id'),
                                              ('verification_requests','letter_path'),
                                              ('applications','testing_request_id')))
  UNION ALL
  SELECT 6, '049/051: lookup indexes present', '2',
         (SELECT count(*)::text FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN ('idx_certifications_source_application','idx_applications_testing_request'))
  UNION ALL
  SELECT 7, 'Public tables WITHOUT row-level security', '0',
         (SELECT count(*)::text FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
          WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity)
  UNION ALL
  SELECT 8, '054: buckets limited to 10 MB and PDF/JPG/PNG', '3',
         (SELECT count(*)::text FROM storage.buckets
          WHERE id IN ('member-documents','ceu-certificates','name-change-docs')
            AND file_size_limit = 10485760
            AND allowed_mime_types = ARRAY['application/pdf','image/jpeg','image/png'])
  UNION ALL
  SELECT 9, '055: invoice sequence exists and app roles may use it', '1',
         (SELECT count(*)::text FROM pg_sequences s
          WHERE s.schemaname = 'public' AND s.sequencename = 'invoice_number_seq'
            AND has_sequence_privilege('authenticated', quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename), 'USAGE')
            AND has_sequence_privilege('service_role',  quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename), 'USAGE'))
  UNION ALL
  SELECT 10, '055: existing invoices that would clash with a future automatic number', '0',
         (SELECT count(*)::text FROM public.invoices i
          WHERE CASE WHEN i.invoice_number ~ '^INV-[0-9]{1,15}$'
                     THEN substring(i.invoice_number FROM 5)::bigint END >=
                (SELECT COALESCE(s.last_value + 1, s.start_value) FROM pg_sequences s
                 WHERE s.schemaname = 'public' AND s.sequencename = 'invoice_number_seq'))
  UNION ALL
  SELECT 11, '056: member_tasks.member_id is optional', 'YES',
         (SELECT is_nullable::text FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'member_tasks' AND column_name = 'member_id')
  UNION ALL
  SELECT 12, 'Launch population: approved accounts', NULL,
         (SELECT count(*)::text FROM public.profiles WHERE account_status = 'approved')
  UNION ALL
  SELECT 13, 'Launch population: accounts not yet approved', NULL,
         (SELECT count(*)::text FROM public.profiles WHERE account_status <> 'approved')
  UNION ALL
  SELECT 14, 'Launch population: active credentials', NULL,
         (SELECT count(*)::text FROM public.certifications WHERE status = 'active')
  UNION ALL
  SELECT 15, 'Launch population: accounts created but not yet emailed', NULL,
         (SELECT count(*)::text FROM public.legacy_members WHERE claimed_by IS NOT NULL AND invited_at IS NULL)
  UNION ALL
  SELECT 16, 'Launch population: roster rows still needing review', NULL,
         (SELECT count(*)::text FROM public.legacy_members WHERE status = 'review')
  UNION ALL
  SELECT 17, 'Launch population: credential schedules seeded', NULL,
         (SELECT count(*)::text FROM public.cert_schedules)
)
SELECT n AS "check",
       what,
       COALESCE(expected, '(any)') AS expected,
       COALESCE(actual, '(missing)') AS actual,
       CASE WHEN expected IS NULL THEN 'info'
            WHEN actual IS NOT DISTINCT FROM expected THEN 'OK'
            ELSE 'PROBLEM' END AS result
FROM checks
ORDER BY n;
