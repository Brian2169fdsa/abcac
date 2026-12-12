# Email — inventory, templates, and the Supabase Auth templates to paste

_Last verified against the code: 2026-12-11._

This page lists every email the system can send, who gets it, what triggers it and
where its wording lives. Section 4 has the exact bodies the owner must paste into the
Supabase dashboard so password-reset and invitation links work on any device.

## 1. How email is sent

| Piece | File | What it does |
|---|---|---|
| Delivery wrapper | `src/lib/email.ts` | `deliverEmail()` returns a clear result (`ok`, or `skipped: true, reason: "not_configured" \| "no_recipient"`, or `reason: "provider_error" \| "network_error"`). `sendEmail()` is the boolean shorthand. Neither ever throws. Adds a plain-text alternative, a from line and a reply-to to every message. |
| Templates | `src/lib/email-templates.ts` | One pure function per email → `{ subject, html, text }`. The HTML body escapes every value; the subject and the text part are sent as typed. |
| Link builder | `src/lib/site-url.ts` | `siteUrl("/account/…")`. Every link in every template goes through it. |
| Auth links | `src/lib/auth/email-link.ts`, served at `/auth/confirm` and `/auth/callback` | Handles the links in Supabase's own emails (section 4): opening a link shows a **Continue** page, and pressing Continue verifies it. |

### Environment

| Variable | Needed | Meaning |
|---|---|---|
| `RESEND_API_KEY` | to send anything | Unset → every send is a no-op (`not_configured`), no network call, nothing breaks. In-portal messages and notifications are still written. |
| `RESEND_FROM_EMAIL` | recommended | Sender. `name@domain` or `Name <name@domain>`; a bare address is shown as `ABCAC <…>`. Unset → `noreply@` on the domain of the contact address in `src/lib/site-config.ts`. The domain must be verified in Resend. |
| `RESEND_REPLY_TO_EMAIL` | optional (new) | Where replies go. Unset → the contact address in `src/lib/site-config.ts`. |
| `NEXT_PUBLIC_SITE_URL` | **required in production** | The base of every link in every email. Falls back to Vercel's `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`, then `http://localhost:3000` (local development only). |

> **Owner decision, not made in code:** `NEXT_PUBLIC_SITE_URL` must be the host members should
> actually open. While the public domain still points at the old site, set it to the host the app is
> really served from — otherwise every email link opens the old site.

## 2. Inventory

"Template" names a function in `src/lib/email-templates.ts`. **Wired** means the sender uses that
function and sends through the delivery wrapper. **Edge Function** means the email is sent by a
Supabase function, which has its own wording and cannot use the shared templates.

Every sender in the app is now **Wired**; none builds its own HTML or its own link any more.

### 2a. Member-facing (and other people outside staff)

