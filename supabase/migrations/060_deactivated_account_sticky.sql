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
