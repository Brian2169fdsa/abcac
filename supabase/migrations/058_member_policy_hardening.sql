-- ABCAC — MEMBER POLICY HARDENING (profiles, applications)
--
-- Two member policies from 001 are still FOR ALL, which grants INSERT and DELETE
-- as well as SELECT and UPDATE. The guard triggers added later (009/025 on
-- profiles, 029 on applications) cover UPDATE (and INSERT on applications) only,
-- which leaves two holes:
--
-- 1. profiles: tr_guard_profile_update is BEFORE UPDATE only. A signed-in member
--    could DELETE their own profile row and INSERT it again with
--    portal_role = 'superadmin' and account_status = 'approved'. Nothing pinned
--    those columns on INSERT.
--    Members never need to insert or delete a profile: the row is created by the
--    SECURITY DEFINER signup trigger, and every member write in the app is an
--    UPDATE.
--
-- 2. applications: guard_application_write pins status / reviewed_at /
--    admin_notes / est_completion, but not member_notes, and DELETE is open. A
--    member could rewrite or delete a packet after staff reviewed it, or insert
--    or edit a Certification Sync application whose stored plan (months charged,
--    target expiration date) they chose themselves.
--    Every member write to applications in the app goes through server actions
--    using the service role (account/forms/actions.ts,
--    account/certification-sync/save-certification-sync.ts), so members only
--    need SELECT.
--
-- 3. PRE-REPO POLICY NAMES. The live database was first built from the original
--    static-portal schema, whose member policies are named "member_…" (singular),
--    not the "members_…" names 001 uses. 036 documents one of them
--    (member_update_own_profile) as verified live. Dropping only the 001 names
--    therefore leaves the original policies in place there, and two of those are
--    FOR ALL:
--      member_all_own_applications  — keeps hole 2 above open after this migration
--      member_all_own_certs         — 013 dropped "members_own_certs" for exactly
--                                     this reason, but not this name, so on such a
--                                     database a member can still INSERT a
--                                     fabricated active credential
--    Both were reproduced in a local dry run (docs/ship/07-migration-dry-run.md).
--    They are dropped here by name. DROP POLICY IF EXISTS is a no-op on a
--    database that never had them, and members keep read access through the
--    SELECT policies created below / in 013.
--
-- Admin access is unchanged (admin_all_profiles / admin_all_applications /
-- admin_all_certs, 002). Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. PROFILES — members: read and update their own row, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_profile"        ON public.profiles;
DROP POLICY IF EXISTS "member_select_own_profile"  ON public.profiles;  -- pre-repo name
DROP POLICY IF EXISTS "member_update_own_profile"  ON public.profiles;  -- pre-repo name
DROP POLICY IF EXISTS "members_select_own_profile" ON public.profiles;
DROP POLICY IF EXISTS "members_update_own_profile" ON public.profiles;

CREATE POLICY "members_select_own_profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

CREATE POLICY "members_update_own_profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- ───────────────────────────────────────────────────────────
-- 2. APPLICATIONS — members: read their own rows, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_applications"        ON public.applications;
DROP POLICY IF EXISTS "member_all_own_applications"     ON public.applications;  -- pre-repo name
DROP POLICY IF EXISTS "members_select_own_applications" ON public.applications;

CREATE POLICY "members_select_own_applications" ON public.applications
  FOR SELECT USING (auth.uid() = member_id);

-- ───────────────────────────────────────────────────────────
-- 3. CERTIFICATIONS — members: read their own rows, nothing else (013's rule,
--    applied to the pre-repo policy name as well)
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_certs"    ON public.certifications;
DROP POLICY IF EXISTS "member_all_own_certs" ON public.certifications;  -- pre-repo name
DROP POLICY IF EXISTS "members_read_certs"   ON public.certifications;

CREATE POLICY "members_read_certs" ON public.certifications
  FOR SELECT USING (auth.uid() = member_id);
