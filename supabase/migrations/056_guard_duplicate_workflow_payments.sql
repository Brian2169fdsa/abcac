-- ABCAC — stop a member being charged twice for the same workflow record.
--
-- /api/stripe/checkout now refuses to create a second Checkout session for the
-- three flows that settle a single record exactly once:
--
--   form_type 'reciprocity_request'  -> one IC&RC transfer fee per request
--   form_type 'certification_sync'   -> one sync purchase per cert_sync request
--   form_type 'application_fee'      -> one packet fee per application
--
-- That check is read-then-create, so two near-simultaneous clicks can both see
-- "nothing paid yet" and both reach Stripe. This partial unique index is the
-- DB-level backstop: whatever happens upstream, at most ONE payment_submissions
-- row per linked record can ever reach status 'paid' for those form types.
--
-- Scope notes (intentional):
--   * Restricted to the three form types above. Repeatable catalog purchases
--     (printed certificate copies, CEU workshop endorsements, ad-hoc payments)
--     carry no linked record, and a renewal in a later cycle is a NEW
--     applications row, so neither is constrained here.
--   * Restricted to status = 'paid'. In-flight 'checkout_created' rows are NOT
--     constrained on purpose: a member who abandons Stripe Checkout and retries
--     must be able to start a new session (the abandoned row is only moved to
--     'cancelled' when Stripe expires the session, up to 24h later).
--
-- What this does NOT close: two sessions created in the same instant can still
-- both be paid at Stripe. The second one's payments row is still recorded (the
-- webhook writes public.payments first and independently), while its
-- payment_submissions row stays 'checkout_created' because this index rejects
-- the second 'paid' write — the webhook swallows that error by design. Finance
-- therefore sees a payment with no settled submission, which is the signal to
-- refund it. Fully closing the window would require reserving the record at
-- session-creation time (e.g. constraining 'checkout_created' too, plus
-- proactively expiring abandoned sessions).

CREATE UNIQUE INDEX IF NOT EXISTS uniq_paid_submission_per_workflow_record
  ON public.payment_submissions (linked_record_type, linked_record_id)
  WHERE status = 'paid'
    AND linked_record_type IS NOT NULL
    AND linked_record_id IS NOT NULL
    AND form_type IN ('reciprocity_request', 'certification_sync', 'application_fee');

-- Supports the duplicate lookup the checkout route runs before every one of
-- those three sessions: member_id + linked record + status.
CREATE INDEX IF NOT EXISTS idx_payment_submissions_member_linked_status
  ON public.payment_submissions (member_id, linked_record_type, linked_record_id, status);
