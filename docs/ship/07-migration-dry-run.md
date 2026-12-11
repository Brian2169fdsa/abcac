# Migration dry run — 001 → 066 and `apply-046-066.sql` on a local PostgreSQL

Date: 2026-12-11. Nothing in this document touched the live Supabase project or
any remote service. Everything ran against a throw-away PostgreSQL 16.15 server
inside the build container (Supabase projects run PostgreSQL 15 or 17; 16 was
the packaged version available. Nothing in 001–063 uses a feature that differs
between 15, 16 and 17).

## Result in one paragraph

All 61 migration files (001–018, 021–063; there is no 019/020) apply in order
with `ON_ERROR_STOP` and zero errors. The owner bundle
`docs/ship/apply-046-066.sql` applies on top of 001–045, every VERIFY
expectation is met, a second run changes nothing (schema dump byte-identical),
and the resulting schema is byte-identical to applying 046–063 one file at a
time. 108 behaviour tests pass on both database shapes described below. The dry
run found **three real defects**, all fixed in the migrations the bundle
carries: two that only show on a database that started life from the original
static-portal schema (which the evidence says the live database did), and one
in the reciprocity guard that shows everywhere. Migration 065 (a fourth
reciprocity-guard fix, found in code review) was added afterwards and run
separately: see "Follow-up run: 065" below. Migration 066 (delete guards and
account deletion, found by click-testing on the local Supabase stack) was
added after that: see "Follow-up run: 066" at the end of that section.

## Database shape: why two starting points were tested

The repo's `001_initial_schema.sql` is plain `CREATE TABLE` and names member
policies `members_own_*`. The live database was created earlier, from the
original static portal's schema (`abcac-member-portal`,
`supabase/migrations/20260312000001…3`), which names them `member_*` and
declares CHECK constraints the repo never did. Evidence in this repo: 036 cites
the policy `member_update_own_profile` as verified live; 044 and 045 drop
`profiles_cert_status_check` and `certifications_cert_type_check`, which exist
only in that original schema; 057 anticipates `invoices_status_check`, likewise.

So the bundle was run on two shapes:

| Shape | Built from | Purpose |
|---|---|---|
| repo-shaped | skeleton + repo 001 → 045 | what the migration files say |
| pre-repo-shaped | skeleton + the 3 original-portal migrations + repo 002 → 045 (all 43 apply with zero errors) | closest local approximation of the live database |

The two shapes have identical columns. At the 045 point they differ in policy
names, two trigger names, storage policies and 16 CHECK constraints. Whether
the live database still has each of those leftovers cannot be known without
looking at it. After the bundle the two shapes behave the same for every test
below; what remains different is listed under "Still different after the
bundle".

## Defects found and fixed

The first two were reproduced on the pre-repo-shaped database with the bundle
as it first stood (`apply-046-060.sql`), whose VERIFY summary read all OK.

1. **058 left the applications hole open, and 013 never closed the
   certifications hole.** 058 dropped `members_own_applications`; 013 dropped
   `members_own_certs`. On the pre-repo shape the FOR ALL policies are called
   `member_all_own_applications` and `member_all_own_certs`, so they survived.
   Measured, as a signed-in member: `INSERT INTO applications` succeeded,
   `UPDATE` / `DELETE` of the own application succeeded, and
   `INSERT INTO certifications (… status 'active', expiration 2099 …)`
   succeeded (a fabricated active credential).
   Fix, in `058_member_policy_hardening.sql`: also drop the pre-repo names
   (`member_select_own_profile`, `member_update_own_profile`,
   `member_all_own_applications`, `member_all_own_certs`) and re-create
   `members_read_certs` (SELECT). 013 itself was not edited.
2. **A "Not Verified" decision would be refused.** The app stores it as
   `verification_requests.status = 'rejected'`; the original schema has
   `CHECK (status IN ('pending','sent','completed'))`. Measured: the staff
   update failed with `23514 … violates check constraint
   "verification_requests_status_check"`.
   Fix, in `059_verification_staff_note.sql`: `DROP CONSTRAINT IF EXISTS
   verification_requests_status_check` (same treatment as 044 / 045 / 057).
3. **A member could file a reciprocity request that was already "completed".**
   `guard_reciprocity_write` (017) used `COALESCE(NEW.status, 'pending')` on
   INSERT, so a status sent by the member was kept. Measured on both shapes:
   a member INSERT with `status = 'completed'` was stored as completed.
   Fix, in `063_legacy_constraints_and_request_deletes.sql`: the function is
   re-created with `NEW.status := 'pending'` on INSERT, otherwise unchanged.

## What 063 does, and each decision

### Pre-repo CHECK constraints

Each constraint of the original schema was compared with what the current
application code writes to the column.

