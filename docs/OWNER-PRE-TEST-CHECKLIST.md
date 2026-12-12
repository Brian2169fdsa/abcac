# Owner's pre-test checklist — the things only you can settle

**Written 2026-12-12.** Everything in `docs/CERT-APPLICATION-FLOW-AUDIT.md` was
established by reading the code. Four facts about the **live** system could not
be, because they are not in the repository and are not visible through the
PostgREST API with the keys this session holds. They are listed here with the
exact read-only SQL or the exact settings page to look at.

Nothing on this page changes any data except the five migrations in §5, which
are yours to run (CLAUDE.md: *"Never apply a migration to the production
database — the owner runs them."*).

Run §1 **before** anyone spends an hour filling in a 93-field packet. It takes
about two minutes and it decides whether the test is possible at all.

---

## 1. The two-minute probe: can a draft be saved at all?

This is the single biggest risk to tomorrow's test, and you do not need SQL for
it. On the test account:

1. Open `/account/forms?workflow=initial:cac`
2. Type one character into the first field
3. Press **Save draft**

Then do the same at `/account/forms?workflow=renewal:counselor`.

| initial | renewal | What it means | What to do |
| --- | --- | --- | --- |
| saves | saves | Migration 058's CHECK constraints are in place, or the old ones never existed. | Test as written. |
| **fails** | saves | `applications_app_type_check` is still the pre-repo one. | Run 058, or run the whole walkthrough on `renewal:counselor` instead. |
| **fails** | **fails** | `applications_status_check` rejects `status = 'draft'`. | Nothing in this flow can be saved. Run 058 **before** testing anything. |

Why this is open: migration 058's own header records that on the December 11
live run `app_type = 'initial'` was **rejected** by the live constraint while
`'renewal'` was accepted. `APPLY-PENDING-MIGRATIONS.sql` records 058 as "column
APPLIED; constraints unknown" — PostgREST exposes no `pg_constraint`, so the
column 058 adds was visible and its constraints were not.

If a Save draft fails, the member sees only *"We could not save your draft just
now. Your entries are still on this page — please try again."* The real reason
goes to the server console and nowhere else, so **watch the Vercel function log
while you press the button**.

---

## 2. Read-only SQL: what the live CHECK constraints actually say

Paste this into the Supabase SQL editor. It reads catalog tables only — it
changes nothing and touches no member row.

```sql
-- Every CHECK constraint on the tables this flow writes.
select
  rel.relname      as table_name,
  con.conname      as constraint_name,
  pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class rel on rel.oid = con.conrelid
join pg_namespace nsp on nsp.oid = rel.relnamespace
where nsp.nspname = 'public'
  and con.contype = 'c'
  and rel.relname in (
    'applications', 'documents', 'payments', 'payment_submissions',
    'invoices', 'testing_requests', 'ceu_records', 'application_messages'
  )
order by rel.relname, con.conname;
```

**What to look for.** `applications_app_type_check` must allow all seven of
`initial`, `initial_certification`, `renewal`, `board_member`, `ceu_workshop`,
`testing_accommodations`, `cert_sync`. `applications_status_check` must allow all
five of `draft`, `submitted`, `under_review`, `approved`, `rejected`. If either
is narrower than that, migration 058 has not run and §1 will fail.

---

## 3. Read-only SQL: which migrations are actually applied

Measured from this session on 2026-12-12 by probing the REST schema, every
migration from 055 to 074 answered as applied **except** 075, which is absent.
Two things that probe cannot see are CHECK constraints (§2) and indexes. This
settles the indexes:

```sql
-- The indexes migrations 056 and 074 create. All three should come back.
select indexname, tablename
from pg_indexes
where schemaname = 'public'
  and indexname in (
    'uniq_paid_submission_per_workflow_record',      -- 056
    'idx_payment_submissions_member_linked_status',  -- 056
    'uniq_paid_submission_per_testing_request'       -- 074
  )
order by indexname;

-- And the two tables that are the remaining gap.
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in ('checkout_reservations', 'application_messages',
                     'testing_request_drafts')
order by table_name;
```

`checkout_reservations` is migration **075**; `application_messages` is migration
**076**; `testing_request_drafts` is migration **077**. If a row is missing, that
migration has not run.

**What 075's absence costs right now:** `src/lib/checkout-reservation.ts` detects
the missing table and proceeds deliberately without the one-session guard, so
nothing is broken — but **one record can be paid for twice** if a member opens
Checkout, abandons it, and starts again (defect D3 in the audit).

**What 076's absence costs right now:** the per-application message thread is
built and merged, and every read of it answers PostgREST `PGRST205`. The member
sees *"We could not load the messages on this application just now"* — correct
for that state, but the feature does not work until 076 is run.

**What 077's absence costs right now:** nothing visible, deliberately. Exam
registration drafts are built and merged, and `/account/testing` detects the
absent table the way `checkout-reservation.ts` detects 075's: it hides the Save
draft and Discard draft controls, logs one line naming migration 077, and the
form behaves exactly as it did before that work. **The cost is the feature
itself** — until 077 is run, a member who fills in the exam registration and
reloads before submitting still loses everything they typed, which is the
defect it was written to fix. Nothing is broken by applying it late, and nothing
is broken by applying it before the deploy either.

---

## 4. Read-only SQL: the test account must be approved

`src/middleware.ts` gates the whole portal on `account_status = 'approved'`. A
`pending` test account bounces to the pending screen and **no step of the
walkthrough is reachable**.

```sql
-- Replace the address with your test account's. One row, no member data beyond
-- the account you already own.
select id, account_status, portal_role, created_at
from public.profiles
where email = 'REPLACE-WITH-YOUR-TEST-ACCOUNT@example.com';
```

If it reads `pending`, approve it in `/admin/approvals` rather than with SQL —
that path also writes the audit row, and PR #215 (merged today) is what makes
that approve tell you honestly whether it landed.

Note: the 283 pre-created legacy accounts were inserted with
`account_status: "approved"` (`scripts/invite-legacy-members.ts:123`), so a
legacy member is not affected. A **newly self-registered** account is `pending`,
because migration 021's `handle_new_user` sets it.

---

## 5. The five migrations to run, in this order

| # | File | Note |
| --- | --- | --- |
| 1 | `supabase/migrations/074_guard_duplicate_testing_payments.sql` | **Read its header first.** It builds a UNIQUE index over paid exam-seat rows, so it is the one file that can fail on existing data. Its header carries the `SELECT` that lists any seat paid for twice — run that, clear what it finds, then run the file. |
| 2 | `supabase/migrations/075_checkout_reservations.sql` | Guarded DDL, safe to re-run. Turns the duplicate-Checkout guard on. |
| 3 | `supabase/migrations/076_application_threads.sql` | Guarded DDL, safe to re-run. Turns the per-application message thread on. |
| 4 | `supabase/migrations/077_testing_registration_drafts.sql` | Guarded DDL over a table that does not exist yet, so it cannot fail on existing data and is safe to re-run. Touches nothing that already exists — no column, constraint or policy on `testing_requests`, and no payment table. Turns exam registration drafts on. |
| 5 | `supabase/migrations/078_handle_new_user_search_path.sql` | `CREATE OR REPLACE` on one function, no data touched, safe to re-run. Pins `search_path` on `handle_new_user()` — the `SECURITY DEFINER` trigger that runs on **every** new account and creates the member's `profiles` and `notification_preferences` rows. It is the only `SECURITY DEFINER` function in the directory that never set one, so an unqualified name in its body resolves against whatever path the signing-up session happens to carry. Lowest risk of the five and the one with a security reason to run it. |

`APPLY-PENDING-MIGRATIONS.sql` in the repository root carries **every**
migration on main from 058 onward, in order, each annotated with its measured
live status, if you would rather paste one script than five files. It does
include 078. `tests/migration-076-contract.test.ts` holds it to carrying every
one, so the script cannot fall behind the directory without a test failing —
which is why no number is quoted here: a hand-written count can rot where that
guarantee cannot.

**If you only run one of the five, run 076.** It is what the per-application
message thread needs to exist at all — the feature where a member asks ABCAC a
question about their own application from inside the portal. Until it is applied,
that thread stores nothing, and the Applications badge in the admin navigation
counts unread thread messages, so it shows a permanent dash.

---

## 6. Settings only you can see

| What | Where | Why it matters |
| --- | --- | --- |
| `NEXT_PUBLIC_PAYMENTS_ENABLED` | Vercel → Project → Environment Variables | Decides whether steps 9–12 of the walkthrough exist at all. Unset or `false` and every pay button is replaced by the paused notice. |
| Stripe webhook for `checkout.session.completed` | Stripe → Developers → Webhooks | Without it a completed Checkout never records the payment, so the fee reads "Not recorded" after a successful card charge. |
| SMTP / Resend verified for the sending domain | Supabase → Authentication → Emails | Without it the signup confirmation and the signer invitation never arrive. |
| `/auth/callback` in the Redirect URL allowlist | Supabase → Authentication → URL Configuration | Without it the confirmation link fails after the member clicks it. |
| "Confirm email" ON or OFF | Supabase → Authentication → Providers → Email | Decides whether a new signup can sign in immediately or must click a link first. The signup screen's copy assumes a link is sent. |
| `CRON_SECRET`, `ANTHROPIC_API_KEY` | Vercel → Environment Variables | Both unset. The scheduled jobs and the assistant features are off until they are set. |

---

## 7. Three things that WERE false here, and are now fixed

This section said, when it was written, that two sentences in the flow were
false and that a staff field was quietly member-facing. **All three have since
been fixed and merged.** The section is kept rather than deleted because the
instruction it ended with — "until it lands, treat that field as member-facing"
— would now make staff distrust a field that tells them the truth.

Verified against `main` by grep, not from memory:

| What it said | Now |
| --- | --- |
| `/admin/applications`: *"Members are emailed on changes."* | **Gone from the code.** Nothing emails an application status change; the sentence no longer claims it does. |
| The member's workspace: *"You will be notified here and by email when there is a decision."* | **Gone from the code.** The in-app half was true and the email half was not, so the email half went. |
| The admin field labelled **"Admin notes"**, placeholder **"Internal review notes"**, was the same column the member reads under **"Note from ABCAC"** | **Labelled for what it is.** The review control now states, above the field, *"The member sees, under 'Note from ABCAC':"*, and the status control repeats it where a decision is recorded. |

So a staff member typing in that field tomorrow is told, on screen, that the
member will read it. Nothing on this page needs to be worked around.

**Still true, and not a copy problem:** no email goes out on an application
decision at all. Migration 005's trigger calls `notify_events()`, which no-ops
while the Vault secrets are unset, and `ensureNotification` writes a row in
`notifications` and nothing else. A member who is approved or denied sees it in
the portal when they next look, and is not told by email. That is §6's
SMTP/Resend row and the Vault secrets, not a sentence to reword.
