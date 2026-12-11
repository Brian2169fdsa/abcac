-- ABCAC — let the clean-up that follows a deleted account through the
-- CEU / document delete guards.
--
-- WHY
--   053 added guard_ceu_delete and guard_document_delete: a member may delete
--   their own CEU record or document only while it is still 'pending'. Both
--   guards let an admin and the service role through, and refuse everyone
--   else once the row has been reviewed.
--
--   "Everyone else" turned out to include the database's own clean-up.
--   Deleting a user (Supabase dashboard "Delete user", or
--   auth.admin.deleteUser) deletes the auth.users row; profiles follows by
--   ON DELETE CASCADE, and ceu_records / documents follow profiles the same
--   way. That cascade runs as supabase_auth_admin with no request JWT, so
--   is_admin() is false and auth.role() is NULL, the guard raised
--       This CEU record has already been reviewed and can no longer be deleted.
--   and the whole user deletion failed with "Database error deleting user"
--   for any member with a reviewed CEU record or reviewed document.
--
-- WHAT
--   Both guards now also let the delete through when BOTH of these hold:
--     1. pg_trigger_depth() > 1 — the DELETE was issued from inside another
--        trigger (the foreign-key cascade), not by a statement a client sent.
--        A DELETE a member sends through the API reaches this guard at
--        depth 1, so the rule below can never apply to it.
--     2. the profile that owns the row no longer exists. During the cascade
--        the profiles row is already gone when its children are removed; at
--        any other time the foreign key (member_id -> profiles.id) guarantees
--        it is there.
--   Either test alone would do today. Together they do not depend on which
--   other tables happen to cascade or what other triggers exist: the only
--   rows this lets go are rows whose owner has just been deleted, which the
--   foreign key would not allow to remain anyway. A member cannot produce
--   that state — profiles has no DELETE policy for members (only
--   admin_all_profiles), and nothing a member can write to deletes from
--   profiles, ceu_records or documents.
--
--   Everything else is the 053 body unchanged: same SECURITY DEFINER,
--   search_path, admin / service_role bypass, messages, and the same
--   triggers (tr_guard_ceu_delete, tr_guard_document_delete — not recreated
--   here). A member's direct delete of a reviewed record is still refused; a
--   member's delete of a pending record still works.
--
-- Safe to run more than once (CREATE OR REPLACE only; no data is changed).

CREATE OR REPLACE FUNCTION public.guard_ceu_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This CEU record has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_document_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This document has already been reviewed and can no longer be deleted.';
  END IF;
  RETURN OLD;
END; $$;
