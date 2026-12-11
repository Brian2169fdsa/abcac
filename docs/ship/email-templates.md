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
| Auth links | `src/lib/auth/email-link.ts`, served at `/auth/confirm` and `/auth/callback` | Verifies the links in Supabase's own emails (section 4). |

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

"Template" names a function in `src/lib/email-templates.ts`. **Wired** means the sender already uses
that function. **Inline** means the sender still builds its own HTML; the shared template exists and
is tested, and the sender should switch to it (section 3 lists each one with file and line).

### 2a. Member-facing (and other people outside staff)

| # | Email | Trigger | Recipient | Subject | Template | Links | Status |
|---|---|---|---|---|---|---|---|
| 1 | Payment receipt — offline | Staff record a check / cash / money order (`recordOfflinePayment`, `src/lib/offline-payments.ts`) | Payer on the record | `Your ABCAC payment receipt` | `paymentReceiptEmail` | `/account/testing`, `/account/applications`, `/account/invoices` or `/account/requests`, by what was paid | **Wired** |
| 2 | Payment receipt — online | Card payment completes (`src/app/api/stripe/webhook/route.ts`) | Payer email from the payment form, else the member | `Your ABCAC payment receipt` | `paymentReceiptEmail` | none (payer may have no account) | Inline |
| 3 | Account approved | Staff approve a pending account (`approveMemberAccount` → `sendApprovalCredentialsEmail`) | The member | `Your ABCAC account is approved` | `accountApprovedEmail` | `/login`, `/forgot` | Inline |
| 4 | Account sent back for changes ("rejected") | Staff reject a pending account (`rejectMemberAccount`) | The member | `Your ABCAC registration needs changes` (sender currently: `Your ABCAC account needs changes`) | `accountChangesRequestedEmail` — includes the staff note | `/account/onboarding` | Inline |
| 5 | Account deactivated | Staff deactivate an account (`deactivateMemberAccount`) | — | — | **None. No email is sent** and no sender tries to. | — | Not sent |
| 6 | Member invitation | Staff invite a member (`inviteMember`) or `scripts/invite-legacy-members.ts` | Invitee | Set in the Supabase dashboard | Supabase **Invite user** template (section 4) | `/auth/confirm?…type=invite` → `/reset-password` | Supabase |
| 7 | "Your member portal is ready" | `scripts/invite-legacy-members.ts --announce` (run by hand at launch) | Legacy members whose account already exists | `Your ABCAC member portal is ready` | Inline in the script | `/forgot` | Script |
| 8 | Name change decision | Staff decide a name-change request (`decide-request.ts`) | The member | `ABCAC name change approved` / `ABCAC name change request update` | `nameChangeDecisionEmail` — staff note when declined | `/account/requests` | Inline |
| 9 | Reciprocity decision | Staff decide an IC&RC reciprocity request (`decide-request.ts`) | The member | `ABCAC IC&RC reciprocity transfer approved` / `… update` | `reciprocityDecisionEmail` — staff note when declined | `/account/requests` | Inline |
| 10 | Reciprocity notice to the receiving board | Outbound transfer approved and a board email is on file (`decide-request.ts`) | The other board | `IC&RC reciprocity transfer from ABCAC` | Inline (no shared template yet) | none | Inline |
| 11 | Verification request received | A visitor submits the public Verify form (`src/app/api/verification/route.ts`) | The requester | `ABCAC verification request received` | `verificationReceivedEmail` | none | Inline |
| 12 | Verification outcome | Staff decide a verification (`decide-verification.ts`), or the automation does (`src/lib/automation/registry.ts`) | Requester / recipient | `ABCAC certification verified` / `ABCAC certification verification result` | `verificationOutcomeEmail` (letter attached by the staff path) | none | Automation: **Wired**. Staff path: Inline |
| 13 | Verification decided (to the member) | Same staff decision, when the member's address differs from #12 | The member | `Your ABCAC verification request has been reviewed` | `verificationDecisionMemberEmail` — staff note | `/account/requests` | Inline |
| 14 | Exam pre-registration status | Staff move a testing request to processing / on hold / pre-registered / cancelled (`admin/testing/actions.ts`) | Test taker, else purchaser | `ABCAC completed your IC&RC exam pre-registration`, `Your ABCAC exam registration is being processed`, `More information needed for your ABCAC exam registration`, `Your ABCAC exam registration was cancelled` | `examRegistrationStatusEmail` — staff note for on hold / cancelled | `/account/testing` | Inline |
| 15 | Renewal reminder (90 / 60 / 30 days, expired) | Daily cron `/api/cron/reminders`, or staff "send reminder now" (`src/lib/reminders-runner.ts`) | The member, if renewal reminders are on | `Your <credential> expires in N days` / `… expires today` / `… has expired` | `reminderEmail` | `/account/renew`, `/account/settings` | **Wired** |
| 16 | CEU shortfall reminder | Same cron, within 60 days of expiry with hours outstanding | The member, if CEU alerts are on | `Action needed: CEUs due before your <credential> renewal` | `reminderEmail` | `/account/ceus`, `/account/settings` | **Wired** |
| 17 | Outstanding document reminder | Same cron, a staff document request open 7+ days | The member | `Reminder: ABCAC is waiting on <document>` | `reminderEmail` | `/account/documents`, `/account/settings` | **Wired** |
| 18 | To-do due reminder | Same cron, a member-visible task due within 3 days or overdue | The member | `Reminder: "<task>" is due soon` / `… is overdue` | `reminderEmail` | `/account`, `/account/settings` | **Wired** |
| 19 | Announcement | Staff broadcast (`src/app/api/admin/announcements/route.ts`) | Members who opted in to that category | As typed by staff | `announcementEmail` | `/account`, `/account/settings` | Inline |
| 20 | Signer request | An applicant invites a supervisor / employer to sign part of a packet, or re-sends (`account/forms/actions.ts`) | The signer | `ABCAC <role> form request` | `signerRequestEmail` | `/sign/application/<token>` | Inline |
| 21 | Reply to a contact-form message | Approved inbox automation (`send_contact_reply`, `src/lib/automation/registry.ts`) | The visitor, always the address stored on the message | As drafted and approved | `contactReplyEmail` | none | **Wired** |
| 22 | CEU decision | Database trigger → `events` Edge Function when a CEU is approved / rejected | The member | `CEU approved` / `CEU rejected` | Inline in `supabase/functions/events/index.ts` | portal link (see problems) | Edge Function |
| 23 | Document decision | Same, for documents | The member | `Document approved` / `Document rejected` | Same; includes the staff note | portal link (see problems) | Edge Function |
| 24 | Application status change | Same, for applications | The member | `Application update: <status>` | Same | portal link (see problems) | Edge Function |
| 25 | Welcome | Same function, on a new profile | The new member | `Welcome to the ABCAC Member Portal` | Same | `/account` | Edge Function |
| 26 | Staff message to one member | `admin-notify` Edge Function | The member | As typed by staff | Inline in `supabase/functions/admin-notify/index.ts` | hard-coded portal link | Edge Function |
| 27 | Confirm signup, reset password, change email | Supabase Auth | The person | Set in the Supabase dashboard | Supabase templates (section 4) | `/auth/confirm?…` | Supabase |

