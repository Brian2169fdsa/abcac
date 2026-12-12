-- ===========================================================================
-- ABCAC — CREATE THE FOUR ADMIN ACCOUNTS
--
-- Written 2026-12-12. Paste this whole file into the Supabase SQL editor
-- (Dashboard -> SQL Editor -> New query -> paste -> Run) and run it once.
-- It prints a four-row table at the end. If you see four rows, all with
-- portal_role = admin, you are done.
--
-- ---------------------------------------------------------------------------
-- WHAT IT DOES
--   Creates four NEW portal accounts for ABCAC board/staff, each able to sign
--   in at /login with the shared password ABCAC123 and reach the admin console:
--
--     Katherine Nisbet   knisbet5@gmail.com
--     Eric Perry         eperry618@gmail.com
--     Carole             carole0315@aol.com
--     Anthony Renello    tonyrenello@gmail.com
--
--   For each one it writes exactly three rows:
--     1. auth.users       — the login, with the password already hashed and
--                           email_confirmed_at set, so nobody has to click a
--                           confirmation link before the meeting.
--     2. auth.identities  — the email identity. WITHOUT THIS ROW, EMAIL
--                           SIGN-IN FAILS even though the user exists.
--     3. public.profiles  — portal_role = 'admin', account_status =
--                           'approved'. (The profile row is actually created
--                           for us by the existing handle_new_user trigger the
--                           instant the auth user appears; this script then
--                           sets the role and the status on it.)
--
-- ---------------------------------------------------------------------------
-- WHAT IT DOES *NOT* TOUCH
--   No member record is created, changed or deleted. Your 288 member profiles
--   and 260 certifications are not read or written here. There is no DELETE,
--   no TRUNCATE, no DROP, and no UPDATE anywhere in this file that is not
--   restricted to those four email addresses.
--
--   No certification, payment, invoice, document or application row is
--   touched. No table, column, constraint, policy, view or function is
--   created, altered or dropped. (The single CREATE EXTENSION IF NOT EXISTS
--   below is a no-op on Supabase, which ships pgcrypto already; it is there so
--   the script cannot fail for want of crypt().)
--
--   It creates four NEW accounts and changes no existing record — with one
--   honest caveat. If one of those four addresses somehow ALREADY has a portal
--   account, the script does not create a second one: it promotes the existing
--   account to admin and changes NOTHING ELSE about it (no name, no
--   cert_status), and says so in the output. These are board/staff addresses,
--   so this should not happen; the script is built not to do damage if it does.
--
-- ---------------------------------------------------------------------------
-- IT IS IDEMPOTENT
--   Run it twice, ten times — same result, no error, no duplicates. Every
--   write is keyed on the email address and skipped if it is already there.
--
--   One deliberate exception: a re-run does NOT reset the password of an
--   account that already exists. If somebody has already changed their own
--   password, running this again will not undo that. Use the commented
--   section at the very bottom if you really do need to force a password.
--
-- ---------------------------------------------------------------------------
-- THE ONE THING THAT WOULD MAKE THIS FAIL SILENTLY, AND HOW IT IS HANDLED
--   public.profiles carries a role-immutability trigger,
--   tr_guard_profile_update (migration 025, hardened in 036). On any UPDATE it
--   runs guard_profile_update(), which allows a change to portal_role ONLY for
--   a superadmin session or the service_role, and otherwise silently overwrites
--   the new value with the old one:
--
--       IF public.is_superadmin() OR (SELECT auth.role()) = 'service_role'
--         THEN RETURN NEW; END IF;
--       NEW.portal_role := OLD.portal_role;     -- <- silent revert
--
--   The Supabase SQL editor is NEITHER of those: it connects as `postgres`,
--   so auth.uid() is NULL (is_superadmin() is false) and auth.role() is NULL
--   (not 'service_role'). Pasted as-is, the UPDATE would appear to succeed and
--   leave portal_role = 'member' and account_status = 'pending' — four
--   accounts that cannot open the console and are sitting in the Approvals
--   queue instead. That is exactly the 1am "it ran fine but nothing works".
--
--   So this script does what migrations 026 and 033 already do for the same
--   reason: it disables that one trigger for the length of the update and
--   re-enables it immediately. Everything runs inside a single DO block, which
--   is a single transaction, so if ANY part of this fails the whole thing rolls
--   back — including the disable. The trigger cannot be left switched off.
--
--   (Note: disabling the trigger takes a brief exclusive lock on
--   public.profiles. The script does four small updates, so this is a
--   sub-second pause for anyone loading a page, not an outage.)
--
--   If the DISABLE line itself is ever refused with a permissions error, the
--   other way in is to make auth.role() report the service role for the
--   transaction instead, which needs no ownership:
--       SET LOCAL request.jwt.claim.role = 'service_role';
--       SET LOCAL request.jwt.claims = '{"role":"service_role"}';
--   Don't reach for that unless the DISABLE fails — the disable is the route
--   this database has actually taken before.
--
-- ---------------------------------------------------------------------------
-- WHY 'admin' AND NOT 'superadmin'
--   admin = everything these four need: edit member records, issue and revoke
--   credentials, approve accounts, refund payments, run the queues.
--   superadmin additionally mints and demotes admins (and can demote you).
--   Only the two existing superadmin accounts keep that. 'staff' is the
--   read-only tier — it cannot act, so it is not what was asked for here.
--   See docs/ADMIN-ACCOUNTS.md for the table.
-- ===========================================================================