| Constraint | Allows | App writes | Decision |
|---|---|---|---|
| `applications_app_type_check` | initial_certification, renewal, reciprocity, name_change, verification, cert_sync | also `initial`, `board_member`, `ceu_workshop`, `testing_accommodations` (`src/lib/form-library.ts`) | **dropped** |
| `documents_document_type_check` | eight fixed labels | "… Paper Packet", "Certification Synchronization Request", "Uploaded via assistant", member-typed labels | **dropped** |
| `documents_status_check` | pending, under_review, accepted, rejected | `approved`, `needs_revision` (`admin/documents/review-submission.ts`) | **dropped** |
| `certifications_status_check` | active, expired, suspended, pending, inactive | `revoked` (`member-cert-manage.tsx`) | **dropped** |
| `name_change_requests_status_check` | pending, approved, rejected | `completed` (`admin/requests/decide-request.ts`, automation `apply_name_change`) | **dropped** |
| `name_change_requests_reason_check` | Marriage, Divorce, Court Order, Other | the member assistant stores free text (`lib/assistant/member-tools.ts`) | **dropped** |
| `supervision_records_status_check` | active, completed, terminated | staff form offers `pending`, `cancelled` | **dropped** |
| `applications_status_check` | draft, submitted, under_review, approved, rejected, pending_payment | draft, submitted, under_review, approved, rejected | kept |
| `ceu_records_category_check` | General, Ethics, Cultural Diversity, HIV/AIDS | the identical list (`CEU_CATEGORIES`) | kept |
| `ceu_records_status_check` | pending, approved, rejected | the same three | kept |
| `ceu_records_hours_check` | hours > 0 | the form validates the same | kept |
| `reciprocity_requests_direction_check` | out_of_az, into_az, international | out_of_az, into_az | kept |
| `reciprocity_requests_status_check` | pending, in_progress, completed, rejected | pending, completed, rejected | kept |
| `invoices_amount_cents_check` | amount_cents > 0 | never a zero-amount invoice | kept |

Already handled earlier: `profiles_cert_status_check` (044),
`certifications_cert_type_check` (045), `invoices_status_check` (057),
`verification_requests_status_check` (059). The kept rules are a judgment from
reading the code, not from the live data: if one ever refuses a write, the
error names the constraint.

### Request policies

`verification_requests`, `name_change_requests` and `reciprocity_requests` each
had one FOR ALL member policy (001 name, or pre-repo `member_all_own_*`).
Nothing guarded DELETE, so a member could delete a decided request. The app
never updates or deletes these rows as the member (the portal forms and the
member assistant only INSERT; the Requests page only reads; decisions, payment
status and letters are written by staff or the service role). So each table now
has `members_select_own_*` (SELECT) and `members_insert_own_*` (INSERT) only.
No member UPDATE policy was granted.

### Storage

The pre-repo policy `member_delete_own_docs` (member DELETE in their own folder
of `member-documents`) is dropped. The app does not rely on it: the Documents
page deletes the row as the member (RLS + the 053 "pending only" trigger
decide) and then removes the file with the service role
(`account/documents/actions.ts`). The drop is wrapped so that a project where
the SQL Editor role may not alter storage policies gets a NOTICE instead of an
error; summary row 26 then reads PROBLEM (simulated locally with a non-owner
role: NOTICE raised, policy still present, row 26 PROBLEM).

## 062 review

`062_directory_public_safety.sql` (written separately) re-creates
`directory_credentials` with the same seven columns in the same order, adds
`p.account_status = 'approved'`, sets `security_barrier`, and re-states the
grant as SELECT only for `anon` / `authenticated`. `CREATE OR REPLACE VIEW`
succeeds on both shapes, twice. Tested: an approved holder's active credential
is listed; a revoked credential is not; the holder disappears while the account
is deactivated or pending; `anon` cannot write through the view. No change was
needed.

## Still different after the bundle (not changed, for information)

- **Pre-repo storage objects**: an `issued-certificates` bucket with a member
  read policy, and member upload / read policies under the old names that
  grant the same as the repo's. Harmless.
- **Member policies under the old `member_*` names** on tables where they
  grant the same as the repo's `members_*` ones (messages, invoices,
  ceu_records, documents, employment_records, other_certifications,
  supervision_records, notification_preferences). Harmless; not touched.
- **Reciprocity fee fields.** A member INSERT may still set `payment_status`
  to anything except `paid`, and `fee_cents`, themselves (017). Whether that
  matters depends on how staff read those fields; not changed here.
- **Kept CHECK constraints** (table above) exist only on the pre-repo shape.

## What was run

Server: `initdb` + `pg_ctl start` as the `postgres` OS user, data directory
`/var/lib/postgresql/abcac-dryrun`, port 54329, Unix socket only
(`listen_addresses=''`). Stopped with `pg_ctl stop` and removed afterwards.

Steps A–H were run against the bundle as it stood before 065 was added (then
named `apply-046-064.sql`, 26 OK rows in its summary). The 065 follow-up has
its own table further down.

