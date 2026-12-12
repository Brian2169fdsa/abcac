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
