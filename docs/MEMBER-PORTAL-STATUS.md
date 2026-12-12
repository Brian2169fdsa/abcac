# Member portal — page-by-page status

December 2026. A walk of every page a signed-in member can reach, checking for
the five things that actually stop a member: a dead end, a query against a
column that does not exist, a raw database error on screen, a page that needs an
unapplied migration, and a page that is wrong for one of ABCAC's three member
states.

**Why the three member states matter more than anything else on this page.**
`docs/MEMBER-DATA-REPORT.md` counts 260 live certifications, of which roughly
**144 are recorded expired** — the legacy roster now being invited in. So the
expired state is not an edge case, it is the majority of the people about to see
this portal for the first time. Every page below is judged against all three:

| State | Who | How many |
| --- | --- | --- |
| **none** | signed up, no credential yet | new applicants |
| **active** | current credential | ~156 certifications |
| **expired** | lapsed credential, eligible to reinstate | ~144 certifications |

Verdicts: **works** · **fixed** (was broken, fixed in this pass) · **needs an
unapplied migration** · **needs an owner decision**.

---

## The pages

| Page | Verdict | Evidence |
| --- | --- | --- |
| `/account` (dashboard) | **fixed** | Measured CEU progress off active credentials only, so a lapsed holder read "Requirement not yet set by ABCAC" next to a card saying "Lapsed — renewal available", and "Next Renewal: Apply for certification first". Now reads the governing credential through `governingCredential()`; copy differs per state. |
| `/account/ceus` | **fixed** | Same active-only read: every one of the ~144 expired holders was told ABCAC had published no requirement for a CAC whose 40/3/3 has been published for years. Now scored against the credential they held, with its own sentence; a member with no credential gets a third sentence instead of the same false one. |
| `/account/documents` | **fixed** | A failed `documents` read fell through to "No documents uploaded yet" and a checklist of all-"Needed", i.e. a member whose uploads were invisible would re-upload or email staff. Now shows `MEMBER_LOAD_ERROR`. Upload form renders unconditionally, so the empty state's "use the upload form below" is never a dead end. |
| `/account/certification` | **fixed** | Was identical for all three states: two cards and a five-option renewal dropdown, with nothing about the member on it. A member with no credential could start a recertification packet staff can only reject; a lapsed holder sent here by the dashboard had to identify their own packet. Now states what ABCAC holds and pre-selects path + packet via `renewalWorkflowForCredential()`. |
| `/account/profile` | **fixed** | Save failures showed plain copy but logged nothing, so "it won't save" left staff with no detail. Now `logAndMask`. Column list checked against `profiles`; the approved-account name lock (migration 036) is explained rather than silently reverted. |
| `/account/messages` | **fixed** | A failed read rendered as "No messages yet" — a member waiting on an answer has no reason to look again. Now a load notice. Send failures masked. |
| `/account/activity` | **fixed** | Ten reads built one feed and all ten errors were discarded, so one failure read as "No activity yet." Now says the history is incomplete and has not been deleted. |
| `/account/applications` | **works** | Columns check out against `applications` / `payment_submissions` / `documents`. Empty state offers both Apply and Recertification. Every `workspaceHref()` target resolves; draft/submitted/rejected each have their own copy. |
| `/account/apply` | **works** | Redirect to `/account/certification`. One entry point, as intended. |
| `/account/certifications` | **works** | Reads `revoked_at` (migration 062) defensively — absent column is `undefined`, which reads as not revoked. Revoked credentials mint no signed URL at all. Empty state explains when a credential will appear. Downloads now show an inline failure line instead of a dialog. |
| `/account/certification-sync` | **fixed** | The server action returned `error.message` and the form printed it verbatim — a check-constraint name in front of a member. Now `logAndMask`. Plan and fee are recomputed server-side from the member's own rows. |
| `/account/experience` | **fixed** | Delete controls put raw Postgres in a dialog (see below). The `supervisee_member_id` read (migration 023) already degrades to empty on error rather than breaking the page. |
| `/account/forms` | **works** | Every workflow key the Certification hub offers exists in `FORM_WORKFLOWS`. An unknown `?workflow=` redirects to `/account/certification` rather than rendering an empty packet. A failed packet read sets `loadFailed` so the member is told their work is still there instead of handed a blank packet. `paper_extraction_jobs` (migration 060) read failures degrade to "no reading yet". |
| `/account/notifications` | **fixed** | "Mark all read" discarded the action's result, so a failed write still refreshed the page and the button read as having worked while everything stayed unread. Now shows why. The lib no longer returns raw `error.message`. |
| `/account/requests` | **works** | Name change, verification and reciprocity all refuse up front, in plain English, when the member has nothing to file against (`request-rules`), rather than filing a request with a blank field. All three histories render. |
| `/account/settings` | **works** | `profiles.directory_opt_out` and `notification_preferences.*` all exist; missing preference row falls back to defaults rather than rendering empty toggles. |

Not in this lane: `/account/testing`, `/account/testing/checkout`, `/account/payments`,
`/account/invoices`, `/account/renew`, `/account/renewals`, `/account/onboarding`.

---

## Schema check

