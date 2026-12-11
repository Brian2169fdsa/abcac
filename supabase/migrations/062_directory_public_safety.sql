-- ABCAC — public directory / verification: only approved accounts are listed.
--
-- The `directory_credentials` view (035) is what the public /directory and
-- /verify pages read, as anon. It filtered on the credential (status = 'active',
-- has a number) and on the member's opt-out, but NOT on the account itself, so:
--
--   * a DEACTIVATED account (profiles.account_status = 'deactivated', set by
--     staff — deactivation does not touch the certifications rows) kept showing
--     as an active, verified counselor;
--   * an account sent back as REJECTED, or still PENDING review, was listed as
--     soon as it held any `active` certifications row (legacy import, or a
--     credential issued/activated before the account decision).
--
-- This re-creates the view with the same columns, in the same order, adding
-- `account_status = 'approved'`. Pending / expired / revoked certifications rows
-- stay excluded by `c.status = 'active'`. A row that is still `active` after its
-- expiration date stays in the view on purpose: nothing flips status to
-- 'expired' automatically, and the public pages label such a credential
-- "Expired" from expiration_date (src/lib/directory.ts → publicStatus).
--
-- Only safe columns are projected (no email / phone / address / DOB / SSN /
-- notes / member id). `security_barrier` keeps caller-supplied filters from
-- being evaluated against rows the WHERE clause excludes.
--
-- Idempotent. No data change.

CREATE OR REPLACE VIEW public.directory_credentials
WITH (security_barrier = true) AS
  SELECT
    c.cert_number,
    c.cert_type,
    c.status,
    c.issued_date,
    c.expiration_date,
    btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) AS full_name,
    p.last_name
  FROM public.certifications c
  JOIN public.profiles p ON p.id = c.member_id
  WHERE c.status = 'active'
    AND p.account_status = 'approved'
    AND p.directory_opt_out = false
    AND c.cert_number IS NOT NULL
    AND btrim(c.cert_number) <> ''
    AND btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) <> '';

-- Public read: the view's projection is the safety boundary. Re-stated so the
-- grant is exactly SELECT for these two roles and nothing wider.
REVOKE ALL ON public.directory_credentials FROM anon, authenticated;
GRANT SELECT ON public.directory_credentials TO anon, authenticated;
