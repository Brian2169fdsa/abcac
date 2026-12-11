# Migration dry run — 001 → 066 and `apply-046-066.sql` on a local PostgreSQL

Date: 2026-12-11. Nothing in this document touched the live Supabase project or
any remote service. Everything ran against a throw-away PostgreSQL 16.15 server
inside the build container (Supabase projects run PostgreSQL 15 or 17; 16 was
the packaged version available. Nothing in 001–063 uses a feature that differs
between 15, 16 and 17).

> **Note, 2026-12-11 (third run the same day): 068 and the renamed bundle.** The
> bundle is now `docs/ship/apply-046-068.sql` (the 067 note below describes the
> bundle as it stood one step earlier). Migration `068_document_packet_lock.sql`
> is appended after 067 with V10l and summary row 31, so the summary now expects
> **31 OK and 7 info rows (32 to 38)**; `13-pre-merge-database-check.sql` names
> the new script and gained one row (65 checks). What 068 closes: with their own
> sign-in and a direct API call, a member could change (`document_type`,
> `file_name`, `file_path`) or delete the `documents` row that is the paper
> packet of an application they had already submitted. The portal's pages refused
> it; the database did not. `guard_document_write` / `guard_document_delete` now
> refuse it for any application of the same member that is no longer a draft and
> whose `member_notes` contains the row's file path (the same test the portal
> makes), refuse deleting a draft's packet, and keep every column except
> `document_type` at its stored value on a member's update. Staff, the server
> and the clean-up after a deleted account (066) are unchanged.
>
> Re-run on a fresh throw-away PostgreSQL 16.15 cluster with Supabase-like roles:
>
> | Database | Bundle | SUMMARY | Pre-merge check before → after | Behaviour (after the bundle) |
> |---|---|---|---|---|
> | repo-shaped 001 → 045 (member policy `members_own_docs`) | exit 0 twice with `psql -f`, exit 0 as one query message; schema dump identical after each | 31 OK, 7 info, 0 PROBLEM (all three runs) | NOT READY: run apply-046-068.sql → READY TO MERGE (65 of 65) | 108 / 11 / 14 / 42 earlier checks pass; 068: 66 of 66 |
> | original schema + 001 → 045 (member policy `member_all_own_docs`) | same | 31 / 7 / 0 (all three runs) | same | 108 / 11 / 14 / 42; 068: 66 of 66 |
> | repo-shaped, 046 → 068 applied one file at a time, 068 a second time, then the bundle | 23 files pass; schema dump identical before and after the bundle, and identical to the bundle-only database | 31 / 7 / 0 | with the 067-level guards put back: NOT READY: run apply-046-068.sql (the one 068 row missing) | control: the 068 checks run against the 067-level guards fail 45 of 66 (the hole) |
>
> The 66 checks for 068, as the member with their own sign-in unless said: every
> column of a submitted packet row refuses an update and the row refuses a
> delete (also for an application under review, a decided one, a Certification
> Sync request, and a file named by both a draft and a non-draft application);
> a draft's packet can be relabelled but not deleted or repointed; on a
> standalone pending document only the label changes, and it can still be
> deleted; a file name containing `%` or `_`, a path named only in another
> member's application, a blank path and an application with no notes lock
> nothing; the workspace sequence (upload, save draft, replace, delete the
> superseded file, submit) works and locks at submit; another member reaches
> nothing; staff and the service role change and delete a submitted packet row;
> deleting the auth user or the profile of a member with locked, draft and
> reviewed packet rows still removes everything.
>
> **Note, 2026-12-11 (later the same day): 067 and the renamed bundle.** The bundle
> is now `docs/ship/apply-046-067.sql`; wherever this document says
> `apply-046-066.sql`, "28 OK" or "row 35", that was the bundle as it stood for that
> run. What changed: migration `067_rate_limit_hits.sql` (durable rate-limit
> counters: one new server-only table, two functions) is appended after 066 with
> V10k; the summary gained row 29 (the 064 unique index: `present`, or PROBLEM with
> the number of duplicate pairs when 064 skipped it) and row 30 (067), so it now
> expects **30 OK and 7 info rows (31 to 37)**. `13-pre-merge-database-check.sql`
> names the new script and checks the 067 table and functions (64 checks).
>
> Re-run on a fresh throw-away PostgreSQL 16.15 cluster with Supabase-like roles
> (`postgres` not a superuser), nothing else touched:
>
> | Database | Bundle | SUMMARY | Pre-merge check before → after |
> |---|---|---|---|
> | repo-shaped 001 → 045 | exit 0 twice with `psql -f`, exit 0 as one query message; schema dump identical after each | 30 OK, 7 info, 0 PROBLEM (all three runs) | NOT READY: run apply-046-067.sql → READY TO MERGE |
> | original schema + 001 → 045 | same | 30 / 7 / 0 (all three runs) | NOT READY: run … → READY TO MERGE |
> | repo-shaped 001 → 045 with 3 duplicate (workflow, record) pairs seeded in `automation_runs` (plus entity-less and `invoice_generation` repeats, which must not count) | exit 0 all three runs; 064 NOTICE, index skipped | 29 OK, 7 info, **1 PROBLEM**: row 29 `not created: 3 duplicate (workflow, record) pair(s)`; after deleting the duplicates and running again: 30 / 7 / 0 | → READY TO MERGE (the index stays advisory there) |
> | repo-shaped, 046 → 067 applied one file at a time, 067 a second time, then the bundle | 22 files pass; schema dump identical before and after the repeat and the bundle, and identical to the bundle-only database | 30 / 7 / 0 | at 066: NOT READY: run apply-046-067.sql (2 rate-limit rows missing) |
>
> Behaviour of 067 (42 checks, all pass): `anon` and `authenticated` get
> "permission denied" for every read and write of `rate_limit_hits` and for both
> functions; as `service_role` the count goes 1, 2, 3 and starts at 1 for another
> key, bucket or window length; invalid arguments are refused and store nothing;
> the first hit of a new window deletes that bucket and key's older windows and
> nobody else's; `rate_limit_purge()` deletes only rows older than two days.
> Concurrency: with one session holding its transaction open after its hit, a
> second session waited and got 2, not 1; eight sessions making 250 hits each on
> one new key got the 2,000 distinct values 1 to 2000. The earlier suites still
> pass on both shapes (108 / 11 / 14).
>
> One practical change: the bundle is now 136 KB, over the 128 KB a single
> command-line argument may hold, so `psql -c "$(cat …)"` no longer works for the
> one-message run; it was sent as one simple-query message by a small script
> instead. Pasting into the SQL Editor is not affected by that limit.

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
added after that: see "Follow-up run: 066" at the end of that section. A third
round the same day ran the 066 bundle on the original-schema shape, on harsher
shapes, on existing odd data and as a non-superuser `postgres`, and found one
more defect in the bundle itself (fixed): see "Runs of 2026-12-11, round 3".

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
(Both were done later the same day: "Runs of 2026-12-11, round 3" below.)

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

