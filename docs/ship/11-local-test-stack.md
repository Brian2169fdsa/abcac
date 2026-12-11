# Local test stack: the whole portal on one machine

This runs the member portal, staff admin, sign-in, database, file storage and email **entirely on
your own computer**, so the app can be click-tested end to end without touching the live site.

- It never contacts the hosted Supabase project, Stripe, Resend, or any other outside service.
- It uses only the Supabase CLI's public local demo keys. No real key is needed or read.
- The database is built from the same 66 migration files as production (`supabase/migrations`),
  applied by the Supabase CLI in order.

Built and first run on 2026-12-11 (Supabase CLI 3.6.0, Postgres 17.12, Auth v2.199.0,
PostgREST v16.7, Storage v1.106.5, Mailpit v1.31.3).

## What you need

- Docker (Docker Desktop, or the `docker` service on Linux). About 3 GB of disk for images.
- Node 18 or newer, and `npm install` already run in this folder.

## Start, seed, run

```bash
scripts/local-stack/up.sh          # Supabase services + all migrations; writes .env.test.local
node scripts/seed-test-data.mjs    # the seven test accounts (safe to run again)
scripts/local-stack/dev.sh         # the app on http://localhost:3000 (add --detach for background)
node scripts/local-stack/smoke.mjs # optional: automatic browser check of the main paths
```

`up.sh --seed` does the first two in one go. `up.sh --reset` wipes the local database and re-applies
every migration (then seed again).

| What | Address |
|---|---|
| The app | http://localhost:3000 |
| Supabase API (sign-in `/auth/v1`, data `/rest/v1`, files `/storage/v1`) | http://127.0.0.1:54321 |
| Database | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` |
| Mail catcher (every email Supabase Auth sends) | http://127.0.0.1:54324 |

## Stop

```bash
scripts/local-stack/down.sh            # stops the app and Supabase; local data is kept
scripts/local-stack/down.sh --wipe     # also deletes the local database and uploaded files
scripts/local-stack/down.sh --docker   # also stops the Docker daemon, if up.sh had to start it
```

## Settings the app runs with

`up.sh` writes `.env.test.local` (git-ignored by the `.env*.local` rule) and `dev.sh` loads it.
Next.js does not read that file by itself in dev mode; start the app with `dev.sh`, or copy the
file to `.env.local`.

| Name | Value | Why |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3000` | Links in emails and redirects |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` | `http://127.0.0.1:54321` | The local stack |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase CLI local demo keys | Open nothing but this machine's stack |
| `NEXT_PUBLIC_PAYMENTS_ENABLED` | `false` | Launch setting (runbook step 5): no online pay buttons |
| `PORTAL_ACCOUNT_APPROVAL_REQUIRED` | `true` | Launch setting: new sign-ups wait for staff approval |
| `CRON_SECRET` | `local-test-cron-secret` | Lets the `/api/cron/*` jobs be called locally |
| Stripe, Resend, Anthropic, ClickUp | not set | No outside service is used. The portal's own emails (Resend) are therefore not sent; in-portal notices still appear. |

## Email

Sign-up confirmation is **on**, as in production. Supabase Auth's emails (confirm sign-up, reset
password, invitation, change email) are not delivered anywhere: they are caught by Mailpit.

- Read them in a browser at http://127.0.0.1:54324, or
- `scripts/local-stack/mail.sh someone@example.test` prints the newest email to that address and its links.

The four email bodies are the ones `docs/ship/email-templates.md` section 4 tells the owner to
paste into the Supabase dashboard (copied to `scripts/local-stack/templates/`). So the local links
are the real `/auth/confirm?token_hash=…` links with the **Continue** page. If that document
changes, copy the bodies again.

## Test accounts

Created by `scripts/seed-test-data.mjs` through the service-role admin API. The script refuses to
run unless the Supabase address is `localhost` or `127.0.0.1`. Password for all: `Test-Passw0rd!`
(the same defaults the browser suite in `e2e/fixtures/accounts.ts` expects).

| Email | Who | Seeded with |
|---|---|---|
| `applicant@test.local` | New applicant, account approved | No certifications |
| `pending@test.local` | Signed up, waiting for staff approval | Held at the onboarding page |
| `holder@test.local` | Active certificate holder | CADAC `E2E-CADAC-0001` expiring in about 60 days; 4 approved CEUs (26 hours) and 2 pending; unpaid invoice `INV-E2E-0001` ($150); one staff message; one employer |
| `candidate@test.local` | Exam candidate | ADC testing request, awaiting payment |
| `expired@test.local` | Expired holder | CAC `E2E-CAC-0002`, expired about 90 days ago |
| `staff@test.local` | Staff admin | `portal_role = admin` |
| `superadmin@test.local` | Superadmin | `portal_role = superadmin` |