-- pgcrypto supplies crypt() / gen_salt(). Supabase ships it in the
-- `extensions` schema already; this line is a no-op there and only exists so
-- the script cannot fail with "function extensions.crypt does not exist".
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

DO $abcac_admins$
DECLARE
  -- The four accounts, in one place. Nothing in this script reads any address
  -- other than these. Carole's surname was not given, so last_name is NULL.
  seed CONSTANT jsonb := '[
    {"email": "knisbet5@gmail.com",    "first_name": "Katherine", "last_name": "Nisbet"},
    {"email": "eperry618@gmail.com",   "first_name": "Eric",      "last_name": "Perry"},
    {"email": "carole0315@aol.com",    "first_name": "Carole",    "last_name": null},
    {"email": "tonyrenello@gmail.com", "first_name": "Anthony",   "last_name": "Renello"}
  ]'::jsonb;

  acct        jsonb;
  addr        text;
  fname       text;
  lname       text;
  uid         uuid;
  is_new      boolean;
  n_created   integer := 0;
  n_promoted  integer := 0;
  n_identity  integer := 0;
BEGIN
  -- ── Stand the role guard down for the length of this transaction ─────────
  -- See the header. Re-enabled below; rolled back automatically on any error.
  ALTER TABLE public.profiles DISABLE TRIGGER tr_guard_profile_update;

  FOR acct IN SELECT value FROM jsonb_array_elements(seed) AS t(value) LOOP
    addr  := lower(acct->>'email');
    fname := acct->>'first_name';
    lname := acct->>'last_name';

    -- ── 1. auth.users ─────────────────────────────────────────────────────
    SELECT u.id INTO uid FROM auth.users u WHERE lower(u.email) = addr;
    is_new := uid IS NULL;

    IF is_new THEN
      uid := gen_random_uuid();

      INSERT INTO auth.users (
        instance_id,
        id,
        aud,
        role,
        email,
        encrypted_password,
        email_confirmed_at,
        raw_app_meta_data,
        raw_user_meta_data,
        created_at,
        updated_at,
        -- GoTrue expects these to be empty strings rather than NULL.
        confirmation_token,
        recovery_token,
        email_change_token_new,
        email_change
      ) VALUES (
        '00000000-0000-0000-0000-000000000000'::uuid,
        uid,
        'authenticated',
        'authenticated',
        addr,
        -- Hashed with bcrypt. The plain password is never stored.
        extensions.crypt('ABCAC123', extensions.gen_salt('bf')),
        now(),                      -- email already confirmed: no link to click
        '{"provider": "email", "providers": ["email"]}'::jsonb,
        jsonb_build_object(
          'first_name',  fname,
          'last_name',   lname,
          'cert_status', 'staff'    -- board/staff, not a credential holder
        ),
        now(),
        now(),
        '', '', '', ''
      );
      -- The handle_new_user trigger has now created the matching
      -- public.profiles row and notification_preferences row.
      n_created := n_created + 1;
    ELSE
      RAISE NOTICE '% already had an account — promoting it to admin and changing nothing else about it.', addr;
      n_promoted := n_promoted + 1;
    END IF;

    -- ── 2. auth.identities — without this row, email sign-in fails ────────
    IF NOT EXISTS (
      SELECT 1 FROM auth.identities i
      WHERE i.user_id = uid AND i.provider = 'email'
    ) THEN
      INSERT INTO auth.identities (
        id, user_id, provider_id, provider, identity_data, created_at, updated_at
      ) VALUES (
        gen_random_uuid(),
        uid,
        addr,                       -- provider_id for the email provider
        'email',
        jsonb_build_object(
          'sub',            uid::text,
          'email',          addr,
          'email_verified', true,
          'phone_verified', false
        ),
        now(),
        now()
      );
      n_identity := n_identity + 1;
    END IF;

    -- ── 3. public.profiles ────────────────────────────────────────────────
    -- Belt and braces: the trigger above normally creates this row. This only
    -- fires if the auth user already existed without a profile.
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = uid) THEN
      IF EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = addr) THEN
        -- A profile with this email that belongs to a different auth user.
        -- Stop rather than guess: nothing has been committed at this point.
        RAISE EXCEPTION
          'A profile already exists for % but it is not linked to auth user %. Stopping — nothing was changed. Check this one by hand.',
          addr, uid;
      END IF;
      INSERT INTO public.profiles (id, email, first_name, last_name, cert_status, account_status)
      VALUES (uid, addr, fname, lname, 'staff', 'approved');
    END IF;

    IF is_new THEN
      -- A brand-new account this script created: set everything.
      UPDATE public.profiles
         SET portal_role    = 'admin',
             account_status = 'approved',   -- keeps them out of the Approvals queue
             first_name     = fname,
             last_name      = lname,
             cert_status    = 'staff',
             updated_at     = now()
       WHERE id = uid;
    ELSE
      -- An account that already existed: grant the role and open the portal,
      -- and touch nothing else — no name, no cert_status, no contact details.
      UPDATE public.profiles
         SET portal_role    = 'admin',
             account_status = 'approved',
             updated_at     = now()
       WHERE id = uid;
    END IF;
  END LOOP;

  -- ── Put the role guard back ─────────────────────────────────────────────
  ALTER TABLE public.profiles ENABLE TRIGGER tr_guard_profile_update;

  RAISE NOTICE 'Done. % account(s) created, % existing account(s) promoted, % email identity row(s) added. Role guard re-enabled.',
    n_created, n_promoted, n_identity;