| Step | Command (per database) | Result |
|---|---|---|
| A | skeleton, then each of 001 → 063 with `psql -v ON_ERROR_STOP=1 -f` | 61 / 61 files pass, 0 errors |
| B1 | skeleton, 001 → 045, then `psql -v ON_ERROR_STOP=1 -f` the bundle | exit 0; SUMMARY 26 OK, 7 info, 0 PROBLEM |
| B2 | the bundle again on the same database | exit 0; same output; `pg_dump -s` identical to B1 |
| B3 | 062 and 063 standalone, twice each, on the same database | exit 0; `pg_dump -s` unchanged |
| B = A | `pg_dump -s` of A vs B | byte-identical |
| E | pre-repo shape (29 CHECK constraints before), bundle twice | exit 0 twice; 26 OK, 0 PROBLEM; row 33 = 0; second run leaves `pg_dump -s` identical |
| F | 001 → 056 applied one by one, then the bundle | exit 0; 26 OK |
| G | 001 → 030 only, then the bundle | PREFLIGHT FAILED with a readable list; `pg_dump -s` unchanged |
| H | bundle sent as ONE query message (`psql -c "$(cat …)"`, how the SQL Editor sends it), twice; and against G | exit 0, 26 OK twice; G still unchanged |
| D | behaviour tests on a copy of A and on a copy of E | 108 / 108 pass on both |

Earlier rounds, for the record: the original `apply-046-060.sql` was run exactly
as it stood (repo shape, twice): exit 0, 11 / 11 summary rows OK, every V1–V11
expectation met. On the pre-repo shape that same script also reported all OK
while 9 of the then 59 behaviour tests failed (defects 1 and 2 above).

### VERIFY output vs expectation (run B1, repo shape, bundle before 065)

| Query | Expectation in the script | Observed |
|---|---|---|
| PREFLIGHT | no error | passed |
| V1 | 14 triggers, all enabled `O` | 14 rows, all `O` |
| V2 | 14 functions; the two guards `is_053_version = true` | 14 rows; both `t` |
| V3 | `reminder_jobs = 0` | 0 (the job created by 003 was present before the bundle and removed by 047) |
| V4 | 3 columns, uuid / uuid / text, nullable | as expected |
| V5 | 2 foreign keys (ON DELETE SET NULL) + 2 indexes | as expected |
| V6 | no rows | 0 rows |
| V7 | 3 buckets, 10485760, pdf / jpeg / png | as expected |
| V8 | start 1000, next ≥ 1000, trigger present, both roles may use | 1000, 1000, t, t, t |
| V9 | no rows | 0 rows |
| V10 | `member_id`, nullable YES | as expected |
| V10b | 2 refund columns; exactly 4 member policies | 2 rows; the 4 listed rows |
| V10c | 1 row; `sticky_deactivation = true` | 1 row; `t` |
| V10d | 2 columns; 2 policies; `letter_path_pinned = true` | as expected |
| V10e | no rows | 0 rows |
| V10f | `approved_only` t, `anon_can_read` t, `anon_can_write` f | t, t, f |
| V10g | no rows; exactly 6 request policies; no rows; `reciprocity_starts_pending = true` | 0 rows; the 6 listed rows; 0 rows; `t` |
| V11 | information | 0 / 0 / 0 / 0 / 0 / 7 |
| V13 | no rows | 0 rows (also 0 on the pre-repo shape after 063) |
| V12 | 26 OK then 7 info | 26 OK, 7 info |

```
 check |                                                        what                                                        | expected | actual | result
-------+--------------------------------------------------------------------------------------------------------------------+----------+--------+--------
     1 | 046-055: guard / notification / invoice triggers present and enabled                                               | 14       | 14     | OK
     2 | 046-055: trigger functions present                                                                                 | 14       | 14     | OK
     3 | 053: CEU + document guards are the "locked once reviewed" version                                                  | 2        | 2      | OK
     4 | 047: old pg_cron reminder job removed                                                                              | 0        | 0      | OK
     5 | 049/050/051: new columns present                                                                                   | 3        | 3      | OK
     6 | 049/051: lookup indexes present                                                                                    | 2        | 2      | OK
     7 | Public tables WITHOUT row-level security                                                                           | 0        | 0      | OK
     8 | 054: buckets limited to 10 MB and PDF/JPG/PNG                                                                      | 3        | 3      | OK
     9 | 055: invoice sequence exists and app roles may use it                                                              | 1        | 1      | OK
    10 | 055: existing invoices that would clash with a future automatic number                                             | 0        | 0      | OK
    11 | 056: member_tasks.member_id is optional                                                                            | YES      | YES    | OK
    12 | 057: refund columns present (payments, invoices)                                                                   | 2        | 2      | OK
    13 | 057/059: old rules that would refuse a payment / invoice / verification status, payment mode or account status     | 0        | 0      | OK
    14 | 058: member policies that allow more than reading applications / credentials or reading + updating the own profile | 0        | 0      | OK
    15 | 058: member read / update policies present                                                                         | 4        | 4      | OK
    16 | 059: verification staff note column present and locked for members                                                 | true     | true   | OK
    17 | 060: a deactivated account stays deactivated                                                                       | true     | true   | OK
    18 | 061: contact inbox handled columns (2) + staff update policy (1)                                                   | 3        | 3      | OK
    19 | 061: members cannot change the verification letter path                                                            | true     | true   | OK
    20 | 062: public directory lists approved accounts only                                                                 | true     | true   | OK
    21 | 062: public directory is readable but not writable by the public                                                   | true     | true   | OK
    22 | 063: old rules that refuse values the portal writes (7 removed)                                                    | 0        | 0      | OK
    23 | 063: member policies that allow changing or deleting a verification / name-change / reciprocity request            | 0        | 0      | OK
    24 | 063: member read + file policies present on the three request tables                                               | 6        | 6      | OK
    25 | 063: a member-filed reciprocity request always starts as pending                                                   | true     | true   | OK
    26 | 063: member DELETE policies on the member-documents storage bucket                                                 | 0        | 0      | OK
    27 | Launch population: approved accounts                                                                               | (any)    | 0      | info
    28 | Launch population: accounts not yet approved                                                                       | (any)    | 0      | info
    29 | Launch population: active credentials                                                                              | (any)    | 0      | info
    30 | Launch population: accounts created but not yet emailed                                                            | (any)    | 0      | info
    31 | Launch population: roster rows still needing review                                                                | (any)    | 0      | info
    32 | Launch population: credential schedules seeded                                                                     | (any)    | 7      | info
    33 | Rules from the original database nobody has reviewed yet (0 is ideal; otherwise send this row on, see V13)         | (any)    | 0      | info
(33 rows)
```