### 2b. Staff-facing

| # | Email | Trigger | Recipient | Subject | Template | Links | Status |
|---|---|---|---|---|---|---|---|
| 28 | Payment received | Card payment completes (webhook) | Board contact address | `Payment received: <item> — <amount>` | `staffPaymentReceivedEmail` | `/admin/finance` | Inline |
| 29 | Refund recorded | Refund or partial refund (webhook `alertStaff`) | Board contact address | `Refund recorded: <item>` / `Partial refund recorded: <item>` | `staffPaymentAlertEmail` | the payment in `/admin/finance/…` | Inline |
| 30 | Payment disputed / dispute closed | Chargeback opened or closed (webhook `alertStaff`) | Board contact address | `Payment disputed: <item>` / `Dispute lost: <item>` / `Dispute closed in ABCAC's favour: <item>` | `staffPaymentAlertEmail` | same | Inline |
| 31 | Subscription ended / renewal payment failed | Webhook `alertStaff` | Board contact address | `Subscription ended: <item>` / `Renewal payment failed: <item>` | `staffPaymentAlertEmail` | same | Inline |
| 32 | New PR-A application | A member submits a Peer Recovery Associate packet (`account/forms/actions.ts`) | Hard-coded board address | `New Peer Recovery Associate (PR-A) application submitted` | `staffApplicationSubmittedEmail` | `/admin/applications/<id>` | Inline |
| 33 | Website contact form | A visitor submits `/contact` (`src/app/api/contact/route.ts`) | Board contact address, reply-to the visitor | `Website contact from <name>` | `staffContactFormEmail` | `/admin/inbox` | Inline |
| 34 | Board member application | A visitor submits the board application (`src/app/api/board-application/route.ts`) | Board contact address, reply-to the applicant, files attached | `Board Member Application — <name>` | `staffBoardApplicationEmail` | `/admin/inbox` | Inline |
| 35 | Automation digest | Daily cron `/api/cron/automation-digest`, only when something ran | Every superadmin | `ABCAC automation digest — N runs in the last 24h` | `buildDigest` in `src/lib/automation/digest.ts` | none | Own builder, sent through the wrapper |
| 36 | New submission needs review | `events` Edge Function on a new document, CEU, or request | All staff | `ABCAC: <thing> needs review` | Inline in the Edge Function | admin link (see problems) | Edge Function |
| 37 | New account awaiting approval | `events` Edge Function when a registration is submitted | All staff | `ABCAC: new account awaiting approval` | Inline in the Edge Function | admin link (see problems) | Edge Function |

