# Admin console status — December 2026

A page-by-page record of the staff console, written during the pre-board-access
audit. One row per route that a staff member can reach, with the evidence for
the verdict. This is a record of what was found, not a plan.

Verdicts:

- **Works** — loads and its controls do what they say on an applied database.
- **Fixed** — was broken; the defect and the fix are named in the evidence.
- **Degrades** — depends on a migration that may not be applied yet, and shows
  a readable notice instead of a stack trace when it is absent.
- **Owner decision** — works, but a judgement call is outstanding.
- **Other lane** — audited by a different agent in the same sweep; not assessed
  here.

The guard that keeps most of this honest is `tests/admin-query-schema.test.ts`:
it parses every Supabase chain under `src/app`, `src/components` and `src/lib`
and asserts that every table, column and embed named in a string literal really
exists in `supabase/migrations/`. A column that does not exist is invisible to
`tsc`, `lint` and `next build`, and fatal at runtime — PostgREST answers 400 and
fails the whole select, so the page renders empty or throws.

## Queues and daily work

| Route | Verdict | Evidence |
| --- | --- | --- |
| `/admin` (Dashboard) | Fixed | Two ambiguous `profiles` embeds, both fatal. The reciprocity card has been returning nothing since migration 017 added `reviewed_by`; the expiring-certifications card breaks the moment 062 (`revoked_by`) is applied. Both now use the explicit hints in `src/lib/profile-embed.ts`. The content panel printed a raw Postgres sentence on the first screen staff see; now masked. |
| `/admin/inbox` | Degrades | Attachments come from migration 063; the page already branches on the table being absent. Queries clean. |
| `/admin/approvals` | Works | Already used `logAndMask`, and degrades to a notice if 042 is absent. The decision control was fixed by another agent during this sweep (`tests/account-approval-actions-errors.test.ts`). |
| `/admin/documents` | Fixed | Queries clean, but the review buttons raised `alert("Update failed: " + …)` with the provider's text. `src/components/admin/review-actions.tsx` now shows an inline notice through `logAndMask`. `src/lib/document-decision.ts` still returns `describeError(error)` to the browser — masked at the UI because another agent held that file. |
| `/admin/ceus` | Fixed | Same control, same fix. The CEU branch updates `ceu_records` directly from the browser and its error reached the screen verbatim. |
| `/admin/applications`, `/admin/applications/[id]` | Works | Queries clean. The status control uses `alert(logAndMask(...))` — safe text, dialog style only. |
| `/admin/testing`, `/admin/testing/[id]` | Fixed | Three of four actions wrote no audit entry while their neighbours did (`confirmAzbbheApproval`, `attachAzbbheLetterForStaff`, `recordExamResult`) — now audited, best-effort, after the error guard, and the private storage path is deliberately kept out of the log. The panel is the only console control doing direct browser Storage writes and had no staff write gate; now wrapped. Date of birth rendered the raw `date` column; now `formatDate`. Covered by `tests/admin-testing-queue.test.ts`. |
| `/admin/requests` | Fixed | The reciprocity list used a bare `profiles(...)` embed against a table with two FKs into `profiles` — PGRST201, broken since migration 017, so the card has been empty in production. Three `alert()` calls in `request-review-actions.tsx` replaced with an inline notice. |
| `/admin/members`, `/admin/members/[id]` | Fixed | Queries clean. 30 server-action returns across nine action files handed the raw Postgres message back to the browser; all now `logAndMask(..., ADMIN_ACTION_FAILED)`. `members/[id]/billing-actions.ts` still has four raw returns — another agent owns it. |
| `/admin/legacy` | Works | Explicit `tableMissing` notice; queries clean. |
| `/admin/messaging` | Works | Queries clean. |
| `/admin/announcements` | Works | The audience map's `notification_preferences` columns are asserted against the schema by the query test. |
| `/admin/schedules` | Works | Queries clean; dates through `@/lib/format`. |

## Content engine

