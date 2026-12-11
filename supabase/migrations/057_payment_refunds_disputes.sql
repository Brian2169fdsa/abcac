-- ABCAC — refunds and disputes on Stripe payments.
--
-- The Stripe webhook now reflects charge.refunded and charge.dispute.* on the
-- matching `payments` row (and the linked admin-issued `invoices` row), so
-- Admin → Finance shows the truth instead of a payment that still reads "paid"
-- after the money went back. That needs one number per row: how much of the
-- charge has been refunded so far (Stripe reports it cumulatively, so partial
-- refunds simply raise it).
--
-- payments.status and invoices.status are free text in the repo schema. The
-- new values the webhook writes are:
--   payments: partially_refunded, refunded, disputed, dispute_lost,
--             failed (subscription renewal charge declined),
--             subscription_cancelled (zero-amount ledger entry)
--   invoices: partially_refunded, refunded, disputed, dispute_lost
--
-- The live DB carries pre-repo CHECK constraints the repo never declared (see
-- 044, 045). If one exists on either status column it would reject these
-- values, so drop it to match the repo schema. Both statements are no-ops
-- where no such constraint exists. Safe to re-run.

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
