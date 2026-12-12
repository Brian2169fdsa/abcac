-- 078 — Pin the signup trigger's search_path.
--
-- `public.handle_new_user()` is the trigger that runs on EVERY new account:
-- it creates the member's `profiles` row and their `notification_preferences`
-- row from the auth metadata. It is `SECURITY DEFINER`, so it executes with
-- the privileges of its owner rather than the signing-up user's — and it is
-- the only `SECURITY DEFINER` function in this directory that never set
-- `search_path`. All fifty others do (`002`, `009`, `025`, `034`, `048`,
-- `053`, `058`, `064`, `065`, `066`, `070`, `073`, `076`, …), so this is an
-- oversight carried forward unchanged through `001` → `006` → `007` → `021`
-- rather than a deliberate exception.
--
-- Why it matters: an unqualified name inside a `SECURITY DEFINER` body is
-- resolved against whatever `search_path` the CALLING session happens to
-- have. A schema earlier on that path can shadow `profiles` or
-- `notification_preferences`, and the shadowing object is then written — or
-- read — with the owner's privileges. Pinning the path removes the question.
-- Supabase's own database linter reports the same thing as
-- `function_search_path_mutable`.
--
-- WHAT THIS CHANGES: the `SET search_path` clause, and nothing else. The body
-- below is byte-for-byte the body from `021_signup_cert_numbers.sql` — same
-- columns, same `COALESCE(... 'applying')`, same `account_status` of
-- 'pending', same `ON CONFLICT ... DO NOTHING` on both inserts.
--
-- `ON CONFLICT (id) DO NOTHING` on `profiles` is deliberate and is preserved:
-- the 283 pre-created legacy accounts already hold a `profiles` row with
-- `account_status = 'approved'`, and that row must NOT be reset to 'pending'
-- when its owner signs up. Changing this clause would lock 283 real members
-- out of the portal behind the approval gate.
--
-- `public, pg_temp` rather than bare `public`: `pg_temp` is always searched
-- implicitly, so leaving it out does not remove it — naming it last puts it
-- after `public`, where a temporary table cannot shadow a real one. The same
-- two functions this repo added most recently use that form.
--
-- NOT APPLIED BY THIS COMMIT. The owner runs migrations; nothing here touches
-- the production database. Re-running it is safe: `CREATE OR REPLACE` on an
-- existing function with an unchanged signature, and no DDL on any table.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (
    id, email, first_name, last_name, phone, cert_status,
    account_status, submitted_cert_numbers
  )
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'first_name',
    NEW.raw_user_meta_data->>'last_name',
    NEW.raw_user_meta_data->>'phone',
    COALESCE(NEW.raw_user_meta_data->>'cert_status', 'applying'),
    'pending',
    NEW.raw_user_meta_data->>'cert_numbers'
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.notification_preferences (member_id)
  VALUES (NEW.id)
  ON CONFLICT (member_id) DO NOTHING;

  RETURN NEW;
END;
$$;
