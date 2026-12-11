-- ============================================================================
-- ABCAC — APPLY MIGRATIONS 046 THROUGH 068 TO THE LIVE DATABASE
-- (replaces the earlier apply-046-048 / -060 / -061 / -064 / -065 / -066 / -067 scripts, which are removed)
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
--   058  Closes three permission holes: members can now only read and update
--        their own profile (not delete and re-create it with a staff role),
--        can only read their own applications (all saves already go through
--        the portal's server), and can only read their own credentials (the
--        original database's rule that let a member add a credential row
--        themselves is removed). NOTE: the old static pages under
--        /portal/index.html can no longer submit applications after this.
--   059  Adds a staff note to verification requests (the reason shown to the
--        member when a request is "not verified"); members cannot write it.
--        Also removes an old rule that would have refused a "not verified"
--        decision outright.
--   060  A deactivated account can no longer put itself back in the approval
--        queue; only staff can reactivate it.
--   061  Contact-form inbox: staff can mark a message handled or reopen it
--        (two new columns on contact_messages). Members can no longer change
--        where their verification letter points.
--   062  The public directory and "verify a credential" pages list only
--        people whose account is approved. A deactivated, rejected or
--        still-pending account no longer shows as an active counselor.
--   063  Removes seven old rules left over from the original database that
--        would refuse things the portal does today (board / workshop / testing
--        applications, document labels, "approved" documents, "revoked"
--        credentials, completed name changes, and so on). Members can still
--        read their requests and file new ones, but can no longer delete or
--        rewrite a verification, name-change or reciprocity request, and a
--        new reciprocity request always starts as pending. Members
--        can no longer delete an uploaded file directly from storage (deleting
--        a not-yet-reviewed document on the Documents page still works).
--   064  One automation run per workflow and record, so the scheduled sweep
--        and "Run sweep now" cannot both act on the same item. If duplicate
--        runs already exist the index is skipped with a notice (not an error).
--   065  A reciprocity request a member files always starts with the right
--        payment state: an out-of-Arizona transfer starts as "unpaid" with the
--        $150 fee, anything else as "no fee". A member can no longer file an
--        outbound transfer that looks fee-free to staff.
--   066  Deleting a user account (Supabase → Authentication → Delete user) no
--        longer fails with "Database error deleting user" when that member
--        has a reviewed CEU record or reviewed document. A member still
--        cannot delete a reviewed CEU record or document themselves.
--   067  The limits on how often one visitor may use the contact form, the
--        verification form, the public look-ups and the assistant are now
--        counted in the database, so they hold across all servers. Adds one
--        new, empty table (rate_limit_hits) that only the server can use; it
--        stores no IP address or name, and old rows are deleted every day.
--   068  Once a member has submitted an application, the paper packet they
--        uploaded for it can no longer be changed or deleted by them (before,
--        only the portal's own pages refused this; the database now does too),
--        and the packet of a draft cannot be deleted out from under it. A
--        member can also no longer point one of their document records at a
--        different stored file. Staff are not affected.
--
-- HOW TO RUN
--   Supabase → SQL Editor → New query → paste this ENTIRE file → Run. Once.
--   It should finish in a few seconds (well under a minute).
--   The result table shown at the end is the VERIFY summary: every row should
--   say OK (rows marked "info" are just counts for your records; if the last
--   row, 38, is not 0, copy that row and send it on — nothing is broken).
--
-- SAFE TO RUN MORE THAN ONCE
--   Every statement checks before it changes anything ("if not exists",
--   "drop if exists then create", "create or replace"). It does not matter
--   which of 046–068 were already applied; running it again changes nothing.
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
--   * Body = supabase/migrations/046 … 068 concatenated verbatim, in order.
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
--     create_notification() (034); 061 redefines guard_verification_write that
--     059 redefines (061 must come after 059); 065 redefines
--     guard_reciprocity_write that 063 redefines (065 must come after 063); 066
--     redefines guard_ceu_delete / guard_document_delete that 053 creates
--     (066 must come after 053). 067 depends on nothing: it only creates a new
--     table and two functions. 068 redefines guard_document_write (053) and
--     guard_document_delete (066), so it must come after both; it reads
--     applications.member_notes (005) and relies on 058 (members cannot write
--     applications).
--     PREFLIGHT checks all pre-046
--     prerequisites and stops with a readable list if any is missing. It also
--     checks the two older tables only the VERIFY block reads (legacy_members
--     from 042/043, cert_schedules from 016): without that, a database missing
--     042/043 had everything committed and THEN showed "relation
--     public.legacy_members does not exist" from VERIFY, which reads like a
--     failed run (found in the 2026-12-11 dry run, 07-migration-dry-run.md).
--   * Proven on a local PostgreSQL 16 before being handed over: first run,
--     second run (idempotent), and on a database shaped like the original
--     pre-repo schema. See docs/ship/07-migration-dry-run.md.
--   * 063 drops one policy on storage.objects. If the SQL Editor role may not
--     alter storage policies on this project, that one statement turns into a
--     NOTICE instead of an error and summary row 26 reads PROBLEM; everything
--     else is still applied. Remove the policy under Storage → Policies then.
--   * Locks: brief exclusive locks on certifications, verification_requests,
--     applications, member_tasks, ceu_records, documents, invoices, payments,
--     profiles, contact_messages, supervision_records, storage.objects and the
--     request tables while columns /
--     triggers / policies are added. No table is
--     rewritten and no rows are scanned or backfilled, so they are held for
--     milliseconds. lock_timeout makes the script give up (changing nothing)
--     instead of queueing behind a long-running query and stalling the portal.
--     067 touches no existing table. 068 replaces two functions only.
--   * 064 skips its unique index (NOTICE, not an error) when duplicate
--     automation runs already exist. Summary row 29 makes that visible: it
--     reads PROBLEM with the number of duplicate pairs. Everything else is
--     still applied; resolve the duplicates and run this file again.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ############################################################################
-- PREFLIGHT (read-only) — everything 046–068 relies on from migrations 001–045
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
      ('storage.buckets',                     'allowed_mime_types',   '054'),
      ('public.payments',                     'status',               '057 (table from 004)'),
      ('public.invoices',                     'status',               '057'),
      ('public.verification_requests',        'source',               '059/061 (added in 015)'),
      ('public.verification_requests',        'verification_result',  '059/061 (added in 015)'),
      ('public.verification_requests',        'verified_at',          '059/061 (added in 015)'),
      ('public.verification_requests',        'completed_at',         '059/061'),
      ('public.profiles',                     'portal_role',          '060'),
      ('public.profiles',                     'account_reviewed_at',  '060 (added in 007)'),
      ('public.profiles',                     'stripe_customer_id',   '060 (added in 011)'),
      ('public.profiles',                     'cert_status',          '060'),
      ('public.profiles',                     'middle_name',          '060'),
      ('public.contact_messages',             'id',                   '061 (table from 004)'),
      ('public.profiles',                     'directory_opt_out',    '062 (added in 035)'),
      ('public.certifications',               'cert_number',          '062'),
      ('public.certifications',               'issued_date',          '062'),
      ('public.supervision_records',          'status',               '063'),
      ('public.name_change_requests',         'reason',               '063'),
      ('public.reciprocity_requests',         'direction',            '063 (added in 017)'),
      ('public.reciprocity_requests',         'reviewed_by',          '063 (added in 017)'),
      ('public.reciprocity_requests',         'decided_at',           '063 (added in 017)'),
      ('public.reciprocity_requests',         'payment_status',       '063/065 (added in 017)'),
      ('public.reciprocity_requests',         'fee_cents',            '065 (added in 017)'),
      ('public.reciprocity_requests',         'stripe_session_id',    '065 (added in 017)'),
      ('public.documents',                    'file_path',            '068'),
      ('public.documents',                    'related_cert',         '068'),
      ('public.documents',                    'file_size_kb',         '068'),
      ('public.documents',                    'uploaded_at',          '068'),
      ('public.applications',                 'member_notes',         '068 (added in 005)'),
      -- Read by the VERIFY block after COMMIT (and by the portal). Checked here so
      -- that VERIFY can never stop with an error after the changes are committed.
      ('public.legacy_members',               'claimed_by',           'the VERIFY summary and the portal (table from 042)'),
      ('public.legacy_members',               'invited_at',           'the VERIFY summary and the portal (table from 042)'),
      ('public.legacy_members',               'status',               'the VERIFY summary and the portal (added in 043)'),
      ('public.cert_schedules',               'id',                   'the VERIFY summary and the portal (table from 016)')
    ) AS t(tbl, col, needed_by)
  LOOP
    IF to_regclass(r.tbl) IS NULL THEN
      -- one line per missing table, however many of its columns are listed above
      IF position(E'\n  - table ' || r.tbl || ' (' IN missing) = 0 THEN
        missing := missing || E'\n  - table ' || r.tbl || ' (needed by ' || r.needed_by || ')';
      END IF;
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
  IF to_regprocedure('public.is_superadmin()') IS NULL THEN
    missing := missing || E'\n  - function public.is_superadmin() (from 025; needed by 060)';
  END IF;
  IF to_regclass('public.directory_credentials') IS NULL THEN
    missing := missing || E'\n  - view public.directory_credentials (from 035; replaced by 062)';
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
-- 3. PRE-REPO POLICY NAMES. The live database was first built from the original
--    static-portal schema, whose member policies are named "member_…" (singular),
--    not the "members_…" names 001 uses. 036 documents one of them
--    (member_update_own_profile) as verified live. Dropping only the 001 names
--    therefore leaves the original policies in place there, and two of those are
--    FOR ALL:
--      member_all_own_applications  — keeps hole 2 above open after this migration
--      member_all_own_certs         — 013 dropped "members_own_certs" for exactly
--                                     this reason, but not this name, so on such a
--                                     database a member can still INSERT a
--                                     fabricated active credential
--    Both were reproduced in a local dry run (docs/ship/07-migration-dry-run.md).
--    They are dropped here by name. DROP POLICY IF EXISTS is a no-op on a
--    database that never had them, and members keep read access through the
--    SELECT policies created below / in 013.
--
-- Admin access is unchanged (admin_all_profiles / admin_all_applications /
-- admin_all_certs, 002). Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. PROFILES — members: read and update their own row, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_profile"        ON public.profiles;
DROP POLICY IF EXISTS "member_select_own_profile"  ON public.profiles;  -- pre-repo name
DROP POLICY IF EXISTS "member_update_own_profile"  ON public.profiles;  -- pre-repo name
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
DROP POLICY IF EXISTS "member_all_own_applications"     ON public.applications;  -- pre-repo name
DROP POLICY IF EXISTS "members_select_own_applications" ON public.applications;

