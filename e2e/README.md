# End-to-end browser tests

Playwright tests that drive the running portal in a real browser, as a member, as staff, and as a
signed-out visitor. They need a running app and a seeded database; they start neither.

- `e2e/journeys/` — the ten user journeys, one file each (this README).
- `e2e/public/` — the public-page crawl (maintained separately; runs as the `public` project).
- `e2e/fixtures/` — accounts, helpers, generated upload files, and the seed contract.

## Before you run

1. Start the local stack and the app (see `docs/ship/11-local-test-stack.md`).
2. Seed the test accounts: `node scripts/seed-test-data.mjs`. What they must contain is written
   down in `e2e/fixtures/SEED-CONTRACT.md`.
3. Never point `E2E_BASE_URL` at production: the suite creates accounts, applications, invoices and
   messages, and approves things as staff.

## Run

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
| `E2E_RUN_ID` | time-based | Suffix on everything a run creates |

Traces are off by default. A screenshot is saved when a test fails. Output goes to
`e2e/fixtures/.output/` (git-ignored): `results/` for screenshots, `report/` for the HTML report,
`auth/` for the saved sign-in sessions.

## The journeys

| Project | File | Signed in as | What it covers |
|---|---|---|---|
| `setup` | `00-auth.setup.ts` | each account | Signs in once per account and saves the session |
| `auth` | `01-auth.spec.ts` | nobody | Sign-up to the pending state, sign-in and sign-out per role, wrong password, forgot password, redirects when signed out, member refused at `/admin`, pending-approval experience, the `/auth/confirm` Continue page |
| `profile` | `02-profile.spec.ts` | applicant | Edit personal information; notification preferences persist |
| `application` | `03-application.spec.ts` | applicant | Start and submit an initial certification application with an uploaded packet; listed as Submitted |
| `ceus` | `04-ceus.spec.ts` | holder | Log CEU hours with a certificate; pending; totals unchanged |
| `renewal` | `05-renewal.spec.ts` | holder | Renewal readiness, start the recertification, the payments-off hand-off on the application and the invoice |
| `exam` | `06-exam.spec.ts` | candidate | Existing testing request and its fee state; file a new exam request |
| `requests` | `07-requests.spec.ts` | holder | Name change, verification, reciprocity out of Arizona (fee unpaid) |
| `records` | `08-records.spec.ts` | holder | Messages, invoice list, certificate and wallet-card PDFs, data export |
| `staff` | `09-staff.spec.ts` | staff (+ superadmin) | Dashboard, account approval, application review, CEU approval, offline payment, renewal approval, the three requests, messaging, search, CSV exports, superadmin-only controls |
| `handoff` | `10-handoff.spec.ts` | nobody | Public calls to action reach the portal with `next` preserved through sign-in; `/verify` and `/directory` show the holder |

Order: `setup` runs first. Journeys 1–8 and 10 are independent of each other and run in parallel.
`staff` runs last, after `auth`, `application`, `ceus`, `renewal`, `requests` and `records`,
because it decides the records they create. If one of those fails, `staff` is skipped; run it
alone with `--project=staff --no-deps` (the records from the earlier, same-`E2E_RUN_ID` run must
exist — pass the same `E2E_RUN_ID`).

## Running it again

Every run creates its own uniquely named data, so the member journeys can be repeated. The staff
journey consumes two seeded things (the holder's renewal and, as a fallback, the pending account);
see "What a run changes" in `fixtures/SEED-CONTRACT.md`. Reseed between full runs.

## How elements are found

The app has no test ids. Tests use roles, labels and visible text, in that order. A few places
have no accessible handle and use a structural selector instead; each is commented where it is
used (`cardOf`, the stat tiles, the notification checkboxes by `name`, the packet file input).
