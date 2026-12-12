-- ABCAC — one Checkout session id on every record a payment settles.
--
-- The owner's operations review names matching a payment to the paperwork it
-- belongs to as the single biggest manual task in the office. The portal had
-- the pieces but not the link: `testing_requests` and `reciprocity_requests`
-- carry `stripe_session_id`, `payment_submissions` carries it, but the two
-- record types that take the most money — `applications` (initial packet fee,
-- renewal fee, CEU workshop endorsement, certification sync) and `invoices`
-- (staff-issued) — had nowhere to put it. Staff looking at an application or
-- an invoice had no Stripe reference at all, and the webhook could only find
-- the record through Stripe metadata: if that metadata was ever lost or
-- truncated, the payment arrived with no paperwork attached to it.
--
-- This migration adds that column to the two tables that lack it and indexes
-- the column on every table that has it, so `checkout.session.completed` can
-- resolve "which record does this session pay for?" directly from the session
-- id — the lookup /api/stripe/webhook now falls back to when metadata is
-- incomplete.
--
-- Additive and idempotent. Adds columns and indexes only; writes no data and
-- changes no existing value.

-- ───────────────────────────────────────────────────────────
-- 1. APPLICATIONS — packet fee / renewal fee / CEU workshop / cert sync
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_applications_stripe_session
  ON public.applications(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 2. INVOICES — staff-issued invoice paid from the member portal
--
-- `invoices` already has `stripe_payment_intent` (001_initial_schema), which
-- the webhook stamps when the invoice is marked paid. That is the CHARGE
-- reference and it only exists after the money lands; the SESSION id exists
-- from the moment the member clicks "Pay invoice", which is what staff need in
-- order to see an invoice as in-flight rather than simply unpaid.
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_invoices_stripe_session
  ON public.invoices(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

-- ───────────────────────────────────────────────────────────
-- 3. INDEX the session column on the tables that already have it
--
-- These are point lookups by session id from the webhook's recovery path, so
-- they need an index to stay a point lookup as the tables grow.
-- ───────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_testing_requests_stripe_session
  ON public.testing_requests(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reciprocity_requests_stripe_session
  ON public.reciprocity_requests(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_submissions_stripe_session
  ON public.payment_submissions(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_stripe_session
  ON public.payments(stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

COMMENT ON COLUMN public.applications.stripe_session_id IS
  'Stripe Checkout session that paid this application fee. Stamped when checkout opens and re-written by the webhook on checkout.session.completed.';

COMMENT ON COLUMN public.invoices.stripe_session_id IS
  'Stripe Checkout session a member opened to pay this invoice. Stamped when checkout opens; stripe_payment_intent is stamped when the money lands.';