### Follow-up run: 065 (reciprocity payment pin)

Code review found that `guard_reciprocity_write` (063) only rewrote
`payment_status` on a member INSERT when it was `paid`, so a member posting
`direction = 'out_of_az', payment_status = 'none', fee_cents = 0` straight to
the API got an outbound transfer that looks fee-free to staff. Migration 065
makes the database set the payment columns on a member INSERT (out-of-Arizona:
`unpaid` / 15000; anything else: `none` / 0; `stripe_session_id` NULL). The
bundle was renamed `apply-046-065.sql`, carries 065 after 064, and gained
V10i and summary row 27 (the info rows moved to 28–34).

Same method as above (fresh `initdb`, port 54329, socket only, stub
extensions; data directory under the session scratch directory; stopped and
removed afterwards). Repo-shaped database only.

| Step | Command | Result |
|---|---|---|
| 1 | skeleton, then each of 001 → 045 with `psql -v ON_ERROR_STOP=1 -f` | 43 / 43 files pass, 0 errors |
| 2 | `psql -v ON_ERROR_STOP=1 -f docs/ship/apply-046-065.sql` | exit 0; SUMMARY 27 OK, 7 info, 0 PROBLEM; V10i `payment_pinned = t` |
| 3 | the bundle again on the same database | exit 0; 27 OK, 7 info, 0 PROBLEM; `pg_dump -s` identical to step 2 apart from pg_dump's random `\restrict` token |
| 4 | the bundle a third time as ONE query message (`psql -c "$(cat …)"`) | exit 0; 27 OK, 0 PROBLEM |
| 5 | the 108 behaviour tests below, on that database | 108 / 108 pass |
| 6 | 11 new tests of the 065 guard | 11 / 11 pass |

All 20 migration files 046–065 were also checked to appear in the bundle
byte-for-byte and in order.

Not repeated for 065: the pre-repo-shaped database (E), the 001 → 056 then
bundle run (F), the negative preflight run (G), and the dump comparison
against applying 046–065 one file at a time. 065 only replaces one function
body and touches no constraint or policy, so the shape of the database does
not change what it does; the three preflight columns it adds
(`payment_status`, `fee_cents`, `stripe_session_id`) all come from 017.

(The 065 steps above were run against the bundle while it was named
`apply-046-065.sql`, with 27 OK rows in its summary.)

| # | Result | Test (065 guard) |
|---|---|---|
| G1 | PASS | member out_of_az with payment_status none, fee 0 and a session id is stored as unpaid / 15000 / NULL, status pending |
| G2 | PASS | member out_of_az with payment_status paid, fee 1, status completed is stored as unpaid / 15000 / pending |
| G3 | PASS | the portal's own out_of_az insert (unpaid, 15000, board email, RETURNING id) is stored unchanged |
| G4 | PASS | member out_of_az with the payment columns omitted is stored as unpaid / 15000 |
| G5 | PASS | member into_az with payment_status paid or unpaid and fee 999 is stored as none / 0 |
| G6 | PASS | the portal's own into_az insert (none, 0, origin board) is stored unchanged |
| G7 | PASS | a row posted with another member's id is still filed under the caller (identity pin unchanged), and is unpaid |
| G8 | PASS | member UPDATE of payment_status to paid changes 0 rows |
| G9 | PASS | service_role INSERT keeps what it sends (out_of_az, paid, 12345, session id, completed) |
| G10 | PASS | service_role UPDATE (the Stripe webhook path) marks the member-filed request paid |
| G11 | PASS | staff (is_admin) INSERT keeps what it sends (out_of_az, none, 0) |

### Follow-up run: 066 (delete guards and account deletion)

