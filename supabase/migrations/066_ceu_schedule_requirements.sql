-- ABCAC — 066_ceu_schedule_requirements.sql
--
-- WORKSTREAM I (CEU rules). Make public.cert_schedules the ONE place a
-- credential's continuing-education requirement lives, so that when ABCAC
-- settles an open number it is one UPDATE here — not a code change in the
-- admin Compliance screen, the member CEU tracker, the renewals page and the
-- reminder engine.
--
-- Three things change, all additive:
--
--   1. A requirement may now be UNKNOWN. Until this migration the CEU columns
--      were NOT NULL DEFAULT 40/3/3, so a credential nobody had measured yet
--      silently claimed the counselor schedule and a member could be told they
--      were "Compliant" against a number ABCAC has never approved. The columns
--      become nullable with no default: NULL means "ABCAC has not set this
--      yet", and src/lib/ceu-compliance.ts renders that as "not yet set" and
--      never as 0 hours and never as compliant.
--
--   2. Two more measured requirements: ceu_clinical_supervision_required (CCS
--      needs 6 hours of clinical supervision CE — the one hard number the fix
--      plan supplies) and ceu_in_service_max (a ceiling on how many of the
--      total hours may be in-service training, which the CPS application
--      schema in src/lib/native-schemas/initial-cps.ts puts at 20).
--
--   3. ceu_requirements_confirmed. DEFAULT true so the seven rows seeded by
--      016/041 keep rendering exactly as they do today, then set false on the
--      rows whose numbers this repo invented as placeholders. An unconfirmed
--      row still shows its numbers, labelled provisional — it does not blank
--      the screen for a live member.
--
-- NOT TOUCHED: public.ceu_records. No member's logged hours are rewritten,
-- re-categorised or re-scored by this migration. 288 member profiles and 260
-- certifications are live; every statement below is either additive DDL, a
-- constraint being relaxed, or an UPDATE restricted to public.cert_schedules.
--
-- Idempotent: safe to re-run.

-- ───────────────────────────────────────────────────────────
-- 1. A requirement may be unknown (NULL), not 40/3/3 by accident
-- ───────────────────────────────────────────────────────────
-- Relaxing NOT NULL and dropping the DEFAULT cannot invalidate an existing
-- row. The seven seeded rows keep the numbers they already hold; only a NEW
-- credential inserted without numbers now reads as unmeasured instead of
-- inheriting the counselor schedule.
ALTER TABLE public.cert_schedules
  ALTER COLUMN ceu_total_required    DROP NOT NULL,
  ALTER COLUMN ceu_ethics_required   DROP NOT NULL,
  ALTER COLUMN ceu_cultural_required DROP NOT NULL,
  ALTER COLUMN ceu_total_required    DROP DEFAULT,
  ALTER COLUMN ceu_ethics_required   DROP DEFAULT,
  ALTER COLUMN ceu_cultural_required DROP DEFAULT;

COMMENT ON COLUMN public.cert_schedules.ceu_total_required IS
  'Total CE hours per renewal cycle. NULL = ABCAC has not set this yet; the portal shows "not yet set", never 0 and never compliant.';
COMMENT ON COLUMN public.cert_schedules.ceu_ethics_required IS
  'Ethics hours within the total. NULL = not yet set by ABCAC.';
COMMENT ON COLUMN public.cert_schedules.ceu_cultural_required IS
  'Cultural Diversity hours within the total. NULL = not yet set by ABCAC.';

-- ───────────────────────────────────────────────────────────
-- 2. Clinical supervision hours + the in-service ceiling
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.cert_schedules
  ADD COLUMN IF NOT EXISTS ceu_clinical_supervision_required integer,
  ADD COLUMN IF NOT EXISTS ceu_in_service_max integer,
  ADD COLUMN IF NOT EXISTS ceu_requirements_confirmed boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.cert_schedules.ceu_clinical_supervision_required IS
  'Hours of Clinical Supervision CE required within the total. 0 = not required for this credential. NULL = not yet set by ABCAC.';
COMMENT ON COLUMN public.cert_schedules.ceu_in_service_max IS
  'Ceiling on how many of the total hours may be category "In-Service". NULL = no ceiling configured (all in-service hours count).';
