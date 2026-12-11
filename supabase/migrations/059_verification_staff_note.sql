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