Not sent, by design: `supabase/functions/scheduled-reminders` (retired — migration 047; reminders
come from the Vercel cron). Do not deploy it: it would double every renewal reminder.

## 3. Known problems in senders outside the email layer

These files build their own email and were not changed. Each should call the named template and
`sendEmail` / `deliverEmail`; doing so fixes every item on its row.

Line numbers are as of the date above; other work in the same files may move them.

| File : line | Problem |
|---|---|
| `src/app/(admin)/admin/approvals/approve-account.ts:53` | "Forgot your password?" links to `/login`, not `/forgot`. |
| `…/approve-account.ts:47-48` | Returns `{ ok: true }` when `RESEND_API_KEY` is unset, so the approving admin is told the credentials email went out when it did not. Calls Resend directly (no text part, no reply-to). |
| `src/app/(admin)/admin/members/actions.ts:259-266` | Rejection email: the staff note runs into the next sentence (`… Note: <note> Please sign in …`); own `localhost` fallback. |
| `src/app/(admin)/admin/members/actions.ts:297-340` | `deactivateMemberAccount` sends the member nothing — no email, no in-portal message. |
| `src/app/(admin)/admin/requests/decide-request.ts:172,186` | Declined emails: the reviewer note runs into "Please contact us…" with no break. Shouting capitals ("transfer OUT of Arizona"). Private `sendEmail` (line 206) calls Resend directly; sender is fixed at module load (line 23). |
| `src/app/(admin)/admin/requests/decide-verification.ts:170-250` | Two direct Resend calls; no text part, no reply-to. |
| `src/app/(admin)/admin/testing/actions.ts:85` | Own `localhost` fallback for the portal link; link not escaped. |
| `src/app/(portal)/account/forms/actions.ts:142,145` | Staff link is built from `NEXT_PUBLIC_SITE_URL ?? ""` — with the variable unset the email contains a relative link that opens nothing. Line 147 hard-codes the recipient instead of using site-config. |
| `…/forms/actions.ts:215,273` | Own `localhost` fallback for the signer link (two copies of the same email). |
| `src/app/api/stripe/webhook/route.ts:462,471,931` | Same deployment builds the same link two ways (`?? ""` for the task, `\|\| localhost` for the email). |
| `src/app/api/stripe/webhook/route.ts:908` | Member receipt wording: "Your submitted payment form is attached to this transaction for ABCAC staff processing" — internal process language, and nothing is attached to the email. |
| `src/app/api/contact/route.ts:70`, `src/app/api/board-application/route.ts:109` | Sender is hard-coded and ignores `RESEND_FROM_EMAIL`; a sending domain other than that one cannot be used. |
| `src/app/api/admin/announcements/route.ts:136-151` | Direct Resend calls; no text part, no reply-to, no link to change preferences. |
| `src/app/api/verification/route.ts:124-160` | Direct Resend call; no text part, no reply-to. |
| `src/lib/offline-payments.ts:470`, `src/app/(portal)/account/certification-sync/save-certification-sync.ts:119` | Staff-task links use `NEXT_PUBLIC_SITE_URL ?? ""` (relative when unset). Not email, same fix: `siteUrl()`. |
| `supabase/functions/events/index.ts:21,70,86,97` | Links are wrong: the base already ends in `/account`, so staff links open `/account/admin` and `/account/admin/approvals`, and the member link opens `/account/account`. |
| `supabase/functions/events/index.ts:69,85,103,107,111` | Member names, file names, course names and staff notes go into the HTML unescaped. |
| `supabase/functions/events/index.ts:102-111` | Subjects are raw status values (`Application update: under_review`, `CEU rejected`). The CEU decision omits the staff note; the document decision includes it. |
| `supabase/functions/events/index.ts:21`, `admin-notify/index.ts:73` | Production domain hard-coded as the fallback (`events`) or outright (`admin-notify`); neither reads the app's `NEXT_PUBLIC_SITE_URL` (Edge Functions use their own `SITE_URL` secret). |
| `supabase/functions/admin-notify/index.ts:72` | Staff-typed message inserted unescaped. |
| `scripts/invite-legacy-members.ts:114` | Legacy invitations redirect to `next=/account`. With the default Supabase invite template the member arrives with no password. The **Invite user** template in section 4 fixes this without a code change. |
| `scripts/invite-legacy-members.ts:231` | Tells members to open the link "on the same device and browser" — no longer true once section 4 is done. |

