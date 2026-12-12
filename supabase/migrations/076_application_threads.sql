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