END
$abcac_admins$;

-- ===========================================================================
-- DID IT WORK? — four rows, every one of them admin / approved / true.
-- ===========================================================================
SELECT
  p.email,
  btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) AS name,
  p.portal_role,
  p.account_status,
  (u.email_confirmed_at IS NOT NULL)                       AS email_confirmed,
  (u.encrypted_password IS NOT NULL)                       AS password_set,
  EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE i.user_id = u.id AND i.provider = 'email'
  )                                                        AS can_sign_in_with_email,
  p.created_at
FROM public.profiles p
JOIN auth.users u ON u.id = p.id
WHERE lower(p.email) IN (
  'knisbet5@gmail.com',
  'eperry618@gmail.com',
  'carole0315@aol.com',
  'tonyrenello@gmail.com'
)
ORDER BY p.email;

-- ===========================================================================
-- AFTER THE MEETING — FORCING A PASSWORD. COMMENTED OUT ON PURPOSE.
--
-- Do not run this unless you mean to overwrite what someone has already set.
-- Change the password text first, change the email list to just the one person
-- if it is just one person, then uncomment the four lines and run them.
--
-- UPDATE auth.users
--    SET encrypted_password = extensions.crypt('PUT-THE-NEW-PASSWORD-HERE', extensions.gen_salt('bf')),
--        updated_at         = now()
--  WHERE lower(email) IN ('knisbet5@gmail.com', 'eperry618@gmail.com', 'carole0315@aol.com', 'tonyrenello@gmail.com');
--
-- THE PROPER WAY, which does not need SQL at all: Supabase Dashboard ->
-- Authentication -> Users -> search the address -> click the row -> the "..."
-- menu on the right -> "Send password recovery". The person gets an email and
-- picks their own password, which you never see. That is the one to use once
-- the meeting is over; the SQL above is only for the case where someone is
-- locked out and cannot receive the email.
-- ===========================================================================
