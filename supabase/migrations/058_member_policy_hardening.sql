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
-- Admin access is unchanged (admin_all_profiles / admin_all_applications, 002).
-- Idempotent.

-- ───────────────────────────────────────────────────────────
-- 1. PROFILES — members: read and update their own row, nothing else
-- ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "members_own_profile"        ON public.profiles;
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
DROP POLICY IF EXISTS "members_select_own_applications" ON public.applications;

CREATE POLICY "members_select_own_applications" ON public.applications
  FOR SELECT USING (auth.uid() = member_id);