Click-testing on the local Supabase stack (`11-local-test-stack.md`) found
that deleting a user fails with "Database error deleting user" once the member
has a reviewed CEU record or reviewed document: the delete guards from 053
also refused the foreign-key clean-up that follows the deleted profile, which
runs with no request JWT. Migration 066 replaces `guard_ceu_delete` and
`guard_document_delete` with the 053 bodies plus one rule: let the delete
through when `pg_trigger_depth() > 1` (the DELETE comes from inside another
trigger, i.e. the cascade) **and** the owning `profiles` row no longer exists.
The bundle was renamed `apply-046-066.sql`, carries 066 after 065, and gained
V10j and summary row 28 (the info rows moved to 29–35).

Unlike the runs above, this one used the local Supabase stack (real Auth
v2.199, PostgREST v16.7, PostgreSQL 17.12, database built from 001 → 065 by the
Supabase CLI), on 2026-12-11. Nothing remote was contacted.

Why that condition, measured on that database:

- A probe trigger (created and rolled back in one transaction) showed a
  member's own `DELETE` on `ceu_records` reaching the guard at
  `pg_trigger_depth() = 1` with the profile present, and the cascade from
  `DELETE FROM auth.users` / `DELETE FROM public.profiles` reaching it at
  depth 2 with the profile already gone.
- The only `ON DELETE CASCADE` foreign keys into `ceu_records` and `documents`
  are `member_id → profiles(id)`. (`ceu_records.cert_id → certifications` is
  NO ACTION, and members have no write policy on `certifications` anyway.)
- Members cannot delete a profile: the only policies on `profiles` are
  `members_select_own_profile`, `members_update_own_profile` and
  `admin_all_profiles` (058). No function in the database deletes from
  `profiles`, `ceu_records` or `documents`.
- The "profile is gone" half means the rule does not rely on the list above
  staying true: while the profile exists the foreign key guarantees the test is
  false, whatever trigger or cascade the DELETE arrived through.

| Step | What | Result |
|---|---|---|
| 1 | before 066: throw-away user with reviewed CEU records and a reviewed document, then `auth.admin.deleteUser` | 500 "Database error deleting user"; user and rows still there |
| 2 | `psql -v ON_ERROR_STOP=1 -f supabase/migrations/066_delete_guards_allow_cascade.sql` | exit 0; both functions still `SECURITY DEFINER`, `search_path=public`, owner unchanged |
| 3 | member (own JWT, through PostgREST) deletes own approved CEU, rejected CEU, accepted document | each 400 with the 053 message; 0 rows deleted |
| 4 | member deletes own pending CEU and pending document | 200, 1 row each (as before) |
| 5 | member `DELETE` on own profile | 200, 0 rows (no policy); profile and records intact |
| 6 | service role deletes an approved CEU; staff admin (own JWT) deletes a rejected document | 200, 1 row each (as before) |
| 7 | `auth.admin.deleteUser` on that user, with approved + rejected CEU records and an accepted document still present | OK; user gone, 0 CEU records and 0 documents left |
| 8 | `psql -v ON_ERROR_STOP=1 -f docs/ship/apply-046-066.sql` on the same database, twice | exit 0 both times; SUMMARY 28 OK, 7 info, 0 PROBLEM; V10j both rows `t` / `t`; function bodies identical before and after |

