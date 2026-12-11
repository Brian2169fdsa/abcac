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