CREATE POLICY "members_select_own_applications" ON public.applications
  FOR SELECT USING (auth.uid() = member_id);

-- ───────────────────────────────────────────────────────────
-- 3. CERTIFICATIONS — members: read their own rows, nothing else (013's rule,
--    applied to the pre-repo policy name as well)
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_certs"    ON public.certifications;
DROP POLICY IF EXISTS "member_all_own_certs" ON public.certifications;  -- pre-repo name
DROP POLICY IF EXISTS "members_read_certs"   ON public.certifications;

CREATE POLICY "members_read_certs" ON public.certifications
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

-- 1b. A "Not Verified" decision is stored as status = 'rejected' (015,
--     decide-verification.ts, the set_verification_result automation). The repo
--     schema treats verification_requests.status as free text, but the pre-repo
--     schema the live database was first built from declared
--       CHECK (status IN ('pending','sent','completed'))
--     which rejects that value — the decision this note belongs to would fail
--     with "violates check constraint" (reproduced in the local dry run,
--     docs/ship/07-migration-dry-run.md). Same class as 044 / 045 / 057: drop it
--     to match the repo schema. No-op where the constraint does not exist.
ALTER TABLE public.verification_requests
  DROP CONSTRAINT IF EXISTS verification_requests_status_check;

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

-- ############################################################################
-- 061 — supabase/migrations/061_contact_inbox_and_letter_guard.sql
-- ############################################################################
-- ABCAC — contact inbox "handled" state + pin verification letter_path.
--
-- 1. contact_messages (004) had no way to record that a submission was dealt
--    with, and staff could only read it. Adds handled_at / handled_by and a
--    staff UPDATE policy so the admin Inbox can mark a message handled or
--    reopen it. Inserts still come from the contact API with the service-role
--    key; members and anonymous visitors still have no access to the table.
--
-- 2. guard_verification_write() (029, 059) pins the decision columns of a
--    verification request against member writes but not letter_path (050), so
--    a member could point their own request at any storage path. letter_path
--    is now pinned with the rest. Staff and the service role (which stores the
--    generated letter) are unaffected.
--
-- Additive and idempotent. The application works before this migration is
-- applied: the Inbox selects `*` and reports a clear error if the handled
-- columns are missing.

-- 1a. Handled state.
ALTER TABLE public.contact_messages
  ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS handled_by UUID REFERENCES public.profiles(id);

CREATE INDEX IF NOT EXISTS idx_contact_messages_handled_at
  ON public.contact_messages (handled_at);

-- 1b. Staff may update (existing policy "admin_read_contact" is SELECT only).
DROP POLICY IF EXISTS "admin_update_contact" ON public.contact_messages;
CREATE POLICY "admin_update_contact" ON public.contact_messages
  FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 2. Same function as 059, with letter_path pinned alongside the other
--    staff-owned columns. The trigger itself (tr_guard_verification_write) is
--    unchanged and already points at this function.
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
    NEW.letter_path         := NULL;
  ELSE
    NEW.status              := OLD.status;
    NEW.source              := OLD.source;
    NEW.verification_result := OLD.verification_result;
    NEW.verified_at         := OLD.verified_at;
    NEW.completed_at        := OLD.completed_at;
    NEW.admin_notes         := OLD.admin_notes;
    NEW.letter_path         := OLD.letter_path;
  END IF;
  RETURN NEW;
END; $$;

-- ############################################################################
-- 062 — supabase/migrations/062_directory_public_safety.sql
-- ############################################################################
-- ABCAC — public directory / verification: only approved accounts are listed.
--
-- The `directory_credentials` view (035) is what the public /directory and
-- /verify pages read, as anon. It filtered on the credential (status = 'active',
-- has a number) and on the member's opt-out, but NOT on the account itself, so:
--
--   * a DEACTIVATED account (profiles.account_status = 'deactivated', set by
--     staff — deactivation does not touch the certifications rows) kept showing
--     as an active, verified counselor;
--   * an account sent back as REJECTED, or still PENDING review, was listed as
--     soon as it held any `active` certifications row (legacy import, or a
--     credential issued/activated before the account decision).
--
-- This re-creates the view with the same columns, in the same order, adding
-- `account_status = 'approved'`. Pending / expired / revoked certifications rows
-- stay excluded by `c.status = 'active'`. A row that is still `active` after its
-- expiration date stays in the view on purpose: nothing flips status to
-- 'expired' automatically, and the public pages label such a credential
-- "Expired" from expiration_date (src/lib/directory.ts → publicStatus).
--
-- Only safe columns are projected (no email / phone / address / DOB / SSN /
-- notes / member id). `security_barrier` keeps caller-supplied filters from
-- being evaluated against rows the WHERE clause excludes.
--
-- Idempotent. No data change.

CREATE OR REPLACE VIEW public.directory_credentials
WITH (security_barrier = true) AS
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
    AND p.account_status = 'approved'
    AND p.directory_opt_out = false
    AND c.cert_number IS NOT NULL
    AND btrim(c.cert_number) <> ''
    AND btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) <> '';

-- Public read: the view's projection is the safety boundary. Re-stated so the
-- grant is exactly SELECT for these two roles and nothing wider.
REVOKE ALL ON public.directory_credentials FROM anon, authenticated;
GRANT SELECT ON public.directory_credentials TO anon, authenticated;