COMMENT ON COLUMN public.cert_schedules.ceu_requirements_confirmed IS
  'FALSE while this row''s CEU numbers are a placeholder this repo chose rather than a figure ABCAC ratified. The portal labels such a row provisional.';

-- Credentials with no supervisory CE requirement: state the 0 explicitly so
-- "not required" is a fact in the table rather than an absence.
UPDATE public.cert_schedules
   SET ceu_clinical_supervision_required = 0
 WHERE ceu_clinical_supervision_required IS NULL
   AND credential_type IN ('CAC', 'CADAC', 'AADC', 'CCJP', 'CPS', 'CPRS');

-- CCS — the one clinical-supervision number the fix plan supplies.
-- src/lib/native-schemas/initial-ccs.ts: "at least 6 hours of continuing
-- education in Clinical Supervision, 3 hours of Ethics, and 3 hours of
-- Cultural Diversity every 2 years (may be part of the 40 hours obtained for
-- the prerequisite credential)". The 6/3/3 go in; the parenthetical means the
-- 40-hour TOTAL for a CCS is still an open question, so the row is left
-- unconfirmed and its existing total untouched.
UPDATE public.cert_schedules
   SET ceu_clinical_supervision_required = 6,
       ceu_ethics_required   = COALESCE(ceu_ethics_required, 3),
       ceu_cultural_required = COALESCE(ceu_cultural_required, 3),
       ceu_requirements_confirmed = false,
       notes = 'Certified Clinical Supervisor. 6 hrs Clinical Supervision + 3 Ethics + 3 Cultural Diversity per ABCAC. OPEN: whether the 40-hour total is its own requirement or may be shared with the prerequisite CADAC cycle.'
 WHERE credential_type = 'CCS';