## Runs of 2026-12-11, round 3: original-schema shape, harsher shapes, SQL Editor privileges

Purpose: the bundle had last been run on a database shaped like the original
schema before 065 and 066 existed. This round re-ran it there, then tried the
ways the live database could plausibly differ from what was tested. Nothing
remote was contacted and the Docker test stack was not used: two throw-away
PostgreSQL 16.15 clusters, Unix socket only, removed afterwards.

| Cluster | `postgres` is | Skeleton |
|---|---|---|
| a | the superuser (as in steps A–H) | the skeleton printed at the end of this document |
| b | **not** a superuser: `CREATEROLE CREATEDB REPLICATION BYPASSRLS`, member of `anon` / `authenticated` / `service_role`, `pg_monitor`, `pg_read_all_data`, `pg_signal_backend` | same objects, Supabase ownership: bootstrap superuser `supabase_admin`; `auth.users` and `auth.uid()/role()/jwt()` owned by `supabase_auth_admin`; `storage.buckets` / `storage.objects` owned by `supabase_storage_admin`; `auth`, `storage`, `cron`, `net`, `vault` schemas owned by `supabase_admin` with the grants Supabase gives `postgres` (ALL on the auth and storage tables, USAGE but not CREATE on those schemas, ALL on `cron.job`); `pg_cron` / `pg_net` stubs pre-created; database and `public` owned by `postgres`; default privileges set `FOR ROLE postgres` |

