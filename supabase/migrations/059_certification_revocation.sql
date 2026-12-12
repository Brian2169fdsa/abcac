-- ───────────────────────────────────────────────────────────
-- 059_certification_revocation.sql
--
-- ABCAC — make revocation an auditable, reversible-by-record fact, and give
-- the certificate/wallet-card PDFs generated at issue a place to live.
--
-- 1. REVOCATION IS NOT JUST A STATUS STRING
--    `certifications.status` is plain TEXT (001) and the admin lifecycle
--    control (components/admin/member-cert-manage.tsx) could already write
--    'revoked' into it. But a bare status flip keeps no history: set a row to
--    'revoked' and back to 'active' and the record itself shows no trace that
--    the credential was ever pulled, who pulled it, or why. The audit log is a
--    separate table that another workstream owns; the certification row must
--    carry the fact too, because every consumer of a credential reads the row.
--
--    So: revoked_at / revoked_reason / revoked_by, all nullable and additive.
--    Nothing is ever deleted — a revoked credential stays on the member's
--    record (and in the admin's list) with its dates and number intact, which
--    is what "reversible by record" means: reinstating it clears the three
--    revocation columns and leaves the credential's own history untouched.
--
-- 2. THE PUBLIC DIRECTORY VIEW GETS A SECOND LOCK
--    public.directory_credentials (035) is the privacy AND validity boundary
--    for the public /verify and /directory pages: it already filters
--    `c.status = 'active'`, so a revoked credential drops out of public
--    verification the moment its status changes. Re-asserted here with
--    `AND c.revoked_at IS NULL` so the two facts cannot disagree — a row whose
--    status is written back to 'active' by any other path while it still
--    carries a revocation stamp stays OUT of public verification until the
--    revocation is explicitly cleared. The projection (column list) is
--    unchanged, so no app code or grant changes.
--
--    Every existing row has revoked_at IS NULL (the column is new), so this
--    narrowing changes nothing about the 260 certifications already on file.
--
-- 3. THE GENERATED CERTIFICATE + WALLET CARD
--    src/lib/certificate-pdf.ts already renders both documents with pdf-lib
--    (an existing dependency). Issuing a credential now generates them and
--    stores them in the EXISTING PRIVATE `member-documents` bucket under
--    <member_id>/certs/<cert_id>/, served only through short-lived signed
--    URLs — no new bucket, nothing public. `certificate_url` (024) keeps its
--    meaning: the scan of a paper certificate an admin uploaded. These two
--    columns hold the documents ABCAC generated, so the member's page can show
--    the certificate that actually exists instead of "ABCAC will attach it
--    here when issued".
--
-- Additive + idempotent: safe to re-run, no data backfill required.
-- NOT APPLIED TO ANY DATABASE by this change.
-- ───────────────────────────────────────────────────────────

ALTER TABLE public.certifications
  ADD COLUMN IF NOT EXISTS revoked_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT,
  ADD COLUMN IF NOT EXISTS revoked_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.certifications
  ADD COLUMN IF NOT EXISTS generated_certificate_path TEXT,
  ADD COLUMN IF NOT EXISTS generated_wallet_card_path TEXT;

-- Revoked credentials are the set staff review; keep the index off the 260
-- live rows that are not revoked.
CREATE INDEX IF NOT EXISTS idx_certifications_revoked
  ON public.certifications (revoked_at)
  WHERE revoked_at IS NOT NULL;

-- Re-assert the public verification view with the revocation lock. Same
-- columns, same grants — only the WHERE clause narrows.
CREATE OR REPLACE VIEW public.directory_credentials AS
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
    AND c.revoked_at IS NULL
    AND p.directory_opt_out = false
    AND c.cert_number IS NOT NULL
    AND btrim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) <> '';

GRANT SELECT ON public.directory_credentials TO anon, authenticated;