| # | Email | Trigger | Recipient | Subject | Template | Links | Status |
|---|---|---|---|---|---|---|---|
| 1 | Payment receipt — offline | Staff record a check / cash / money order (`recordOfflinePayment`, `src/lib/offline-payments.ts`) | Payer on the record | `Your ABCAC payment receipt` | `paymentReceiptEmail` | `/account/testing`, `/account/applications`, `/account/invoices` or `/account/requests`, by what was paid | **Wired** |
| 2 | Payment receipt — online | Card payment completes (`src/app/api/stripe/webhook/route.ts`) | Payer email from the payment form, else the member | `Your ABCAC payment receipt` | `paymentReceiptEmail` | none (payer may have no account) | **Wired** |
| 3 | Account approved | Staff approve a pending account (`approveMemberAccount` → `sendApprovalCredentialsEmail`) | The member | `Your ABCAC account is approved` | `accountApprovedEmail` | `/login`, `/forgot` | **Wired** |
| 4 | Account sent back for changes ("rejected") | Staff reject a pending account (`rejectMemberAccount`) | The member | `Your ABCAC registration needs changes` | `accountChangesRequestedEmail` — includes the staff note | `/account/onboarding` | **Wired** |
| 5 | Account deactivated | Staff deactivate an account (`deactivateMemberAccount`) | — | — | **None. No email is sent** and no sender tries to (whether to send one is an open policy decision). The staff confirmation prompt says "The member is not notified automatically." | — | Not sent |
| 6 | Member invitation | Staff invite a member (`inviteMember`) or `scripts/invite-legacy-members.ts` | Invitee | Set in the Supabase dashboard | Supabase **Invite user** template (section 4) | `/auth/confirm?…type=invite` → `/reset-password` | Supabase |
| 7 | "Your member portal is ready" | `scripts/invite-legacy-members.ts --announce` (run by hand at launch) | Legacy members whose account already exists | `Your ABCAC member portal is ready` | Inline in the script | `/forgot` | Script |
| 8 | Name change decision | Staff decide a name-change request (`decide-request.ts`) | The member | `ABCAC name change approved` / `ABCAC name change request update` | `nameChangeDecisionEmail` — staff note when declined | `/account/requests` | **Wired** |
| 9 | Reciprocity decision | Staff decide an IC&RC reciprocity request (`decide-request.ts`) | The member | `ABCAC IC&RC reciprocity transfer approved` / `… update` | `reciprocityDecisionEmail` — staff note when declined | `/account/requests` | **Wired** |
| 10 | Reciprocity notice to the receiving board | Outbound transfer approved and a board email is on file (`decide-request.ts`) | The other board | `IC&RC reciprocity transfer from ABCAC` | `boardNoticeEmail` in `decide-request.ts` (it goes to another organization, so it has no shared template) | none | Own builder, sent through the wrapper |
| 11 | Verification request received | A visitor submits the public Verify form (`src/app/api/verification/route.ts`) | The requester | `ABCAC verification request received` | `verificationReceivedEmail` | none | **Wired** |
| 12 | Verification outcome | Staff decide a verification (`decide-verification.ts`), or the automation does (`src/lib/automation/registry.ts`) | Requester / recipient | `ABCAC certification verified` / `ABCAC certification verification result` | `verificationOutcomeEmail` (letter attached by the staff path) | none | **Wired** (both paths) |
| 13 | Verification decided (to the member) | Same staff decision, when the member's address differs from #12 | The member | `Your ABCAC verification request has been reviewed` | `verificationDecisionMemberEmail` — staff note | `/account/requests` | **Wired** |
| 14 | Exam pre-registration status | Staff move a testing request to processing / on hold / pre-registered / cancelled (`admin/testing/actions.ts`) | Test taker, else purchaser | `ABCAC completed your IC&RC exam pre-registration`, `Your ABCAC exam registration is being processed`, `More information needed for your ABCAC exam registration`, `Your ABCAC exam registration was cancelled` | `examRegistrationStatusEmail` — staff note when on hold or cancelled; SMT candidate reference when there is one | `/account/testing` | **Wired** |
| 14a | Renewal approved | Staff press "Approve renewal" on Admin → Renewals (`admin/renewals/actions.ts`) | The member | `Your <credential> certification has been renewed` | `renewalApprovedEmail` — certification number and new expiration date | `/account/certifications` | **Wired** |
| 15 | Renewal reminder (90 / 60 / 30 days, expired) | Daily cron `/api/cron/reminders`, or staff "send reminder now" (`src/lib/reminders-runner.ts`) | The member, if renewal reminders are on | `Your <credential> expires in N days` / `… expires today` / `… has expired` | `reminderEmail` | `/account/certification` (the Certification hub, where a renewal starts; `/account/renew` only redirects there and is not used in email), `/account/settings` | **Wired** |
| 16 | CEU shortfall reminder | Same cron, within 60 days of expiry with hours outstanding | The member, if CEU alerts are on | `Action needed: CEUs due before your <credential> renewal` | `reminderEmail` | `/account/ceus`, `/account/settings` | **Wired** |
| 17 | Outstanding document reminder | Same cron, a staff document request open 7+ days | The member | `Reminder: ABCAC is waiting on <document>` | `reminderEmail` | `/account/documents`, `/account/settings` | **Wired** |
| 18 | To-do due reminder | Same cron, a member-visible task due within 3 days or overdue | The member | `Reminder: "<task>" is due soon` / `… is overdue` | `reminderEmail` | `/account`, `/account/settings` | **Wired** |
| 19 | Announcement | Staff broadcast (`src/app/api/admin/announcements/route.ts`) | Members who opted in to that category | As typed by staff | `announcementEmail` | `/account`, `/account/settings` | **Wired**. When email is not configured, the announcement still reaches portal inboxes and the staff screen says no email was sent |
| 20 | Signer request | An applicant invites a supervisor / employer to sign part of a packet, or re-sends (`account/forms/actions.ts`) | The signer | `ABCAC <role> form request` | `signerRequestEmail` | `/sign/application/<token>` | **Wired** |
| 21 | Reply to a contact-form message | Approved inbox automation (`send_contact_reply`, `src/lib/automation/registry.ts`) | The visitor, always the address stored on the message | As drafted and approved | `contactReplyEmail` | none | **Wired** |
| 22 | CEU decision | Database trigger → `events` Edge Function when a CEU is approved / rejected | The member | `Your ABCAC CEU submission was approved` / `Your ABCAC CEU submission was not approved` | Written in `supabase/functions/events/index.ts`; includes the staff note | `/account/ceus` | Edge Function |
| 23 | Document decision | Same, for documents | The member | `Your ABCAC document was approved` / `Your ABCAC document was not approved` | Same; includes the staff note | `/account/documents` | Edge Function |
| 24 | Application status change | Same, for applications | The member | `We received your ABCAC application`, `Your ABCAC application is under review`, `Your ABCAC application was approved`, `Update on your ABCAC application` (not approved), `Payment needed for your ABCAC application`; any other status: `Your ABCAC application: <status in plain words>` | Same | `/account/applications` | Edge Function |
| 25 | Welcome | Same function, on a new profile | The new member | `Welcome to the ABCAC Member Portal` | Same | `/account` | Edge Function |
| 26 | Staff message to one member | `admin-notify` Edge Function | The member | As typed by staff | Written in `supabase/functions/admin-notify/index.ts` | `/account` | Edge Function |
| 27 | Confirm signup, reset password, change email | Supabase Auth | The person | Set in the Supabase dashboard | Supabase templates (section 4) | `/auth/confirm?…` | Supabase |

