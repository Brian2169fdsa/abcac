-- ABCAC — refund / dispute / failed-payment state on payments.
--
-- The Stripe webhook only ever recorded money coming IN
-- (checkout.session.completed, invoice.paid). Every money-OUT or money-never-
-- arrived event — charge.refunded, charge.refund.updated, charge.dispute.*,
-- invoice.payment_failed, payment_intent.payment_failed — was acknowledged and
-- dropped, so a refunded, disputed or failed charge looked exactly like a clean
-- paid one in Admin → Finance.
--
-- This migration adds:
--   1. the refund / dispute / failure columns the webhook now writes on the
--      related `payments` row (partial refunds are tracked by amount, so a
--      partial refund is never recorded as a full one);
--   2. the Stripe object references (`stripe_payment_intent`, `stripe_charge_id`)
--      needed to resolve a charge-shaped event back to its payment row — the
--      webhook stamps these best-effort on every new payment;
--   3. `payment_events` — an append-only ledger of the money events the webhook
--      processed. Its UNIQUE(stripe_event_id) is the idempotency point for the
--      refund/dispute/failure handlers, exactly as payments.stripe_event_id is
--      for the paid handlers: a redelivered event stops at the insert before
--      any update or alert can run twice.
--
-- Additive only. Applied to the live DB via the Supabase Management API.
-- Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. PAYMENTS — Stripe references + refund / dispute / failure state
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT,
  ADD COLUMN IF NOT EXISTS stripe_charge_id      TEXT,
  -- Refund state. `status` moves to 'refunded' ONLY on a full refund; a partial
  -- refund keeps status 'paid' and is identified by refund_status = 'partial'
  -- plus amount_refunded_cents, so revenue reporting never silently loses it.
  ADD COLUMN IF NOT EXISTS amount_refunded_cents INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_status         TEXT,  -- partial | full | failed | canceled
  ADD COLUMN IF NOT EXISTS refunded_at           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_reason         TEXT,
  -- Dispute / chargeback state.
  ADD COLUMN IF NOT EXISTS stripe_dispute_id     TEXT,
  ADD COLUMN IF NOT EXISTS dispute_status        TEXT,  -- needs_response | under_review | won | lost | ...
  ADD COLUMN IF NOT EXISTS dispute_amount_cents  INTEGER,
  ADD COLUMN IF NOT EXISTS disputed_at           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispute_closed_at     TIMESTAMPTZ,
  -- Failed-payment state (ACH/bank debit failures, failed renewal invoices).
  ADD COLUMN IF NOT EXISTS failure_code          TEXT,
  ADD COLUMN IF NOT EXISTS failure_message       TEXT,
  ADD COLUMN IF NOT EXISTS failed_at             TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_payments_payment_intent
  ON public.payments(stripe_payment_intent);
CREATE INDEX IF NOT EXISTS idx_payments_charge
  ON public.payments(stripe_charge_id);
CREATE INDEX IF NOT EXISTS idx_payments_refund_status
  ON public.payments(refund_status) WHERE refund_status IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_dispute_status
  ON public.payments(dispute_status) WHERE dispute_status IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 2. PAYMENT_EVENTS — processed money-event ledger (idempotency point)
-- ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payment_events (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  payment_id       UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  member_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  stripe_event_id  TEXT NOT NULL UNIQUE,   -- idempotency guard for the webhook
  event_type       TEXT NOT NULL,          -- charge.refunded | charge.dispute.created | ...
  stripe_object_id TEXT,                   -- charge / refund / dispute / invoice / PI id
  amount_cents     INTEGER NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'usd',
  detail           JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_events_payment
  ON public.payment_events(payment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_events_type
  ON public.payment_events(event_type, created_at DESC);

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_all_payment_events" ON public.payment_events;
CREATE POLICY "admin_all_payment_events" ON public.payment_events
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "members_read_own_payment_events" ON public.payment_events;
CREATE POLICY "members_read_own_payment_events" ON public.payment_events
  FOR SELECT USING (auth.uid() = member_id);
-- Inserts come from the Stripe webhook using the service-role key (bypasses RLS).
