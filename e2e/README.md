# End-to-end browser tests

Playwright tests that drive the running portal in a real browser, as a member, as staff, and as a
signed-out visitor. They need a running app and a seeded database; they start neither.

- `e2e/journeys/` — the ten user journeys, one file each (this README).
- `e2e/public/` — the public-page crawl (maintained separately; runs as the `public` project).
- `e2e/fixtures/` — accounts, helpers, generated upload files, and the seed contract.

## One command

```bash
scripts/local-stack/e2e.sh --fresh --runs 2   # wipe the local database, start the stack, build the app, run twice
scripts/local-stack/e2e.sh                    # keep the data, re-seed, build, run once
scripts/local-stack/e2e.sh --dev              # test the dev server on :3000 instead of a build (slow, see below)
scripts/local-stack/e2e.sh -- --project=staff # anything after -- goes to playwright
```

The script starts the local stack, re-creates the test accounts before every run, builds the app
from a copy of the working tree, serves it with `next start` on port 3200 (`E2E_PORT`), and runs
`npm run e2e` against it. Docker is the only requirement. A full run is 76 tests in about a minute.

**Use the build, not `next dev`.** The dev server compiles each page on first visit, drops compiled
pages again after a while, and recompiles whenever a file changes. Against it the same run takes
about nine minutes and clicks time out while a page compiles; the suite was only ever green
against a production build. `--dev` exists for debugging one journey, not for a verdict.

## By hand

1. Start the local stack and the app (see `docs/ship/11-local-test-stack.md`).
2. Seed the test accounts: `node scripts/seed-test-data.mjs`. What they must contain is written
   down in `e2e/fixtures/SEED-CONTRACT.md`. **Seed again before every full run** — the staff
   journey uses up the seeded renewal and deactivates the account the auth journey signed up.
3. Never point `E2E_BASE_URL` at production: the suite creates accounts, applications, invoices and
   messages, and approves and deactivates things as staff.

```bash
npm run e2e                                  # everything
npm run e2e -- --project=auth                # one journey (its dependencies run first)
npm run e2e -- --project=staff --no-deps     # one journey on its own
npm run e2e -- e2e/journeys/07-requests.spec.ts -g "reciprocity"
npm run e2e:list                             # list the tests without running them
npm run e2e:report                           # open the HTML report of the last run
```

Playwright is installed globally in this environment and is not a dependency of the repo. Only
the `playwright` package resolves from here, so the specs import from `"playwright/test"` — the
same module `@playwright/test` re-exports. If `@playwright/test` is added as a dev dependency
later, the imports work unchanged.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:3000` | The app under test |
| `E2E_PASSWORD` | `Test-Passw0rd!` | Password of every seeded account |
| `E2E_<ROLE>_EMAIL` etc. | `<role>@test.local` | See `fixtures/accounts.ts` for every override |
| `E2E_PAYMENTS_ENABLED` | `false` | Set `true` only against a build with online payment on; the payments-off assertions are then skipped |
| `E2E_MAILPIT_URL` | `http://127.0.0.1:54324` | Local mail catcher, used to follow the sign-up confirmation link. `off` disables it |
| `E2E_SKIP_RENEWAL_APPROVAL` | unset | `true` stops the staff journey before "Confirm renewal" |
| `E2E_WORKERS` | `4` | Parallel workers |
| `E2E_TRACE` | off | `on` records a trace for every test |
| `E2E_RUN_ID` | `local` (`run1`, `run2` … from `e2e.sh`) | Suffix on everything a run creates |
| `E2E_WARM` | on | `off` skips the setup step that requests every route once (only useful against `next dev`) |

Traces are off by default. A screenshot is saved when a test fails. Output goes to
`e2e/fixtures/.output/` (git-ignored): `results/` for screenshots, `report/` for the HTML report,
`auth/` for the saved sign-in sessions.

## The journeys

| Project | File | Signed in as | What it covers |
|---|---|---|---|
| `signin` | `00-sign-in-out.spec.ts` | nobody | Sign-in and sign-out for each role. Runs before everything else — see "Sign Out ends every session" below |
| `setup` | `00-auth.setup.ts` | each account | Signs in once per account and saves the session; then requests each route once |
| `auth` | `01-auth.spec.ts` | nobody | Sign-up (confirmation link from the mail catcher) to the pending state, wrong password, forgot password, redirects when signed out, member refused at `/admin`, pending-approval experience, the `/auth/confirm` Continue page |
| `profile` | `02-profile.spec.ts` | applicant | Edit personal information; notification preferences persist |
| `application` | `03-application.spec.ts` | applicant | Start and submit an initial certification application with an uploaded packet; listed as Submitted |
| `ceus` | `04-ceus.spec.ts` | holder | Log CEU hours with a certificate; pending; totals unchanged |
| `renewal` | `05-renewal.spec.ts` | holder | Renewal readiness, start the recertification, the payments-off hand-off on the application and the invoice |
| `exam` | `06-exam.spec.ts` | candidate | Existing testing request and its fee state; file a new exam request |
| `requests` | `07-requests.spec.ts` | holder | Name change, verification, reciprocity out of Arizona (fee unpaid) |
| `records` | `08-records.spec.ts` | holder | Messages, invoice list, certificate and wallet-card PDFs, data export |
| `staff` | `09-staff.spec.ts` | staff (+ superadmin) | Dashboard, account approval, application review, CEU approval, offline payment and how Finance shows it, renewal approval, the three requests, exam fee and pre-registration, document accept/reject, account deactivation (member then refused at sign-in), messaging, search, CSV exports, superadmin-only controls |
| `handoff` | `10-handoff.spec.ts` | nobody | Public calls to action reach the portal with `next` preserved through sign-in; `/verify` and `/directory` show the holder |

Order: `signin`, then `setup`. Journeys 1–8 and 10 are independent of each other and run in parallel.
`staff` runs last, after `auth`, `application`, `ceus`, `renewal`, `exam`, `requests` and `records`,
because it decides the records they create. If one of those fails, `staff` is skipped; run it
alone with `--project=staff --no-deps` (the records from the earlier, same-`E2E_RUN_ID` run must
exist — pass the same `E2E_RUN_ID`).

### Sign Out ends every session

"Sign Out" in the portal signs the account out everywhere, not only in the browser that clicked it.
A test that signs out therefore invalidates the saved session every other journey of that account
is using. That is why the sign-in/sign-out checks live in their own `signin` project that finishes
before `setup` saves the sessions. Do not add a "Sign Out" click to any other journey.

## Running it again

Every run creates its own uniquely named data, so the member journeys can be repeated. The staff
journey consumes seeded things (the holder's renewal, the candidate's exam request state and, as a
fallback, the pending account); see "What a run changes" in `fixtures/SEED-CONTRACT.md`. Reseed
between full runs — `scripts/local-stack/e2e.sh` does. Seeding gives the accounts new ids; that is
harmless because `setup` signs in again on every run. Seeding also deletes the
`e2e-signup-<run>@test.local` accounts earlier runs registered.

## How elements are found

The app has no test ids. Tests use roles, labels and visible text, in that order, and assert the
exact wording the app shows (status pills, payment lines, notes to the member) rather than a
pattern that several wordings would satisfy. Where the page had no accessible handle the page was
given one (a label on the packet and supporting-document file inputs, headings on the admin
request cards, a name on the admin search box, a real list for the member's uploaded documents).
The structural selectors that remain are commented where they are used (`cardOf`, the stat tiles,
the testing-request cards).
