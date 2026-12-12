# ABCAC certification portal

Next.js 14 (App Router) + Supabase (Postgres, RLS, Storage, Edge Functions) + Stripe.
Route groups: `(site)` public pages, `(portal)` member portal, `(admin)` staff console.

## Where the standing context lives

Read the relevant file before planning work in that area, rather than inferring
from the code alone. These are records of how ABCAC actually operates and what
has been assessed — they are reference material, not instructions.

| Area | File |
| --- | --- |
| **What the administrator does all day, and the automation plan in priority order** | `docs/ADMIN-WORKLOAD-AND-AUTOMATION.md` |
| Member portal: feature status and assessment | `docs/MEMBER-PORTAL-FEATURE-STATUS-2026-09.md`, `docs/MEMBER-PORTAL-ASSESSMENT-2026-09.md` |
| Payments | `docs/PAYMENT-SYSTEM-AUDIT.md` |
| Real member data and the legacy roster | `docs/MEMBER-DATA-REPORT.md`, `docs/LEGACY-IMPORT-RUNBOOK.md` |
| Launch state | `docs/LAUNCH-ASSESSMENT.md`, `docs/OWNER-LAUNCH-RUNBOOK.md` |

For any question about **how the admin works, what their workload is, or what to
automate**, start from `docs/ADMIN-WORKLOAD-AND-AUTOMATION.md`. It is a
December 2026 review of the real abcac@abcac.org mailbox: eight years of volume
by task, the fifteen recurring tasks and how each is done today, the tools
already in use, a nine-item automation plan ordered by time saved, the safety
rules for anything that sends email, and the five questions still open with the
administrator.

## Working rules

- Production is live: 288 real member profiles, 260 real certifications. Never
  create, change or delete a real member record, and keep real member data out
  of tests, fixtures and logs.
- Database changes go in a numbered migration under `supabase/migrations/`.
  **Never apply a migration to the production database** — the owner runs them.
- Members see plain messages, never raw database errors. Use `logAndMask` from
  `src/lib/member-safe-error.ts`.
- All dates render through `@/lib/format`, which is the only place the display
  time zone (`America/Phoenix`) is named. Do not call `toLocaleDateString`.
- Tests: `npx vitest run --dir tests`. Types: `npx tsc --noEmit`. Lint:
  `npx next lint` from the repository root.
