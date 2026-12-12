-- ABCAC — LIMITED STAFF ROLE (workstream O: admin safety)
--
-- Adds a fourth portal_role tier, 'staff', between 'member' and 'admin':
--
--   member     own rows only, no admin console
--   staff      MAY OPEN the admin console and READ the queues and member
--              records. MAY NOT change anything.
--   admin      full staff write access
--   superadmin admin, plus minting/demoting roles
--
-- ── Why this is enforced here and not only in the UI ─────────────────────────
-- A role that only hides buttons is not a safety feature. A staff user holds a
-- real Supabase session and can send their JWT straight to /rest/v1/<table>
-- with the public anon key, so the boundary has to live in the database. It
-- does, in two layers:
--
--   1. `public.is_admin()` is NOT widened. It stays true for exactly
--      'admin' and 'superadmin'. Every existing write policy in migrations
--      002/004/009 is `USING (is_admin()) WITH CHECK (is_admin())`, so the new
--      tier is locked out of every one of them by construction — this
--      migration cannot accidentally grant a write it did not think about.
--   2. `public.is_staff()` is new and is used ONLY in FOR SELECT policies.
--      There is deliberately no staff INSERT, UPDATE or DELETE policy
--      anywhere, so a staff JWT reads and nothing more.
--
-- The application layer mirrors this split: src/lib/auth/roles.ts keeps
-- `isAdminRole()` at admin|superadmin (gating every mutating server action) and
-- adds `isStaffRole()`, used only by the middleware and the admin layout to let
-- the tier through the door.
--
-- NOT INCLUDED, on purpose: `admin_audit_log` gets no staff read policy. The
-- audit trail names who did what and is being reworked in another workstream;
-- staff read access to it is a separate decision. A staff user opening the
-- Audit page therefore sees an empty table rather than other people's actions.
--
-- IMPORTANT: this migration must be applied to the live database via the
-- Supabase Management API. It is NOT run against production from this PR.
-- Idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).

-- ───────────────────────────────────────────────────────────
-- 1. ALLOW THE 'staff' VALUE
--    The CHECK constraint from 026 permits only member|admin|superadmin, so
--    without this widening every attempt to assign the tier is rejected (the
--    same trap that silently broke the 025 superadmin seed).
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_portal_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_portal_role_check
  CHECK (portal_role = ANY (ARRAY['member'::text, 'staff'::text, 'admin'::text, 'superadmin'::text]));

-- ───────────────────────────────────────────────────────────
-- 2. STAFF HELPER  (SECURITY DEFINER bypasses RLS → no recursion)
--    True for staff AND the tiers above it, so a single predicate covers
--    "may read the console". Mirrors the shape of is_admin() / is_superadmin().
-- ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND portal_role IN ('staff', 'admin', 'superadmin')
  );
$$;

COMMENT ON FUNCTION public.is_staff() IS
  'True for portal_role staff|admin|superadmin. Use in FOR SELECT policies only; writes gate on is_admin().';

-- is_admin() is intentionally left exactly as migration 025 defined it
-- (admin|superadmin). Re-stated here as the contract this migration depends on:
-- if a later migration widens it to include 'staff', the limited tier silently
-- becomes a full admin everywhere.

-- ───────────────────────────────────────────────────────────
-- 3. READ-ONLY POLICIES FOR STAFF
--    SELECT only, on the tables the admin console renders. Each is created only
--    if the table actually exists, so the migration is safe to run against a
--    database that is behind on optional tables.
-- ───────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  readable text[] := ARRAY[
    -- member records
    'profiles', 'certifications', 'employment_records', 'other_certifications',
    'supervision_records', 'legacy_members',
    -- review queues
    'ceu_records', 'documents', 'document_requests', 'applications',
    'name_change_requests', 'verification_requests', 'reciprocity_requests',
    'testing_requests',
    -- correspondence + money (read-only; refunds stay admin-only)
    'messages', 'notifications', 'invoices', 'payments', 'payment_submissions',
    'payment_events', 'member_tasks',
    -- automation visibility (the kill switch and config stay admin-only)
    'automation_runs'
  ];
BEGIN
  FOREACH t IN ARRAY readable LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'staff_read_' || t, t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT USING (public.is_staff())',
        'staff_read_' || t, t
      );
    END IF;
  END LOOP;
END
$$;

-- ───────────────────────────────────────────────────────────
-- 4. BELT AND BRACES — the role-immutability guard
--    guard_profile_update() (025, hardened in 036) already pins portal_role for
--    every caller that is not a superadmin or the service role, and a staff
--    user is not is_admin(), so they fall through to the member branch. Staff
--    also have no UPDATE policy on profiles, so they cannot reach another
--    member's row at all. No change to the trigger is needed; stated here so a
--    reviewer does not have to re-derive it.
-- ───────────────────────────────────────────────────────────

-- ───────────────────────────────────────────────────────────
-- 5. NO SEED
--    This migration creates the tier; it promotes nobody. A superadmin assigns
--    it from Admin → Members → (member) → Role management. Assigning 'staff' is
--    a de-escalation from admin and needs no confirmation step; granting admin
--    or superadmin does (enforced in changeMemberRole).
-- ───────────────────────────────────────────────────────────