-- ############################################################################
-- 063 — supabase/migrations/063_legacy_constraints_and_request_deletes.sql
-- ############################################################################
-- ABCAC — leftover rules from the original database, and request rows members
-- could still delete or rewrite.
--
-- Background (docs/ship/07-migration-dry-run.md): the live database was first
-- built from the original static-portal schema, not from 001. That schema
-- declared CHECK constraints the repo never did, and named its member policies
-- "member_…" where 001 uses "members_…". 044, 045, 057 and 059 each removed one
-- such constraint after it refused a value the portal writes; 058 removed the
-- policies that kept two closed holes open. This migration finishes the job.
--
-- Everything here is DROP … IF EXISTS / DROP-then-CREATE, so it is a no-op on a
-- database that never had the old objects, and safe to re-run.
--
-- ───────────────────────────────────────────────────────────
-- 1. PRE-REPO CHECK CONSTRAINTS
-- ───────────────────────────────────────────────────────────
-- Each constraint of the original schema was compared with the values the
-- current application code writes to that column.
--
-- DROPPED — the app writes a value the constraint refuses:
--
--   applications_app_type_check
--       allows initial_certification, renewal, reciprocity, name_change,
--       verification, cert_sync.
--       The app files "initial", "board_member", "ceu_workshop" and
--       "testing_accommodations" (src/lib/form-library.ts → account/forms/actions.ts).
--   documents_document_type_check
--       allows eight fixed labels.
--       The app writes "<workflow title> Paper Packet", "Certification
--       Synchronization Request", "Uploaded via assistant", and lets the member
--       retype the label of a pending document (components/account/document-actions.tsx).
--   documents_status_check
--       allows pending, under_review, accepted, rejected.
--       Staff review writes "approved" and "needs_revision"
--       (admin/documents/review-submission.ts; 048 notifies on both).
--   certifications_status_check
--       allows active, expired, suspended, pending, inactive.
--       Staff can set "revoked" (components/admin/member-cert-manage.tsx →
--       admin/members/[id]/cert-actions.ts).
--   name_change_requests_status_check
--       allows pending, approved, rejected.
--       An approved request is stored as "completed" (admin/requests/decide-request.ts,
--       automation registry apply_name_change; 048 notifies on 'completed').
--   name_change_requests_reason_check
--       allows Marriage, Divorce, Court Order, Other.
--       The portal form offers exactly those four, but the member assistant
--       stores the member's own wording as the reason (lib/assistant/member-tools.ts).
--   supervision_records_status_check
--       allows active, completed, terminated.
--       The staff form also offers "pending" and "cancelled"
--       (components/admin/member-supervision-manage.tsx).
--
-- KEPT — every value the app writes is allowed, so the rule only guards against
-- bad data (listed so nobody has to redo this comparison):
--
--   applications_status_check           app writes draft, submitted, under_review,
--                                       approved, rejected; all allowed.
--   ceu_records_category_check          app list (CEU_CATEGORIES) is identical:
--                                       General, Ethics, Cultural Diversity, HIV/AIDS.
--   ceu_records_status_check            app writes pending, approved, rejected.
--   ceu_records_hours_check             hours > 0; the app validates the same.
--   reciprocity_requests_direction_check  app writes out_of_az, into_az.
--   reciprocity_requests_status_check   app writes pending, completed, rejected.
--   invoices_amount_cents_check         amount_cents > 0; the app never creates a
--                                       zero-amount invoice.
--
-- If a kept rule ever does refuse a write, the error names the constraint and
-- the fix is one more DROP CONSTRAINT IF EXISTS line here.

ALTER TABLE public.applications         DROP CONSTRAINT IF EXISTS applications_app_type_check;
ALTER TABLE public.documents            DROP CONSTRAINT IF EXISTS documents_document_type_check;
ALTER TABLE public.documents            DROP CONSTRAINT IF EXISTS documents_status_check;
ALTER TABLE public.certifications       DROP CONSTRAINT IF EXISTS certifications_status_check;
ALTER TABLE public.name_change_requests DROP CONSTRAINT IF EXISTS name_change_requests_status_check;
ALTER TABLE public.name_change_requests DROP CONSTRAINT IF EXISTS name_change_requests_reason_check;
ALTER TABLE public.supervision_records  DROP CONSTRAINT IF EXISTS supervision_records_status_check;

-- ───────────────────────────────────────────────────────────
-- 2. REQUESTS — members: read their own rows and file new ones, nothing else
-- ───────────────────────────────────────────────────────────
-- verification_requests, name_change_requests and reciprocity_requests still
-- carried one FOR ALL member policy each (001 name, or the pre-repo name). The
-- guard triggers (029, 017, 059, 061) pin the decision columns on INSERT and
-- UPDATE, but nothing guards DELETE, so a member could delete a request ABCAC
-- had already decided — and with it the record of the decision, the staff note
-- and the link to the generated letter. UPDATE also let them rewrite the
-- descriptive fields (recipient, new name, destination) of a decided request.
--
-- The app never updates or deletes these rows as the member: the portal forms
-- (components/portal-forms.tsx) and the member assistant only INSERT, and the
-- Requests page only reads. Every later change (decision, payment status,
-- letter) is made by staff or the service role. So members get SELECT and
-- INSERT only. The reciprocity form does INSERT … RETURNING id, which the
-- SELECT policy covers. A member who filed a request by mistake asks ABCAC to
-- decline it.
--
-- Admin access is unchanged (admin_all_verifications / admin_all_name_change /
-- admin_all_reciprocity). The INSERT guards force status = 'pending' (for
-- reciprocity only after 2b below).

-- verification_requests
DROP POLICY IF EXISTS "members_own_verifications"          ON public.verification_requests;  -- 001
DROP POLICY IF EXISTS "member_all_own_verification"        ON public.verification_requests;  -- pre-repo
DROP POLICY IF EXISTS "members_select_own_verifications"   ON public.verification_requests;
DROP POLICY IF EXISTS "members_insert_own_verifications"   ON public.verification_requests;
CREATE POLICY "members_select_own_verifications" ON public.verification_requests
  FOR SELECT USING (auth.uid() = member_id);
CREATE POLICY "members_insert_own_verifications" ON public.verification_requests
  FOR INSERT WITH CHECK (auth.uid() = member_id);

-- name_change_requests
DROP POLICY IF EXISTS "members_own_name_change"            ON public.name_change_requests;  -- 001
DROP POLICY IF EXISTS "member_all_own_name_change"         ON public.name_change_requests;  -- pre-repo
DROP POLICY IF EXISTS "members_select_own_name_change"     ON public.name_change_requests;
DROP POLICY IF EXISTS "members_insert_own_name_change"     ON public.name_change_requests;
CREATE POLICY "members_select_own_name_change" ON public.name_change_requests
  FOR SELECT USING (auth.uid() = member_id);
CREATE POLICY "members_insert_own_name_change" ON public.name_change_requests
  FOR INSERT WITH CHECK (auth.uid() = member_id);

-- reciprocity_requests
DROP POLICY IF EXISTS "members_own_reciprocity"            ON public.reciprocity_requests;  -- 001 / 017
DROP POLICY IF EXISTS "member_all_own_reciprocity"         ON public.reciprocity_requests;  -- pre-repo
DROP POLICY IF EXISTS "members_select_own_reciprocity"     ON public.reciprocity_requests;
DROP POLICY IF EXISTS "members_insert_own_reciprocity"     ON public.reciprocity_requests;
CREATE POLICY "members_select_own_reciprocity" ON public.reciprocity_requests
  FOR SELECT USING (auth.uid() = member_id);
CREATE POLICY "members_insert_own_reciprocity" ON public.reciprocity_requests
  FOR INSERT WITH CHECK (auth.uid() = member_id);

-- 2b. A member could file a reciprocity request that was already "decided".
--     guard_reciprocity_write (017) pins the decision columns for members, but
--     on INSERT it only defaulted the status:
--       NEW.status := COALESCE(NEW.status, 'pending');
--     so a member posting status = 'completed' straight to the API got a
--     request that reads as completed by ABCAC (reproduced in the dry run).
--     The verification and name-change guards (029) already force 'pending';
--     this makes reciprocity do the same. The function is otherwise exactly
--     the 017 body; the trigger (tr_guard_reciprocity_write) is unchanged.
CREATE OR REPLACE FUNCTION public.guard_reciprocity_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Admins and the service role may write anything (admin decisions, webhook).
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Member write: pin identity + the decision/payment-authority columns.
  NEW.member_id := auth.uid();

  IF TG_OP = 'INSERT' THEN
    -- A new member request is always pending and unreviewed.
    NEW.status        := 'pending';
    NEW.reviewed_at   := NULL;
    NEW.reviewed_by   := NULL;
    NEW.decided_at    := NULL;
    NEW.admin_notes   := NULL;
    -- Members cannot self-mark a fee as paid (only the Stripe webhook /
    -- service role may set payment_status='paid').
    IF NEW.payment_status = 'paid' THEN
      NEW.payment_status := 'unpaid';
    END IF;
  ELSE
    -- On member UPDATE, never let decision columns drift from their old values.
    NEW.status        := OLD.status;
    NEW.reviewed_at   := OLD.reviewed_at;
    NEW.reviewed_by   := OLD.reviewed_by;
    NEW.decided_at    := OLD.decided_at;
    NEW.admin_notes   := OLD.admin_notes;
    -- Members may not transition payment_status to 'paid' themselves.
    IF NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid' THEN
      NEW.payment_status := OLD.payment_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ───────────────────────────────────────────────────────────