| Route | Verdict | Evidence |
| --- | --- | --- |
| `/admin/content` | Fixed | On a database without migrations 070–072 every one of these pages printed `Could not load …: relation "content_items" does not exist`. All five surfaces now show a plain "not set up on this database yet" notice naming the migrations, and mask any other failure. `src/lib/content/setup-state.ts`, `tests/admin-content-setup-state.test.ts`. |
| `/admin/content/list` | Fixed | As above. |
| `/admin/content/facts` | Fixed | As above. |
| `/admin/content/topics` | Fixed | As above. |
| `/admin/content/settings` | Works | Queries clean. |
| `/admin/content/[id]` | Works | Queries clean. |
| Content write actions | Owner decision | All twelve actions in `content/actions.ts` write no audit entry. Consistent within the module — content rows carry their own `created_by`/`approved_by`/`updated_by` — but it is the one module where an admin write leaves no trace in `admin_audit_log`. Worth a decision, not a silent fix. |

## Automation

| Route | Verdict | Evidence |
| --- | --- | --- |
| `/admin/automation` | Fixed | Queries clean (including the shared `AUTOMATION_SCOPE_OR` literal, now resolved and checked by the query test). The escalation resolver returned the raw error; masked. |
| `/admin/automation/workflows`, `/workflows/[workflow]` | Works | Queries clean. |
| `/admin/automation/runs/[id]` | Works | Queries clean. |
| `/admin/automation/config` | Fixed | Three config actions returned raw provider text; masked. |
| `/admin/automation/analytics` | Works | Queries clean. |
| `/admin/automation/audit` | Works | Reads `admin_audit_log` through the already-disambiguated select in `src/lib/audit-log.ts`. |

## Analytical pages

| Route | Verdict | Evidence |
| --- | --- | --- |
| `/admin/search` | Works | `buildMemberSearchFilter` is built from literals; the query test asserts it names only `profiles` and `legacy_members` columns. |
| `/admin/reports` | Fixed | The page itself is clean. Two defects behind it: the CEU trend selected `created_at` from `ceu_records`, which has no such column (migration 001 names it `submitted_at`), so every CEU figure read zero — the trend now keys on `completion_date` with `submitted_at` as the fallback, which is what the query meant. And the "Expiring CSV" button had the same ambiguous `certifications` embed, so it downloaded a header-only file; its 90-day window also used `toISOString()`, which is already tomorrow after 5pm Phoenix, and now uses `todayInDisplayZone()`. |
| `/admin/compliance` | Works | Queries clean. The "placeholders pending ABCAC confirmation" line is about provisional credential names in the data, not an unfinished page. |
| `/admin/audit` | Works | Already masks its failures. |
| `/admin/agent` | Works | Behind `agentWorkspaceEnabled`, which defaults on. When it is off the nav hides the link too, so the "Coming soon" panel is not reachable as a dead end. |

## Other lanes

| Route | Verdict |
| --- | --- |
| `/admin/change-requests`, `/change-requests/[id]` | Other lane |
| `/admin/finance`, `/finance/payments/[id]` | Other lane |
| `/admin/invoices` | Other lane |
| `/admin/renewals` | Other lane |

## Known-but-not-fixed

- **`members/[id]/billing-actions.ts`** — four returns still hand the raw
  database message to the browser. Same one-line fix as the other thirteen
  action files; left alone because the payments agent held the file.
- **`src/lib/document-decision.ts`** returns `describeError(error)` to the
  client, pinned by `tests/document-decision.test.ts`. Masked at the UI
  instead. If that contract is ever relied on elsewhere, the mask is the only
  thing standing between a constraint name and a board member's screen.
- **Roughly sixteen member-cockpit write controls** are drawn for the limited
  staff tier with no `useCanWrite()` gate (`member-cert-manage`,
  `member-profile-edit`, `member-tasks-panel`, `role-manager`,
  `announcement-form`, `automation-config-panel`, `automation-queue`,
  `cockpit-quick-actions`, `link-legacy-record-button`,
  `member-application-review`, `member-authorization-manage`,
  `member-employment-manage`, `member-invoice-manage`, `member-notify-prefs`,
  `member-othercert-manage`, `member-supervision-manage`,
  `send-reminder-button`). Every one is backed by a server action that gates on
  `isAdminRole`, so a staff click fails with a message rather than writing or
  failing silently. A real defect, lower severity than a silent no-op.
- **`fulfill-request-button.tsx` and `app-status-control.tsx`** still use
  `alert(logAndMask(...))`. The text is already safe; only the dialog style
  differs from the inline notices elsewhere.