Running the seed again deletes and re-creates these seven accounts, and deletes the
`e2e-signup-<run>@test.local` accounts the browser tests registered. `--clean` removes them.

## What is and is not the same as production

Same: the migrations, Row Level Security, sign-in service, storage service and its bucket rules,
the email-link flow.

Different:

- **Postgres 17** locally. Check the live project's version (`SHOW server_version;`) and set
  `db.major_version` in `supabase/config.jsonc` to match if it is 15.
- A fresh database built from migration 001. The live database appears to have started from the
  older prototype schema (see `07-migration-dry-run.md`), so objects left over from it are not here.
- The database triggers that call the Supabase Edge Functions (`notify_events`) do nothing locally:
  the two Vault secrets they need are not set, and the functions are not running. Emails those
  functions send are not exercised.
- Left out to keep it light: Studio (the dashboard), Realtime, Edge Functions, image transforms,
  logs. Turn them on in `supabase/config.jsonc` and remove them from the `-x` list in `up.sh`.
- No Stripe and no Resend, by design.

## Notes for a cloud container

- If no Docker daemon is running and the script is run as root, `up.sh` starts `dockerd` itself
  with the `vfs` storage driver (log and pid in `scripts/local-stack/.state/`).
- Images are pulled from `ghcr.io` (`SUPABASE_INTERNAL_IMAGE_REGISTRY`). On 2026-12-11
  `public.ecr.aws` and Docker Hub both answered "toomanyrequests" from the container; `ghcr.io`
  worked. Override the variable to use another registry.
- `SUPABASE_BIN=/path/to/supabase` skips `npx` if the CLI is already installed.

## Files

| File | Purpose |
|---|---|
| `supabase/config.jsonc` | Local stack settings (ports, sign-in rules, email templates). Local only; not linked to any hosted project. |
| `scripts/local-stack/up.sh`, `down.sh`, `dev.sh`, `mail.sh` | Start, stop, run the app, read caught email |
| `scripts/local-stack/e2e.sh` | The browser tests in one command: stack up, re-seed, build the app from a copy, run `npm run e2e` (`--fresh --runs 2` for a clean double run). See `e2e/README.md` |
| `scripts/local-stack/smoke.mjs` | Browser smoke test of the main paths |
| `scripts/local-stack/templates/*.html` | Auth email bodies copied from `email-templates.md` |
| `scripts/seed-test-data.mjs` | Test accounts |
| `.env.test.local` | Written by `up.sh`; git-ignored |

## First run result (2026-12-11)

`smoke.mjs`: 90 checks, all passed (sign-in for every seeded account, every portal and admin page
without a server error or browser error, member blocked from `/admin`, pending account held at
onboarding, sign-up → confirmation email → Continue → onboarding, password reset by email, and file
upload rules in the real storage service).

One finding from seeding: deleting a user (Supabase dashboard "Delete user", or the admin API)
fails with "Database error deleting user" when the member has a reviewed CEU record or reviewed
document. The delete guards from migration 053 also block the automatic clean-up that follows a
user deletion. The app itself never deletes users (it deactivates them), so members are not
affected; staff trying to remove an account in the dashboard would be. The seed script works around
it by deleting those rows first.

Fixed by migration `066_delete_guards_allow_cascade.sql` (in the apply script
`apply-046-068.sql`). A stack that was started before 066 existed needs it applied once:
`psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/migrations/066_delete_guards_allow_cascade.sql`
(done on the stack described here on 2026-12-11; `up.sh --reset` picks it up automatically). The
seed script's workaround is now unnecessary but harmless.

Migration `067_rate_limit_hits.sql` (durable rate limiting, also in the apply script) is picked up
by `up.sh --reset` in the same way. A stack that was created before 067 existed does not have its
table and functions; the app still works there, because the limiter falls back to its in-memory
counters when the database function is missing. To exercise the database counters on such a stack,
apply it once: `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/migrations/067_rate_limit_hits.sql`.

Migration `068_document_packet_lock.sql` (a member can no longer change or delete, through the API,
the paper packet of an application they have submitted; also in the apply script) is likewise picked
up by `up.sh --reset`. On a stack created before 068 existed the Documents page still refuses these
changes, but a direct API call with the member's own sign-in does not, until it is applied once:
`psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/migrations/068_document_packet_lock.sql`.