-- 3. STORAGE — members cannot delete files from member-documents directly
-- ───────────────────────────────────────────────────────────
-- The pre-repo storage migration created "member_delete_own_docs" (DELETE on
-- the member's own folder of the member-documents bucket). No repo migration
-- has such a policy, and the app does not rely on it: a member deleting a
-- pending document goes through the server action
-- account/documents/actions.ts, which deletes the row as the member (so RLS and
-- the 053 "pending only" trigger decide) and then removes the file with the
-- service role. With the old policy a member could call storage.remove()
-- themselves and delete the file behind a document ABCAC had already reviewed,
-- leaving a locked record that points at nothing.
--
-- Wrapped so that a project where this role may not alter storage policies
-- gets a notice instead of an error (the VERIFY block of the apply script
-- reports whether the policy is still there).
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "member_delete_own_docs" ON storage.objects;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE '063: could not drop storage policy member_delete_own_docs (insufficient privilege); remove it under Storage > Policies';
END $$;

-- ############################################################################
-- 064 — supabase/migrations/064_automation_run_uniqueness.sql
-- ############################################################################
-- 064_automation_run_uniqueness.sql
--
-- One automation run per (workflow, entity) — enforced by the database.
--
-- WHY
--   The automation sweep (src/lib/automation/sweep.ts) decides "already
--   processed" by reading automation_runs for (workflow, entity_id) and then
--   calling dispatch(), which inserts the run row and only afterwards executes
--   the action. That read-then-insert is not atomic: when the daily cron sweep
--   and a staff member's "Run sweep now" overlap, both can pass the read and
--   both can act on the same entity (two reminder emails, two reply emails,
--   two attempts at the same write).
--
--   dispatch() already refuses to act when it cannot record the run
--   (`run_not_recorded`: "no run row -> no write"). A unique index therefore
--   turns the overlap into: first insert wins and acts, second insert is
--   rejected and does nothing. No application change is needed for safety.
--
-- WHAT
--   A partial UNIQUE index on exactly the key the code already dedups on:
--   (workflow, entity_id). Deliberately NOT covered:
--     * entity_id IS NULL — the reminders bridge mirrors every delivered
--       reminder as a run with no entity id (its own key is reminder_log).
--     * workflow = 'invoice_generation' — its dedup is a rolling time window
--       (one run per certification per renewal cycle, see
--       sweepInvoiceGeneration), so the same certification legitimately gets a
--       new run every cycle. A rolling window cannot be expressed as a unique
--       index; that workflow keeps its existing guard (the create_invoice
--       executor refuses a second unpaid invoice for the same certification).
--
-- EXISTING DATA
--   Nothing is deleted or rewritten. If duplicates already exist the index is
--   NOT created and a NOTICE lists how many keys are affected; resolve them by
--   hand (keep the run that acted) and re-run this migration.
--
-- Idempotent: safe to run any number of times.

DO $$
DECLARE
  duplicate_keys INTEGER;
BEGIN
  IF to_regclass('public.automation_runs') IS NULL THEN
    RAISE NOTICE '064: public.automation_runs does not exist (migration 031 not applied) - nothing to do.';
    RETURN;
  END IF;

  IF to_regclass('public.uq_automation_runs_workflow_entity') IS NOT NULL THEN
    RAISE NOTICE '064: uq_automation_runs_workflow_entity already exists - nothing to do.';
    RETURN;
  END IF;

  SELECT count(*) INTO duplicate_keys
  FROM (
    SELECT 1
    FROM public.automation_runs
    WHERE entity_id IS NOT NULL
      AND workflow <> 'invoice_generation'
    GROUP BY workflow, entity_id
    HAVING count(*) > 1
  ) AS dup;

  IF duplicate_keys > 0 THEN
    RAISE NOTICE '064: % (workflow, entity_id) pair(s) already have more than one automation run. The unique index was NOT created and no row was changed. List them with: SELECT workflow, entity_id, count(*) FROM public.automation_runs WHERE entity_id IS NOT NULL AND workflow <> ''invoice_generation'' GROUP BY 1, 2 HAVING count(*) > 1; - resolve them, then re-run this migration.', duplicate_keys;
    RETURN;
  END IF;

  EXECUTE $ddl$
    CREATE UNIQUE INDEX uq_automation_runs_workflow_entity
      ON public.automation_runs (workflow, entity_id)
      WHERE entity_id IS NOT NULL AND workflow <> 'invoice_generation'
  $ddl$;

  EXECUTE $ddl$
    COMMENT ON INDEX public.uq_automation_runs_workflow_entity IS
      'One automation run per (workflow, entity): the sweep dedup key (src/lib/automation/sweep.ts). Excludes entity-less runs (reminders bridge) and invoice_generation (deduped per renewal window). Migration 064.'
  $ddl$;

  RAISE NOTICE '064: created uq_automation_runs_workflow_entity.';
END
$$;

-- ############################################################################
-- 065 — supabase/migrations/065_reciprocity_insert_payment_pin.sql
-- ############################################################################
-- ABCAC — a member-filed reciprocity request cannot arrive looking fee-free.
--
-- WHY
--   guard_reciprocity_write (017, last redefined in 063) pins the decision
--   columns of a member INSERT, but for the payment columns it only did:
--       IF NEW.payment_status = 'paid' THEN NEW.payment_status := 'unpaid'; END IF;
--   So a member posting straight to the API with
--       direction = 'out_of_az', payment_status = 'none', fee_cents = 0
--   got an outbound transfer request that reads as "no fee due" to staff
--   (the admin requests queue and the reciprocity automation both read
--   payment_status / fee_cents from the row). The same member could also
--   pre-fill stripe_session_id.
--
-- WHAT
--   On a member INSERT the payment columns are now set by the database to
--   exactly what the portal's own insert sends (src/components/portal-forms.tsx
--   ReciprocityForm, src/lib/assistant/member-tools.ts):
--       out_of_az        -> payment_status 'unpaid', fee_cents 15000
--       anything else    -> payment_status 'none',   fee_cents 0
--       stripe_session_id -> NULL (only the Stripe webhook, as the service
--                            role, records a session id)
--   15000 is the IC&RC reciprocity transfer fee ($150, catalog slug
--   icrc-reciprocity-transfer) — the same figure the admin queue falls back
--   to. The amount actually charged is always read from the catalog by the
--   checkout / offline-payment code, never from this column; if the fee ever
--   changes, change this number in a new migration.
--
--   Everything else is the 063 body unchanged: same SECURITY DEFINER,
--   search_path, admin / service_role bypass and UPDATE branch. The trigger
--   (tr_guard_reciprocity_write, 017) is unchanged. The legitimate portal
--   insert already sends these exact values, so it behaves as before.
--
-- Idempotent: CREATE OR REPLACE only; safe to run any number of times.

CREATE OR REPLACE FUNCTION public.guard_reciprocity_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Admins and the service role may write anything (admin decisions, webhook).
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Member write: pin identity + the decision/payment-authority columns.
  NEW.member_id := auth.uid();

  IF TG_OP = 'INSERT' THEN
    -- A new member request is always pending and unreviewed.
    NEW.status        := 'pending';
    NEW.reviewed_at   := NULL;
    NEW.reviewed_by   := NULL;
    NEW.decided_at    := NULL;
    NEW.admin_notes   := NULL;
    -- The payment columns are decided here, not by the caller: an outbound
    -- transfer always starts with its fee owed, anything else carries no fee.
    -- (Only the Stripe webhook / staff may later set payment_status='paid'.)
    IF NEW.direction = 'out_of_az' THEN
      NEW.payment_status := 'unpaid';
      NEW.fee_cents      := 15000;
    ELSE
      NEW.payment_status := 'none';
      NEW.fee_cents      := 0;
    END IF;
    NEW.stripe_session_id := NULL;
  ELSE
    -- On member UPDATE, never let decision columns drift from their old values.
    NEW.status        := OLD.status;
    NEW.reviewed_at   := OLD.reviewed_at;
    NEW.reviewed_by   := OLD.reviewed_by;
    NEW.decided_at    := OLD.decided_at;
    NEW.admin_notes   := OLD.admin_notes;
    -- Members may not transition payment_status to 'paid' themselves.
    IF NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid' THEN
      NEW.payment_status := OLD.payment_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ############################################################################
-- 066 — supabase/migrations/066_delete_guards_allow_cascade.sql
-- ############################################################################
-- ABCAC — let the clean-up that follows a deleted account through the
-- CEU / document delete guards.
--
-- WHY
--   053 added guard_ceu_delete and guard_document_delete: a member may delete
--   their own CEU record or document only while it is still 'pending'. Both
--   guards let an admin and the service role through, and refuse everyone
--   else once the row has been reviewed.
--
--   "Everyone else" turned out to include the database's own clean-up.
--   Deleting a user (Supabase dashboard "Delete user", or
--   auth.admin.deleteUser) deletes the auth.users row; profiles follows by
--   ON DELETE CASCADE, and ceu_records / documents follow profiles the same
--   way. That cascade runs as supabase_auth_admin with no request JWT, so
--   is_admin() is false and auth.role() is NULL, the guard raised
--       This CEU record has already been reviewed and can no longer be deleted.
--   and the whole user deletion failed with "Database error deleting user"
--   for any member with a reviewed CEU record or reviewed document.
--
-- WHAT
--   Both guards now also let the delete through when BOTH of these hold:
--     1. pg_trigger_depth() > 1 — the DELETE was issued from inside another
--        trigger (the foreign-key cascade), not by a statement a client sent.
--        A DELETE a member sends through the API reaches this guard at
--        depth 1, so the rule below can never apply to it.
--     2. the profile that owns the row no longer exists. During the cascade
--        the profiles row is already gone when its children are removed; at
--        any other time the foreign key (member_id -> profiles.id) guarantees
--        it is there.
--   Either test alone would do today. Together they do not depend on which
--   other tables happen to cascade or what other triggers exist: the only
--   rows this lets go are rows whose owner has just been deleted, which the
--   foreign key would not allow to remain anyway. A member cannot produce
--   that state — profiles has no DELETE policy for members (only
--   admin_all_profiles), and nothing a member can write to deletes from
--   profiles, ceu_records or documents.
--
--   Everything else is the 053 body unchanged: same SECURITY DEFINER,
--   search_path, admin / service_role bypass, messages, and the same
--   triggers (tr_guard_ceu_delete, tr_guard_document_delete — not recreated
--   here). A member's direct delete of a reviewed record is still refused; a
--   member's delete of a pending record still works.
--
-- Safe to run more than once (CREATE OR REPLACE only; no data is changed).

