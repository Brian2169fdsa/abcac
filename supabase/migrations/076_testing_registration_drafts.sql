-- 076_testing_registration_drafts.sql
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
