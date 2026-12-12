-- 075_checkout_reservations.sql
--
-- ABCAC — ONE payable Checkout session per workflow record, decided by the
-- database rather than by a read-then-create check in the route.
--
-- ── THE DEFECT ───────────────────────────────────────────────────────────────
-- /api/stripe/checkout refuses a second session for the four flows that settle
-- one record exactly once (exam seat, IC&RC transfer, certification sync,
-- application packet fee) by READING payment_submissions for a settled row
-- (hasPaidSubmissionForRecord) and then creating the session. Two requests in
-- the same instant both read "nothing paid yet" and both reach Stripe.
--
-- Migrations 056 and 074 are the backstop for the SETTLED state only: they
-- constrain payment_submissions WHERE status = 'paid', so the second payment's
-- intake row is rejected and stays 'checkout_created' — which is the signal
-- staff read in /admin/finance ("a payment with no settled intake form") — but
-- the money has already been taken. Nothing stopped the second SESSION from
-- existing, because in-flight rows are deliberately unconstrained there: a
-- member who abandons Stripe Checkout must be able to start again, and 056's
-- own notes say constraining 'checkout_created' is what a full fix would need.
--
-- ── WHY A RESERVATION TABLE AND NOT A UNIQUE INDEX ON THE IN-FLIGHT ROWS ─────
-- Adding `status = 'checkout_created'` to 056's / 074's predicate is the
-- obvious move and it is the wrong one, twice over:
--
--   1. It cannot be created. Abandoned-then-retried checkouts are NORMAL and
--      expected in the live data (056 says so explicitly), so production
--      already holds several 'checkout_created' rows for the same record. A
--      unique index cannot be built over data that violates it: the owner's
--      apply would simply fail.
--   2. It has no expiry. A `payment_submissions` row only leaves
--      'checkout_created' when Stripe expires the session and the webhook
--      hears about it — up to 24 hours. A member who abandoned Checkout would
--      be unable to pay AT ALL until then, which is far worse than the rare
--      double charge it prevents.
--
-- So the reservation lives in its own, initially EMPTY table, where a unique
-- constraint can be created with no risk to existing data, and it carries its
-- own `expires_at`.
--
-- ── WHAT RUNS THE EXPIRY: NOTHING HAS TO ────────────────────────────────────
-- The expiry is evaluated when it matters — on the next attempt to pay the
-- same record. A reservation whose `expires_at` has passed is TAKEN OVER by
-- that attempt with a conditional UPDATE (`WHERE id = … AND expires_at < now()`),
-- which is itself atomic, so a lapsed reservation never needs a sweep, a cron
-- entry or a background job to release it. (`CRON_SECRET` is not set in Vercel
-- and vercel.json deliberately holds its cron count at two, so a fix that
-- needed a scheduler would not run today.) Three further paths release it
-- EARLY, all in src/app/api/stripe/webhook/route.ts and the checkout route:
--
--   • the payment settles                        → reservation deleted
--   • Stripe expires or fails the session        → reservation deleted
--   • stripe.checkout.sessions.create() throws   → reservation deleted
--
-- ── AND A MEMBER IS NEVER LOCKED OUT ────────────────────────────────────────
-- While a reservation is live the route does NOT refuse the member: it returns
-- the Checkout URL the reservation is holding, so a second click, a second tab
-- or a reload lands in the SAME Stripe session instead of opening a second one.
-- `checkout_url` is on the row for exactly that reason. The member can always
-- pay; they simply cannot open two sessions for one record.
--
-- The lifetime is the SESSION's own lifetime: the route creates sessions with
-- `expires_at` 30 minutes out (Stripe's minimum) and copies that timestamp
-- here, so a reservation can never outlive the session it protects (which
-- would block a member whose session is already dead) and a session can never
-- outlive its reservation (which would let a second one open while the first
-- is still payable).
--
-- ── SCOPE ───────────────────────────────────────────────────────────────────
-- One row per (linked_record_type, linked_record_id) — the same key 056 and
-- 074 constrain. Repeatable purchases (printed certificate copies, ad-hoc
-- catalog items) carry no linked record and are never reserved; a renewal in a
-- later cycle or a further CEU workshop is a NEW applications row, so a new
-- key, and is not blocked.
--
-- NO EXISTING OBJECT IS CHANGED. This migration only adds, over an empty
-- table, and is idempotent. The application treats this table as OPTIONAL: if
-- it is not there yet, reserveCheckoutRecord logs once and lets the checkout
-- proceed exactly as it does today, so this migration can be applied whenever
-- the owner is ready without a coordinated deploy.

CREATE TABLE IF NOT EXISTS public.checkout_reservations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who holds it. The route only ever hands a held URL back to the member it
  -- belongs to; ON DELETE CASCADE because a reservation outliving its account
  -- would pin a record nobody can pay for.
  member_id             uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,

  -- What is reserved. Same vocabulary as payment_submissions: the form_type
  -- the route set, and the workflow record the payment will settle.
  form_type             text NOT NULL,
  linked_record_type    text NOT NULL,
  linked_record_id      uuid NOT NULL,

  -- The intake row and the Stripe session this reservation is holding. Both
  -- are null for the moment between taking the reservation and Stripe
  -- answering; `checkout_url` is what a second attempt is redirected to.
  payment_submission_id uuid REFERENCES public.payment_submissions(id) ON DELETE SET NULL,
  stripe_session_id     text,
  checkout_url          text,

  -- When this reservation stops holding anything. Copied from the Stripe
  -- session's own expiry once it exists; until then a short placeholder, so a
  -- process that dies between the two writes releases the record in minutes.
  expires_at            timestamptz NOT NULL,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- THE guard. At most one reservation per workflow record, enforced by Postgres,
-- so two requests in the same instant cannot both proceed to Stripe however
-- they are interleaved.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_checkout_reservation_per_record
  ON public.checkout_reservations (linked_record_type, linked_record_id);

-- Supports the takeover read and any later housekeeping of lapsed rows.
CREATE INDEX IF NOT EXISTS checkout_reservations_expires_idx
  ON public.checkout_reservations (expires_at);

-- Supports releasing a reservation by the session Stripe names in a webhook.
CREATE INDEX IF NOT EXISTS checkout_reservations_session_idx
  ON public.checkout_reservations (stripe_session_id);

COMMENT ON TABLE public.checkout_reservations IS
  'One live Stripe Checkout session per workflow record. Self-expiring (expires_at = the session''s own expiry); a lapsed row is taken over by the next attempt, so nothing has to sweep it. Service role only.';

-- RLS on, no policies: only the service role (the two Stripe routes and the
-- webhook) ever touches this table. A member reads their own payment state
-- from payment_submissions, which has its own policies.
ALTER TABLE public.checkout_reservations ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.touch_checkout_reservation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS checkout_reservations_touch ON public.checkout_reservations;
CREATE TRIGGER checkout_reservations_touch
  BEFORE UPDATE ON public.checkout_reservations
  FOR EACH ROW EXECUTE FUNCTION public.touch_checkout_reservation();
