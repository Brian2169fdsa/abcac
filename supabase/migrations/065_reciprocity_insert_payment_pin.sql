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