## 4. Supabase Auth email templates (owner action)

Supabase sends four emails itself: confirm signup, invitation, password reset, and email change.
Their default links only work in the browser that requested them, and an invitation has no such
browser at all. Replace each template body with the one below. These links are verified on our
server, so they work on any device.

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
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&next=/account">Confirm my email address</a></p>
<p>If the button does not work, copy this address into your browser:<br>{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&next=/account</p>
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
- The confirm-signup link always continues to `/account`. A person who started signing up from a
  specific page (for example a product page) is taken to the portal home after confirming, not back
  to that page.
- Emails already in inboxes (old-style links to `/auth/callback?code=…`) keep working in the
  browser that requested them.
- These bodies were checked against the route's tests (`tests/auth-email-link.test.ts`), not against
  a live Supabase project. After pasting, send yourself one of each and open it on a phone.

## 5. Tests

| File | Covers |
|---|---|
| `tests/email.test.ts` | No-op and clear result without `RESEND_API_KEY`; from / reply-to from the environment; text alternative; provider and network failures never throw. |
| `tests/email-templates.test.ts` | Every template: body escaped, subject and text not escaped, links only to the configured site, no placeholder text, no payment-processor or internal terms in member emails. |
| `tests/site-url.test.ts` | Base-URL resolution order and refusal of off-site paths. |
| `tests/auth-email-link.test.ts` | `/auth/confirm` and `/auth/callback`: every `type`, `next` validation, expired links, set-password landing. |
