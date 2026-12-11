# 14 — Signed-in audit: member portal and staff admin on phone and keyboard

The public site had its phone and accessibility pass in `12-public-site-crawl.md`. This is the same
pass for everything behind sign-in: the member portal (`/account/**`) and the staff admin
(`/admin/**`).

## Result

- 74 distinct routes (40 member, 34 admin, counting query variants), 512 page loads: every member
  page as holder, applicant, candidate, expired and pending; every admin page as staff and
  superadmin; each at 1280x800 and 390x844 (iPhone 13 profile, touch).
- First run: 560 errors, 234 warnings, 13 of 31 keyboard probes passing.
- Last run (production build of the working tree): **5 errors, 1 warning, 31 of 31 probes passing.**
  All 5 errors sit in files that were off limits for this pass; they are listed under "Left".
- Journey suite (`e2e/journeys`, 76 tests) passes against the same build. No spec was changed and
  no visible label, button name or heading text was changed.

## How to run it

```bash
node e2e/signed-in/audit.mjs                                   # dev server on :3000
BASE_URL=http://localhost:3200 node e2e/signed-in/audit.mjs    # a production build (faster, steadier)
ROLES=holder,staff ONLY='^/admin/ceus' node e2e/signed-in/audit.mjs
PROBES_ONLY=1 node e2e/signed-in/audit.mjs                     # only the keyboard probes
SHOT_DIR=/some/folder node e2e/signed-in/audit.mjs             # full-page screenshots, <role>/<viewport>/<route>.png
```

It needs the local stack with the seeded accounts (`11-local-test-stack.md`) and refuses a hosted
`BASE_URL`. It only reads, with one exception: the staff "Reject" probes open the reason prompt and
cancel it. It writes `report.json` and `report.md` to `OUT_DIR` and exits 1 while errors remain.
Other settings: `CONCURRENCY`, `NAV_TIMEOUT`, `E2E_PASSWORD`, `E2E_<ROLE>_EMAIL`.

Routes are not a hand list. The script walks `src/app/(portal)/account` and
`src/app/(admin)/admin` for page files, checks every link in the portal and admin navigation, fills
`[id]` segments from links found on the list pages (member, application, testing request, payment,
workflow), and adds query variants from literal links in the source and the first workflow of each
kind in `src/lib/form-library.ts`.

Checked on every page: HTTP status, console errors, failed requests, sideways overflow, a single
h1 and no skipped heading levels, image alt text, unnamed buttons and links, unlabeled form fields,
controls that are off screen but still reachable with Tab, tap targets under 40px on phone (error
for buttons and primary actions, warning for inline text links), tables that neither fit nor
scroll, clipped text, controls covered by a sticky bar or the chat launcher, focus ring visibility
and contrast on the first 40 tab stops, and axe-core (WCAG 2.1 A and AA, includes colour contrast).

Keyboard probes: both mobile menus (size, closed menu out of the tab order, opens as a labelled
modal dialog that takes focus, Tab stays inside, Escape closes and returns focus, a link navigates
and closes), the notification menu on phone and desktop, the chat assistant on a member and an
admin page, sidebar `#anchor` links not landing under the fixed header, and the staff "Reject"
reason prompt on `/admin/documents`, `/admin/ceus` and `/admin/approvals`.

## Pages

"clean" = no error finding in the last run. "redirect" = sent elsewhere on purpose (pending
accounts are held at onboarding; `/account/apply` and `/account/renew` go to the certification
hub; onboarding is skipped for approved accounts; checkout needs a request awaiting payment).
Where two values are shown, the second is the pending account.

