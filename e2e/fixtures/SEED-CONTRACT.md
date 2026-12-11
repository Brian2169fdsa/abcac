# Seed contract for the end-to-end suite

What the test environment must contain before `npm run e2e`. The suite reads the accounts from
`e2e/fixtures/accounts.ts` and never creates them; `scripts/seed-test-data.mjs` is expected to
produce exactly this. Everything the suite creates itself is named `E2E <label> <run id>` (or
`e2e-…-<run id>`), so it never collides with seeded rows.

## Environment

| Setting | Required value | Used by |
|---|---|---|
| `NEXT_PUBLIC_PAYMENTS_ENABLED` | `false` | Every "pay" assertion expects the "Online payment opens shortly" notice and a 503 `payments_paused` from the checkout routes. (Run with `E2E_PAYMENTS_ENABLED=true` against a payments-on build to skip those assertions.) |
| `PORTAL_ACCOUNT_APPROVAL_REQUIRED` | not `false` | Pending-approval gate (journeys 1, 9) |
| Stripe / Resend / other outside keys | not set | Nothing may leave the machine |
| Supabase Auth email confirmation | on or off | On: journey 1 reads the confirmation link from Mailpit (`E2E_MAILPIT_URL`, default `http://127.0.0.1:54324`). If Mailpit is unreachable the journey stops at "Email not confirmed" and journey 9 approves the seeded `pending` account instead. |
| Auth rate limit (`sign_in_sign_ups`) | at least 100 per 5 minutes | One run signs in about 30 times from one IP |
| Access-token lifetime (`jwt_expiry`) | at least 3600 s | Saved sessions are reused by parallel workers for the whole run |
| Storage buckets | `member-documents`, `ceu-certificates`, `name-change-docs` with the member upload policies | Uploads in journeys 3, 4, 6, 7 |
| `cert_schedules` | a row for the holder's credential type (CADAC) | CEU targets, renewal readiness, "Approve renewal" |
| Public verify / directory rate limits | default (20 lookups per minute per IP is enough) | Journey 10 makes 4 lookups |

## Accounts

All passwords: `Test-Passw0rd!`. All emails confirmed. Emails default to `<role>@test.local`.

| Role | Email | Name | Must have |
|---|---|---|---|
| applicant | `applicant@test.local` | Avery Applicant | `account_status = approved`, `portal_role = member`. **No** rows in `certifications`. No application required. |
| pending | `pending@test.local` | Parker Pending | `account_status = pending`, `account_submitted_at` set (so it is in Admin → Account Approvals and shows "Your account is under review"). |
| holder | `holder@test.local` | Harper Holder | `account_status = approved`, `directory_opt_out = false`. See "Holder records". |
| candidate | `candidate@test.local` | Casey Candidate | `account_status = approved`. One `testing_requests` row: `exam_code = ADC`, `testing_mode = in_person`, `status = awaiting_payment`, `payment_status = unpaid`. |
| expired | `expired@test.local` | Emery Expired | `account_status = approved`. One certification whose `expiration_date` is in the past (so certificate downloads are withheld). No active certification. |
| staff | `staff@test.local` | Sam Staff | `account_status = approved`, `portal_role = admin`. |
| superadmin | `superadmin@test.local` | Sasha Superadmin | `account_status = approved`, `portal_role = superadmin`. |

Names matter: the suite looks rows up by "First Last" in the admin lists and in the public
directory. No two seeded accounts may share a last name.

### Holder records

| Record | Exact values the suite looks up |
|---|---|
| Certification | One row, `status = active`, `cert_type = CADAC` (must be CAC, CADAC or AADC: journey 5 files the counselor recertification), `cert_number = E2E-CADAC-0001`, `expiration_date` = today + about 60 days (must be 1–199 days away). No other active certification. |
| CEUs | Approved hours inside the current cycle: more than 0 and fewer than the cycle requirement. Pending rows are fine. No course name may start with `E2E`. |
| Invoice | Exactly one unpaid invoice the suite knows: `invoice_number = INV-E2E-0001`, `description = "E2E seeded records fee"`, `status = unpaid`. The description must **not** contain the word "renewal" (the renewals pipeline would treat it as the renewal fee). The suite never pays it. |
| Message | One message from staff (`sender_role` not `member`) with `subject = "E2E seeded welcome message"`. |
| Requests | None required. No pending name-change request is needed or assumed. |
| Applications | No renewal application in `submitted` / `under_review` on first run. |

## Overrides

Any of these environment variables replaces the default the suite expects:

- `E2E_BASE_URL` (default `http://localhost:3000`)
- `E2E_PASSWORD`, or per account `E2E_<ROLE>_EMAIL`, `E2E_<ROLE>_PASSWORD`, `E2E_<ROLE>_FIRST_NAME`, `E2E_<ROLE>_LAST_NAME`
- `E2E_HOLDER_CERT_TYPE`, `E2E_HOLDER_CERT_NUMBER`, `E2E_HOLDER_INVOICE_NUMBER`, `E2E_HOLDER_INVOICE_DESCRIPTION`, `E2E_HOLDER_MESSAGE_SUBJECT`
- `E2E_CANDIDATE_EXAM_CODE`
- `E2E_MAILPIT_URL` (`off` to disable)

## What a run changes

Each run adds new, uniquely named records and leaves the seeded ones alone, with two exceptions.

| Journey | Adds | Seeded data changed |
|---|---|---|
| 1 auth | A new account `e2e-signup-<run>@test.local` (Eden E2E<run>) | none |
| 2 profile | — | applicant's phone, address and one notification preference (rewritten every run) |
| 3 application | applicant: one CAC initial application + packet file | none |
| 4 CEUs | holder: one pending 2-hour Ethics CEU | none |
| 5 renewal | holder: one recertification application + packet file | none |
| 6 exam | candidate: one remote ADC testing request (awaiting payment) | none |
| 7 requests | holder: one name change, one verification, one reciprocity request | none |
| 8 records | holder: one message to ABCAC | seeded message becomes read |
| 9 staff | Approves, and at the end **deactivates**, the run's signup account; approves the application and the CEU; creates and marks paid a $150 "E2E Renewal fee <run>" invoice for the holder; denies the name change; marks the verification verified; records the reciprocity fee and approves it; records the fee on the run's remote exam request and pre-registers it; accepts the applicant's packet and rejects the holder's recertification packet; sends the holder a message | **Approves the holder's renewal: the seeded credential's expiration moves out by one cycle.** If the signup account is not in the queue it approves the seeded **pending** account instead. |

Seeding removes every `e2e-signup-<run>@test.local` account along with the fixed test accounts
(staff accounts first have their audit trail cleared, because the audit log keeps a reference to
the acting staff member that would otherwise block the delete).

**Reseed between runs** (`node scripts/seed-test-data.mjs`) to get a full run every time. The suite
is written to tolerate a second run without a reseed, with these differences: "staff approve the
holder's renewal" is skipped (nothing is awaiting approval), the exact CEU-total check is relaxed,
journey 5 may fail where it expects the credential to be inside its renewal window, and — only if
the seeded pending account was consumed — the pending-account tests in journey 1 fail. Set
`E2E_SKIP_RENEWAL_APPROVAL=true` to keep the holder's credential untouched (the test then stops
before "Confirm renewal"), which makes repeat runs without a reseed behave like the first.
