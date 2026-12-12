-- ABCAC — stop a member being charged twice for the same exam seat.
--
-- Migration 056 put a partial unique index on payment_submissions so at most
-- ONE settled ('paid') intake row can exist per linked record, for the three
-- flows that settle a record exactly once:
--
--   form_type 'reciprocity_request'  -> one IC&RC transfer fee per request
--   form_type 'certification_sync'   -> one sync purchase per cert_sync request
--   form_type 'application_fee'      -> one packet fee per application
--
-- It left out 'testing_preregistration', and that one is in the same shape: a
-- testing_requests row is one exam seat, paid for exactly once ($225 in person,
-- $275 remote, +$150 when the candidate also wants the ABCAC credential — the
-- most expensive single charge in the catalog). Nothing but the request's own
-- `status = 'awaiting_payment'` stood in the way, and that status is written by
-- the Stripe webhook: in the window between the member paying and the webhook
-- landing, /account/testing still offered "Complete payment" and a second
-- Checkout session could be opened and paid for the same seat.
--
-- /api/stripe/checkout now also refuses a second session when a settled intake
-- row already exists for the request (hasPaidSubmissionForRecord). That is a
-- read-then-create check, so two near-simultaneous clicks can still both reach
-- Stripe; this index is the DB-level backstop, exactly as 056 is for the other
-- three.
--
-- Deliberately a SEPARATE index rather than a rewrite of 056's: 056's index
-- stays untouched, so applying this cannot disturb the guard already live on
-- the other three flows.
--
-- Scope notes (intentional, and the same as 056's):
--   * status = 'paid' only. In-flight 'checkout_created' rows are NOT
--     constrained: a member who abandons Stripe Checkout must be able to start
--     a new session, and the abandoned row is only moved to 'cancelled' when
--     Stripe expires the session (up to 24h later).
--   * A refunded seat is not constrained either — a refund moves the intake row
--     to 'refunded', so a member who re-pays a refunded request is not blocked.
--
-- What this does NOT close: two sessions created in the same instant can still
-- both be paid at Stripe. The second one's public.payments row is still
-- recorded (the webhook writes it first and independently), while its
-- payment_submissions row stays 'checkout_created' because this index rejects
-- the second 'paid' write. Finance therefore sees a payment with no settled
-- intake form — which, per 056, is the signal to refund it.
--
-- BEFORE APPLYING: a unique index cannot be created over data that already
-- violates it. If any exam request has somehow been paid for twice, this
-- statement fails loudly (nothing else in the migration is affected). Check
-- first, and refund the duplicate in Stripe before re-running:
--
--   SELECT linked_record_id, count(*)
--     FROM public.payment_submissions
--    WHERE status = 'paid'
--      AND form_type = 'testing_preregistration'
--      AND linked_record_type = 'testing_requests'
--      AND linked_record_id IS NOT NULL
--    GROUP BY linked_record_id
--   HAVING count(*) > 1;
--
-- Additive and idempotent. Adds one index; writes no data.

CREATE UNIQUE INDEX IF NOT EXISTS uniq_paid_submission_per_testing_request
  ON public.payment_submissions (linked_record_id)
  WHERE status = 'paid'
    AND form_type = 'testing_preregistration'
    AND linked_record_type = 'testing_requests'
    AND linked_record_id IS NOT NULL;