CREATE OR REPLACE FUNCTION public.guard_ceu_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This CEU record has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_document_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This document has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;

-- ############################################################################
-- 067 — supabase/migrations/067_rate_limit_hits.sql
-- ############################################################################
-- 067_rate_limit_hits.sql
--
-- Durable rate limiting for the public endpoints and the assistant.
--
-- WHY
--   The per-IP limits on POST /api/contact, POST /api/verification, the
--   /verify and /directory lookups (src/lib/public-rate-limit.ts) and the
--   per-caller limit on POST /api/assistant (src/lib/assistant/rate-limit.ts)
--   were counted in memory, per serverless instance. On Vercel a burst is
--   spread over many instances and every cold start begins at zero, so the
--   real limit was "N per instance", not "N per caller".
--
-- WHAT
--   * public.rate_limit_hits — one row per (bucket, key, fixed window) with a
--     counter. `key` is a SHA-256 hash made by the server
--     (src/lib/durable-rate-limit.ts); no IP address or user id is stored.
--   * public.rate_limit_hit(bucket, key, window_seconds) — counts one request
--     in the current window and returns the new count, in ONE atomic
--     INSERT … ON CONFLICT DO UPDATE, so two instances can never both read
--     "1". When it opens a new window it also deletes that bucket + key's
--     older windows. Windows are aligned to the clock of the database
--     (floor(epoch / window_seconds)), so every instance agrees on them.
--     The caller must use one window length per bucket name (the server puts
--     the length in the name, e.g. "contact:60s"): the clean-up treats every
--     earlier row of the same bucket + key as expired.
--   * public.rate_limit_purge() — deletes every row whose window started more
--     than two days ago (the longest window is one day) and returns how many.
--     Called once a day from the existing Vercel cron route
--     (/api/cron/reminders). pg_cron is deliberately not used: 047 retired
--     the only pg_cron schedule and the Vercel cron is the supported path.
--
-- WHO MAY USE IT
--   Only the server (service_role). The table has row-level security ON and
--   NO policy, and every privilege is revoked from anon / authenticated, so a
--   browser can neither read nor write it. Both functions are SECURITY DEFINER
--   with a pinned search_path and EXECUTE is granted to service_role only.
--
-- The portal keeps working without this migration: when the function is
-- missing or slow the server falls back to the in-memory counters.
--
-- Idempotent: safe to run any number of times. Nothing existing is changed.

CREATE TABLE IF NOT EXISTS public.rate_limit_hits (
  bucket       TEXT        NOT NULL,
  key          TEXT        NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  count        INTEGER     NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, key, window_start)
);

COMMENT ON TABLE public.rate_limit_hits IS
  'Fixed-window request counters for rate limiting. key is a SHA-256 hash (no IP address or user id is stored). Server only: RLS on, no policies. Migration 067.';

-- The daily purge deletes by age alone.
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_window_start
  ON public.rate_limit_hits (window_start);

ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;