In cluster b the whole history (original schema, 001 → 045, the bundle, the
behaviour tests) was run as that non-superuser `postgres`.

### The original-schema database, built as asked

The three SQL blocks of the original portal's build document (schema, RLS
policies named `member_*`, storage buckets and policies) were extracted and
applied verbatim; they differ from that repo's `supabase/migrations/20260312…`
files only in seven comment lines. Then this repo's 001 → 045 were applied one
file at a time, each stopping at its first error, as pasting each file into the
SQL Editor would.

- `001_initial_schema.sql` fails at its first table: `ERROR: relation
  "profiles" already exists`. Nothing of 001 is applied.
- 002 → 045: 42 of 42 files apply with no error (as superuser and as the
  non-superuser `postgres`).

This is the same database as step E. A variant (1b) applied 001 with errors
ignored, statement by statement (16 statements fail, the rest run), so that
both the `member_*` and the `members_*` policy sets exist.

### Defect found: the bundle could commit and then show an error

PREFLIGHT checked what 046–066 need, but the VERIFY block after `COMMIT` also
reads `public.legacy_members` (042, 043) and `public.cert_schedules` (016). On
a database with migrations through 038, 041 or 042 PREFLIGHT passed, every
change was committed, and then:

```
ERROR:  relation "public.legacy_members" does not exist        (through 038 / 041)
ERROR:  column "status" does not exist                          (through 042)
```

The owner would see an error instead of the summary table, and the script's
own instructions say an error means nothing was applied. Measured: exit 3, and
the schema dump had changed. Fix, in the bundle only (no migration changed):
PREFLIGHT now also requires `legacy_members.claimed_by`, `.invited_at`,
`.status` and `cert_schedules.id`, so these databases stop before anything is
changed, with the missing table named. PREFLIGHT also now prints one line per
missing table instead of one per listed column. The summary still has 28 OK
and 7 info rows.

### Shapes and results (bundle as it now stands)

Each shape on a fresh database. "×3" = `psql -f` twice, then once more as one
query message (`psql -c "$(cat …)"`, how the SQL Editor sends it); "dump same" =
`pg_dump -s` identical after runs 1, 2 and 3. Behaviour = the 108 tests above,
the 11 tests of 065, and 14 new tests of 066 (table below). Results were the
same in cluster a and cluster b unless a row says otherwise.