Steps 3–6 gave the same answers before 066 (run in step 1's session), so the
only behaviour that changed is step 7. `tests/apply-bundle-sync.test.ts` checks
that all 21 migration files 046–066 appear in the bundle byte-for-byte and in
order, and that 066 differs from the 053 bodies only by the added rule.

Not repeated for 066: the from-scratch PostgreSQL 16 runs (A–H) and the
pre-repo-shaped database. 066 only replaces two function bodies; it adds no
column, constraint, policy or preflight requirement.

### Behaviour tests (108, all pass on both shapes)

Callers were simulated the way PostgREST does it: `SET ROLE authenticated`
(or `anon` / `service_role`) plus `request.jwt.claims = {"sub": …, "role": …}`,
which is what `auth.uid()` / `auth.role()` read. Each write was followed by a
separate statement that re-read the row, so "ignored" / "0 rows" means the
stored value was checked, not just the row count.

| # | Result | Test |
|---|---|---|
| 1 | PASS | F1 signup trigger created 6 profiles + prefs, status pending |
| 2 | PASS | F2 profiles.account_status='deactivated' accepted (no CHECK rejects it) |
| 3 | PASS | P1 payments.mode='offline' accepted |
| 4 | PASS | P2 payments.status='refunded' accepted |
| 5 | PASS | P2 payments.status='partially_refunded' accepted |
| 6 | PASS | P2 payments.status='disputed' accepted |
| 7 | PASS | P2 payments.status='dispute_lost' accepted |
| 8 | PASS | P2 payments.status='failed' accepted |
| 9 | PASS | P2 payments.status='subscription_cancelled' accepted |
| 10 | PASS | P3 UNIQUE(stripe_event_id): duplicate event rejected with 23505 |
| 11 | PASS | P4 UNIQUE constraint on payments(stripe_event_id) exists in catalog |
| 12 | PASS | P5 invoices.status='refunded' accepted; number auto-assigned |
| 13 | PASS | P5 invoices.status='partially_refunded' accepted; number auto-assigned |
| 14 | PASS | P5 invoices.status='disputed' accepted; number auto-assigned |
| 15 | PASS | P5 invoices.status='dispute_lost' accepted; number auto-assigned |
| 16 | PASS | P6 auto invoice numbers are INV-001000..INV-001003 |
| 17 | PASS | P7 no CHECK constraint mentions payments.status/mode, invoices.status or profiles.account_status |
| 18 | PASS | V1 applications.app_type='initial' accepted |
| 19 | PASS | V1 applications.app_type='board_member' accepted |
| 20 | PASS | V1 applications.app_type='ceu_workshop' accepted |
| 21 | PASS | V1 applications.app_type='testing_accommodations' accepted |
| 22 | PASS | V1 applications.app_type='renewal' accepted |
| 23 | PASS | V1 applications.app_type='cert_sync' accepted |
| 24 | PASS | V2 applications.status='submitted' accepted |
| 25 | PASS | V2 applications.status='under_review' accepted |
| 26 | PASS | V2 applications.status='approved' accepted |
| 27 | PASS | V2 applications.status='rejected' accepted |
| 28 | PASS | V3 documents.document_type='Certification Synchronization Request' accepted |
| 29 | PASS | V3 documents.document_type='Uploaded via assistant' accepted |
| 30 | PASS | V3 documents.document_type='CAC Initial Certification Paper Packet' accepted |
| 31 | PASS | V3 documents.document_type='Education Verification' accepted |
| 32 | PASS | V4 documents.status='approved' accepted |
| 33 | PASS | V4 documents.status='needs_revision' accepted |
| 34 | PASS | V4 documents.status='rejected' accepted |
| 35 | PASS | V4 documents.status='pending' accepted |
| 36 | PASS | V5 certifications.status='revoked' accepted |
| 37 | PASS | V6 name_change_requests.status='completed' accepted (staff approval) |
| 38 | PASS | V7 supervision_records.status='pending' accepted |
| 39 | PASS | V7 supervision_records.status='cancelled' accepted |
| 40 | PASS | V7 supervision_records.status='active' accepted |
| 41 | PASS | V7 supervision_records.status='completed' accepted |
| 42 | PASS | V8 values under the KEPT rules still accepted (reciprocity status rejected; CEU category HIV/AIDS, status approved, 1.5 h) |
| 43 | PASS | M1 member reads exactly their own profile |
| 44 | PASS | M2 member reads only their own application |
| 45 | PASS | M3 member reads own verification requests (2), name-change (2), reciprocity (2), payments (7), invoices (4), notification prefs (1) |
| 46 | PASS | M4 member DELETE own profile removes 0 rows |
| 47 | PASS | M5 member DELETE all profiles removes 0 rows |
| 48 | PASS | M6 member UPDATE portal_role=superadmin is ignored |
| 49 | PASS | M7 member cannot change account_status/cert_status/email/review notes/stripe id |
| 50 | PASS | M8 member CAN update allowed fields (phone, address, city, zip, directory_opt_out) |
| 51 | PASS | M9 approved member cannot change legal name directly |
| 52 | PASS | M10 member cannot update another member's profile (0 rows) |
| 53 | PASS | M11 member cannot re-point own profile id |
| 54 | PASS | M12 member INSERT application refused (42501) |
| 55 | PASS | M13 member UPDATE own application changes 0 rows |
| 56 | PASS | M14 member DELETE own application removes 0 rows |
| 57 | PASS | M15 member UPDATE of own verification request (admin_notes/letter_path/status/result/notes) changes 0 rows |
| 58 | PASS | M16 member INSERT verification request: admin_notes/letter_path nulled, status forced pending, source portal |
| 59 | PASS | M17 member cannot read or update contact_messages |
| 60 | PASS | M18a member cannot insert payments |
| 61 | PASS | M18b member cannot update payments |
| 62 | PASS | R1 member DELETE of a DECIDED verification request removes 0 rows |
| 63 | PASS | R2 member DELETE of all own verification requests (pending included) removes 0 rows |
| 64 | PASS | R3 member UPDATE of a decided verification request (recipient) changes 0 rows |
| 65 | PASS | R4 member DELETE of a DECIDED name-change request removes 0 rows |
| 66 | PASS | R5a member DELETE of all own name-change requests (pending included) removes 0 rows |
| 67 | PASS | R5b member UPDATE of own name-change requests (new_name, status) changes 0 rows |
| 68 | PASS | R6 member CAN file a name-change request (free-text reason, as the assistant writes); status forced to pending |
| 69 | PASS | R7 member cannot file a name-change request for another member (42501) |
| 70 | PASS | R8 member DELETE of a DECIDED reciprocity request removes 0 rows |
| 71 | PASS | R9a member DELETE of all own reciprocity requests (pending included) removes 0 rows |
| 72 | PASS | R9b member UPDATE of own reciprocity requests (destination, status, payment_status) changes 0 rows |
| 73 | PASS | R10 member CAN file a reciprocity request with INSERT ... RETURNING id (as the portal form does); status forced to pending |
| 74 | PASS | R11 member cannot file a verification request for another member (42501) |
| 75 | PASS | R12 member CAN add a document row with an app label ("Uploaded via assistant"); status forced to pending |
| 76 | PASS | R13 member can still delete their own PENDING document row (Documents page path) |
| 77 | PASS | G1 member can see their own file in the member-documents bucket |
| 78 | PASS | G2 member DELETE of their own file in member-documents storage removes 0 rows |
| 79 | PASS | C1 member reads their own certification (1 row) |
| 80 | PASS | C2 member INSERT of a fabricated active certification refused (42501) |
| 81 | PASS | C3 member UPDATE own certification (extend expiry) changes 0 rows |
| 82 | PASS | C4 member DELETE own certification removes 0 rows |
| 83 | PASS | M19 member INSERT own profile (portal_role=superadmin, approved) refused (42501) |
| 84 | PASS | D1 deactivated member cannot move account_status to pending |
| 85 | PASS | D2 deactivated member cannot self-approve |
| 86 | PASS | D3 rejected member cannot self-approve |
| 87 | PASS | D4 rejected member CAN resubmit (rejected -> pending) and edit legal name pre-approval |
| 88 | PASS | S1 staff can read and mark a contact message handled |
| 89 | PASS | S2 staff can reopen it (handled_at = NULL) |
| 90 | PASS | S3a staff cannot delete contact messages |
| 91 | PASS | S3b staff cannot insert contact messages (service role only) |
| 92 | PASS | S4 staff can decide a verification request with a note + letter_path; member gets the note as a notification |
| 93 | PASS | S5 staff (admin, not superadmin) cannot grant portal_role |
| 94 | PASS | S6 staff can decide an application |
| 95 | PASS | S7 staff can deactivate an account |
| 96 | PASS | S8 staff can reactivate it |
| 97 | PASS | A1 anon sees no profiles, applications, payments, contact messages |
| 98 | PASS | O1 (observation) SQL-editor UPDATE of profiles.portal_role with no JWT is silently reverted by guard_profile_update |
| 99 | PASS | DIR1 anon sees the approved holder's active credential in the public directory (revoked one not listed) |
| 100 | PASS | DIR2 anon cannot write through the directory view |
| 101 | PASS | DIR3 anon no longer sees the holder once the account is deactivated |
| 102 | PASS | DIR4 nor while the account is pending review |
| 103 | PASS | O2 runbook statement (BEGIN; set_config(request.jwt.claims, service_role, local); UPDATE; COMMIT) makes a superadmin |
| 104 | PASS | O3 the service_role claim did not outlive the transaction |
| 105 | PASS | O4 afterwards a plain SQL-editor UPDATE is still reverted by the guard (trigger never disabled) |
| 106 | PASS | O5 the new superadmin can grant a staff role through the API |
| 107 | PASS | X1 application row untouched by member attempts (member_notes=orig) |
| 108 | PASS | X2 all 5 profiles still exist |

O1 is an observation (the SQL Editor's plain `UPDATE … portal_role` is
reverted); O2–O5 test the statement the runbook gives instead
(`docs/ship/10-launch-runbook.md`, step 2): inside one transaction, set
`request.jwt.claims` to the service role with `set_config(…, true)`, update,
commit. It was preferred over `ALTER TABLE … DISABLE TRIGGER` (what 026 / 033
do) because it takes no table lock, cannot leave the guard switched off if a
statement fails half-way, and the setting ends with the transaction.

## Stubs — every place real Supabase may differ

| Stub | What it is locally | What to expect on real Supabase |
|---|---|---|
| Roles `anon`, `authenticated`, `service_role` | `NOLOGIN NOINHERIT`; `service_role` has `BYPASSRLS` | Same attributes. `supabase_admin`, `authenticator`, `supabase_auth_admin` are not referenced by any migration and were not created. |
| Migration runner | PostgreSQL superuser `postgres` | The SQL Editor's `postgres` is not a superuser (it has `BYPASSRLS` and owns `public`). 046–063 touch only `public` objects, one `UPDATE storage.buckets` (054), `cron.unschedule` (047) and one `DROP POLICY` on `storage.objects` (063, wrapped — see Storage above). 002 and 018 already created and dropped policies on `storage.objects` on the live project, so the role is expected to be allowed. An ownership / privilege error elsewhere would be the place this dry run could not see. |
| `auth.users` | 8 columns (`id`, `email`, `encrypted_password`, `raw_user_meta_data`, `raw_app_meta_data`, `email_confirmed_at`, `created_at`, `updated_at`) | Many more columns; inserts are made by `supabase_auth_admin`. The signup trigger function is `SECURITY DEFINER` and schema-qualifies its tables, so this does not matter to it. |
| `auth.uid()`, `auth.role()`, `auth.jwt()` | Same SQL bodies Supabase ships (read `request.jwt.claim.*` / `request.jwt.claims`) | Same. The runbook's superadmin statement relies on `auth.role()` reading `request.jwt.claims`; if a project's `auth.role()` were ever different, that statement would simply change nothing (the final SELECT shows it). |
| `storage.buckets`, `storage.objects`, `storage.foldername(text)` | Minimal tables with the columns the migrations use, RLS on, `foldername` as Supabase defines it | Real tables have more columns and are owned by `supabase_storage_admin`. Upload limits (054) are enforced by the Storage API, not by PostgreSQL, so only the stored values were checked. Storage RLS was exercised only for the member read / delete of one object (G1, G2). |
| `extensions` schema, `uuid-ossp`, `pgcrypto` | Real extensions, in schema `extensions`, on the `search_path` | Same. |
| `pg_cron` | **Stub extension** (not packaged for this OS): `cron.job` table, `cron.schedule(name, schedule, command)`, `cron.unschedule(name)`. No scheduler. | Real `pg_cron`. 047 and V3 only read `cron.job` and call `cron.unschedule`, which the stub models. 003's `CREATE EXTENSION pg_cron WITH SCHEMA extensions` may be refused by newer pg_cron (it requires `pg_catalog`) — irrelevant to the bundle, and a no-op where the extension already exists. |
| `pg_net` | **Stub extension**: `net.http_post(url, body, params, headers, timeout_milliseconds)` records the call in a table and sends nothing | Real HTTP. No migration in 046–063 calls it; the older `notify_events` triggers return early when the vault secrets are absent, and did (0 calls recorded). |
| `vault` | Plain table `vault.secrets`, view `vault.decrypted_secrets`, `vault.create_secret(secret, name)`; no encryption, left empty | Real Vault. Not used by 046–063. |
| Default privileges | `GRANT ALL` on tables / sequences / functions in `public` to the three API roles | Same as Supabase's defaults; V8's "roles may use the sequence" relies on this, and is checked by the bundle on the live database too. |
| Data | Empty tables apart from test fixtures | Live data. 046–063 add nullable / defaulted columns, policies, triggers, functions and a view, and drop constraints and policies; nothing validates or rewrites existing rows, so data cannot make a statement fail. The exceptions the bundle already reports: V9 (an existing invoice number in the new style) and V7 (a missing bucket). |

Not simulated at all: PostgREST itself (schema cache reload after the DDL —
Supabase does this automatically on DDL from the SQL Editor), the Storage API,
GoTrue, Realtime, and concurrent traffic (the bundle's `lock_timeout = 15s`
covers the last).

### Skeleton SQL

```sql
-- Minimal Supabase-like skeleton for the ABCAC migration dry run. Every object here is a STUB.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon')           THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated')  THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role')   THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto    WITH SCHEMA extensions;
-- Supabase puts "extensions" on the search_path of every role
ALTER DATABASE :"DBNAME" SET search_path = "$user", public, extensions;
SET search_path = "$user", public, extensions;

-- auth ---------------------------------------------------------------
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  encrypted_password text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  raw_app_meta_data  jsonb DEFAULT '{}'::jsonb,
  email_confirmed_at timestamptz,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
-- same definitions Supabase ships (read the PostgREST request GUCs)
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                  nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
GRANT ALL ON auth.users TO service_role;

-- storage ------------------------------------------------------------
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY, name text NOT NULL UNIQUE, owner uuid,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  public boolean DEFAULT false, avif_autodetection boolean DEFAULT false,
  file_size_limit bigint, allowed_mime_types text[]
);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id), name text, owner uuid,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  last_accessed_at timestamptz DEFAULT now(), metadata jsonb,
  path_tokens text[] GENERATED ALWAYS AS (string_to_array(name, '/')) STORED,
  UNIQUE (bucket_id, name)
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE _parts text[]; BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[1:array_length(_parts,1)-1];
END $$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA storage TO anon, authenticated, service_role;

-- vault (stub: plain table, no encryption) ----------------------------
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS
$$ INSERT INTO vault.secrets(secret, name) VALUES ($1,$2) RETURNING id $$;

-- public schema default privileges, as on Supabase ---------------------
GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
```

Stub extension files (placed in the server's extension directory for the run,
removed afterwards):

```
# pg_cron.control
comment = 'DRY-RUN STUB of pg_cron (no scheduler)'
default_version = '0.0-stub'
relocatable = false
# pg_cron--0.0-stub.sql
CREATE SCHEMA IF NOT EXISTS cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, schedule text NOT NULL, command text NOT NULL, jobname text UNIQUE, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO cron.job(jobname, schedule, command) VALUES ($1,$2,$3)
   ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE plpgsql AS
$$ BEGIN DELETE FROM cron.job WHERE jobname = $1; IF NOT FOUND THEN RAISE EXCEPTION 'could not find valid entry for job ''%''', $1; END IF; RETURN true; END $$;
# pg_net.control
comment = 'DRY-RUN STUB of pg_net (records requests, sends nothing)'
default_version = '0.0-stub'
relocatable = false
# pg_net--0.0-stub.sql
CREATE SCHEMA IF NOT EXISTS net;
CREATE TABLE net._stub_requests (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb, at timestamptz DEFAULT now());
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds int DEFAULT 5000)
RETURNS bigint LANGUAGE sql SECURITY DEFINER AS
$$ INSERT INTO net._stub_requests(url, body, headers) VALUES ($1,$2,$4) RETURNING id $$;
```