-- CPS — in-service ceiling of 20 hours, from the CPS recertification text in
-- src/lib/native-schemas/initial-cps.ts ("a maximum of twenty (20) hours of
-- related in-service training is acceptable").
UPDATE public.cert_schedules
   SET ceu_in_service_max = 20
 WHERE credential_type = 'CPS'
   AND ceu_in_service_max IS NULL;

-- CPRS — the ethics and cultural-diversity hours are an OPEN ABCAC decision.
-- Migration 016 seeded 20/2/2 for this row as an admitted placeholder
-- ("confirm against real schedule"). Nothing here rewrites those numbers: the
-- member keeps seeing whatever is on the row today, now labelled provisional
-- so neither staff nor the member reads it as ratified.
UPDATE public.cert_schedules
   SET ceu_requirements_confirmed = false,
       notes = 'Certified Peer Recovery Specialist. PLACEHOLDER numbers from migration 016 — total, Ethics and Cultural Diversity hours are an open ABCAC decision. Do not quote to members as final.'
 WHERE credential_type = 'CPRS';

-- CPRS-A — no row existed, so every CPRS-A holder was being measured against
-- the counselor 40/3/3 by the LEFT JOIN fallbacks below and in the app. The
-- row goes in with its CEU requirements NULL: the portal will say "not yet
-- set" instead of inventing a schedule. The 24-month cycle is the one part
-- that is not in question (every ABCAC credential renews every two years).
INSERT INTO public.cert_schedules
  (credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required,
   ceu_cultural_required, ceu_clinical_supervision_required, grace_period_days,
   ceu_requirements_confirmed, notes)
VALUES
  ('CPRS-A', 24, NULL, NULL, NULL, NULL, 0, false,
   'Certified Peer Recovery Specialist — Associate. CE requirements NOT YET SET by ABCAC; the portal shows "not yet set" rather than a guess. 24-month cycle only.')
ON CONFLICT (credential_type) DO NOTHING;

-- ───────────────────────────────────────────────────────────
-- 3. The two new CEU categories must be fileable
-- ───────────────────────────────────────────────────────────
-- 001 declares ceu_records.category as plain TEXT with no CHECK, but a CHECK
-- may have been added straight to the deployed database under a name these
-- migrations never recorded — exactly the situation 058/061 hit on
-- documents.document_type. So drop by DEFINITION, not by a guessed name: any
-- CHECK constraint on public.ceu_records that mentions `category` goes,
-- whatever it is called. Without this, a member filing "Clinical Supervision"
-- or "In-Service" gets a 400 and the new requirement can never be satisfied.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel     ON rel.oid = con.conrelid
      JOIN pg_namespace ns  ON ns.oid = rel.relnamespace
     WHERE ns.nspname = 'public'
       AND rel.relname = 'ceu_records'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE public.ceu_records DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'dropped CHECK constraint % on public.ceu_records (category is free text; the app supplies the list)', c.conname;
  END LOOP;
END $$;

COMMENT ON COLUMN public.ceu_records.category IS
  'CE category label. The allowed list lives in CEU_CATEGORIES in src/lib/ceu-compliance.ts: General, Ethics, Cultural Diversity, HIV/AIDS, Clinical Supervision, In-Service. Free text in the database so adding a category is not a migration.';

-- ───────────────────────────────────────────────────────────
-- 4. The renewal-candidate view must stop inventing 40/3/3
-- ───────────────────────────────────────────────────────────
-- 022 built this view with COALESCE(s.ceu_total_required, 40) etc., which is
-- the same hard-coded schedule in SQL: a credential with no row, or with a
-- requirement ABCAC has not set, came out of here as ceu_compliant = true the
-- moment the member had 40 hours. Now the requirement columns pass through as
-- NULL when unset, ceu_compliant is FALSE whenever any requirement is unknown
-- (unknown is not met), and the three new facts are appended so the reminder
-- engine can tell "behind" from "we do not know yet".
--
-- CREATE OR REPLACE VIEW keeps the leading columns' names and types exactly as
-- 022 declared them and only appends; the RPC is rebound afterwards because its
-- return type is this view's row type.
-- The RPC below returns SETOF this view's row type, so drop it first: the
-- replacement adds columns to that row type. Rebuilt verbatim from 022 at the
-- end of this file, same body and same grants.
DROP FUNCTION IF EXISTS public.cert_renewal_candidates(integer);

CREATE OR REPLACE VIEW public.cert_renewal_candidates_v
WITH (security_invoker = true) AS
WITH ceu_progress AS (
  SELECT
    member_id,
    COALESCE(SUM(hours), 0)                                                AS ceu_total_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Ethics'), 0)              AS ceu_ethics_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Cultural Diversity'), 0)  AS ceu_cultural_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'Clinical Supervision'), 0) AS ceu_supervision_approved,
    COALESCE(SUM(hours) FILTER (WHERE category = 'In-Service'), 0)          AS ceu_in_service_approved
  FROM public.ceu_records
  WHERE status = 'approved'
  GROUP BY member_id
)
SELECT
  c.id                                   AS certification_id,
  c.member_id,
  p.email,
  p.first_name,
  p.last_name,
  c.cert_type                            AS credential_type,
  c.cert_number,
  c.expiration_date,
  -- Renewal cycle and grace still have safe universal defaults (every ABCAC
  -- credential renews every two years); the CEU requirements do NOT.
  COALESCE(s.renewal_cycle_months, 24)   AS renewal_cycle_months,
  s.ceu_total_required                   AS ceu_total_required,
  s.ceu_ethics_required                  AS ceu_ethics_required,
  s.ceu_cultural_required                AS ceu_cultural_required,
  COALESCE(s.grace_period_days, 0)       AS grace_period_days,
  c.expiration_date                      AS next_due_date,
  (c.expiration_date + COALESCE(s.grace_period_days, 0)) AS grace_end_date,
  (c.expiration_date - CURRENT_DATE)     AS days_until_due,
  (CURRENT_DATE > c.expiration_date
    AND CURRENT_DATE <= c.expiration_date + COALESCE(s.grace_period_days, 0)) AS in_grace_period,
  (CURRENT_DATE > c.expiration_date + COALESCE(s.grace_period_days, 0))       AS lapsed,
  CASE
    WHEN (c.expiration_date - CURRENT_DATE) < 0  THEN 'overdue'
    WHEN (c.expiration_date - CURRENT_DATE) = 0  THEN 'due'
    WHEN (c.expiration_date - CURRENT_DATE) <= 7  THEN '7-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 30 THEN '30-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 60 THEN '60-day'
    WHEN (c.expiration_date - CURRENT_DATE) <= 90 THEN '90-day'
    ELSE 'ok'
  END                                    AS tier,
  COALESCE(cp.ceu_total_approved, 0)     AS ceu_total_approved,
  COALESCE(cp.ceu_ethics_approved, 0)    AS ceu_ethics_approved,
  COALESCE(cp.ceu_cultural_approved, 0)  AS ceu_cultural_approved,
  -- NULL requirement → NULL remaining. "We do not know" is not "0 to go".
  GREATEST(s.ceu_total_required - COALESCE(cp.ceu_total_approved, 0), 0)      AS ceu_total_remaining,
  -- Unknown is never compliant.
  (s.ceu_total_required    IS NOT NULL
    AND s.ceu_ethics_required   IS NOT NULL
    AND s.ceu_cultural_required IS NOT NULL
    AND COALESCE(cp.ceu_total_approved, 0)     >= s.ceu_total_required
    AND COALESCE(cp.ceu_ethics_approved, 0)    >= s.ceu_ethics_required
    AND COALESCE(cp.ceu_cultural_approved, 0)  >= s.ceu_cultural_required
    AND COALESCE(s.ceu_clinical_supervision_required, 0) <= COALESCE(cp.ceu_supervision_approved, 0)
  )                                      AS ceu_compliant,
  COALESCE(np.renewal_reminders, TRUE)   AS renewal_reminders_opt_in,
  COALESCE(np.ceu_deadline_alerts, TRUE) AS ceu_deadline_alerts_opt_in,
  -- Appended by 066.
  s.ceu_clinical_supervision_required    AS ceu_clinical_supervision_required,
  COALESCE(cp.ceu_supervision_approved, 0) AS ceu_supervision_approved,
  s.ceu_in_service_max                   AS ceu_in_service_max,
  COALESCE(cp.ceu_in_service_approved, 0) AS ceu_in_service_approved,
  -- FALSE when this credential has no schedule row at all, or a requirement
  -- ABCAC has not set. Callers must not present a number when this is false.
  (s.credential_type IS NOT NULL
    AND s.ceu_total_required    IS NOT NULL
    AND s.ceu_ethics_required   IS NOT NULL
    AND s.ceu_cultural_required IS NOT NULL)  AS ceu_requirements_known,
  COALESCE(s.ceu_requirements_confirmed, false) AS ceu_requirements_confirmed