| Route | Roles | 1280x800 | 390x844 | Note |
| --- | --- | --- | --- | --- |
| `/account` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/activity` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/activity?type=application` | holder, applicant, candidate, expired | clean | clean |  |
| `/account/activity?type=certification` | holder, applicant, candidate, expired | clean | clean |  |
| `/account/applications` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/apply` | holder, applicant, candidate, expired, pending | redirect | redirect |  |
| `/account/certification` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/certification-sync` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/certification-sync?mode=digital` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/certification-sync?mode=paper` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/certifications` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/ceus` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/documents` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/experience` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/forms` | holder, applicant, candidate, expired, pending | redirect | redirect | needs `?workflow=`; redirects to the certification hub |
| `/account/forms?workflow=board%3Amember` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/forms?workflow=ceu%3Aworkshop` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/forms?workflow=initial%3Apra` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/forms?workflow=renewal%3Acounselor` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/forms?workflow=testing%3Aaccommodations` | holder, applicant, candidate, expired, pending | clean | clean |  |
| `/account/forms?workflow=testing%3Aaccommodations&testingRequestId=[id]` | candidate | clean | clean |  |
| `/account/invoices` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/messages` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/notifications` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/notifications?category=billing` | holder, applicant, candidate, expired | clean | clean |  |
| `/account/notifications?filter=unread` | holder, applicant, candidate, expired | clean | clean |  |
| `/account/onboarding` | holder, applicant, candidate, expired, pending | redirect / clean | redirect / clean |  |
| `/account/payments` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/payments?product=printed-certificate-copy` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/profile` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/renew` | holder, applicant, candidate, expired, pending | redirect | redirect |  |
| `/account/renewals` | holder, applicant, candidate, expired, pending | 1 left (not holder) / redirect | 1 left (not holder) / redirect | L2 |
| `/account/requests` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/settings` | holder, applicant, candidate, expired, pending | clean / 1 left | clean / 1 left | L1 (pending only) |
| `/account/testing` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/testing/checkout` | holder, applicant, candidate, expired, pending | redirect | redirect |  |
| `/account/testing/checkout?id=[id]` | candidate | clean | clean |  |
| `/account/testing?mode=in_person` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/testing?mode=remote` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/account/testing?saved=1` | holder, applicant, candidate, expired, pending | clean / redirect | clean / redirect |  |
| `/admin` | staff, superadmin | clean | clean |  |
| `/admin/agent` | staff, superadmin | clean | clean |  |
| `/admin/announcements` | staff, superadmin | clean | clean |  |
| `/admin/applications` | staff, superadmin | clean | clean |  |
| `/admin/applications/[id]` | staff, superadmin | clean | clean |  |
| `/admin/approvals` | staff, superadmin | clean | clean |  |
| `/admin/audit` | staff, superadmin | clean | clean |  |
| `/admin/automation` | staff, superadmin | clean | clean |  |
| `/admin/automation/analytics` | staff, superadmin | clean | clean |  |
| `/admin/automation/analytics?days=30` | staff, superadmin | clean | clean |  |
| `/admin/automation/analytics?days=7` | staff, superadmin | clean | clean |  |
| `/admin/automation/audit` | staff, superadmin | clean | clean |  |
| `/admin/automation/config` | staff, superadmin | clean | clean |  |
| `/admin/automation/workflows` | staff, superadmin | clean | clean |  |
| `/admin/automation/workflows/credential_verification` | staff, superadmin | clean | clean |  |
| `/admin/ceus` | staff, superadmin | clean | clean |  |
| `/admin/compliance` | staff, superadmin | clean | clean |  |
| `/admin/documents` | staff, superadmin | clean | clean |  |
| `/admin/finance` | staff, superadmin | clean | clean |  |
| `/admin/finance/payments/[id]` | staff, superadmin | clean | clean |  |
| `/admin/inbox` | staff, superadmin | clean | clean |  |
| `/admin/invoices` | staff, superadmin | clean | clean |  |
| `/admin/legacy` | staff, superadmin | clean | clean |  |
| `/admin/members` | staff, superadmin | clean | clean |  |
| `/admin/members/[id]` | staff, superadmin | clean | clean |  |
| `/admin/messaging` | staff, superadmin | clean | clean |  |
| `/admin/renewals` | staff, superadmin | 1 left | 1 left | L3 |
| `/admin/renewals?stage=lapsed` | staff, superadmin | 1 left | 1 left | L3 |
| `/admin/renewals?stage=upcoming` | staff, superadmin | 1 left | 1 left | L3 |
| `/admin/reports` | staff, superadmin | clean | clean |  |
| `/admin/requests` | staff, superadmin | clean | clean |  |
| `/admin/schedules` | staff, superadmin | clean | clean |  |
| `/admin/search` | staff, superadmin | clean | clean |  |
| `/admin/testing` | staff, superadmin | clean | clean |  |
| `/admin/testing/[id]` | staff, superadmin | clean | clean |  |

`/admin/automation/runs/[id]` was not opened: the seeded data has no automation run. Sign-in,
sign-up and the public verify page belong to the public pass.

## Fixed

Task impossible or badly broken on a phone:

- **Mobile menus (portal and admin).** The closed off-canvas menu was still in the tab order, so a
  keyboard or screen-reader user walked through 20+ invisible links on every page. Open, it was
  not a dialog, did not take focus, did not trap Tab and did not close on Escape. Both now share
  `src/lib/use-drawer-dialog.ts`: labelled modal dialog while open, focus moves in, Tab is trapped,
  Escape and a new "Close menu" button close it, focus returns to the menu button, the page behind
  does not scroll. Menu buttons went from 36px and 30px to 44px and report `aria-expanded`.
  (`src/components/portal/portal-shell.tsx`, `portal-topbar.tsx`, `portal-sidebar.tsx`,
  `src/components/admin/admin-sidebar.tsx`, `admin-nav.tsx`)
- **Notification menu** opened 92px off the left edge of a phone and ignored Escape. It is now
  pinned inside the screen on phone and closes on Escape with focus back on the bell.
  (`src/components/portal/notification-bell.tsx`)
- **Application / form workspace** (`/account/forms?workflow=…`) was 240 to 390px wider than a
  phone screen, and its sticky submit bar covered 244px of the screen. The signer grid and outer
  grid now stack; the bar is 142px. (`src/components/digital-application-workspace.tsx`)
- **`/admin/reports`** overflowed by 27px (bar chart labels). (`src/components/agent/charts.tsx`)
- **`/admin/applications/[id]`** overflowed by 65px with a long unbroken name or email; the header
  block now wraps. **`/admin/finance/payments/[id]`** Stripe ids wrap. Task detail text on
  `/admin/agent` wraps. (`applications/[id]/page.tsx`, `finance/payments/[id]/page.tsx`,
  `src/components/admin/member-tasks-panel.tsx`)
- **Chat launcher covered the last row** of long pages (for example the last "Email" button on
  `/admin/renewals`, the last input on `/admin/schedules`). Both shells now leave room at the
  bottom of the page.
- **Tap targets.** One rule in `src/app/globals.css` gives buttons, selects, text inputs and
  button-styled links inside the two shells a 40px minimum on touch screens and narrow windows.
  Filter chips, tabs, pagination and the chat close button (28px) were handled individually.
- **Sidebar anchor links** (`/account/requests#verification` and the like) landed under the fixed
  header; `scroll-padding-top` is now set for both shells.

