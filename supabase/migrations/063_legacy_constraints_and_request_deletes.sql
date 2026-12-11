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