### 2b. Staff-facing

| # | Email | Trigger | Recipient | Subject | Template | Links | Status |
|---|---|---|---|---|---|---|---|
| 28 | Payment received | Card payment completes (webhook) | Board contact address | `Payment received: <item> — <amount>` | `staffPaymentReceivedEmail` | `/admin/finance` | **Wired** |
| 29 | Refund recorded | Refund or partial refund (webhook `alertStaff`) | Board contact address | `Refund recorded: <item>` / `Partial refund recorded: <item>` | `staffPaymentAlertEmail` | the payment in `/admin/finance/…` | **Wired** |
| 30 | Payment disputed / dispute closed | Chargeback opened or closed (webhook `alertStaff`) | Board contact address | `Payment disputed: <item>` / `Dispute lost: <item>` / `Dispute closed in ABCAC's favour: <item>` | `staffPaymentAlertEmail` | same | **Wired** |
| 31 | Subscription ended / renewal payment failed | Webhook `alertStaff` | Board contact address | `Subscription ended: <item>` / `Renewal payment failed: <item>` | `staffPaymentAlertEmail` | same | **Wired** |
| 32 | New PR-A application | A member submits a Peer Recovery Associate packet (`account/forms/actions.ts`) | Board contact address | `New Peer Recovery Associate (PR-A) application submitted` | `staffApplicationSubmittedEmail` | `/admin/applications/<id>` | **Wired** |
| 33 | Website contact form | A visitor submits `/contact` (`src/app/api/contact/route.ts`) | Board contact address, reply-to the visitor | `Website contact from <name>` | `staffContactFormEmail` | `/admin/inbox` | **Wired** |
| 34 | Board member application | The board application is now filled in inside the Member Portal (`/account/forms`), like any other application. The old website form endpoint (`src/app/api/board-application/route.ts`) is retired and sends nothing | — | — | None. The unused `staffBoardApplicationEmail` template was removed | — | Not sent, by design: like every other application except PR-A (#32), staff see it under Admin → Applications and get a staff to-do ("Review ABCAC Board Member Application") |
| 35 | Automation digest | Daily cron `/api/cron/automation-digest`, only when something ran | Every superadmin | `ABCAC automation digest — N runs in the last 24h` | `buildDigest` in `src/lib/automation/digest.ts` | none | Own builder, sent through the wrapper |
| 36 | New submission needs review | `events` Edge Function on a new document, CEU, or request | Every admin and superadmin | `ABCAC: a new document needs review`, `ABCAC: a new CEU submission needs review`, `ABCAC: a name change request needs review`, `ABCAC: a verification request needs review`, `ABCAC: an IC&RC reciprocity request needs review` | Written in the Edge Function | `/admin/documents`, `/admin/ceus` or `/admin/requests` | Edge Function |
| 37 | New account awaiting approval | `events` Edge Function when a registration is submitted | Every admin and superadmin | `ABCAC: new account awaiting approval` | Written in the Edge Function | `/admin/approvals` | Edge Function |

Not sent, by design: `supabase/functions/scheduled-reminders` (retired — migration 047; reminders
come from the Vercel cron). Do not deploy it: it would double every renewal reminder.

The two Edge Functions that are in use (`events`, `admin-notify`) take the address for their links
from their own `SITE_URL` secret, set in Supabase (they cannot read the app's settings). It must be
the same host as `NEXT_PUBLIC_SITE_URL`. If it is not set, their emails are still sent, without links.

## 3. Known problems in senders outside the email layer

Every sender inside the app now uses the shared templates and the delivery wrapper, and every link
that leaves the app (email, staff to-do) is built with `siteUrl()`. What remains is outside the app's
own email layer:

Line numbers are as of the date above; other work in the same files may move them.

| File : line | Problem |
|---|---|
| `src/app/(admin)/admin/members/actions.ts` (`deactivateMemberAccount`) | Sends the member nothing — no email, no in-portal message. Not a defect to fix in code yet: whether a deactivated member should be told is undecided. The staff prompt (`member-admin-controls.tsx`) states "The member is not notified automatically." |
| `supabase/functions/events/index.ts:26,211-216`, `supabase/functions/admin-notify/index.ts:87-103` | These call the email provider directly, so their emails have no plain-text part and no reply-to address, and they ignore `RESEND_REPLY_TO_EMAIL`. When `RESEND_FROM_EMAIL` is not set as a function secret they fall back to a sender address written in the file. |
| `scripts/invite-legacy-members.ts:256-259` | The "your member portal is ready" email is written in the script and calls the email provider directly (no plain-text part, no reply-to). It is run by hand, once, at launch. |

## 4. Supabase Auth email templates (owner action)

Supabase sends four emails itself: confirm signup, invitation, password reset, and email change.
Their default links only work in the browser that requested them, and an invitation has no such
browser at all. Replace each template body with the one below. These links are verified on our
server, so they work on any device.

Opening one of these links does not use it up. The person first sees a short page with a
**Continue** button, and the link is only verified (and spent: it works once) when they press it.
This is deliberate: mail security scanners such as Outlook Safe Links open every link in a message
before the person does, and would otherwise use the link up and leave the person with "invalid or
expired". Do not point the templates at any other address to skip this step.

**Before pasting**

1. Supabase dashboard → Authentication → URL Configuration → **Site URL** = the same host as
   `NEXT_PUBLIC_SITE_URL`. `{{ .SiteURL }}` below is this value.
2. Same page → **Redirect URLs**: keep `<site>/auth/callback` and add `<site>/auth/confirm`
   (production, preview, and `http://localhost:3000` for local work).
3. Authentication → Emails → Templates: paste each body below into the matching template and save.

The route accepts `type` = `signup`, `invite`, `recovery`, `email_change`, `magiclink` (and
`email`). `next` must be a path on this site starting with `/`; anything else is ignored. For
`recovery` and `invite` the person always lands on the set-password page (`/reset-password`) signed
in, whatever `next` says.

### Confirm signup

Subject: `Confirm your ABCAC member portal account`

```html
<h2>Confirm your email address</h2>
<p>Thank you for registering with the Arizona Board for Certification of Addiction Counselors (ABCAC) member portal.</p>
<p>Please confirm your email address to continue:</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}">Confirm my email address</a></p>
<p>If the button does not work, copy this address into your browser:<br>{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}</p>
<p>This link can be used once and expires after 24 hours. If you did not create an account, you can ignore this email.</p>
<p>ABCAC — Arizona Board for Certification of Addiction Counselors<br>abcac@abcac.org | 480-980-1770</p>
```

### Invite user

Subject: `You have been invited to the ABCAC member portal`

```html
<h2>Your ABCAC member portal account</h2>
<p>The Arizona Board for Certification of Addiction Counselors (ABCAC) has created a member portal account for you under this email address.</p>
<p>To get started, choose your password:</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/reset-password">Choose my password</a></p>
<p>If the button does not work, copy this address into your browser:<br>{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/reset-password</p>
<p>This link can be used once and expires after 24 hours. If it has expired, go to {{ .SiteURL }}/forgot and enter this email address to receive a new one.</p>
<p>ABCAC — Arizona Board for Certification of Addiction Counselors<br>abcac@abcac.org | 480-980-1770</p>
```

### Reset password

Subject: `Reset your ABCAC member portal password`

```html
<h2>Reset your password</h2>
<p>We received a request to reset the password for your ABCAC member portal account.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password">Choose a new password</a></p>
<p>If the button does not work, copy this address into your browser:<br>{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password</p>
<p>This link can be used once and expires after 1 hour. If you did not ask to reset your password, you can ignore this email; your password will not change.</p>
<p>ABCAC — Arizona Board for Certification of Addiction Counselors<br>abcac@abcac.org | 480-980-1770</p>
```

### Change email address

Subject: `Confirm your new email address for the ABCAC member portal`

```html
<h2>Confirm your new email address</h2>
<p>We received a request to change the email address on your ABCAC member portal account from {{ .Email }} to {{ .NewEmail }}.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change&next=/account/settings">Confirm my new email address</a></p>
<p>If the button does not work, copy this address into your browser:<br>{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change&next=/account/settings</p>
<p>This link can be used once and expires after 24 hours. If you did not ask for this change, do not use the link and contact ABCAC.</p>
<p>ABCAC — Arizona Board for Certification of Addiction Counselors<br>abcac@abcac.org | 480-980-1770</p>
```

### Magic link (only if passwordless sign-in is ever turned on — the app does not use it today)

```html
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=magiclink&next=/account">Sign in to the ABCAC member portal</a></p>
```

**Notes**

- The expiry times in the wording (24 hours, 1 hour) must match Authentication → Emails → "Email OTP
  expiration" in the dashboard. Change the wording or the setting so they agree.
- The contact line in these bodies is typed out because Supabase templates cannot read the app's
  configuration. If the board's contact details in `src/lib/site-config.ts` change, change them here too.
- The confirm-signup link carries `redirect_to={{ .RedirectTo }}`, so a person who started signing
  up from a specific page (for example "Apply for CADAC") continues to that portal page after
  confirming. If it is missing or not a portal path, they land on the portal home.
- Emails already in inboxes (old-style links to `/auth/callback?code=…`) keep working in the
  browser that requested them.
- These bodies were checked against the route's tests (`tests/auth-email-link.test.ts`), not against
  a live Supabase project. After pasting, send yourself one of each and open it on a phone.

## 5. Tests

| File | Covers |
|---|---|
| `tests/email.test.ts` | No-op and clear result without `RESEND_API_KEY`; from / reply-to from the environment; text alternative; provider and network failures never throw. |
| `tests/email-templates.test.ts` | Every template: body escaped, subject and text not escaped, links only to the configured site, no placeholder text, no payment-processor or internal terms in member emails. |
| `tests/email-render-check.test.ts` | Render check over every exported template and every variant of it (fails if a template is added without a fixture): nothing reads `undefined` / `null` / `[object Object]`; every link is absolute `https` on the configured site, never `localhost`, never relative, never a redirect-only route (`/account/apply`, `/account/renew`, `/portal/*.html`); every link in the HTML is also in the text body; names and notes are HTML-escaped. |
| `tests/site-url.test.ts` | Base-URL resolution order and refusal of off-site paths. |
| `tests/auth-email-link.test.ts` | `/auth/confirm` and `/auth/callback`: opening a link (GET) shows the Continue page and never verifies the token; pressing Continue (POST to `/auth/confirm`) verifies it; every `type`, `next` validation, expired links, set-password landing. |
| `tests/auth-email-link-middleware.test.ts` | The Continue button's POST to `/auth/confirm` passes the middleware without a session. |