Unnamed or unlabeled controls:

- Top bar on phone: "Back to Site", "Admin Console", "Sign Out", messages and account links were
  icon-only with no name. They now have `aria-label`s (the visible text on desktop is unchanged).
- Focus outline on the maroon top bar was the brand colour on the brand colour, so invisible. It is
  white there now.
- About 30 admin inputs had no label: fee schedule rows, the member detail panels (supervision,
  other certifications, authorizations, tasks, employment, quick message and document request),
  the agent prompt, the audit filter, legacy search, and the signer rows in the form workspace.
- 35 sideways-scrolling tables could not be scrolled from the keyboard. Their wrappers are now
  focusable and named.
- Chart toggles report `aria-pressed`; current admin nav item reports `aria-current`.

Contrast and headings:

- Green and orange status text (`#3E8E41`, `#C8741F`) failed 4.5:1 on white; darkened to `#2B6A2E`
  and `#8F4E10` in `src/lib/renewals.ts`, `activity.ts`, `notifications.ts`. Workflow badge text,
  a green button, an off-state switch and disabled pagination were corrected too.
- Card titles that jumped from h1 to h3 are now h2 with the same look (profile, notification
  settings, directory listing, messages, certification sync); request history h4 to h3.

## Left

| # | Where | What | Why left |
| --- | --- | --- | --- |
| L1 | `src/middleware.ts:124-140`, `src/components/portal/portal-sidebar.tsx:17` | A pending account is offered "Account Settings" in the menu, but the middleware sends `/account/settings` back to onboarding. The link goes nowhere. | `middleware.ts` was being edited by someone else. Needs a decision: allow settings for pending accounts, or remove the link. |
| L2 | `src/app/(portal)/account/renewals/page.tsx:72,83` | `text-xs text-amber-600` on white is 3.18:1 (needs 4.5:1). Use `text-amber-800`. | File off limits for this pass. |
| L3 | `src/app/(admin)/admin/renewals/page.tsx:205` | `role="tablist"` wraps plain links (axe: critical). Drop the role (the links already carry `aria-current`). Also `:250` the table scroll wrapper is not keyboard focusable. | File off limits for this pass. |
| L4 | `src/app/(admin)/admin/automation/workflows/[workflow]/page.tsx:88` | Breadcrumb link "Workflows" is 17px tall (warning only). | Inline text link; the same destination is in the tab bar. |
| L5 | `/admin/finance/payments/[id]` | Once, a payment page crashed with React error 310 while another test run was deleting that payment. Twelve reloads of other payments and of the deleted one (404) were clean. | Could not reproduce; worth a look if it shows up again. |