| # | Database shape | Bundle | Summary | Behaviour | `13-pre-merge-database-check.sql` before → after |
|---|---|---|---|---|---|
| 1 | original schema + 001 → 045 | exit 0 ×3, dump same | 28 OK, 7 info, 0 PROBLEM | 108 / 11 / 14 pass | NOT READY: run apply-046-066.sql → READY TO MERGE |
| 1b | original schema + 001 with errors ignored + 002 → 045 | exit 0 ×3, dump same | 28 / 7 / 0 | 108 / 11 / 14 pass | NOT READY: run … → READY TO MERGE |
| 0 | repo-shaped 001 → 045 (regression) | exit 0 ×3, dump same | 28 / 7 / 0 | 108 / 11 / 14 pass | NOT READY: run … → READY TO MERGE |
| F | original schema + 001 → 056, then the bundle | exit 0 ×3, dump same | 28 / 7 / 0 | not run | NOT READY: run … → READY TO MERGE |
| 2a | original schema only, none of 001 → 045 | **PREFLIGHT FAILED**, exit 3; schema dump unchanged | none | n/a | NOT READY: 35 thing(s) are missing that apply-046-066.sql does not add |
| 2b | original schema + 001 → 036 | **PREFLIGHT FAILED**, exit 3; dump unchanged. Names `application_signer_requests` (037), `testing_requests` (038), `legacy_members` (042) | none | n/a | NOT READY: 9 thing(s) … |
| 2b′ | … + 001 → 038, → 041, → 042 | **PREFLIGHT FAILED**, exit 3; dump unchanged (before the fix: committed, then the VERIFY error above) | none | n/a | NOT READY: 8 / 4 / 3 thing(s) … |
| 2b″ | … + 001 → 043 or → 044 (044 / 045 missing) | exit 0 ×3 | 28 / 7 / 0; row 35 = `2: certifications_cert_type_check, profiles_cert_status_check` (or 1) | not run | NOT READY: 2 thing(s) … before **and after** (the bundle does not carry 044 / 045) |
| 2c | shape 1 + existing odd data (list below) | exit 0 ×3, dump same; no row of the nine data tables compared was changed | 27 OK, 7 info, **1 PROBLEM**: row 10 = 2 (invoice numbers typed in the new style). NOTICE: 064 index not created, 2 duplicate pairs | not run | NOT READY: run … → READY TO MERGE (index row is advisory) |
| 3a | shape 1, non-superuser `postgres`, member of `supabase_storage_admin` (projects created before 2025) | exit 0 ×3, dump same | 28 / 7 / 0 | 108 / 11 / 14 pass | … → READY TO MERGE |
| 3b | shape 1, non-superuser `postgres`, **not** a member and no supautils (worst case, see below) | exit 0 ×3, dump same; NOTICE `063: could not drop storage policy member_delete_own_docs (insufficient privilege); remove it under Storage > Policies` | 27 / 7 / **1 PROBLEM**: row 26 = 1 | 107 / 11 / 14 (G2 fails: the member can still delete the file) | … → NOT READY: 1 thing(s) … (the storage policy row) |

The full PREFLIGHT message on shape 2a lists 25 lines (seven missing tables,
three missing functions, the directory view, and the missing columns of
`profiles`, `reciprocity_requests` and `verification_requests`); on 2b it is:

```
ERROR:  PREFLIGHT FAILED - nothing was changed. An earlier migration (before 046) has not been applied. Missing:
  - table public.application_signer_requests (needed by 052 (table from 037))
  - table public.testing_requests (needed by 051 (table from 038))
  - table public.legacy_members (needed by the VERIFY summary and the portal (table from 042))
```

### Statements that can fail on data rather than schema

Every statement between `BEGIN` and `COMMIT` was read for this, then shape 2c
was run with: accounts in `account_status` `suspended`, `APPROVED`, `on_hold`
and empty; payments with status `weird_state` / empty, mode `setup` /
`offline`, negative and INT-max amounts, no member; invoices numbered
`INV-001005`, `INV-999999999999999`, a 23-digit number, an empty number, no
prefix, statuses `void` / `written_off`, zero and negative amounts;
reciprocity rows with direction `international` / `OUT_OF_AZ` / `sideways`,
payment_status `waived` / `refunded`, status `in_progress` / `on_hold` / NULL;
verification requests with status `sent` / `in_review` / `Completed` / NULL;
CEU records and documents in the original vocabulary (`under_review`,
`accepted`, NULL); duplicate `automation_runs` (three and two rows on one
key, plus `invoice_generation` and entity-less duplicates, which the index
ignores); buckets with other limits.

