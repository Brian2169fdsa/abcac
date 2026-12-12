# Certification application flow — code audit and test script

**Audited:** 2026-12-12, against `main` at `ded1ceb`.
**Corrected:** 2026-12-12, against `main` at `d1bb07b`. Five PRs merged after
this was written:

- **#215** fixed the silent-write half of **D1**, which had been the most severe
  finding. D1 now records the fix and what survives it, and **D2 is the worst
  live defect** — see the note at the head of §2.
- **#243** moved `stageIndex` and the three stage labels into
  `src/lib/application-stages.ts`, shared them with a new staff "Stage & history"
  column, and shifted line numbers in both applications pages. Every citation
  into those two files has been re-checked. The member page's rendering is
  unchanged, so **D4, D5 and D9 are still live**.
- **#249** fixed **D10** and **D13**, the two copy defects. The admin notes
  field is now labelled for what it is and shows the member's view of it live,
  and nothing in this flow promises an email any more. Both findings below are
  struck through and record what the code says now.
- **#244** and **#250** added a per-application message thread — the member's
  end and ABCAC's end. That is the answer to the question §3 asks about D13:
  with no email on a status change, a member who needs to ask about their
  application now has somewhere to ask that is tied to the application itself
  (`src/app/(portal)/account/applications/[id]/page.tsx`), and staff answer it
  on the page they review it on. #250 also shifted the two citations into
  `admin/applications/[id]/page.tsx`, both re-checked below.

**Method:** code reading only. Nothing was run against production, no migration was
applied, no member record was read or written. Where a statement depends on
production state (an applied migration, a Vercel environment variable) it is
marked **UNKNOWN** and listed in §4 rather than guessed at.

**Audience:** the person walking the flow tomorrow. §1 is the script. §2 is what
will go wrong and why. §3 is what someone has to decide. §4 is what this audit
could not settle.

---

## 0. Read this before you start — four pre-flight checks

These four facts decide whether the walkthrough in §1 is possible at all. Three
of them depend on production state the repository cannot confirm; check them
first, because each one turns a different part of the script into a dead end.

