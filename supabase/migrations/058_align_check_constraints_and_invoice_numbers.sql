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
