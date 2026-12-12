# Admin accounts — the four board/staff logins

Written 2026-12-12.

Four new admin accounts for ABCAC board/staff. They are **not** member
accounts: they hold no certification and appear in no public directory listing.

| Name | Email | Role | Starter password |
| --- | --- | --- | --- |
| Katherine Nisbet | knisbet5@gmail.com | `admin` | `ABCAC123` |
| Eric Perry | eperry618@gmail.com | `admin` | `ABCAC123` |
| Carole (surname not given) | carole0315@aol.com | `admin` | `ABCAC123` |
| Anthony Renello | tonyrenello@gmail.com | `admin` | `ABCAC123` |

They sign in at `/login` with the address and that password, and land in the
admin console at `/admin`. The email is pre-confirmed — there is no link to
click first — and the account is pre-approved, so none of them lands in the
Approvals queue.

## What they can do once in

Everything an ABCAC administrator does: edit member records, issue, renew and
revoke credentials, approve or reject new accounts, review CEUs and documents,
handle verification, name-change and reciprocity requests, send messages and
reminders, create and void invoices, and refund payments.

Two things they cannot do: change anybody's role (including their own), and
touch the automation kill switch. Those are superadmin only.

## Creating them — two ways

### Recommended: paste the SQL

1. Supabase Dashboard → your ABCAC project → **SQL Editor** → **New query**.
2. Open `CREATE-ADMIN-ACCOUNTS.sql` from the repository root, copy the whole
   file, paste it in.
3. **Run**.

You should get a four-row table back:

| email | name | portal_role | account_status | email_confirmed | password_set | can_sign_in_with_email |
| --- | --- | --- | --- | --- | --- | --- |
| carole0315@aol.com | Carole | admin | approved | true | true | true |
| eperry618@gmail.com | Eric Perry | admin | approved | true | true | true |
| knisbet5@gmail.com | Katherine Nisbet | admin | approved | true | true | true |
| tonyrenello@gmail.com | Anthony Renello | admin | approved | true | true | true |

Four rows, every `portal_role` reading `admin`, every `account_status` reading
`approved`, and every `true` actually `true` — that is the whole check. If
`portal_role` says `member`, or you get fewer than four rows, stop and say so;
do not re-run and hope.

Safe to run twice. It will not duplicate anyone and it will not error. It also
will not reset a password somebody has already changed.

Read the header comment in that file if you want to know why it switches one
trigger off and straight back on: `public.profiles` carries a role-immutability
guard that silently rewrites `portal_role` back to its old value for any caller
that is not a superadmin or the service key, and the SQL editor is neither.
Without that handling the paste looks successful and leaves you four ordinary
members.

### Alternative: run the script

Needs Node and the service-role key.

```bash
SUPABASE_URL=https://<your-project>.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=<service role key> \
  npx tsx scripts/create-admin-accounts.ts            # dry run, writes nothing

SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  npx tsx scripts/create-admin-accounts.ts --apply    # actually creates them
```

A dry run is the default and prints exactly what it would do. Nothing is
written without `--apply`. The script reads the role back after setting it and
fails loudly rather than reporting success it cannot confirm.

The service-role key is in Dashboard → **Project Settings** → **API** →
`service_role` `secret`. It bypasses every permission check in the database.
Don't paste it into anything that keeps a history.

## The tiers

| | member | staff | admin | superadmin |
| --- | --- | --- | --- | --- |
| Own portal pages | yes | yes | yes | yes |
| Open the admin console | no | yes | yes | yes |
| Read member records and every queue | no | yes | yes | yes |
| Edit members, issue/revoke credentials, approve accounts, refund | no | **no** | yes | yes |
| Change anyone's role; mint or demote admins | no | no | **no** | yes |
| Automation kill switch | no | no | no | yes |

`staff` is genuinely read-only — it is enforced in the database, not just by
hiding buttons, so a staff login cannot write even if someone goes at the API
directly. `admin` is the acting tier. `superadmin` is the two existing owner
accounts; nothing here changes that, and these four cannot promote themselves.

## Security note

One known password shared across four accounts is fine for handing out at
tomorrow's meeting. It is not fine as the standing arrangement, because
`ABCAC123` is written down in this repository and because four people sharing
one credential means the audit log can no longer tell you who did what.

After the meeting, do this:

1. Have each of the four use **Forgot password** on the login page, or send
   them a reset yourself: Dashboard → **Authentication** → **Users** → find the
   address → the **…** menu on the right → **Send password recovery**. They
   pick their own password and you never see it.
2. For anyone who only needs to *look* — read the queues, check a member's
   record — set them to `staff` instead of `admin`. Admin → Members → the
   person → Role management. Takes a few seconds and removes the ability to
   change anything by accident.

That is the whole fix. It is two minutes of work and it is worth doing this
week rather than next quarter.

## Revoking one of these accounts

Someone leaves the board. Two steps, in this order:

1. **Take the access away.** Sign in as a superadmin → Admin → **Members** →
   find them → **Role management** → set the role to `member`. The admin
   console is shut to them from the next page load; the middleware and the
   database both refuse them. Do this first — it is the step that matters.
2. **Shut the login.** Dashboard → **Authentication** → **Users** → find the
   address → the **…** menu → **Delete user**. That removes the login and, by
   cascade, their profile row.

If you only want to pause someone rather than remove them, do step 1 and stop
there. Step 2 is not reversible.

Do not run step 2 against anybody who might be a real member as well as a board
member — deleting the auth user deletes their member profile with it. Check
Admin → Members for a certification on the account first. If there is one, do
step 1 only.