-- No policy on purpose: with RLS on and no policy, anon / authenticated can
-- reach no row. The revoke takes away the table privileges as well.
REVOKE ALL ON TABLE public.rate_limit_hits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_bucket         TEXT,
  p_key            TEXT,
  p_window_seconds INTEGER
)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
BEGIN
  IF p_bucket IS NULL OR p_bucket = '' OR length(p_bucket) > 64
     OR p_key IS NULL OR p_key = '' OR length(p_key) > 128
     OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'rate_limit_hit: invalid bucket, key or window';
  END IF;

  v_window_start := to_timestamp(
    floor(extract(epoch FROM clock_timestamp()) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.rate_limit_hits AS h (bucket, key, window_start, count)
  VALUES (p_bucket, p_key, v_window_start, 1)
  ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = h.count + 1
  RETURNING h.count INTO v_count;

  -- First request of a new window: drop this caller's finished windows.
  IF v_count = 1 THEN
    DELETE FROM public.rate_limit_hits
    WHERE bucket = p_bucket AND key = p_key AND window_start < v_window_start;
  END IF;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.rate_limit_purge()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  DELETE FROM public.rate_limit_hits
  WHERE window_start < now() - INTERVAL '2 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rate_limit_purge()                  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.rate_limit_purge()                  TO service_role;

-- ############################################################################
-- 068 — supabase/migrations/068_document_packet_lock.sql
-- ############################################################################
-- ABCAC — lock an application's paper packet in the database, and pin the
-- file a document row points at.
--
-- WHY
--   A paper packet uploaded for an application (or a Certification Sync
--   request) is stored twice: as a row in `documents`, and as
--   "paperDocumentPath" inside the application's member_notes JSON. The
--   application locks the moment it leaves 'draft' (members can only read
--   applications since 058; every save goes through the portal's server, which
--   refuses to rewrite a submitted packet). The portal's Documents page follows
--   the same rule (account/documents/packet-lock.ts + actions.ts): a document
--   that is part of a submitted application's packet cannot be renamed or
--   deleted, and the packet of a draft cannot be deleted.
--
--   The database did not follow it. A member's policy on documents is FOR ALL
--   on their own rows (members_own_docs; member_all_own_docs on a database
--   built from the original schema), and guard_document_write /
--   guard_document_delete (053, 066) only looked at the document's own status.
--   A packet is still 'pending' while ABCAC reviews the application, so with
--   their own sign-in and a direct API call a member could
--     * DELETE the documents row of a packet they had already submitted, or
--     * UPDATE it (document_type, file_name, and file_path — pointing the row
--       at a different stored file than the one they submitted),
--   hollowing out or swapping a packet that staff are reviewing.
--
-- WHAT (for a signed-in member; staff and the server are not affected)
--   1. A document whose file_path appears in the member_notes of one of the
--      SAME member's applications is that application's packet.
--        * application status is anything but 'draft' (submitted, under
--          review, decided …): the row can be neither changed nor deleted.
--        * application is still a 'draft': the row cannot be deleted (the
--          draft would point at nothing; a replacement is uploaded from the
--          application, which stores a new row and re-points the draft). Its
--          label can still be changed, as on the Documents page.
--      The match is the one packet-lock.ts makes: the trimmed file_path is
--      looked for as plain text inside member_notes (position(), not LIKE, so
--      % and _ in a file name mean nothing). It is deliberately not narrowed
--      to the JSON key "paperDocumentPath": member_notes is free text for some
--      application types and is not guaranteed to parse, the app does not
--      narrow it either, and a second, stricter rule here would let the two
--      disagree. A false lock would need one of the member's own application
--      notes to contain the full stored path of an unrelated file of theirs
--      (paths start with the member's id and carry an upload timestamp); and
--      if it ever happened the row is merely kept, never lost.
--      A member cannot unlock a packet by other means: they cannot write
--      applications (058), and file_path is pinned below.
--   2. On every member UPDATE of a document, only the label (document_type)
--      can change — that is the one column the portal's member update sends
--      (updateOwnDocumentType). id, member_id, related_cert, file_name,
--      file_path, file_size_kb and uploaded_at keep their stored values, as
--      status / admin_notes / reviewed_at already did (046). A member can no
--      longer repoint a document at another stored file, on any row.
--   Member INSERTs are untouched (the application workspace, the Documents
--   page, Certification Sync and the assistant all insert rows; none of them
--   updates or deletes one from the browser).
--
--   Everything else is the current body unchanged (053 for
--   guard_document_write, 066 for guard_document_delete): same SECURITY
--   DEFINER, search_path, admin / service_role bypass, the 066 rule that lets
--   the clean-up after a deleted account through (checked BEFORE the packet
--   rule, so deleting a user with a submitted packet still works), the same
--   "already been reviewed" messages, and the same triggers
--   (tr_guard_document_write, tr_guard_document_delete — not recreated here).
--   SECURITY DEFINER is what lets the guards read applications regardless of
--   the caller's policies.
--
-- Safe to run more than once (CREATE OR REPLACE only; no data is changed).

CREATE OR REPLACE FUNCTION public.guard_document_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_path TEXT;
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
    -- Part of the packet of an application that has left 'draft' (see header).
    v_path := btrim(COALESCE(OLD.file_path, ''), E' \t\n\r\f\v');
    IF v_path <> '' AND EXISTS (
         SELECT 1 FROM public.applications a
         WHERE a.member_id = OLD.member_id
           AND a.status IS DISTINCT FROM 'draft'
           AND a.member_notes IS NOT NULL
           AND position(v_path IN a.member_notes) > 0) THEN
      RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be changed.';
    END IF;
    -- A member may change the label (document_type) only.
    NEW.id           := OLD.id;
    NEW.member_id    := OLD.member_id;
    NEW.related_cert := OLD.related_cert;
    NEW.file_name    := OLD.file_name;
    NEW.file_path    := OLD.file_path;
    NEW.file_size_kb := OLD.file_size_kb;
    NEW.uploaded_at  := OLD.uploaded_at;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_document_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_path   TEXT;
  v_locked BOOLEAN;
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This document has already been reviewed and can no longer be deleted.';
  END IF;
  -- Part of an application's packet (see header): never deletable by the
  -- member. When several applications refer to the file, a submitted one wins.
  v_path := btrim(COALESCE(OLD.file_path, ''), E' \t\n\r\f\v');
  IF v_path <> '' THEN
    SELECT bool_or(a.status IS DISTINCT FROM 'draft') INTO v_locked
    FROM public.applications a
    WHERE a.member_id = OLD.member_id
      AND a.member_notes IS NOT NULL
      AND position(v_path IN a.member_notes) > 0;
    IF v_locked THEN
      RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be deleted.';
    ELSIF v_locked IS NOT NULL THEN
      RAISE EXCEPTION 'This document is the paper packet for one of your draft applications and cannot be deleted here. Upload a replacement from the application instead.';
    END IF;
  END IF;
  RETURN OLD;
END; $$;

COMMIT;

-- ============================================================================
-- VERIFY (read-only — changes nothing; safe to run as often as you like)
--
-- The queries below run after COMMIT. The SQL Editor shows the result of the
-- LAST query, which is the one-table SUMMARY (V12): every row should read OK.
-- V1–V11 and V13 are the same checks one at a time, with the expected answer written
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
--   The second query lists EVERY policy on profiles / applications /
--   certifications that is not a staff (is_admin) policy, whatever it is
--   called. EXPECT exactly these 4 rows:
--     applications   | members_select_own_applications | SELECT
--     certifications | members_read_certs              | SELECT
--     profiles       | members_select_own_profile      | SELECT
--     profiles       | members_update_own_profile      | UPDATE
--   Any other row — in particular one whose cmd is ALL, INSERT or DELETE, or
--   UPDATE on applications / certifications — is a member write path that
--   should not exist: report it.
SELECT table_name, column_name FROM information_schema.columns
WHERE table_schema = 'public' AND column_name = 'refunded_cents'
  AND table_name IN ('payments','invoices') ORDER BY 1;

SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('profiles','applications','certifications')
  AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin'
ORDER BY 1, 2;

-- V10c. Verification staff note (059) and deactivation guard (060).
--   EXPECT 1 row from the first query (verification_requests.admin_notes).
--   EXPECT sticky_deactivation = true from the second query.
SELECT table_name, column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'verification_requests' AND column_name = 'admin_notes';

SELECT pg_get_functiondef('public.guard_profile_update()'::regprocedure) LIKE '%OLD.account_status = ''deactivated''%' AS sticky_deactivation;

-- V10d. Contact inbox + letter_path guard (061).
--   EXPECT 2 rows from the first query (contact_messages.handled_at, handled_by).
--   EXPECT 2 rows from the second query, both using is_admin():
--     admin_read_contact | SELECT      admin_update_contact | UPDATE
--   EXPECT letter_path_pinned = true from the third query.
SELECT table_name, column_name, data_type FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'contact_messages'
  AND column_name IN ('handled_at','handled_by') ORDER BY 2;

SELECT policyname, cmd, qual FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'contact_messages' ORDER BY 1;

SELECT pg_get_functiondef('public.guard_verification_write()'::regprocedure) LIKE '%NEW.letter_path%:= OLD.letter_path%' AS letter_path_pinned;

-- V10e. No old rule left that would refuse a value the portal writes
--   (057 / 059) — EXPECT no rows. A row here is a CHECK constraint on
--   payments.status, payments.mode, invoices.status,
--   verification_requests.status or profiles.account_status that the repo
--   schema does not have; a refund, dispute, offline payment, "not verified"
--   decision or account deactivation could be refused by it. Report it.
SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'c'
  AND ((conrelid IN (to_regclass('public.payments'), to_regclass('public.invoices'), to_regclass('public.verification_requests'))
        AND pg_get_constraintdef(oid) ~ '\m(status|mode)\M')
    OR (conrelid = to_regclass('public.profiles') AND pg_get_constraintdef(oid) ~ '\maccount_status\M'))
ORDER BY 1, 2;

-- V10f. Public directory (062).
--   EXPECT approved_only = true, anon_can_read = true, anon_can_write = false.
SELECT pg_get_viewdef('public.directory_credentials'::regclass) LIKE '%account_status = ''approved''%' AS approved_only,
       has_table_privilege('anon', 'public.directory_credentials', 'SELECT') AS anon_can_read,
       (has_table_privilege('anon', 'public.directory_credentials', 'INSERT')
        OR has_table_privilege('anon', 'public.directory_credentials', 'UPDATE')
        OR has_table_privilege('anon', 'public.directory_credentials', 'DELETE')) AS anon_can_write;

-- V10g. Leftover rules and request policies (063).
--   First query: EXPECT no rows (the seven old CHECK constraints are gone).
--   Second query lists every non-staff policy on the three request tables,
--   whatever it is called. EXPECT exactly these 6 rows — one SELECT and one
--   INSERT per table, and nothing with cmd ALL, UPDATE or DELETE:
--     name_change_requests  | members_insert_own_name_change   | INSERT
--     name_change_requests  | members_select_own_name_change   | SELECT
--     reciprocity_requests  | members_insert_own_reciprocity   | INSERT
--     reciprocity_requests  | members_select_own_reciprocity   | SELECT
--     verification_requests | members_insert_own_verifications | INSERT
--     verification_requests | members_select_own_verifications | SELECT
--   Third query: EXPECT no rows (no member DELETE policy on the
--   member-documents storage bucket).
--   Fourth query: EXPECT reciprocity_starts_pending = true.
SELECT conrelid::regclass::text AS on_table, conname
FROM pg_constraint
WHERE contype = 'c' AND connamespace = 'public'::regnamespace
  AND conname IN ('applications_app_type_check','documents_document_type_check','documents_status_check',
                  'certifications_status_check','name_change_requests_status_check',
                  'name_change_requests_reason_check','supervision_records_status_check')
ORDER BY 1, 2;

SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('verification_requests','name_change_requests','reciprocity_requests')
  AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin'
ORDER BY 1, 2;

SELECT policyname, cmd FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('DELETE','ALL')
  AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') ~ 'member-documents'
  AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin';

SELECT pg_get_functiondef('public.guard_reciprocity_write()'::regprocedure) LIKE '%NEW.status        := ''pending'';%' AS reciprocity_starts_pending;

-- V10h. Automation run uniqueness (064).
--   First query: EXPECT 1 row (uq_automation_runs_workflow_entity).
--   Second query: EXPECT duplicate_pairs = 0.
--   If the first query shows no row, the index was skipped because duplicate
--   runs already existed (the second query says how many (workflow, record)
--   pairs). Nothing else was held back. List them with
--     SELECT workflow, entity_id, count(*) FROM public.automation_runs
--     WHERE entity_id IS NOT NULL AND workflow <> 'invoice_generation'
--     GROUP BY 1, 2 HAVING count(*) > 1;
--   send that list on, and run this file again once they are resolved.
SELECT indexname FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'automation_runs' AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%workflow%';

SELECT CASE WHEN to_regclass('public.automation_runs') IS NULL THEN NULL
            ELSE (xpath('/row/n/text()', query_to_xml(
                   'SELECT count(*) AS n FROM (SELECT 1 FROM public.automation_runs WHERE entity_id IS NOT NULL AND workflow <> ''invoice_generation'' GROUP BY workflow, entity_id HAVING count(*) > 1) d',
                   false, true, '')))[1]::text::int
       END AS duplicate_pairs;

-- V10i. Reciprocity payment pin (065).
--   EXPECT payment_pinned = true (a member-filed out-of-Arizona request is
--   forced to 'unpaid' with the fee, anything else to 'none' / 0, and the
--   old "only when it says paid" test on INSERT is gone).
SELECT (def LIKE '%IF NEW.direction = ''out_of_az'' THEN%NEW.payment_status := ''unpaid'';%NEW.fee_cents      := 15000;%ELSE%NEW.payment_status := ''none'';%NEW.fee_cents      := 0;%NEW.stripe_session_id := NULL;%'
        AND def NOT LIKE '%IF NEW.payment_status = ''paid'' THEN%') AS payment_pinned
FROM (SELECT pg_get_functiondef('public.guard_reciprocity_write()'::regprocedure) AS def) f;

-- V10j. Delete guards let account clean-up through (066).
--   EXPECT 2 rows, both cascade_allowed = true and still_refuses_member = true
--   (guard_ceu_delete, guard_document_delete).
SELECT p.proname,
       p.prosrc LIKE '%pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)%' AS cascade_allowed,
       p.prosrc LIKE '%can no longer be deleted%' AS still_refuses_member
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public' AND p.proname IN ('guard_ceu_delete','guard_document_delete')
ORDER BY 1;

-- V10k. Durable rate limiting (067).
--   First query: EXPECT 1 row with rls_on = true, policies = 0,
--   anon_can_use = false, signed_in_can_use = false (only the server may
--   touch the table).
--   Second query: EXPECT 2 rows (rate_limit_hit, rate_limit_purge), each with
--   security_definer = true, server_can_run = true, anon_can_run = false,
--   signed_in_can_run = false.
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_on,
       (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rate_limit_hits') AS policies,
       has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS anon_can_use,
       has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS signed_in_can_use
FROM pg_class c
WHERE c.oid = to_regclass('public.rate_limit_hits');

SELECT p.proname,
       p.prosecdef AS security_definer,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS server_can_run,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_run,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS signed_in_can_run
FROM pg_proc p
WHERE p.oid IN (to_regprocedure('public.rate_limit_hit(text,text,integer)'), to_regprocedure('public.rate_limit_purge()'))
ORDER BY 1;

-- V10l. Application packets are locked in the database (068).
--   EXPECT 2 rows (guard_document_delete, guard_document_write), each with
--   packet_locked = true and staff_and_server_exempt = true;
--   guard_document_write also file_pinned = true, guard_document_delete also
--   draft_packet_kept = true and cascade_allowed = true.
SELECT p.proname,
       (p.prosrc LIKE '%a.status IS DISTINCT FROM ''draft''%'
        AND p.prosrc LIKE '%position(v_path IN a.member_notes) > 0%'
        AND p.prosrc LIKE '%part of an application packet you have submitted%') AS packet_locked,
       p.prosrc LIKE '%IF public.is_admin() OR (SELECT auth.role()) = ''service_role'' THEN%' AS staff_and_server_exempt,
       CASE WHEN p.proname = 'guard_document_write'
            THEN p.prosrc LIKE '%NEW.file_path    := OLD.file_path;%' AND p.prosrc LIKE '%NEW.file_name    := OLD.file_name;%' END AS file_pinned,
       CASE WHEN p.proname = 'guard_document_delete'
            THEN p.prosrc LIKE '%paper packet for one of your draft applications%' END AS draft_packet_kept,
       CASE WHEN p.proname = 'guard_document_delete'
            THEN p.prosrc LIKE '%pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)%' END AS cascade_allowed
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public' AND p.proname IN ('guard_document_write','guard_document_delete') AND p.prosecdef
ORDER BY 1;

-- V11. Launch population (information only — there is no "right" answer; note
--      the numbers): approved accounts with an active credential.
SELECT
  (SELECT count(*) FROM public.profiles WHERE account_status = 'approved')                 AS approved_accounts,
  (SELECT count(*) FROM public.profiles WHERE account_status <> 'approved')                AS pending_accounts,
  (SELECT count(*) FROM public.certifications WHERE status = 'active')                     AS active_credentials,
  (SELECT count(*) FROM public.legacy_members WHERE claimed_by IS NOT NULL AND invited_at IS NULL) AS created_not_yet_emailed,
  (SELECT count(*) FROM public.legacy_members WHERE status = 'review')                     AS roster_needing_review,
  (SELECT count(*) FROM public.cert_schedules)                                             AS credential_schedules_seeded;

-- V13. (information only) CHECK constraints on public tables that no repo
--      migration declares or knowingly keeps. EXPECT no rows. The live
--      database was first built from an older schema; 044, 045, 057, 059 and
--      063 removed the rules from it that refuse values the portal writes, and
--      063 lists the seven it reviewed and kept (they are excluded below). A
--      row here is therefore a rule nobody has looked at yet.
--      Nothing to fix by hand — send the list on so it can be reviewed.
SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'c' AND connamespace = 'public'::regnamespace
  AND conname NOT IN ('profiles_portal_role_check','member_tasks_priority_check','member_tasks_status_check',
                      'supervision_authorizations_status_check','automation_global_singleton',
                      'notifications_category_check','application_signer_requests_status_check',
                      'testing_requests_exam_code_check','testing_requests_payment_status_check',
                      'testing_requests_status_check','testing_requests_supporting_documents_check',
                      'testing_requests_testing_mode_check','payment_submissions_status_check',
                      -- reviewed and kept by 063:
                      'applications_status_check','ceu_records_category_check','ceu_records_status_check',
                      'ceu_records_hours_check','reciprocity_requests_direction_check',
                      'reciprocity_requests_status_check','invoices_amount_cents_check')
ORDER BY 1, 2;

-- V12. SUMMARY — this is the table you see after pressing Run.
--      EXPECT: 31 rows with result = OK, then 7 rows with result = info.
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
  SELECT 12, '057: refund columns present (payments, invoices)', '2',
         (SELECT count(*)::text FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'refunded_cents' AND table_name IN ('payments','invoices'))
  UNION ALL
  SELECT 13, '057/059: old rules that would refuse a payment / invoice / verification status, payment mode or account status', '0',
         (SELECT count(*)::text FROM pg_constraint
          WHERE contype = 'c'
            AND ((conrelid IN (to_regclass('public.payments'), to_regclass('public.invoices'), to_regclass('public.verification_requests'))
                  AND pg_get_constraintdef(oid) ~ '\m(status|mode)\M')
              OR (conrelid = to_regclass('public.profiles') AND pg_get_constraintdef(oid) ~ '\maccount_status\M')))
  UNION ALL
  SELECT 14, '058: member policies that allow more than reading applications / credentials or reading + updating the own profile', '0',
         (SELECT count(*)::text FROM pg_policies
          WHERE schemaname = 'public'
            AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin'
            AND ((tablename IN ('applications','certifications') AND cmd <> 'SELECT')
              OR (tablename = 'profiles' AND cmd NOT IN ('SELECT','UPDATE'))))
  UNION ALL
  SELECT 15, '058: member read / update policies present', '4',
         (SELECT count(*)::text FROM pg_policies
          WHERE schemaname = 'public'
            AND (tablename, policyname, cmd) IN (('applications','members_select_own_applications','SELECT'),
                                                 ('certifications','members_read_certs','SELECT'),
                                                 ('profiles','members_select_own_profile','SELECT'),
                                                 ('profiles','members_update_own_profile','UPDATE')))
  UNION ALL
  SELECT 16, '059: verification staff note column present and locked for members', 'true',
         (SELECT (EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_schema = 'public' AND table_name = 'verification_requests' AND column_name = 'admin_notes')
                  AND COALESCE((SELECT p.prosrc LIKE '%NEW.admin_notes%:= OLD.admin_notes%' FROM pg_proc p
                                WHERE p.oid = to_regprocedure('public.guard_verification_write()')), false))::text)
  UNION ALL
  SELECT 17, '060: a deactivated account stays deactivated', 'true',
         (SELECT COALESCE((SELECT p.prosrc LIKE '%OLD.account_status = ''deactivated''%' FROM pg_proc p
                           WHERE p.oid = to_regprocedure('public.guard_profile_update()')), false)::text)
  UNION ALL
  SELECT 18, '061: contact inbox handled columns (2) + staff update policy (1)', '3',
         (SELECT ((SELECT count(*) FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'contact_messages' AND column_name IN ('handled_at','handled_by'))
                + (SELECT count(*) FROM pg_policies
                   WHERE schemaname = 'public' AND tablename = 'contact_messages'
                     AND policyname = 'admin_update_contact' AND cmd = 'UPDATE'))::text)
  UNION ALL
  SELECT 19, '061: members cannot change the verification letter path', 'true',
         (SELECT COALESCE((SELECT p.prosrc LIKE '%NEW.letter_path%:= OLD.letter_path%' FROM pg_proc p
                           WHERE p.oid = to_regprocedure('public.guard_verification_write()')), false)::text)
  UNION ALL
  SELECT 20, '062: public directory lists approved accounts only', 'true',
         (SELECT COALESCE(pg_get_viewdef(to_regclass('public.directory_credentials')) LIKE '%account_status = ''approved''%', false)::text)
  UNION ALL
  SELECT 21, '062: public directory is readable but not writable by the public', 'true',
         (SELECT COALESCE(has_table_privilege('anon', 'public.directory_credentials', 'SELECT')
                      AND NOT has_table_privilege('anon', 'public.directory_credentials', 'INSERT')
                      AND NOT has_table_privilege('anon', 'public.directory_credentials', 'UPDATE')
                      AND NOT has_table_privilege('anon', 'public.directory_credentials', 'DELETE'), false)::text)
  UNION ALL
  SELECT 22, '063: old rules that refuse values the portal writes (7 removed)', '0',
         (SELECT count(*)::text FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace
            AND conname IN ('applications_app_type_check','documents_document_type_check','documents_status_check',
                            'certifications_status_check','name_change_requests_status_check',
                            'name_change_requests_reason_check','supervision_records_status_check'))
  UNION ALL
  SELECT 23, '063: member policies that allow changing or deleting a verification / name-change / reciprocity request', '0',
         (SELECT count(*)::text FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename IN ('verification_requests','name_change_requests','reciprocity_requests')
            AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin'
            AND cmd NOT IN ('SELECT','INSERT'))
  UNION ALL
  SELECT 24, '063: member read + file policies present on the three request tables', '6',
         (SELECT count(*)::text FROM pg_policies
          WHERE schemaname = 'public'
            AND (tablename, policyname, cmd) IN (('verification_requests','members_select_own_verifications','SELECT'),
                                                 ('verification_requests','members_insert_own_verifications','INSERT'),
                                                 ('name_change_requests','members_select_own_name_change','SELECT'),
                                                 ('name_change_requests','members_insert_own_name_change','INSERT'),
                                                 ('reciprocity_requests','members_select_own_reciprocity','SELECT'),
                                                 ('reciprocity_requests','members_insert_own_reciprocity','INSERT')))
  UNION ALL
  SELECT 25, '063: a member-filed reciprocity request always starts as pending', 'true',
         (SELECT COALESCE((SELECT p.prosrc LIKE '%NEW.status        := ''pending'';%' FROM pg_proc p
                           WHERE p.oid = to_regprocedure('public.guard_reciprocity_write()')), false)::text)
  UNION ALL
  SELECT 26, '063: member DELETE policies on the member-documents storage bucket', '0',
         (SELECT count(*)::text FROM pg_policies
          WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('DELETE','ALL')
            AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') ~ 'member-documents'
            AND COALESCE(qual, '') || ' ' || COALESCE(with_check, '') !~ 'is_admin|is_superadmin')
  UNION ALL
  SELECT 27, '065: a member-filed reciprocity request gets its payment state from the database', 'true',
         (SELECT COALESCE((SELECT p.prosrc LIKE '%IF NEW.direction = ''out_of_az'' THEN%NEW.payment_status := ''unpaid'';%NEW.fee_cents      := 15000;%ELSE%NEW.payment_status := ''none'';%NEW.fee_cents      := 0;%NEW.stripe_session_id := NULL;%'
                              AND p.prosrc NOT LIKE '%IF NEW.payment_status = ''paid'' THEN%'
                           FROM pg_proc p
                           WHERE p.oid = to_regprocedure('public.guard_reciprocity_write()')), false)::text)
  UNION ALL
  SELECT 28, '066: CEU + document delete guards let the clean-up after a deleted account through, and still refuse a member', '2',
         (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
          WHERE ns.nspname = 'public' AND p.proname IN ('guard_ceu_delete','guard_document_delete')
            AND p.prosrc LIKE '%pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)%'
            AND p.prosrc LIKE '%can no longer be deleted%')
  UNION ALL
  SELECT 29, '064: one automation run per workflow and record (unique index uq_automation_runs_workflow_entity)', 'present',
         (SELECT CASE
                   WHEN to_regclass('public.uq_automation_runs_workflow_entity') IS NOT NULL THEN 'present'
                   WHEN to_regclass('public.automation_runs') IS NULL THEN 'not created: table automation_runs does not exist'
                   ELSE 'not created: ' ||
                        (xpath('/row/n/text()', query_to_xml(
                           'SELECT count(*) AS n FROM (SELECT 1 FROM public.automation_runs WHERE entity_id IS NOT NULL AND workflow <> ''invoice_generation'' GROUP BY workflow, entity_id HAVING count(*) > 1) d',
                           false, true, '')))[1]::text ||
                        ' duplicate (workflow, record) pair(s) - see V10h, then run this file again'
                 END)
  UNION ALL
  SELECT 30, '067: rate-limit table is server-only (RLS on, no policy, no access for visitors or members) and its 2 functions run for the server only', 'true',
         (SELECT (COALESCE((SELECT c.relrowsecurity
                               AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                               AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                            FROM pg_class c WHERE c.oid = to_regclass('public.rate_limit_hits')), false)
                  AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rate_limit_hits')
                  AND (SELECT count(*) FROM pg_proc p
                       WHERE p.oid IN (to_regprocedure('public.rate_limit_hit(text,text,integer)'),
                                       to_regprocedure('public.rate_limit_purge()'))
                         AND p.prosecdef
                         AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                         AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) = 2)::text)
  UNION ALL
  SELECT 31, '068: a submitted application''s packet cannot be changed or deleted by the member, a draft''s packet cannot be deleted, and a member cannot repoint a document at another file', '2',
         (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
          WHERE ns.nspname = 'public' AND p.prosecdef
            AND p.prosrc LIKE '%IF public.is_admin() OR (SELECT auth.role()) = ''service_role'' THEN%'
            AND p.prosrc LIKE '%a.status IS DISTINCT FROM ''draft''%'
            AND p.prosrc LIKE '%position(v_path IN a.member_notes) > 0%'
            AND p.prosrc LIKE '%part of an application packet you have submitted%'
            AND (   (p.proname = 'guard_document_write'
                     AND p.prosrc LIKE '%NEW.file_path    := OLD.file_path;%'
                     AND p.prosrc LIKE '%NEW.file_name    := OLD.file_name;%'
                     AND p.prosrc LIKE '%can no longer be changed%')
                 OR (p.proname = 'guard_document_delete'
                     AND p.prosrc LIKE '%paper packet for one of your draft applications%'
                     AND p.prosrc LIKE '%pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)%'
                     AND p.prosrc LIKE '%can no longer be deleted%')))
  UNION ALL
  SELECT 32, 'Launch population: approved accounts', NULL,
         (SELECT count(*)::text FROM public.profiles WHERE account_status = 'approved')
  UNION ALL
  SELECT 33, 'Launch population: accounts not yet approved', NULL,
         (SELECT count(*)::text FROM public.profiles WHERE account_status <> 'approved')
  UNION ALL
  SELECT 34, 'Launch population: active credentials', NULL,
         (SELECT count(*)::text FROM public.certifications WHERE status = 'active')
  UNION ALL
  SELECT 35, 'Launch population: accounts created but not yet emailed', NULL,
         (SELECT count(*)::text FROM public.legacy_members WHERE claimed_by IS NOT NULL AND invited_at IS NULL)
  UNION ALL
  SELECT 36, 'Launch population: roster rows still needing review', NULL,
         (SELECT count(*)::text FROM public.legacy_members WHERE status = 'review')
  UNION ALL
  SELECT 37, 'Launch population: credential schedules seeded', NULL,
         (SELECT count(*)::text FROM public.cert_schedules)
  UNION ALL
  SELECT 38, 'Rules from the original database nobody has reviewed yet (0 is ideal; otherwise send this row on, see V13)', NULL,
         (SELECT count(*)::text || COALESCE(': ' || string_agg(conname, ', ' ORDER BY conname), '')
          FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace
            AND conname NOT IN ('profiles_portal_role_check','member_tasks_priority_check','member_tasks_status_check',
                                'supervision_authorizations_status_check','automation_global_singleton',
                                'notifications_category_check','application_signer_requests_status_check',
                                'testing_requests_exam_code_check','testing_requests_payment_status_check',
                                'testing_requests_status_check','testing_requests_supporting_documents_check',
                                'testing_requests_testing_mode_check','payment_submissions_status_check',
                                'applications_status_check','ceu_records_category_check','ceu_records_status_check',
                                'ceu_records_hours_check','reciprocity_requests_direction_check',
                                'reciprocity_requests_status_check','invoices_amount_cents_check'))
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