| Statement | Can existing rows make it fail? | Measured |
|---|---|---|
| 049 / 051 / 061 `ADD COLUMN IF NOT EXISTS … REFERENCES` | No: the column is new and empty, so there is nothing to validate | applied |
| 057 `ADD COLUMN … INTEGER NOT NULL DEFAULT 0` | No: filled from the default, no table rewrite | applied |
| 056 `ALTER COLUMN member_id DROP NOT NULL` | No | applied |
| 054 `UPDATE storage.buckets` | No: three rows by id; existing files are not checked | limits set; 0 rows if a bucket is missing (summary row 8 then reads PROBLEM) |
| 055 sequence + trigger | No. Existing numbers are not touched; a number already in the `INV-00…` style at or above the sequence is reported by summary row 10 | row 10 = 2, PROBLEM, nothing changed |
| 057 / 059 / 063 `DROP CONSTRAINT IF EXISTS` | No (removing a rule validates nothing) | applied |
| 058 / 061 / 063 policies, every `CREATE OR REPLACE FUNCTION`, every trigger | No (not evaluated against existing rows) | applied |
| 062 `CREATE OR REPLACE VIEW` | Not by rows. By shape: if the live view was edited by hand to have other columns: `ERROR: cannot drop columns from view` (measured with an extra column), nothing changed | see errors table |
| 064 `CREATE UNIQUE INDEX` | **Yes, and it is guarded**: duplicates are counted first and the index is skipped with a NOTICE | skipped, exit 0. The SQL Editor does not show notices and the summary has no row for 064: run the V10h query (or the pre-merge check, row "one automation run per workflow and record") to see whether the index exists |
| 047 `cron.unschedule` | Only if the job exists but belongs to another database role (real pg_cron refuses to unschedule another role's job). Not measurable with the stub | job removed when owned by `postgres` |

No statement in the bundle validates, rewrites or deletes existing member
data. After the bundle, two things depend on the data and are worth knowing:
the public directory lists only accounts whose `account_status` is exactly
`approved` (in 2c the `APPROVED` and `deactivated` holders are not listed;
summary rows 29 / 30 give the two counts), and documents / CEU records in any
status other than `pending` are treated as reviewed (locked for the member).

### What the SQL Editor role may not do (cluster b)

Run as the non-superuser `postgres`, every statement of the original schema,
of 002 → 045 and of the bundle succeeded, with one exception:

- **`DROP POLICY IF EXISTS "member_delete_own_docs" ON storage.objects` (063).**
  `storage.objects` belongs to `supabase_storage_admin`. Where `postgres` is a
  member of that role (3a) it works. Where it is not (3b), plain PostgreSQL
  answers `must be owner of relation objects`; the bundle already catches that
  and turns it into the NOTICE above, everything else is applied, and summary
  row 26 reads PROBLEM. On the hosted platform the supautils extension lets
  `postgres` manage policies on `storage.objects` without owning it; that
  cannot be reproduced locally, so which of 3a / 3b the live project behaves
  like is not known from this run. 002 and 018 created and dropped policies on
  `storage.objects` there, and 063 applied on the local Supabase stack, so 3a
  is expected. No change to the bundle was needed.

Checked and fine as non-superuser: `UPDATE storage.buckets` (table grant +
BYPASSRLS), `cron.unschedule` and reading `cron.job`, `REVOKE` / `GRANT` on the
directory view, the sequence (app roles receive USAGE through the default
privileges of `postgres`), every `ALTER TABLE` / trigger / policy on `public`
tables owned by `postgres`. The bundle touches nothing in `auth` (it only calls
`auth.uid()` / `auth.role()`), and nothing in `vault` or `net`.

Deleting a user the way Supabase Auth does it (`DELETE FROM auth.users` as
`supabase_auth_admin`, no JWT) for a member with an approved CEU record and an
approved document: `DELETE 1`, no profile, CEU or document row left.

The one assumption that would break the bundle: a `public` table, view or
function it changes being owned by a role other than `postgres` (for example
created long ago through a tool that ran as `supabase_admin`). Measured by
handing single objects to `supabase_admin`; each time exit 3 and the schema
dump unchanged. The pre-merge check has an advisory row that lists any such
object before the bundle is run.

### Every error the owner could see, and what to do

| Situation | Exact text | Changed? | What to do |
|---|---|---|---|
| A migration before 046 is missing | `ERROR: PREFLIGHT FAILED - nothing was changed. An earlier migration (before 046) has not been applied. Missing: …` | nothing | send the whole message on; the missing migrations must be applied first |
| The database is busy | `ERROR: canceling statement due to lock timeout` (measured: after 15 s, with another session holding `certifications`) | nothing | wait a minute, run the whole file again |
| A table / function / view the bundle changes is not owned by `postgres` | `ERROR: must be owner of table verification_requests` / `must be owner of function guard_profile_update` / `must be owner of view directory_credentials` | nothing | send on; the object's owner must be changed by Supabase support or the bundle run by that owner |
| The directory view was edited by hand | `ERROR: cannot drop columns from view` | nothing | send on |
| Storage policy cannot be dropped | no error; summary row 26 = PROBLEM | everything else applied | delete the policy `member_delete_own_docs` under Storage → Policies |
| Invoice number already in the new style | no error; summary row 10 = PROBLEM | everything applied | send the row on (a future automatic number would collide) |
| A bucket does not exist | no error; summary row 8 = PROBLEM | everything else applied | create the bucket, run the file again |
| Duplicate automation runs | no error, no summary row; a NOTICE the SQL Editor does not show | everything else applied; index not created | not a launch blocker; run V10h or the pre-merge check to see it |
| 044 / 045 never applied | no error; summary row 35 lists `profiles_cert_status_check` / `certifications_cert_type_check` | everything applied | apply 044 and 045 (two `DROP CONSTRAINT IF EXISTS` and one index); the pre-merge check says NOT READY until then |

### Behaviour tests for 066 (14, all pass on shapes 1, 1b, 0, 3a, 3b)

Run on the same copy as the 108 + 11. On a database with 046 → 065 but not 066,
K12 and K13 fail with `This CEU record has already been reviewed and can no
longer be deleted.` and the other twelve pass, so the two tests do detect the
defect 066 fixes.

| # | Result | Test |
|---|---|---|
| K1 | PASS | member DELETE of own approved CEU record is refused with the 053 message; row still there |
| K2 | PASS | member DELETE of own rejected CEU record is refused |
| K3 | PASS | member DELETE of own pending CEU record works (1 row) |
| K4 | PASS | member DELETE of own approved document is refused with the 053 message |
| K5 | PASS | member DELETE of own rejected / needs_revision documents is refused |
| K6 | PASS | member DELETE of own pending document works (1 row) |
| K7 | PASS | member DELETE of own profile removes 0 rows; reviewed rows intact |
| K8 | PASS | member cannot delete another member's CEU records (0 rows) |
| K9 | PASS | service role deletes an approved CEU record |
| K10 | PASS | staff (own JWT) deletes an approved document |
| K11 | PASS | (observation) a plain SQL Editor `DELETE` of a reviewed CEU record, with no JWT, is refused too |
| K12 | PASS | `DELETE FROM auth.users` for a member with approved + rejected + pending CEU records and documents, an application, a credential, a verification, name-change and reciprocity request, an invoice, a payment and a message succeeds; no profile or member row left |
| K13 | PASS | `DELETE FROM public.profiles` for such a member succeeds and removes the CEU / document rows |
| K14 | PASS | another member's reviewed CEU records and documents are untouched |

K11 matters when cleaning up by hand: to delete one reviewed CEU record or
document from the SQL Editor, use the Admin Console, or the service-role
statement pattern the runbook gives for roles.

### `13-pre-merge-database-check.sql`

A single read-only `SELECT` (run here with `default_transaction_read_only =
on`; it never errors on a missing object, including on an empty database). 62
checks plus 3 advisory rows, 67 rows in all with the verdict first and last.
The list was generated from the code, not from the migrations: the 31
relations named in `supabase.from("…")` under `src/`, the 385 of their columns
whose names appear in a `src/` file that names the relation (each tagged with
the migration that adds it, found by applying the migrations one at a time),
the one `rpc()` the code calls, the three storage buckets, and the triggers,
functions, staff policies and unique indexes present under the same name on
both local shapes. Member policies are checked by what they allow, because the
two shapes name them differently. Results are in the last column of the shapes
table. The verdict distinguishes what the apply script adds from what it does
not, so "NOT READY: run apply-046-066.sql" is only shown when running it is
the whole answer.

Limits: it does not look at data (so not at summary rows 10 and 29–35), and
the name-based parts were derived from two local shapes; a live object that
does the same job under a third name would show as MISSING and need a human
look.

### Not covered by this round

- Whether the live database matches any shape here. That it started from the
  original schema is still an inference from this repo's migrations.
- supautils, the real Storage API, real `pg_cron` (job ownership), GoTrue and
  PostgREST. The local Supabase stack run of 066 above covers the last two on
  a repo-shaped database only.
- PostgreSQL 15 / 17 (run on 16.15).
- Live data volumes and concurrent traffic beyond one lock-timeout test.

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
