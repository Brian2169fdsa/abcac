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