## Follow-ups

- **Admin review tables on a phone.** `/admin/ceus`, `/admin/requests`, `/admin/documents`,
  `/admin/approvals` and others have 6 to 8 columns. They scroll sideways and every action is
  reachable, but Approve / Reject sit at the far right. A card layout under 640px would be better.
- **Member detail page** (`/admin/members/[id]`) is about 17,000px tall on a phone. Collapsible
  sections or tabs would help.
- **Native browser dialogs.** Staff decisions and a few member actions use `window.prompt`,
  `confirm` and `alert`. They work on a phone and with a keyboard (the reject prompts are probed:
  the prompt appears and Cancel changes nothing), so they were not redesigned. They cannot be
  styled, and a prompt gives one line for a rejection reason. Replace with in-page dialogs later:

  | File:line | Kind |
  | --- | --- |
  | `src/components/admin/review-actions.tsx:21`, `:25` | prompt (rejection reason) |
  | `src/components/admin/account-approval-actions.tsx:59` | prompt |
  | `src/components/admin/account-approval-actions.tsx:39`, `:44` | alert |
  | `src/components/admin/request-review-actions.tsx:58` | prompt |
  | `src/components/admin/request-review-actions.tsx:49`, `:66`, `:91`, `:93` | alert |
  | `src/components/admin/member-manage.tsx:83`, `:88` | prompt |
  | `src/app/(admin)/admin/members/member-admin-controls.tsx:71` | prompt |
  | `src/app/(admin)/admin/members/member-admin-controls.tsx:82` | confirm |
  | `src/components/admin/announcement-form.tsx:44` | confirm |
  | `src/components/admin/apply-cert-sync-button.tsx:16` | confirm |
  | `src/components/admin/fulfill-request-button.tsx:23` | alert |
  | `src/components/admin/member-authorization-manage.tsx:273` | confirm |
  | `src/components/admin/member-cert-manage.tsx:151` | confirm |
  | `src/components/admin/member-employment-manage.tsx:55` | confirm |
  | `src/components/admin/member-othercert-manage.tsx:55` | confirm |
  | `src/components/admin/member-supervision-manage.tsx:259` | confirm |
  | `src/components/admin/member-tasks-panel.tsx:324` | confirm |
  | `src/components/account/ceu-record-actions.tsx:90` | confirm |
  | `src/components/account/document-actions.tsx:53` | confirm |
  | `src/components/portal-forms.tsx:164`, `:398` | confirm |
  | `src/components/portal-forms.tsx:171`, `:405` | alert |
  | `src/components/certificate-actions.tsx:52`, `:67`, `:76` | alert |
  | `src/components/receipt-download.tsx:49` | alert |
  | `src/components/view-file-button.tsx:17` | alert |