Every `.select()`, `.eq()`, `.order()`, `.in()` and write payload under
`src/app/`, `src/lib/` and `src/components/` was extracted and checked against
the tables and columns declared in `supabase/migrations/` (including `ALTER
TABLE ... ADD/DROP/RENAME COLUMN`). **No member-portal page queries a column or
table that does not exist.** The reads that depend on a late migration
(`certifications.revoked_at` 062, `documents.request_id` 061,
`paper_extraction_jobs` 060, `supervision_records.supervisee_member_id` 023) all
degrade to an empty or false value rather than throwing, so a member sees a
readable page whether or not the owner has applied them yet.

One mismatch found outside this lane, left for its owner:
`src/lib/admin-analytics.ts:235` selects `created_at` from `ceu_records`, which
has `submitted_at` and no `created_at` (001). Admin analytics only; no member
page reads it.

---

## Raw database errors — the whole class, cleared

CLAUDE.md: *members see plain messages, never raw database errors.* Four
controls put a Postgres sentence in a browser dialog in front of a member, all
on the path where migration 053's review guards refuse the write:

- `src/components/account/document-actions.tsx` — `alert(error.message)` on delete
- `src/components/account/ceu-record-actions.tsx` — `alert(error.message)` on delete
- `src/components/portal-forms.tsx` — the same shape on employment and supervision delete

Three more leaked by a different route: `err instanceof Error ? err.message : …`
looks safe against a `PostgrestError` (a plain object) but a Supabase
`StorageError` **is** an `Error`, so upload failures printed raw storage text
(`ceu-submit-form.tsx`, `ceu-record-actions.tsx`, `document-actions.tsx`). And
`save-certification-sync.ts` returned `error.message` from a server action whose
form prints it verbatim.

All now follow `src/components/admin/account-approval-actions.tsx`: the fallback
copy is a module constant, the failure goes through `logAndMask` (real detail to
the console, one plain sentence returned), and the sentence renders **inline
under the control** — not in a dialog that loses the member's place — and is
cleared when they retry. The plain-copy dialogs in `view-file-button.tsx` and
`certificate-actions.tsx` were converted to inline notices too, so no
member-facing control in the portal raises a dialog any more.

`tests/member-portal-errors.test.ts` guards the class: no `alert(`, no `.message`
read off a provider error, every `catch` masked, fallback copy free of
`constraint|relation|supabase|postgres|rls|violates|PGRST|SQL`, notice cleared on
retry. Mutation-checked — restoring `alert(error.message)` fails six assertions.

Still a dialog, in another lane: `src/components/pay-invoice-button.tsx` and
`src/components/receipt-download.tsx` (plain copy, no raw error), and
`src/components/admin/request-review-actions.tsx` / `review-actions.tsx` use
`alert("Update failed: " + res.error)` on staff screens.

---

## Dates

No `toLocaleDateString` / `toLocaleTimeString` anywhere in `src/`. Every date a
member reads goes through `@/lib/format`, which is the only place
`America/Phoenix` is named. The remaining `toLocaleString` calls are all number
and currency formatting.

---

## CEU totals agree across surfaces

`src/lib/ceu-compliance.ts` is the one interpreter, and `requirementLabel(null)`
is `"not set"` — never 40, never 0. What was *not* shared was the choice of
which credential to measure against; each surface re-derived it as
"soonest-expiring active", which is the bug above. That choice now lives in
`governingCredential()` beside the interpreter, and
`tests/member-credential-standing.test.ts` asserts the dashboard and the CEU
tracker both read it and that neither hard-codes a requirement figure.

One fixed contradiction: the dashboard's CEU nag fired on `!compliant &&
remaining !== null`. `compliant` is false whenever *any* requirement is unmet,
so a member with all 40 hours but one Ethics hour short was told "**0** CEU
hours still needed for renewal". It now names the category that is short.

`/account/renewals` **also** scores against active credentials only, so a lapsed
holder still reads "requirement not yet set" there. It is owned by another lane;
adopting `governingCredential()` is a two-line change and should be done before
the invites go out.

---

## Needs an owner decision

1. **CPRS Ethics and Cultural Diversity hours.** Migration 016 seeded 20/2/2 as
   an admitted placeholder; 066 flags the row unconfirmed. Members see the
   numbers labelled provisional. ABCAC has to ratify or correct them.
2. **CPRS-A requirements.** 066 inserts the row with every CEU column `NULL`, so
   a CPRS-A holder correctly reads "not set". Until ABCAC publishes a schedule,
   those members cannot be scored at all.
3. **Whether a CCS's 40-hour total is its own requirement** or may be shared
   with the prerequisite CADAC cycle (066's own note). The 6/3/3 are settled;
   the total is not.
4. **What a lapsed holder's CE requirement actually is.** The portal now shows
   them the schedule for the credential they held, which is the best available
   answer and far better than blaming ABCAC — but if reinstatement after a lapse
   carries a different requirement (back hours, a fresh cycle), that rule is not
   in `cert_schedules` and the portal cannot express it.
5. **Whether a member with no ABCAC credential should be able to open a
   recertification packet at all.** The hub now steers them to Initial and says
   why, but it does not block the other path.

---

## Checks

`npx tsc --noEmit` clean · `npx vitest run --dir tests` 143 files, 2429 tests
passing · `npx next lint` no warnings or errors · `npx next build` compiles and
passes type checking.