> **The owner's side of these checks now has its own document.**
> `docs/OWNER-PRE-TEST-CHECKLIST.md` (#247) carries the read-only SQL for each
> fact below — catalog tables only, no member data — plus the three migrations to
> run and the order to run them in. Its §1 is the same two-minute Save draft
> probe described in §0.4 here, and needs no SQL. Work from that document if you
> have database access; work from this section if you only have the portal.

### 0.1 The test account must be `account_status = 'approved'`

`src/middleware.ts:93-105` redirects every `/account/*` path to
`/account/onboarding` when `profiles.account_status !== 'approved'`, except the
three paths in `APPROVAL_GATE_EXEMPT_PATHS`
(`src/lib/account-approval.ts:68-72`): `/account/onboarding`,
`/account/certification-sync`, `/account/forms`.

So on a pending account:

| URL | Result |
| --- | --- |
| `/account/apply` | gate → `/account/onboarding` (never reaches the page) |
| `/account/certification` | gate → `/account/onboarding` |
| `/account/forms?workflow=initial:cac` | **reachable** (exempt) |
| `/account/forms` with no `?workflow=` | exempt, but the page itself redirects to `/account/certification` (`forms/page.tsx:23`), which is gated → `/account/onboarding` |
| `/account/payments?product=…&application=…` | gate → `/account/onboarding` |
| `/account/applications` | gate → `/account/onboarding` |

The sidebar offers a pending member exactly one link, `/account/onboarding`
(`src/components/portal/portal-sidebar.tsx:31-33`), and the approval banner's
action for `under_review` points at `/contact`
(`src/lib/account-approval.ts:219-232`). A pending member therefore has **no
in-portal route into the application at all**, can complete the packet only if
handed the `?workflow=` URL directly, and then cannot reach the fee or the status
page. The sidebar comment at `portal-sidebar.tsx:13-30` shows this is deliberate,
not an accident — see §3.1.

**Do this:** confirm the test account reads `approved` before you begin. If it
does not, the script below stops at step 1 — `/account/apply` is itself gated, so
the gate fires before the redirect in that step ever runs.

### 0.2 `NEXT_PUBLIC_PAYMENTS_ENABLED` decides whether steps 9–12 exist

`src/lib/feature-flags.ts:18` — `paymentsEnabled = process.env.NEXT_PUBLIC_PAYMENTS_ENABLED !== "false"`.
`.env.example:16` ships `false`. The live Vercel value is **UNKNOWN** from the
repo.

If it is `false`: the workspace renders `PaymentsPausedNotice` instead of the fee
links (`digital-application-workspace.tsx:426`), `/account/payments` disappears
from the sidebar (`portal-sidebar.tsx:11`), and `/api/stripe/checkout` answers
`503 payments_paused` (`checkout/route.ts:146`). The application then stays at
`submitted` forever, because only the Stripe webhook moves it to `under_review`
(`src/lib/checkout-settle.ts:302-311`). Steps 9–12 become "not applicable" and an
admin has to advance the status by hand — which triggers defect **D4**.

### 0.3 Migration 075 is **not applied** — the double-charge guard is off

`APPLY-PENDING-MIGRATIONS.sql:46-47` records a measured, read-only check against
the live project on 2026-12-12: `checkout_reservations` answers **404**, i.e.
migration 075 has not run. `src/lib/checkout-reservation.ts:160-165` detects the
missing table and returns `unavailable`, so checkout proceeds with no
one-session-per-record guard — deliberately, so nobody is blocked from paying.

Consequence for step 11 (abandon Stripe and come back): see defect **D3**.

Migration **076** (`application_messages`, PR #241) is also unapplied
(`APPLY-PENDING-MIGRATIONS.sql:134`), but it landed after the probe above and
adds a per-application message thread — nothing in the flow audited here reads
it, and PR #241 changed no file under `src/`. It is noted only so the list of
what is pending is complete; it does not affect any step or defect below.

### 0.4 Migration 058's CHECK constraints are UNKNOWN — the biggest risk to the test

`supabase/migrations/058_align_check_constraints_and_invoice_numbers.sql` adds
`applications_app_type_check` (allowing `initial`, `initial_certification`,
`renewal`, `board_member`, `ceu_workshop`, `testing_accommodations`, `cert_sync`)
and `applications_status_check` (allowing `draft`, `submitted`, `under_review`,
`approved`, `rejected`).

Two things matter:

1. That migration's own header (`058…sql:7`, `:46-47`) records that on the
   December 11 live run, **`app_type = 'initial'` was REJECTED** by the live
   `applications_app_type_check` (test 1), while `'renewal'` was accepted
   (test 5). The constraint it replaces is pre-repo drift that exists only in the
   deployed database.
2. `APPLY-PENDING-MIGRATIONS.sql:51-53` states that 058's CHECK constraints
   **could not be verified** against production — PostgREST exposes no
   `pg_constraint`, so only the one column 058 adds was visible. Status:
   "column APPLIED; constraints unknown"
   (`APPLY-PENDING-MIGRATIONS.sql:118`).

**If 058's constraints have not run, every initial-certification Save draft and
Submit fails at the database**, and the member sees only the masked sentence from
`logAndMask` — "We could not save your draft just now. Your entries are still on
this page — please try again…" (`forms/actions.ts:191`). The real reason goes to
the server console and nowhere else.

There is a second, independent way this bites, and it hits recertification too:
the same migration's header calls `applications_status_check` "PRECAUTIONARY, not
a reported failure" and notes that `'draft'` is newer than the live constraint, so
if the live definition predates the draft feature it would **reject every Save
draft** on any workflow (`058…sql:63-69`). `'renewal'` being accepted on
December 11 (test 5) only tells us about `app_type`; it says nothing about
`status = 'draft'`, and the only `status` value actually present in the live table
when 058 was written was `'under_review'` (`058…sql:34-36`).

**Do this first, before anything else:** on the test account, open
`/account/forms?workflow=initial:cac`, type one character into the first field,
press **Save draft**, and see whether it saves. If it fails, try
`?workflow=renewal:counselor` and Save draft there too. The two results tell you
which constraint is the problem:

| initial | renewal | Meaning |
| --- | --- | --- |
| saves | saves | 058 is in place (or the old constraints never existed). Run the full script. |
| fails | saves | `applications_app_type_check` is the old one. Run 058, or run the script on `renewal:counselor`. |
| fails | fails | `applications_status_check` rejects `'draft'`. Nothing in this flow can be saved. Run 058 before testing anything. |

Do not spend an hour filling in 93 fields before you know which.

---

## 1. The walkthrough

Statuses: **PASS** = the code does what the screen says. **BREAKS** = the code
does something the member is not told, or cannot be completed. **UNKNOWN** = the
outcome depends on production state this audit could not read.

Assumptions: approved account, payments enabled, 058 applied. Where one of those
is false, the step says so.

### Step 1 — Sign in and open the entry point
**URL:** `/account/apply`
**Expect:** an immediate redirect to `/account/certification`.
**Status:** **PASS**. `apply/page.tsx:5-7` is nothing but
`redirect("/account/certification")`. There is no page there and no credential
picker; the hub is the single entry point.

### Step 2 — Read "What ABCAC holds for you" and pick a path
**URL:** `/account/certification`
**Expect:** a panel listing your certifications (type · number · status ·
expiry), then two cards, **Initial Certification** and **Recertification**, with
one pre-selected.
**What to do:** for a brand-new test member with no certifications, the panel
reads "No ABCAC credential on file yet, so **Initial Certification** is your
path", and `initialPath = "initial"` (`certification/page.tsx:52`). Click
**Initial Certification**, choose **CAC — Certified Addiction Counselor** in the
dropdown, press **Start Application**.
**Status:** **PASS**. The credential list is `INITIAL_CREDENTIALS`
(`certification-hub.tsx:12-20`); the button pushes
`/account/forms?workflow=initial%3Acac` (`certification-hub.tsx:108`) and is
disabled until a credential is chosen.
**Note:** if the certifications read fails, the page says so and leaves both
paths un-preselected rather than calling you a new applicant
(`certification/page.tsx:46-53`) — correct.

### Step 3 — The packet workspace opens
**URL:** `/account/forms?workflow=initial%3Acac`
**Expect:** hero "CAC Initial Certification", a Digital form / Paper upload
toggle, a paper-reading panel, then "Your required application packet — 2
required forms" (General Application, CAC Supplemental), "0 of 2 confirmed", and
a sticky footer with **Save draft** and a disabled **Submit complete packet**.
**Status:** **PASS**. `forms/page.tsx:15-23` resolves the workflow,
`INITIAL_PACKET_FOR_CREDENTIAL.CAC` is `["initial-general","initial-cac-supplement"]`
(`form-library.ts:42`). Every form in the library has a native HTML schema
(`native-form-schemas.ts:353-369`), so you get real inputs, never boxes floated
over a PDF image. Field counts: General 93, CAC Supplemental 195.

### Step 4 — Fill in the General Application and confirm it
**What to type:** the required fields are marked with a red `*`. Type anything
plausible — this is a test account, so **do not use a real member's details**.
**Expect:** every keystroke updates the "fields entered" count. Press **Confirm
this form**; if a required field is empty you get "Complete the required fields
before confirming this form: …" naming up to five of them
(`digital-application-workspace.tsx:178-186`). Once confirmed the card turns
green and the page jumps you to form 2 (`:189`).
**Status:** **PASS**, with one thing to know: the required-field check runs only
when you press Confirm, and only for the applicant's own sections — sections
marked `signerSection` are excluded (`native-form-schemas.ts:438-446`), because
an invited signer fills those.

### Step 5 — Press **Save draft**, then reload the page
**Expect:** green "Draft saved at 9:41 PM. You can safely leave and return later."
and the same text in the sticky footer. After F5, everything you typed is still
there and form 1 is still confirmed.
**Status:** **PASS** for everything typed, confirmed and uploaded. Precisely
what is persisted, where, and when:

| What | Where | When |
| --- | --- | --- |
| every field value | `applications.member_notes` — a JSON `DigitalApplicationDetails` blob, `documents[].annotations[]`, keyed by `fieldId` | only when you press Save draft or Submit |
| per-form confirmation | same blob, `documents[].completed` / `completedAt` | same |
| digital vs paper | same blob, `submissionMode` | same |
| uploaded paper packet | same blob, `paperDocumentPath` / `paperFileName`; the file itself in Storage `member-documents`; a row in `documents` | path/name only when you then press Save; the file and the `documents` row at upload time |
| save timestamp | same blob, `savedAt` | every write |
| status | `applications.status` — `draft` or `submitted` | every write |
| submitted date | `applications.submitted_at` — null for a draft | on Submit |
| attestation | `applications.attested` / `attested_at` — only for a submitted digital packet | on Submit |
| typed signature | `applications.signature_name` — the first applicant signature annotation's value | every write |
| linked exam pre-registration | `applications.testing_request_id` — testing workflow only, ownership re-checked server-side | every write |

The row it lands on: an explicit `id` wins; otherwise the member's newest
existing **draft** for the same `app_type`/`cert_type` that already holds a
digital packet is **reused**, and an insert happens only when there is no such
draft (`forms/actions.ts:135-170`). Two drafts for one workflow would both carry
`submitted_at = null` and `applications` has no `created_at`, so `savedAt` inside
the blob is the only tiebreaker when the page reopens one
(`digital-packet-rows.ts:48-59`).

**What a reload loses:** three things, none of them a field value.

1. **Everything typed since the last Save draft.** There is no autosave, no
   `beforeunload` warning, and no periodic write anywhere in
   `digital-application-workspace.tsx`. A member who fills 93 fields and closes
   the tab loses all 93. This is defect **D2** and it is the most likely way
   tomorrow's test loses work.
2. **Which form you were on.** `activeFormKey` resets to the first form
   (`:98`). Cosmetic.
3. **The "Typed signature name" helper box** in the PDF editor
   (`digital-pdf-editor.tsx:197`), because `signatureName` starts empty
   (`digital-application-workspace.tsx:100`). In practice invisible: every form has a native schema, so the PDF
   editor never renders, and the native signature inputs hold their own values.

**Verified not a problem:** `sanitizeAnnotations` caps a form at 800 annotations
(`forms/actions.ts:62`); the largest native form is CPS at 296 fields, so no form
can reach the cap. Values are capped at 2000 characters each (`:71`) — see
defect **D7**.

### Step 6 — Invite a supervisor to sign a section (optional)
**Expect:** fill signer name, email, role, pick the form and a signature space,
press **Invite signer**. You get "Invitation emailed." or "Invitation created.
Copy the secure link to the signer." plus the link on screen.
**Status:** **PASS**, and well built. The write happens before the email, and its
row count is checked, so a token whose hash never landed can never be emailed —
the invite inserts and checks the row before sending (`forms/actions.ts:260-276`),
and the re-send does the same with an explicit note on why the order matters
(`:360-400`). Withdraw and Resend both distinguish "we could not
look it up" from "that invitation does not exist"
(`forms/actions.ts:288-301`, `:342-353`). The link lives 30 days
(`037_application_signer_requests.sql:16`, a DB default — a fresh invite is not
mis-read as expired).
**Two things to know:** the message says "Invitation emailed" only when Resend
actually accepted it; with `RESEND_API_KEY` unset, `sendEmail` returns false and
you get the copy-the-link wording instead (`src/lib/email.ts:11-12`) — honest. And
a just-invited signer shows as `pending` in the Signer status list, which is not
one of the four statuses the database allows; it is client-side display only
(`digital-application-workspace.tsx:266`). Cosmetic.

### Step 7 — Confirm the second form, then press **Submit complete packet**
**Expect:** the footer flips to "Your packet is ready to submit." and Submit
enables. After submitting: "Application submitted to ABCAC for review.", the
whole packet goes read-only, and a blue panel appears — "Submitted — locked for
ABCAC review".
**Status:** **PASS**. Both the button and the server action use the same rule
(`digital-form-progress.ts:28-37`). The server re-checks it and refuses with
"Complete and confirm all 2 required forms before submitting this packet."
(`forms/actions.ts:94`).
**What "complete" means, exactly:** `isDigitalPacketComplete`
(`digital-form-progress.ts:11-16`) requires, for every required form, that
`completed === true` **and** at least one annotation has a non-empty value. It
does **not** re-check required fields. The required-field check lives only in the
client's Confirm button (`digital-application-workspace.tsx:174-194`), so the
server trusts the `completed` flag the browser sends. See defect **D8**.
**Also written on submit:** an internal `member_tasks` row ("Review CAC Initial
Certification", `visible_to_member: false`) and a best-effort ClickUp task
(`forms/actions.ts:194-211`).

### Step 8 — Check what the member is told when the packet is *not* complete
**What to do:** before step 7, with one form unconfirmed, read the sticky footer.
**Expect:** "1 of 2 required forms confirmed" and below it "Complete and confirm
every form before submitting." Submit stays disabled.
**Status:** **PASS** — the message is true and the button matches it.
**One unexplained behaviour to watch for:** go back to a confirmed form and
change a single character. `setActiveAnnotations`
(`digital-application-workspace.tsx:170-172`) silently sets `completed: false`,
the card flips back to "Still needs your attention", the counter drops and Submit
disables again. Nothing says why. See defect **D6**.

### Step 9 — Pay the fee from the workspace
**Expect:** below the read-only packet, "Final step: pay your fee" with three
buttons — Application + in-person exam fee, Application + remote-proctored exam
fee, Certification-only fee (`form-library.ts:118-130`). Click one.
**URL it goes to:** `/account/payments?product=initial-certification-full-application-exam-fee&application=<id>`
**Status:** **PASS** if payments are enabled; **UNKNOWN** otherwise (§0.2).
**Expect on the payments page:** the chosen product expanded, payer details
pre-filled from your profile, a **Pay** form. Only the highlighted product is
shown for application fees — `isPortalProductVisible`
(`portal-routing.ts:191-192`) requires `slug === highlightedSlug` **and** a valid
linked application.
**If you see "Submit the related form before paying this fee"** on a packet you
have just submitted, you have hit defect **D5** (legacy `app_type`) — or the
application read failed, in which case the page says "We could not check that
application just now" instead (`payments/page.tsx:138-146`), which is the honest
version.

### Step 10 — Complete Stripe Checkout
**Expect:** redirect to Stripe, pay with a test card, return to
`/checkout/success?session_id=…`.
**Status:** **UNKNOWN from code alone.** Everything up to `sessions.create`
(`checkout/route.ts:466-492`) is readable and correct: a `payment_submissions`
intake row is inserted first, the member-controllable metadata keys are stripped
against `RESERVED_METADATA_KEYS` (`:29-49`, `:410-417`), and the server sets
`payment_type`, `application_id`, `linked_record_*` itself. Whether the charge
settles depends on live Stripe keys, a reachable webhook and
`STRIPE_WEBHOOK_SECRET`.
**What a settled payment does:** the webhook marks the intake row paid, then
`settleWorkflowRecord` moves the application `submitted → under_review` with a
compare-and-set on `status = 'submitted'`
(`checkout-settle.ts:302-311`), writes the member an in-app notification, stamps
the Stripe session on the row and releases the reservation.

### Step 11 — Abandon Stripe Checkout and come back
**What to do:** open a fee, reach Stripe, press Stripe's back arrow without
paying. Then press the same fee button again.
**Expect (what the code does today):** Stripe's cancel URL is
`${siteUrl}/account/applications` for an application fee
(`checkout/route.ts:470`; the path itself is chosen at `:454-463`), so you land on
**Application Status**, not the payments page. The application is still `submitted`, the fee still reads "Not
recorded", and the three pay buttons are offered again
(`applications/page.tsx:210-221`).
**Status:** **BREAKS** — see defect **D3**. With migration 075 unapplied (§0.3),
pressing a fee button a second time creates a **second** `payment_submissions`
row and a **second** live Stripe session. Neither carries `expires_at`
(`checkout/route.ts:488` sets it only when a reservation was taken), so both get
Stripe's 24-hour default and both stay payable for a day. The first abandoned
intake row sits at `checkout_created` until Stripe expires it, up to 24h later
(`webhook/route.ts:488-500`). Nothing on screen tells the member a session is
already open.
**What to do during the test:** abandon once, come back once, and stop. Do not
pay two sessions — if you do, migration 056's partial unique index (status
`unknown`, §0.3) may refuse the second settled intake row while the money is
still taken, and the webhook emails staff a refund request
(`webhook/route.ts:419-432`). That is a real refund for someone to issue.

### Step 12 — Application Status: the timeline and the chip
**URL:** `/account/applications`
**Expect:** one card per application. Header "Initial — CAC", "Submitted 12 Dec
2026", a **View packet** button and a status chip. Then a three-step timeline
**Submitted → Under Review → Approved**, then three tiles: Fee, Documents on
file, Est. completion.
**Status:** **PASS** for the timeline and the chip.
`stageIndex` maps `submitted → 0`, `under_review → 1`, `approved → 2`. Since
PR #243 it and the three stage labels live in `src/lib/application-stages.ts:87-97`
and are shared with the staff console, so the member and the administrator read
the same ladder; the member page's rendering is unchanged. `draft` renders a
dashed "Draft — not yet submitted to ABCAC" box instead (`applications/page.tsx:57`)
and `rejected` renders a red bar (`:66`). The chip tones come from
`applications-status-chip.tsx:7-13`.
A null status falls back to stage 0 and the chip label "Submitted", which is
wrong for a row that was never submitted — but nothing in this flow writes a null
status, so you should not see it.
**Two tiles to distrust:** "Documents on file" is the member's **account-wide**
document count repeated on every card (defect **D9**), and the fee tile reads
"Could not check" rather than "Not recorded" when the payment read fails
(`:181-188`) — correct, and worth seeing work.

### Step 13 — Admin: find the packet in the review queue
**URL:** `/admin/applications` (staff/admin account)
**Expect:** a paged table. Member name (a link, for digital packets), Type,
Cert / request details with "CAC Initial Certification · Digital · N mark(s)",
Signed, Fee (**Fee paid** / **Unpaid**), Submitted, and a status dropdown with
Save.
**Since PR #243 there is also a "Stage & history" column** showing the same
three-rung ladder the member sees, plus who moved it and when
(`admin/applications/page.tsx:205`, `:254-256`;
`src/components/admin/application-stage-trail.tsx`). It deliberately refuses to
draw a confident "Submitted" on a status it could not read — worth a look, since
it is the one place in this flow that renders an unreadable state honestly by
design.
**Status:** **PASS**, with two caveats. Drafts are excluded (`.neq("status","draft")`,
`admin/applications/page.tsx:85`) — correct. The member's name is a link to the
detail page **only when the packet parses as a digital packet** (`:215`), so a
paper or legacy row has no link. And the Fee column shows "—" for
`app_type = 'initial_certification'` (defect **D5**).

### Step 14 — Admin: open the packet detail
**URL:** `/admin/applications/<id>`
**Expect:** the member's name, "Digital packet", a fee badge, the Stripe session
id, a read-only render of every form with the member's answers and the signers'
annotations overlaid, and the outside-signer status list.
**Status:** **PASS** for a digital packet. **BREAKS** for anything else: the page
calls `notFound()` when `member_notes` does not parse as a digital packet
(`[id]/page.tsx:27`), so a paper-upload row, a `cert_sync` row or a legacy
imported application 404s here. (A paper packet that went through this workspace
*does* parse — `submissionMode: "paper"` is still a digital packet blob — and
renders the secure file link at `:68`.)
**There is still no `admin_notes` field on this page**, which is the surviving
half of defect **D1**. #250 did add a message thread to it, so a reviewer can
now write to the member from here — but that is a conversation, not the
`admin_notes` the member's own page renders under "Note from ABCAC", and the
two are different columns in different tables.

### Step 15 — Admin: set the status
**What to do:** choose `under_review`, or `approved`, or `rejected`, press
**Save**.
**Expect:** the page refreshes and the dropdown holds the new status.
**Status:** **PASS** on the write itself, since #215 — **BREAKS** only via
**D4** (`under_review` without a payment makes the member's own page contradict
itself).
**What actually happens:** `app-status-control.tsx:44-51` now runs the UPDATE
with `.select("id")` and checks the row count **before** the notification and the
audit row; a zero-row match shows "Nothing was saved — that record could not be
found, or it had already changed." So a decision reported as saved is now
genuinely saved. Two leftovers: `ensureNotification`'s result is still discarded
(`:52-56`), and nothing emails a status change at all — the only emails in this
flow are the signer invitation and the Stripe receipt (verified: every `sendEmail`
call site in `src/`). See **D13**.

### Step 16 — Admin: write the reviewer note the member is told to read
**URL:** `/admin/members/<memberId>` → "Application review" panel
**What to do:** this is the **only** place `applications.admin_notes` and
`est_completion` can be written (`member-application-review.tsx:78-87` →
`billing-actions.ts:197-237`). Type the note, press **Save review**.
**Expect:** "Review saved." The member then sees it as "Note from ABCAC" on
`/account/applications` and in the workspace.
**Status:** **BREAKS** — defect **D1** (the note is unreachable from the queue
where the decision is made) and defect **D10** (the field is labelled "Internal
review notes" but is published to the member verbatim).

### Step 17 — Member: read the decision
**URL:** `/account/forms?workflow=initial%3Acac` and `/account/applications`
**Expect, approved:** green panel "Approved — ABCAC approved this application.
Your credential and certificate appear under Certificate & Wallet Card once
issued", the timeline fully ticked, and a **Start a new application** button.
**Expect, rejected:** red panel "Not approved", red timeline bar "Not approved —
see reviewer notes below", and the note — **if** step 16 was done. If it was not,
the member is told to read a note that does not exist (defect **D1**).
**Status:** **PASS** for approved, **BREAKS** for rejected-without-a-note.
**The "Start a new application" button does work:** `canStartNew` needs nothing
in flight and a non-draft current packet (`forms/page.tsx:90`), and `?new=1`
opens a blank packet only when there is no in-flight packet and no draft to
orphan (`digital-packet-rows.ts:75-93`). After an approval or a rejection both
hold, so you get a genuinely empty workspace and the next Save inserts a new row.

---

## 2. Defect list, most severe first

**Severity order, with one correction since this audit was written.** The audit
was authored against `main` at `ded1ceb`. PR **#215** ("Stop admin writes
reporting success, and auditing changes, that never happened", `76128ff`) merged
afterwards and **fixed the silent-write half of D1**, which had been the most
severe finding. D1 is kept at its original number so the walkthrough's references
to it still resolve, but it is no longer the worst thing here: read **D2** first.
Everything from D2 down is unaffected — #215 changed none of the files they cite.

### D1 — ~~An admin decision is reported as saved without proof~~ — FIXED in #215; a smaller reviewer-note gap survives
`src/components/admin/app-status-control.tsx:44-51`, `src/app/(admin)/admin/members/[id]/billing-actions.ts:229-238`

**Status: the code defect is fixed.** As originally written, the status UPDATE
ran `.eq("id", id)` with no `.select()`. A PostgREST UPDATE matching zero rows
returns **no error at all**, so `if (error)` could not fire and the code went on
to notify the member, write the audit row and refresh — telling a member their
application was approved or rejected for a decision that may never have landed.

`#215` fixed exactly that, in both places this entry cited:

```js
const { data: changed, error } = await supabase.from("applications")
  .update({ status: value, reviewed_at: new Date().toISOString() })
  .eq("id", id)
  .select("id");                                   // ← added
if (error) { alert(logAndMask("admin-app-status", error, UPDATE_FAILED)); return; }
// Checked before the notification and the audit row.
if (!writeLanded(changed)) { alert(ADMIN_WRITE_MISSED); return; }   // ← added
```

The row count is now read **before** the notification and the audit row, and a
zero-row match gets its own branch — neither success nor a database-error mask.
The admin sees: "Nothing was saved — that record could not be found, or it had
already changed. Reload the page to see where it stands, then try again."
(`src/lib/scoped-write.ts:41-42`). `setApplicationReview` got the same treatment
and now returns `missedWrite(...)` instead of `ok: true`
(`billing-actions.ts:236-238`).

**What still survives, and it is a workflow gap rather than a silent failure:**

1. **The reviewer note cannot be written where the decision is made.**
   `applications.admin_notes` is still writable only from `/admin/members/[id]`
   (`member-application-review.tsx:78-87` → `billing-actions.ts:231`), not from
   `/admin/applications` or `/admin/applications/[id]`. So a reviewer who rejects
   a packet in the queue has no way to attach the note that the member's own page
   (`applications/page.tsx:66`) and the workspace
   (`digital-application-workspace.tsx:132`) both tell them to go and read. This
   is still live, and it is what makes step 17's rejected path read as BREAKS.

   **Narrowed, not closed, by #250.** The detail page now carries the
   application's message thread, so a reviewer who rejects a packet there can
   tell the member why in the same visit. What they still cannot do from that
   page is fill in the field the member's own page points them at: a thread
   message and `admin_notes` are different columns, and the member's "Note from
   ABCAC" block stays empty until somebody opens `/admin/members/[id]`. A
   reviewer who writes only in the thread has told the member, and left the
   page the member was told to read blank.
2. **`ensureNotification`'s result is still discarded**
   (`app-status-control.tsx:52-56`), so a failed notification insert is silent.
   Much less serious now that the status write is verified first: the decision is
   genuinely recorded, and the member sees it on Application Status regardless —
   they just may not get the notification.

**Fix shape for what is left:** put the reviewer note next to the status control
in the queue, and surface `ensureNotification`'s `notified` result.

### D2 — Nothing is saved until the member presses Save draft
`src/components/digital-application-workspace.tsx` (whole file — no autosave exists)

**What the member experiences:** 93 fields of the General Application, or 195 of
the CAC Supplemental, lost to a closed tab, a session timeout or a back button.

**Why:** `documents` is React state; the only writes are `save("draft")` and
`save("submitted")` from the two footer buttons (`:233-247`). There is no
interval, no debounce on change, and no `beforeunload` handler. The reassurance
"You can safely leave and return later" is shown **after** a save, which is true
— but a member who has not saved is told nothing.

**Severity:** this is the single most likely way tomorrow's run loses work, and
the packet is long enough to make it near-certain if the tester stops for a
phone call.

**Fix shape:** a debounced draft save on change, or at minimum a
`beforeunload` warning while `documents` differs from what was last saved.

### D3 — Abandoning Stripe and retrying opens a second payable session
`src/app/api/stripe/checkout/route.ts:364-375`, `src/lib/checkout-reservation.ts:160-165`

**What the member experiences:** two live Stripe Checkout sessions for one
application fee, each payable for 24 hours, with nothing on screen saying one is
already open. If both are paid, ABCAC takes the money twice and a human has to
refund it.

**Why:** the one-session guard needs `checkout_reservations`, and migration 075
is **not applied** (`APPLY-PENDING-MIGRATIONS.sql:46-47`, measured). The guard
detects the missing table and fails **open** by design, so the route falls back to
`hasPaidSubmissionForRecord` (`checkout/route.ts:81-99`), which is read-then-create
and only sees **settled** rows — an abandoned `checkout_created` row is invisible
to it, intentionally (`056…sql:20-23`). And because no reservation was taken,
`expires_at` is not passed to `sessions.create` (`checkout/route.ts:488`), so each
session gets Stripe's 24-hour default rather than the 30-minute minimum a reserved
session would get.

The repo is honest about this throughout; the defect is that the fix is sitting
unapplied. Migration 056's partial unique index (status **unknown**) rejects the
second *settled* intake row after the charge, which is why
`webhook/route.ts:419-432` emails staff "Duplicate payment — refund needed".

**Fix shape:** apply 075 (and 074 after running the duplicate-seat SELECT in its
header). No code change.

### D4 — `under_review` without a payment makes two pages contradict each other and the member
`src/components/digital-application-workspace.tsx:124-130`, `src/app/(portal)/account/applications/page.tsx:215`

**What the member experiences:** on one page, "ABCAC is reviewing your packet —
**Your fee is recorded** and staff are working through your application"; on the
same page, lower down, "**Final step: pay your fee**"; and on Application Status,
no fee buttons at all.

**Why:** `awaitingFee` is `locked && !decided && !feePaid && …`, and `decided` is
only `approved` or `rejected` — so `under_review` with no paid
`payment_submission` satisfies it, and both the stage copy and the fee panel
render. Application Status disagrees because its pay block requires
`status === "submitted"` exactly (`:210`, and `:207` for the payments-paused
variant). This happens whenever an admin
advances the status by hand, which is the normal path when payments are paused
(§0.2), or when a fee is waived.

A member who believes the "Final step" panel can still pay — the checkout route
accepts `submitted` **and** `under_review` (`checkout/route.ts:332-334`) — so they
may pay a fee staff had decided to waive.

**Fix shape:** make `under_review`'s copy conditional on `feePaid`, and make the
two pages agree on which statuses may still show the fee.

### D5 — A legacy `initial_certification` packet cannot pay its fee, and the message is false
`src/app/(portal)/account/payments/page.tsx:68`, `src/app/api/stripe/checkout/route.ts:328-330`, `src/app/(admin)/admin/applications/page.tsx:246`

**What the member experiences:** on a packet they have already submitted, the
payments page says "**Submit the related form before paying this fee.** …
Application and endorsement payments become available from a submitted packet",
and the fee is withheld. If they force the POST, checkout answers
`application_type_mismatch` → "This fee does not match the application it was
opened from." Both sentences are false; the packet is submitted and the fee does
match. Staff see "—" in the Fee column instead of Unpaid/Fee paid.

**Why:** `applicationTypeForProduct` returns `"initial"`
(`portal-routing.ts:104`) and both gates compare with `===`. Everywhere else in
the codebase a lookup matches both spellings via `appTypeAliases`
(`digital-packet-rows.ts:25-28`) precisely because imported rows carry
`initial_certification` — the payment gates are the three places that do not. The
admin Fee column's allow-list omits it too, while the "Needs certificate" link
five lines above includes it (`admin/applications/page.tsx:241`).

**How likely tomorrow:** low for a packet created by this flow, because
`saveDigitalApplication` always writes `app_type: workflow.appType` = `"initial"`
on both insert and update (`forms/actions.ts:172`). It bites imported and
staff-created rows — i.e. the 260 real certifications' history, not the test.

**Fix shape:** compare with `appTypeAliases(expectedType).includes(...)` in all
three places.

### D6 — Editing a confirmed form silently un-confirms it
`src/components/digital-application-workspace.tsx:170-172`

**What the member experiences:** with both forms confirmed and Submit enabled,
correcting one character in form 1 disables Submit again. The card flips to "Still
needs your attention" and the counter drops from "2 of 2" to "1 of 2". No message
explains it, and if they are looking at the footer rather than the cards, the
Submit button simply stops working.

**Why:** `setActiveAnnotations` writes `completed: false, completedAt: null` on
every annotation change. That is the right rule — a changed form should be
re-confirmed — but it is applied with no feedback.

**Fix shape:** one line of copy when a confirmed form is re-opened by an edit.

### D7 — A long answer is truncated at 2000 characters with no warning
`src/app/(portal)/account/forms/actions.ts:71`

**What the member experiences:** a narrative typed into one of the `textarea`
fields is silently cut at 2000 characters on save. The browser shows no limit, no
counter and no error; the text is simply shorter when the page comes back.

**Why:** `sanitizeAnnotations` applies `clean(annotation.value, 2000)`, which is
`String(...).trim().slice(0, 2000)` (`forms/actions.ts:53-55`). The `<textarea>` in
`native-form-editor.tsx:114-121` carries no `maxLength`.

**Fix shape:** mirror the limit in the input with a character counter, or raise it
and bound it where the member can see it. `REVIEW_REASON_MAX`
(`src/lib/review-decision.ts:56`) is the precedent for a stated, shared bound.

### D8 — The server trusts the browser's "this form is complete" flag
`src/app/(portal)/account/forms/actions.ts:93-95`, `src/lib/digital-form-progress.ts:11-16`

**What the member experiences:** nothing, if they use the UI. The required-field
check runs only in `toggleActiveFormComplete`
(`digital-application-workspace.tsx:174-194`); `isDigitalPacketComplete` asks only
for `completed === true` plus one non-empty value anywhere in the form. A packet
submitted with `completed: true` set directly reaches staff missing required
answers, and `/admin/applications` counts "N mark(s)" without checking which.

**Severity:** low for a member walking the UI; it matters as a review-queue data
quality guarantee. Worth knowing before anyone claims the server enforces
completeness.

**Fix shape:** run `missingRequiredNativeFields` server-side in
`saveDigitalApplication` for `status === "submitted"`.

### D9 — "Documents on file" is an account-wide count shown per application
`src/app/(portal)/account/applications/page.tsx:107`, `:196`

**What the member experiences:** with three applications, every card claims the
same document count — their whole account's — under a heading that reads as "for
this application".

**Why:** one `documents` count for the member, keyed to nothing
(`.eq("member_id", uid)` only), rendered inside the per-application loop. The
`documents` table has had a `request_id` since migration 061, but nothing links a
document to an application here.

**Fix shape:** relabel the tile, or count per application.

### D10 — ~~A field labelled "Internal review notes" is published to the member~~ — FIXED in #249
`src/components/admin/member-application-review.tsx:101`, `src/app/(portal)/account/applications/page.tsx:207`

**What it was:** whatever staff typed as an internal note went to the member
verbatim, under the heading "**Note from ABCAC**" — on Application Status and in
the workspace (`digital-application-workspace.tsx:342`). The admin control's
label was "Admin notes" and its placeholder "Internal review notes", while the
same column was the member-facing note. For documents and CEUs the codebase
states the opposite convention explicitly — "it is member-facing text … the
control renders a textarea and a preview of the notification the member would
receive" (`src/lib/review-decision.ts:8-17`) — and the applications panel had
neither the preview nor the right label.

**What the code says now:** the label is "Note to the member — they read this"
(`member-application-review.tsx:101`), the placeholder asks "What you want this
member to read about their application", and the control renders a live preview
headed "The member sees, under “Note from ABCAC”:" which echoes the textarea as
it is typed and reads "— nothing, while this is empty —" when it is blank. The
member-side headings at `account/applications/page.tsx:207` and
`digital-application-workspace.tsx:342` are unchanged, which is what makes the
preview's wording true. `tests/application-notes-copy-truth.test.ts` fails if the
old label, the old placeholder or a static preview comes back.

**What did not change:** the column. `applications.admin_notes` still has exactly
one writer (`member-application-review.tsx` → `billing-actions.ts:231`) and is
still shown to the member. The defect was that nobody was told; it is now
labelled, previewed and tested.

### D11 — A failed read tells a supervisor their invitation does not exist
`src/app/sign/application/[token]/page.tsx:15-16`

**What the signer experiences:** a 404. No explanation, nothing to retry, and the
member has been told the invitation is live.

**Why:** `const { data: request } = await admin.from(...)` discards the error.
supabase-js resolves a failed query, so a read failure arrives as `data: null`,
indistinguishable from "no such token", and `notFound()` fires. The repo already
has the helper that keeps the two apart — `signerRequestLookup`
(`src/lib/signer-invitation.ts`), used by Withdraw and Resend
(`forms/actions.ts:288-301`, `:342-353`) — and this page does not use it. The
`invited → opened` update on `:36` discards its error too (display only).

**Fix shape:** bind the error and render "we could not look this up just now"
rather than 404.

### D12 — `?application=<id>` can silently open a different packet
`src/app/(portal)/account/forms/page.tsx:40`, `src/lib/digital-packet-rows.ts:89-91`

**What the member experiences:** clicking "View packet" on Application Status
opens a different packet than the one they clicked, with no notice.

**Why:** the forms page reads at most 10 rows for the workflow (`.limit(10)`,
drafts first); `choosePacket` falls back to the newest draft, then the in-flight
packet, then `candidates[0]` when the requested id is not in that window. The
draft-reuse lookup in `saveDigitalApplication` has the same shape with
`.limit(5)` (`forms/actions.ts:152-158`), so a member with more than five draft
rows for one workflow could get a duplicate insert instead of a reuse.

**Severity:** low — it needs an unusual number of packets for one workflow. Noted
because it is silent when it happens.

### D13 — ~~"Members are emailed on changes" is false~~ — FIXED in #249
`src/app/(admin)/admin/applications/page.tsx:193`, `src/components/digital-application-workspace.tsx:130`

**What it was:** staff believed the member had been emailed and did not follow
up. Nothing emails an application status change — `ensureNotification` writes a
row in `notifications` and nothing else (`notification-events.ts:188-213`), and
migration 005's trigger calls `notify_events()`, which no-ops while the Vault
secrets are unset (stated at `app-status-control.tsx:18-21` and
`notification-events.ts:11-16`). The only emails in this flow are the signer
invitation and the Stripe receipt. The member-facing copy made the same promise:
"You will be notified here and by email when there is a decision"
(`digital-application-workspace.tsx:130`).

It had also survived an edit to its own line: PR #243 extended the staff
sentence and kept the false clause in the middle of it, which is harder to
notice than a sentence nobody has touched.

**What the code says now.** The staff sentence at `admin/applications/page.tsx:193`
reads "Update certification and recertification application status. A change
shows up in the member's portal straight away; no email is sent, so tell them
yourself if it is urgent. The stage column shows the same ordered stages the
member sees on their own Application Status page." The member sentence at
`digital-application-workspace.tsx:130` reads "The decision appears on this page
and in your notifications — check back here rather than waiting for an email."
`tests/application-notes-copy-truth.test.ts` fails if either promise returns, and
reads both files through a comment-blanking helper so a sentence that exists only
in a comment cannot make it pass.

**What this does not do:** it does not send the email. Both sentences are now
true about a system that notifies in the portal only. If the owner wants the
email, that is new work (§4 lists the SMTP/Resend settings it depends on), and
the two sentences are what would have to change back.

**Where a member asks instead.** With no email, a member who has a question
needs somewhere to ask it. #244 added a thread tied to the application itself
(`src/app/(portal)/account/applications/[id]/page.tsx`, migration 076), and the
administrator answers it from the same page they review it on. That is the
replacement for the email that was never sent, not an addition to it.

---

## 3. Needs a decision

**3.1 — Should a member whose registration is still pending be able to start a
certification packet?**
Today the answer is half-yes and the halves do not meet.
`/account/forms` is exempt from the approval gate so the packet can be filled in,
but `/account/certification` (the only way to choose a credential),
`/account/payments` and `/account/applications` are all gated, and the sidebar
offers a pending member nothing but onboarding. The sidebar's own comment
(`portal-sidebar.tsx:13-30`) says this is deliberate — "A member who needs one of
them before approval still has the link ABCAC sent them" — and
`CHECKOUT_ENFORCES_APPROVAL` (`account-approval.ts:78-90`) records that
`/api/stripe/checkout` never reads `account_status` at all, so a pending account
that reaches a payable page **can** pay. Either the exemption should go, or
`/account/certification` should join it. As it stands, three public-site buttons
link to bare `/account/forms`
(`initial-certification/page.tsx:403`, `:471`, `certification-renewal/page.tsx:304`)
and that page immediately redirects to the gated hub — so the exemption is
defeated for anyone who arrives without a `?workflow=`.

**3.2 — Who may write the reviewer note, and where?**
The decision is made on `/admin/applications`; the note the member is told to read
can only be written on `/admin/members/<id>`. Either the queue gets a note field
or the member-facing copy should stop promising one. Related: is that note
internal or member-facing (D10)? It cannot be both.

**3.3 — Should an application be payable while it is `under_review`?**
`checkout/route.ts:331-333` allows it, which is what lets a member pay after staff
have advanced the status. It is also what lets them pay a waived fee (D4). Pick
one.

**3.4 — Should submission be blocked until the fee is paid, or the other way
round?**
Today: submit first, pay second, and the packet locks on submit. A member who
submits and never pays leaves a locked packet they cannot edit, at `submitted`
forever, with a `member_tasks` row already in the admin queue. There is no way for
the member to withdraw or unlock it — "Contact ABCAC if a correction is required"
(`forms/actions.ts:150`, `:639`) is the whole remedy. Is that the intended shape?

**3.5 — How long should a paper-upload window be?**
`uploadPaper` (`digital-application-workspace.tsx:206-231`) puts the file in
Storage and a row in `documents` immediately, but the packet only references it
after a Save. A member who uploads and then closes the tab has an orphan file and
an orphan `documents` row, and must re-upload. The message does say "Save or
submit when ready" — but the save is what matters and nothing enforces it.

**3.6 — Is 2000 characters the right bound for a form answer (D7)?**
And should the limit be visible?

---

## 4. What this audit could not verify from the code

1. **Whether migration 058's CHECK constraints are live.** The one fact that
   decides whether an initial packet can be saved at all.
   `APPLY-PENDING-MIGRATIONS.sql:51-53` states they could not be read from
   production, and `058…sql:7` records `app_type = 'initial'` being rejected on
   December 11. §0.4 gives the one-minute check.
2. **Whether migrations 056 and 074 are live.** Both add indexes, which
   PostgREST does not expose (`APPLY-PENDING-MIGRATIONS.sql:52`). They are the
   database half of the double-charge protection in D3.
3. **The live value of `NEXT_PUBLIC_PAYMENTS_ENABLED`.** `.env.example` ships
   `false`; Vercel is the source of truth. Decides whether steps 9–12 exist.
4. **Whether `RESEND_API_KEY` is set.** Without it `sendEmail` is a no-op
   (`src/lib/email.ts:11-12`), so signer invitations are copy-the-link only and
   the Stripe receipt is not sent. Does not change D13 — nothing emails a status
   change either way.
5. **Whether `STRIPE_WEBHOOK_SECRET` and live keys are configured, and whether
   the webhook endpoint is reachable.** Without the webhook, a paid fee never
   moves the application to `under_review` and the member's "Final step: pay your
   fee" panel stays on screen after they have paid.
6. **Whether RLS actually permits an admin's UPDATE on `applications`.**
   `app-status-control.tsx` writes through the browser client under the staff
   member's own session. Since #215 the control reads the row count and says so
   when nothing was written, so this no longer fails silently either way — but
   whether an admin's write is permitted at all still depends on policies this
   audit did not read from the live database. If step 15 shows "Nothing was
   saved", that is this, and it is now visible rather than hidden.
7. **Whether `ANTHROPIC_API_KEY` is set.** Without it the paper-packet reading
   panel (migration 060) does nothing. The panel is in the flow but the
   extraction path was not walked in depth for this audit.
8. **`docs/05-live-test-results.md`**, cited by `058…sql:5` as the record of the
   December 11 run, is **not in the repository**. The five failures listed in
   that migration's header are the only surviving account of it, and they are
   second-hand.
9. **Anything requiring the app to run.** No server was started and nothing was
   pointed at production, per `CLAUDE.md`. Every PASS in §1 means "the code does
   this"; it does not mean "this was observed working".
10. **The PDF-editor path.** All 15 forms in `FORM_LIBRARY` have a native schema
    (verified by enumerating `NATIVE_FORM_SCHEMAS`), so `DigitalPdfEditor` should
    never render in this flow. If it does appear tomorrow, something is wrong
    that this audit did not predict.

---

## Appendix — verified by running, not by reading

- `npx tsc --noEmit` — clean.
- `npx vitest run --dir tests` and `npx vitest run` (the whole suite, as CI runs
  it) — 194 files, 4200 tests, all passing at `main` `d1bb07b`.
- `npx next lint` — no warnings or errors.
- Native field counts per form (`listNativeFields`): initial-general 93,
  initial-cac-supplement 195, initial-cadac-aadc-supplement 195, initial-cprs 114,
  initial-ccs 196, initial-ccjp 186, initial-cps 296, each recert packet 137,
  board-member 23, ceu-workshop 57, testing-special-accommodations 34. All are
  below the 800-annotation cap in `sanitizeAnnotations`, so that cap cannot
  silently drop an answer.