FROM public.certifications c
JOIN public.profiles p                ON p.id = c.member_id
LEFT JOIN public.cert_schedules s     ON lower(btrim(s.credential_type)) = lower(btrim(c.cert_type))
LEFT JOIN ceu_progress cp             ON cp.member_id = c.member_id
LEFT JOIN public.notification_preferences np ON np.member_id = c.member_id
WHERE c.status = 'active'
  AND c.expiration_date IS NOT NULL;

COMMENT ON VIEW public.cert_renewal_candidates_v IS
  'Active certifications enriched with cert_schedules rules, CEU progress (incl. Clinical Supervision and In-Service), due-date tier, and member opt-in. A requirement ABCAC has not set comes through as NULL with ceu_requirements_known = false; such a row is never ceu_compliant. Admin-gated via security_invoker.';

-- Rebind the RPC against the widened view row type.
CREATE FUNCTION public.cert_renewal_candidates(max_days_until_due integer DEFAULT 90)
RETURNS SETOF public.cert_renewal_candidates_v
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN QUERY
      SELECT *
      FROM public.cert_renewal_candidates_v
      WHERE days_until_due <= max_days_until_due
      ORDER BY days_until_due ASC;
  ELSE
    RAISE EXCEPTION 'not authorized';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.cert_renewal_candidates(integer) IS
  'Renewal-alert candidates within max_days_until_due (default 90), past-due included. Called by n8n ABCAC-01-RENEWAL-ALERTS via /rest/v1/rpc/cert_renewal_candidates (service-role key). Admin/service-role only.';

REVOKE ALL ON FUNCTION public.cert_renewal_candidates(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cert_renewal_candidates(integer) TO authenticated, service_role;
