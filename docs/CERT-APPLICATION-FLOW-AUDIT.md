# Certification application flow — code audit and test script

**Audited:** 2026-12-12, against `main` at `ded1ceb`.
**Corrected:** 2026-12-12, against `main` at `d1bb07b`. Five PRs merged after
it was first written. *This block is the record of that pass; where the pass
below supersedes one of its statements, the statement says so.*

- **#215** fixed the silent-write half of **D1**, which had been the most severe
  finding. D1 now records the fix and what survives it, and ~~**D2 is the worst
  live defect**~~ — **superseded:** #255 fixed D2 as well; see the head of §2 for
  what to read first now.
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
  **Superseded in one respect:** that thread runs on migration **076**, which is
  measured as not applied, so none of it works on production yet (§0.3). Read
  this bullet as what the repository can do, not as what the deployed portal
  does.

**Re-pointed:** 2026-12-12, against `main` at `6880039`. Every file:line in this
document was re-read at that commit and corrected where it had drifted, and the
defect list was re-decided one entry at a time. Eleven PRs merged between
`d1bb07b` and `6880039`; five of them change what this document says:

- **#255** (branch `claude/packet-autosave`) **fixed D2.** The packet saves
  itself four seconds after the member stops typing, and warns them on leaving.
  D2's premise — "no autosave exists" — is simply no longer true, so the entry
  now records the fix and the four fields its snapshot does not watch. §1 step 5
  and §3.5 were rewritten around it.
- **#252** **fixed D11.** `sign/application/[token]/page.tsx` binds its read
  error and 404s only when the read succeeded and genuinely found no row.
- **#256** fixed the serious half of **D12**: `?application=<id>` now opens that
  packet or nothing, never a different one. The `.limit(5)` draft-reuse window
  is untouched, so D12 is **changed**, not closed.
- **#253** changed how `/admin/applications` excludes drafts — `.or(...)` rather
  than `.neq(...)`, so a row with a null status is no longer dropped — which
  makes step 13's caveat wrong as it was written, and adds `status === null` to
  the Application Status condition **D4** turns on.
- **#251** rewrote `portal-sidebar.tsx` and shifted all three citations into it
  (§0.1, §0.2, §3.1).

#254, #257, #258, #259 and #260 touch no file cited in §1 or §2; #260, and #261
to #263 which merged while this pass was being gated, are recorded in **§5** so
nobody has to re-measure them. #248 was the previous pass on this document.

**Where the thirteen defects stand at `6880039`.** Six are no longer what the
first pass described, which is the whole reason for this pass: a tester who
finds three "defects" already fixed stops believing the other ten.

| | Verdict | One line |
| --- | --- | --- |
| D1 | **half fixed** | the silent write is gone (#215); the reviewer note still cannot be written where the decision is made |
| D2 | **fixed** | #255. Four fields outside `documents` are still unwatched — in the entry |
| D3 | live | needs migration 075, still unapplied |
| D4 | **changed** | the contradiction is real; the Application Status condition is now `null` or `"submitted"` |
| D5 | live | line numbers corrected |
| D6 | live | a fix is in flight on `claude/application-form-truth` |
| D7 | live | the truncation is server-side, in the action — not in the component |
| D8 | live | unchanged |
| D9 | live | unchanged |
| D10 | **fixed** | #249. The old placeholder survives only inside a comment |
| D11 | **fixed** | #252 |
| D12 | **changed** | #256 fixed the wrong-packet open; the `.limit(5)` reuse window is live |
| D13 | **fixed** | #249, with one new caveat: the thread that replaces the email needs migration 076, which is not applied |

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
| `/account/forms` with no `?workflow=` | exempt, but the page itself redirects to `/account/certification` (`forms/page.tsx:34`), which is gated → `/account/onboarding` |
| `/account/payments?product=…&application=…` | gate → `/account/onboarding` |
| `/account/applications` | gate → `/account/onboarding` |

The sidebar offers a pending member exactly one link, `/account/onboarding`
(`src/components/portal/portal-sidebar.tsx:37`, `RESTRICTED_NAV`), and the
approval banner's
action for `under_review` points at `/contact`
(`src/lib/account-approval.ts:219-232`). A pending member therefore has **no
in-portal route into the application at all**, can complete the packet only if
handed the `?workflow=` URL directly, and then cannot reach the fee or the status
page. The sidebar comment at `portal-sidebar.tsx:18-35` shows this is deliberate,
not an accident — see §3.1.

**Do this:** confirm the test account reads `approved` before you begin. If it
does not, the script below stops at step 1 — `/account/apply` is itself gated, so
the gate fires before the redirect in that step ever runs.

### 0.2 `NEXT_PUBLIC_PAYMENTS_ENABLED` decides whether steps 9–12 exist

`src/lib/feature-flags.ts:18` — `paymentsEnabled = process.env.NEXT_PUBLIC_PAYMENTS_ENABLED !== "false"`.
`.env.example:16` ships `false`. The live Vercel value is **UNKNOWN** from the
repo.

If it is `false`: the workspace renders `PaymentsPausedNotice` instead of the fee
links (`digital-application-workspace.tsx:541`), `/account/payments` disappears
from the sidebar (`portal-sidebar.tsx:16`, `PAID_ONLY_HREFS`), and `/api/stripe/checkout` answers
`503 payments_paused` (`checkout/route.ts:146`). The application then stays at
`submitted` forever, because only the Stripe webhook moves it to `under_review`
(`src/lib/checkout-settle.ts:332-341`). Steps 9–12 become "not applicable" and an
admin has to advance the status by hand — which triggers defect **D4**.

### 0.3 Migrations 074, 075, 076 and 077 are **not applied**

`APPLY-PENDING-MIGRATIONS.sql:52-53` records a measured, read-only check against
the live project on 2026-12-12: `checkout_reservations` answers **404**, i.e.
migration 075 has not run. `src/lib/checkout-reservation.ts:160-165` detects the
missing table and returns `unavailable`, so checkout proceeds with no
one-session-per-record guard — deliberately, so nobody is blocked from paying.

Consequence for step 11 (abandon Stripe and come back): see defect **D3**.

The measured status of every migration is the list in
`APPLY-PENDING-MIGRATIONS.sql:44-61` and `:125-143`. In short: **applied** — 055,
057, 058's one column, 059 to 066, 068, 070, 071's tables, 072's table, 073;
**not applied** — 074, 075, 076, 077; **unknown** — 058's CHECK constraints
(§0.4), the indexes 056 and 074 add, and the seed rows of 071 and 072. There is
no 067 and no 069.

Two of those need a word on provenance. 074 and 075 are recorded in this
document as not applied on the owner's own measurement of 2026-12-12; the
repository can only get as far as "the index cannot be read" for 074
(`APPLY-PENDING-MIGRATIONS.sql:140`) and a measured 404 for 075's table
(`:53`). 076 and 077 postdate the probe and are new in this repository, so
production cannot hold them (`:142`, `:143`).

Migration **078** (`handle_new_user`'s `search_path`, #262) landed after this
pass began and is unapplied for the same reason. It is security hardening, not a
feature: its own catalogue entry records that "no part of the portal waits on
it" and that it may be run at any time (`:7-11`). Nothing in this flow reads it,
and it changes no step or defect below — see §5.3.

**Migration 076 matters more now than when this was written.** It creates
`application_messages`, and it is not applied
(`APPLY-PENDING-MIGRATIONS.sql:142`). When the first pass noted it, nothing in
this flow read it. That is no longer true: #244 and #250 built the member's end
and the administrator's end of a per-application message thread on it, and this
document now leans on that thread twice — as what narrows **D1** (a reviewer can
tell the member why from the page they reject on) and as the answer to **D13**
(somewhere to ask, given that no email is sent). **Neither is available on
production until 076 is run.**

It fails honestly rather than badly: every read and write in
`src/lib/application-threads-server.ts` binds its error and returns
`{ ok: false, error }` (`:105`, `:153`, `:170`, `:230`), so the thread renders
its load-error notice instead of an empty conversation — see §1 step 14. Nobody
is told a message was delivered when it was not. But do not plan tomorrow's run
around the thread, and do not read "the reviewer can now explain a rejection in
the thread" as a thing production can do today.

Migration **077** (`testing_registration_drafts`) is unapplied too (`:143`).
Nothing in this flow reads it; it is listed only so the set is complete.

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
2. `APPLY-PENDING-MIGRATIONS.sql:59-61` states that 058's CHECK constraints
   **could not be verified** against production — PostgREST exposes no
   `pg_constraint`, so only the one column 058 adds was visible. Status:
   "column APPLIED; constraints unknown"
   (`APPLY-PENDING-MIGRATIONS.sql:126`).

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

**Since #255 the packet also answers this question on its own, four seconds
after you type.** The autosave writes the same row with the same
`status: "draft"`, so a constraint that rejects a draft rejects it too — and the
sticky footer then reads "We have not managed to save your answers
automatically. Nothing you have typed is lost — press Save draft, and tell ABCAC
if it will not save." (`AUTOSAVE_FAILED`, `src/lib/packet-autosave.ts:69-71`).
If that line appears on the first field you fill in, stop: it is this, and
pressing Save draft will fail the same way, with the sentence at
`forms/actions.ts:191`. The autosave is a faster probe than the button, but it
proves exactly the same thing, so the table above still decides what to do.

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
**Status:** **PASS**. `forms/page.tsx:26-34` resolves the workflow,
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
(`digital-application-workspace.tsx:290-296`). Once confirmed the card turns
green and the page jumps you to form 2 (`:300`).
**Status:** **PASS**, with one thing to know: the required-field check runs only
when you press Confirm, and only for the applicant's own sections — sections
marked `signerSection` are excluded (`native-form-schemas.ts:438-446`), because
an invited signer fills those.

### Step 5 — Watch it save itself, then press **Save draft** and reload
**What to do:** type into one field and then stop touching the keyboard for five
seconds. **Expect:** the sticky footer says "Saving your answers…" and then
"Your answers are saved." without you pressing anything (#255). Then press
**Save draft** for the explicit version: green "Draft saved at 9:41 PM. You can
safely leave and return later." and the same text in the footer. After F5,
everything you typed is still there and form 1 is still confirmed.
**Status:** **PASS** for everything typed, confirmed and uploaded.

**The autosave, in one paragraph.** Four seconds after the last change, and at
most once every twenty seconds, the workspace calls the same
`saveDigitalApplication` the button calls, with the literal `status: "draft"`
(`digital-application-workspace.tsx:153-183`, `:185-214`). Every rule about
whether a write is due is a pure function in `src/lib/packet-autosave.ts`:
never on a packet past `draft`, never on a packet nobody has typed in, never
while another save is in flight or the member is pressing something, never when
the snapshot is unchanged, and not inside the twenty-second floor
(`autosaveDecision`, `:158-168`). It reports "Your answers are saved." only
after the action returned a row id, and a failure says so quietly in the footer
rather than interrupting the member — nothing typed is lost either way, because
it is all still in React state and Save draft still works.

Precisely what is persisted, where, and when — note that "when" is now
**autosave, Save draft or Submit**, not Save draft alone:

| What | Where | When |
| --- | --- | --- |
| every field value | `applications.member_notes` — a JSON `DigitalApplicationDetails` blob, `documents[].annotations[]`, keyed by `fieldId` | on autosave, Save draft or Submit |
| per-form confirmation | same blob, `documents[].completed` / `completedAt` | same |
| digital vs paper | same blob, `submissionMode` | written by every save, but a change to it does not itself trigger an autosave — see below |
| uploaded paper packet | same blob, `paperDocumentPath` / `paperFileName`; the file itself in Storage `member-documents`; a row in `documents` | the file and the `documents` row at upload time; the path and name on the next save, and attaching one does not itself trigger an autosave — see below |
| save timestamp | same blob, `savedAt` | every write |
| status | `applications.status` — `draft` or `submitted` | every write |
| submitted date | `applications.submitted_at` — null for a draft | on Submit |
| attestation | `applications.attested` / `attested_at` — only for a submitted digital packet | on Submit |
| typed signature | `applications.signature_name` — the first applicant signature annotation's value | every write |
| linked exam pre-registration | `applications.testing_request_id` — testing workflow only, ownership re-checked server-side | every write |

The row it lands on: an explicit `id` wins; otherwise the member's newest
existing **draft** for the same `app_type`/`cert_type` that already holds a
digital packet is **reused**, and an insert happens only when there is no such
draft (`forms/actions.ts:135-168`). Two drafts for one workflow would both carry
`submitted_at = null` and `applications` has no `created_at`, so `savedAt` inside
the blob is the only tiebreaker when the page reopens one
(`digital-packet-rows.ts:48-59`).

**What a reload loses:** three things, none of them a field value.

1. **Up to four seconds of typing**, and before #255 it was everything typed
   since the last Save draft. The window is now the idle wait plus the
   twenty-second floor, and a member who tries to leave with anything unsaved
   gets the browser's own "are you sure" dialog
   (`digital-application-workspace.tsx:219-229`). What is still lost outright is
   a change to one of the four fields the snapshot does not watch — see **D2**,
   which is where the remainder of this now lives.
2. **Which form you were on.** `activeFormKey` resets to the first form
   (`:110`). Cosmetic.
3. **The "Typed signature name" helper box** in the PDF editor
   (`digital-pdf-editor.tsx:197`), because `signatureName` starts empty
   (`digital-application-workspace.tsx:111`). In practice invisible: every form has a native schema, so the PDF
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
(`digital-application-workspace.tsx:380`). Cosmetic.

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
client's Confirm button (`digital-application-workspace.tsx:285-301`), so the
server trusts the `completed` flag the browser sends. See defect **D8**.
**Also written on submit:** an internal `member_tasks` row ("Review CAC Initial
Certification", `visible_to_member: false`) and a best-effort ClickUp task
(`forms/actions.ts:194-209`).

### Step 8 — Check what the member is told when the packet is *not* complete
**What to do:** before step 7, with one form unconfirmed, read the sticky footer.
**Expect:** "1 of 2 required forms confirmed" and below it "Complete and confirm
every form before submitting." Submit stays disabled.
**Status:** **PASS** — the message is true and the button matches it.
**One unexplained behaviour to watch for:** go back to a confirmed form and
change a single character. `setActiveAnnotations`
(`digital-application-workspace.tsx:281-283`) silently sets `completed: false`,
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
(`checkout-settle.ts:332-341`), writes the member an in-app notification, stamps
the Stripe session on the row and releases the reservation.

### Step 11 — Abandon Stripe Checkout and come back
**What to do:** open a fee, reach Stripe, press Stripe's back arrow without
paying. Then press the same fee button again.
**Expect (what the code does today):** Stripe's cancel URL is
`${siteUrl}/account/applications` for an application fee
(`checkout/route.ts:470`; the path itself is chosen at `:454-463`), so you land on
**Application Status**, not the payments page. The application is still `submitted`, the fee still reads "Not
recorded", and the three pay buttons are offered again
(`applications/page.tsx:215-225`).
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
`src/components/account/applications-status-chip.tsx:7-13` — note the
`account/` segment, which the first pass left out of the path.
A null status falls back to stage 0 and the chip label "Submitted", which is
wrong for a row that was never submitted — but nothing in this flow writes a null
status, so you should not see it.
**Two tiles to distrust:** "Documents on file" is the member's **account-wide**
document count repeated on every card (defect **D9**), and the fee tile reads
"Could not check" rather than "Not recorded" when the payment read fails
(`:179-194`, the test at `:188-192`) — correct, and worth seeing work.

### Step 13 — Admin: find the packet in the review queue
**URL:** `/admin/applications` (staff/admin account)
**Expect:** a paged table. Member name (a link, for digital packets), Type,
Cert / request details with "CAC Initial Certification · Digital · N mark(s)",
Signed, Fee (**Fee paid** / **Unpaid**), Submitted, and a status dropdown with
Save.
**Since PR #243 there is also a "Stage & history" column** showing the same
three-rung ladder the member sees, plus who moved it and when
(`admin/applications/page.tsx:208`, `:256-266`;
`src/components/admin/application-stage-trail.tsx`). It deliberately refuses to
draw a confident "Submitted" on a status it could not read — worth a look, since
it is the one place in this flow that renders an unreadable state honestly by
design.
**Status:** **PASS**, with two caveats. Drafts are excluded — but **not** with
the `.neq("status","draft")` the first pass recorded. Since #253 the filter is
`.or(APPLICATIONS_NOT_DRAFT_OR)` (`admin/applications/page.tsx:88`, the constant
in `src/lib/application-stages.ts`), because `.neq` silently drops a row whose
status is **null** as well as the drafts, and a null-status application is one
staff most need to see. Both are correct about drafts; only the new one shows a
null. The member's name is a link to the
detail page **only when the packet parses as a digital packet** (`:218`), so a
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
write to the member from here — but that is a conversation, not the
`admin_notes` the member's own page renders under "Note from ABCAC", and the
two are different columns in different tables.
**And the thread needs migration 076, which is not applied (§0.3).** Expect the
thread's load-error notice here rather than a conversation, until the owner runs
it. The notice is honest — `listApplicationThread` binds its error
(`application-threads-server.ts:105`) — but it means the one thing #250 added to
this page does not work on production today.

### Step 15 — Admin: set the status
**What to do:** choose `under_review`, or `approved`, or `rejected`, press
**Save**.
**Expect:** the page refreshes and the dropdown holds the new status.
**Status:** **PASS** on the write itself, since #215 — **BREAKS** only via
**D4** (`under_review` without a payment makes the member's own page contradict
itself).
**What actually happens:** `app-status-control.tsx:44-51` runs the UPDATE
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
`billing-actions.ts:213-238`). Type the note, press **Save review**.
**Expect:** "Review saved." — and, as you type, a live preview headed "The
member sees, under “Note from ABCAC”:" directly under the box
(`member-application-review.tsx:111-123`). The field itself is now labelled
"Note to the member — they read this" (`:101`). That is #249, and it closes
defect **D10**: the label, the placeholder and the preview all say where the
text goes before anybody types into it. The member then sees it as "Note from
ABCAC" on `/account/applications` and in the workspace.
**"Review saved." is now proof, not a guess.** `setApplicationReview` ends with
`.select("id")` and refuses to report success on a zero-row match
(`billing-actions.ts:234-238`), so that sentence means a row changed — see
**D1**.
**Status:** **BREAKS** — defect **D1** only, and for one reason: this page is
not where the decision is made. A reviewer working the queue has no note field
in front of them, so the member is told to read a note nobody wrote.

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
in flight and a non-draft current packet (`forms/page.tsx:154`), and `?new=1`
opens a blank packet only when there is no in-flight packet and no draft to
orphan (`digital-packet-rows.ts:75-105`). After an approval or a rejection both
hold, so you get a genuinely empty workspace and the next Save inserts a new row.

---

## 2. Defect list — numbered as first written, no longer in severity order

**Numbers are frozen; verdicts are not.** This list was authored against `main`
at `ded1ceb` and the numbering never changes, so the walkthrough's references
keep resolving. What changes is each entry's verdict, and five of the thirteen
have now been re-decided twice. Every heading says where it stands at `6880039`;
the table in the header is the same thing on one screen.

**What to read first, now that D1's silent write, D2, D10, D11, D12's serious
half and D13 are addressed.** In order of what can still cost somebody
something:

1. **D3** — a second payable Stripe session. The only live defect that can take
   real money twice, and its fix is a migration nobody has run (§0.3). It needs
   payments to be enabled (§0.2) to bite at all.
2. **D4** — a member paying a fee staff had decided to waive, told by two panels
   on one page that contradict each other. Reachable by hand whenever an admin
   advances a status, which is the normal path while payments are paused.
3. **D1's remainder** — a rejected member told to read a note the reviewer had
   no field to write, and (new at `6880039`) not even a thread to write it in
   until migration 076 is applied.

D5 and D12's remainder need unusual data to reach; D6, D7, D8 and D9 are
truthfulness and polish rather than loss.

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
   (`digital-application-workspace.tsx:243`) both tell them to go and read. This
   is still live, and it is what makes step 17's rejected path read as BREAKS.

   **Narrowed, not closed, by #250.** The detail page now carries the
   application's message thread, so a reviewer who rejects a packet there can
   tell the member why in the same visit. What they still cannot do from that
   page is fill in the field the member's own page points them at: a thread
   message and `admin_notes` are different columns, and the member's "Note from
   ABCAC" block stays empty until somebody opens `/admin/members/[id]`. A
   reviewer who writes only in the thread has told the member, and left the
   page the member was told to read blank.

   **And at `6880039` the narrowing is not available on production at all.** The
   thread needs migration 076, measured as not applied (§0.3), so a reviewer on
   the detail page today has neither the note field nor the thread — they get
   the thread's load-error notice. This remainder is therefore wider than the
   previous pass recorded, not narrower.
2. **`ensureNotification`'s result is still discarded**
   (`app-status-control.tsx:52-56`), so a failed notification insert is silent.
   Much less serious now that the status write is verified first: the decision is
   genuinely recorded, and the member sees it on Application Status regardless —
   they just may not get the notification.

**Fix shape for what is left:** put the reviewer note next to the status control
in the queue, and surface `ensureNotification`'s `notified` result.

### D2 — ~~Nothing is saved until the member presses Save draft~~ — FIXED in #255; four fields are still unwatched
`src/components/digital-application-workspace.tsx:131-229`, `src/lib/packet-autosave.ts`

**Status: fixed.** As written this was the worst live defect in the flow: 93
fields of the General Application, or 195 of the CAC Supplemental, lost to a
closed tab, a session timeout or a back button, because `documents` was React
state and the only writes were `save("draft")` and `save("submitted")` from the
two footer buttons. There was no interval, no debounce and no `beforeunload`
handler, and the reassurance "You can safely leave and return later" was shown
only *after* a save — a member who had not saved was told nothing.

**What the code does now** (PR #255, branch `claude/packet-autosave`):

- Four seconds after the last change, and at most once every twenty seconds, the
  workspace calls the same `saveDigitalApplication` the button calls
  (`digital-application-workspace.tsx:153-183` for the write, `:185-214` for the
  timer). The floor reschedules itself, so a member who types steadily is
  delayed rather than refused forever (`:205-207`).
- Every rule is a pure function in `src/lib/packet-autosave.ts:158-168`, with
  tests in `tests/packet-autosave.test.ts` that pin them in **both** directions
  — a decision function that said no to everything would look just as green as a
  correct one. The rules: never past `draft`; never on a packet nobody has typed
  in (or opening the page would file an empty application for every visitor);
  never while another save is in flight (the first save has no id, so two racing
  saves create two rows); never over an explicit action; only when the snapshot
  actually changed; not inside the floor.
- The status written is the **literal** `"draft"` (`:165`), not the `status`
  state. Reusing the state would have let an autosave un-submit an application
  ABCAC was already reviewing — a worse defect than the one being fixed.
- "Your answers are saved." appears only after the action returned a row id
  (`:172-182`), and `saveDigitalApplication` proves that with
  `.select("id").single()`, treating a missing id as a failure
  (`forms/actions.ts:184-192`). A failed autosave sets no error banner — the
  member may be mid-sentence and nothing is lost — and says so quietly in the
  footer instead (`AUTOSAVE_FAILED`, `packet-autosave.ts:69-71`).
- A member who navigates away with anything unsaved gets the browser's own
  warning (`:219-229`), raised only while the packet is still theirs to edit.

**What is still unwatched, and worth knowing tomorrow.** The snapshot that both
the autosave and the leave-warning compare is `packetSnapshot(documents)`
(`packet-autosave.ts:87`) — the answers and the per-form confirmations, and
nothing else. `saveDigitalApplication` writes four more things from this page:
`submissionMode`, `paperDocumentPath`, `paperFileName` and `testingRequestId`
(`forms/actions.ts:118-125`, `:182`). A change to one of those on its own is
therefore a change **no autosave fires for and the leave-warning cannot see**:

1. **An attached paper packet.** Upload the completed packet and close the tab:
   the file is in Storage and a `documents` row exists, but the application row
   never references it, no autosave fires and no warning appears. That is §3.5,
   and the autosave did not close it. `paperPath` and `paperName` *are* in the
   effect's dependency list (`:214`), so a tick is duly scheduled — and then
   refused `"unchanged"`, because the snapshot cannot see them.
2. **The Digital/Paper toggle** and **the linked exam pre-registration** on
   `testing:accommodations`, which are not even in that dependency list.

Separately, `inviteSigner` sets `busy` *after* its first save rather than before
it (`:364-374`), so an autosave tick during that save is not held off by rule 4.
Both calls would be made with no id and the server would create a row for each.
It takes an invite on a never-yet-saved packet inside a four-second window, so it
is unlikely — but it is the exact race rule 3 exists to prevent.

**Fix shape for what is left:** widen the snapshot to everything the save
writes, add `mode` and `testingRequestId` to the effect's dependencies, and set
`busy` before `inviteSigner`'s save rather than after it. `beforeunload` is also
never delivered by iOS Safari, so a `visibilitychange`-to-hidden flush would be
the phone's version of the same backstop. No schema change and no migration.

### D3 — Abandoning Stripe and retrying opens a second payable session — STILL LIVE
`src/app/api/stripe/checkout/route.ts:364-375`, `src/lib/checkout-reservation.ts:160-165`

**What the member experiences:** two live Stripe Checkout sessions for one
application fee, each payable for 24 hours, with nothing on screen saying one is
already open. If both are paid, ABCAC takes the money twice and a human has to
refund it.

**Why:** the one-session guard needs `checkout_reservations`, and migration 075
is **not applied** (`APPLY-PENDING-MIGRATIONS.sql:52-53`, measured). The guard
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

### D4 — `under_review` without a payment makes two pages contradict each other and the member — STILL LIVE, restated
`src/components/digital-application-workspace.tsx:235-241`, `src/app/(portal)/account/applications/page.tsx:215`

**What the member experiences:** on one page, "ABCAC is reviewing your packet —
**Your fee is recorded** and staff are working through your application"; on the
same page, lower down, "**Final step: pay your fee**"; and on Application Status,
no fee buttons at all.

**Why:** `awaitingFee` is `locked && !decided && !feePaid && …`
(`digital-application-workspace.tsx:235-236`), and `decided` is only `approved`
or `rejected` — so `under_review` with no paid `payment_submission` satisfies it,
and both the stage copy (`:241`) and the fee panel (`:542`) render.

Application Status disagrees, and since #253 the condition there is **not** the
`status === "submitted"` the first pass recorded: it is
`(a.status === null || a.status === "submitted")`
(`applications/page.tsx:215`, and `:212` for the payments-paused variant). The
widening to `null` does nothing for this defect — `under_review` is still
excluded, so the two pages still disagree about exactly the status that provokes
the contradiction — but anyone re-checking the line will not find the `===` the
old text promised. This happens whenever an admin advances the status by hand,
which is the normal path when payments are paused (§0.2), or when a fee is
waived.

A member who believes the "Final step" panel can still pay — the checkout route
accepts `submitted` **and** `under_review` (`checkout/route.ts:332-334`) — so they
may pay a fee staff had decided to waive.

**Fix shape:** make `under_review`'s copy conditional on `feePaid`, and make the
two pages agree on which statuses may still show the fee.

### D5 — A legacy `initial_certification` packet cannot pay its fee, and the message is false — STILL LIVE
`src/app/(portal)/account/payments/page.tsx:68`, `src/app/api/stripe/checkout/route.ts:328-330`, `src/app/(admin)/admin/applications/page.tsx:249`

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
seven lines above includes it (`admin/applications/page.tsx:242`).

**How likely tomorrow:** low for a packet created by this flow, because
`saveDigitalApplication` always writes `app_type: workflow.appType` = `"initial"`
on both insert and update (`forms/actions.ts:172`). It bites imported and
staff-created rows — i.e. the 260 real certifications' history, not the test.

**Fix shape:** compare with `appTypeAliases(expectedType).includes(...)` in all
three places.

### D6 — Editing a confirmed form silently un-confirms it — STILL LIVE
`src/components/digital-application-workspace.tsx:281-283`

**What the member experiences:** with both forms confirmed and Submit enabled,
correcting one character in form 1 disables Submit again. The card flips to "Still
needs your attention" and the counter drops from "2 of 2" to "1 of 2". No message
explains it, and if they are looking at the footer rather than the cards, the
Submit button simply stops working.

**Why:** `setActiveAnnotations` writes `completed: false, completedAt: null` on
every annotation change. That is the right rule — a changed form should be
re-confirmed — but it is applied with no feedback.

**Fix shape:** one line of copy when a confirmed form is re-opened by an edit.
**A fix is in flight** on branch `claude/application-form-truth`, together with
D7 and D10's remainder; this entry was re-checked and left alone on purpose.

### D7 — A long answer is truncated at 2000 characters with no warning — STILL LIVE
`src/app/(portal)/account/forms/actions.ts:71`

**What the member experiences:** a narrative typed into one of the `textarea`
fields is silently cut at 2000 characters on save. The browser shows no limit, no
counter and no error; the text is simply shorter when the page comes back.

**Why:** `sanitizeAnnotations` applies `clean(annotation.value, 2000)`
(`forms/actions.ts:71`), and `clean` is `String(...).trim().slice(0, max)`
(`:53-55`). The `<textarea>` in `native-form-editor.tsx:114-121` carries no
`maxLength`.

**Where the truncation is NOT.** It is **server-side, in the action** — the only
`2000` in this flow's client code is absent: grep
`digital-application-workspace.tsx` and you will not find the number, which is
exactly why this is silent. Nothing between the member's keyboard and the server
knows there is a limit, so there is nothing to show them. Re-checked at
`6880039`: the single occurrence in the save path is `forms/actions.ts:71`,
unchanged.

**Fix shape:** mirror the limit in the input with a character counter, or raise it
and bound it where the member can see it. `REVIEW_REASON_MAX`
(`src/lib/review-decision.ts:54`) is the precedent for a stated, shared bound.
**A fix is in flight** on branch `claude/application-form-truth`.

### D8 — The server trusts the browser's "this form is complete" flag — STILL LIVE
`src/app/(portal)/account/forms/actions.ts:93-95`, `src/lib/digital-form-progress.ts:11-16`

**What the member experiences:** nothing, if they use the UI. The required-field
check runs only in `toggleActiveFormComplete`
(`digital-application-workspace.tsx:285-301`); `isDigitalPacketComplete` asks only
for `completed === true` plus one non-empty value anywhere in the form. A packet
submitted with `completed: true` set directly reaches staff missing required
answers, and `/admin/applications` counts "N mark(s)" without checking which.

**Severity:** low for a member walking the UI; it matters as a review-queue data
quality guarantee. Worth knowing before anyone claims the server enforces
completeness.

**Fix shape:** run `missingRequiredNativeFields` server-side in
`saveDigitalApplication` for `status === "submitted"`.

### D9 — "Documents on file" is an account-wide count shown per application — STILL LIVE
`src/app/(portal)/account/applications/page.tsx:107`, `:196`

**What the member experiences:** with three applications, every card claims the
same document count — their whole account's — under a heading that reads as "for
this application".

**Why:** one `documents` count for the member, keyed to nothing
(`.eq("member_id", uid)` only), rendered inside the per-application loop. The
`documents` table has had a `request_id` since migration 061, but nothing links a
document to an application here.

**Fix shape:** relabel the tile, or count per application.

### D10 — ~~A field labelled "Internal review notes" is published to the member~~ — FIXED in #249, re-verified at `6880039`
`src/components/admin/member-application-review.tsx:101`, `src/app/(portal)/account/applications/page.tsx:207`

**What it was:** whatever staff typed as an internal note went to the member
verbatim, under the heading "**Note from ABCAC**" — on Application Status and in
the workspace (`digital-application-workspace.tsx:457`). The admin control's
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
`digital-application-workspace.tsx:457` are unchanged, which is what makes the
preview's wording true. `tests/application-notes-copy-truth.test.ts` fails if the
old label, the old placeholder or a static preview comes back.

**If you grep for the old placeholder you will find it — read where.** At
`6880039` the string "Internal review notes" survives in exactly one place in
that component: **inside the doc comment** at
`member-application-review.tsx:30`, which narrates the defect it used to be. The
live placeholder is at `:109` and reads "What you want this member to read about
their application". `tests/application-notes-copy-truth.test.ts:63-64` pins
precisely this distinction — the phrase must be present in the raw file and
absent once comments are blanked — so a grep hit on it is the test working, not
the defect returning. This is the one thing in the document most likely to be
mis-re-checked, which is why it is written down.

**What did not change:** the column. `applications.admin_notes` still has exactly
one writer (`member-application-review.tsx` → `billing-actions.ts:231`) and is
still shown to the member. The defect was that nobody was told; it is now
labelled, previewed and tested.

### D11 — ~~A failed read tells a supervisor their invitation does not exist~~ — FIXED in #252
`src/app/sign/application/[token]/page.tsx:34-49`, `:78-87`

**What it was:** a supervisor following a live invitation got a bare 404 when the
database read failed — no explanation, nothing to retry — while the member's
portal went on showing the invitation as live. The read was
`const { data: request } = await admin.from(...)`, and supabase-js **resolves** a
failed query, so an unreachable database, a timeout or a schema change all
arrived as `data: null`: the same shape as a token matching nothing. `notFound()`
fired on both. The repo already had the helper that keeps the two apart —
`signerRequestLookup` in `src/lib/signer-invitation.ts`, used by Withdraw and
Resend — and this page was the last caller still dropping the error.

**What the code says now.** The read binds `requestError`
(`page.tsx:34-38`), and a bound error renders a warning page built from
`SIGNER_PAGE_UNREADABLE_TITLE` / `SIGNER_PAGE_UNREADABLE_BODY` while the
provider's own words go to the server log through `logAndMask` (`:39-47`).
`notFound()` is now reached only on the line after that, with the comment "Only
now does an absent row mean the link is not real." (`:48-49`). The second half of
the old entry is fixed too: the `invited → opened` stamp binds and logs its error
(`:78-87`), with a note on why it must not block the signer — "`opened_at` is
what tells the member their invitation was received, and a silently lost stamp
makes a delivered invitation look ignored".

A third case was added in the same pass that this entry never raised: a genuine
invitation whose `form_key` this build does not carry used to 404 as well, and
now renders `SIGNER_PAGE_FORM_MISSING_*` instead (`:66-77`).

**Nothing is left.** Re-checked line by line at `6880039`.

### D12 — ~~`?application=<id>` can silently open a different packet~~ — FIXED in #256; the `.limit(5)` reuse window survives
`src/app/(portal)/account/forms/page.tsx:62-96`, `src/lib/digital-packet-rows.ts:75-105`

**What it was:** clicking "View packet" on Application Status could open a
different packet than the one clicked, with no notice. The forms page read at
most 10 rows for the workflow and `choosePacket` fell back to
`draft ?? inFlight ?? candidates[0]` when the requested id was not in that
window — so the member could type a whole application into the wrong record with
the id they asked for still in the address bar.

**What the code says now.** Two changes, and they cover the two halves:

1. **The id is read on its own terms** when the bounded list did not already
   carry it (`forms/page.tsx:74-84`), with `member_id`, `app_type` and
   `cert_type` all pinned — which is what makes a guessed id answer "not found"
   rather than open somebody else's packet. A failed read of it is kept separate
   from an absent one (`:88`), because "we have no application with that
   reference" to a member whose packet is sitting there is the same lie in a
   politer form.
2. **The fallback is gone.** `choosePacket` returns `requestedMissing` and
   `packet: null` when the requested id cannot be produced
   (`digital-packet-rows.ts:103-104`), and the page then renders an explanation
   and opens nothing (`forms/page.tsx:92-96`). The function's own comment now
   records why: "Opening nothing and saying why is the only honest answer."

**What survives, at the original severity — low.** The draft-reuse lookup inside
`saveDigitalApplication` still reads at most five rows
(`forms/actions.ts:152-159`, `.limit(5)` on `status = 'draft'`), so a member with
more than five draft rows for one workflow can still get a **duplicate insert**
instead of a reuse. That is the second paragraph of the old entry, untouched by
#256, and it is still silent when it happens. It needs an unusual number of
drafts for one workflow to reach; nothing in §1 produces them.

**Fix shape for what is left:** order that lookup the way the page's own list is
ordered and bound it the same way, or drop the bound and key it on the newest
`savedAt` as `draftsNewestFirst` already does.

### D13 — ~~"Members are emailed on changes" is false~~ — FIXED in #249; the thread that replaces the email needs migration 076
`src/app/(admin)/admin/applications/page.tsx:196`, `src/components/digital-application-workspace.tsx:241`

**What it was:** staff believed the member had been emailed and did not follow
up. Nothing emails an application status change — `ensureNotification` writes a
row in `notifications` and nothing else (`notification-events.ts:188-213`), and
migration 005's trigger calls `notify_events()`, which no-ops while the Vault
secrets are unset (stated at `app-status-control.tsx:19-23` and
`notification-events.ts:12-16`). The only emails in this flow are the signer
invitation and the Stripe receipt. The member-facing copy made the same promise:
"You will be notified here and by email when there is a decision"
(`digital-application-workspace.tsx:130`).

It had also survived an edit to its own line: PR #243 extended the staff
sentence and kept the false clause in the middle of it, which is harder to
notice than a sentence nobody has touched.

**What the code says now.** The staff sentence at `admin/applications/page.tsx:196`
reads "Update certification and recertification application status. A change
shows up in the member's portal straight away; no email is sent, so tell them
yourself if it is urgent. The stage column shows the same ordered stages the
member sees on their own Application Status page." The member sentence at
`digital-application-workspace.tsx:241` reads "The decision appears on this page
and in your notifications — check back here rather than waiting for an email."
`tests/application-notes-copy-truth.test.ts` fails if either promise returns, and
reads both files through a comment-blanking helper so a sentence that exists only
in a comment cannot make it pass.

**What this does not do:** it does not send the email. Both sentences are now
true about a system that notifies in the portal only. If the owner wants the
email, that is new work (§4 lists the SMTP/Resend settings it depends on), and
the two sentences are what would have to change back.

**Where a member asks instead — once migration 076 is applied.** With no email,
a member who has a question needs somewhere to ask it. #244 added a thread tied
to the application itself
(`src/app/(portal)/account/applications/[id]/page.tsx`, migration 076), and the
administrator answers it from the same page they review it on. That is the
replacement for the email that was never sent, not an addition to it.

**At `6880039` that replacement does not exist on production.** Migration 076 is
measured as not applied (§0.3), so both ends of the thread render their
load-error notice rather than a conversation. The copy fixed by #249 stays true
either way — it promises nothing but the portal — but the sentence "tell them
yourself if it is urgent" is, today, the entire mechanism. Treat the thread as
pending, not available, until the owner runs 076.

---

## 3. Needs a decision

**3.1 — Should a member whose registration is still pending be able to start a
certification packet?**
Today the answer is half-yes and the halves do not meet.
`/account/forms` is exempt from the approval gate so the packet can be filled in,
but `/account/certification` (the only way to choose a credential),
`/account/payments` and `/account/applications` are all gated, and the sidebar
offers a pending member nothing but onboarding. The sidebar's own comment
(`portal-sidebar.tsx:18-35`) says this is deliberate — "A member who needs one of
them before approval still has the link ABCAC sent them" — and
`CHECKOUT_ENFORCES_APPROVAL` (`account-approval.ts:78-89`) records that
`/api/stripe/checkout` never reads `account_status` at all, so a pending account
that reaches a payable page **can** pay. Either the exemption should go, or
`/account/certification` should join it. As it stands, three public-site buttons
link to bare `/account/forms`
(`initial-certification/page.tsx:403`, `:471`, `certification-renewal/page.tsx:304`)
and that page immediately redirects to the gated hub (`forms/page.tsx:34`) — so
the exemption is defeated for anyone who arrives without a `?workflow=`.

**3.2 — Who may write the reviewer note, and where?**
The decision is made on `/admin/applications`; the note the member is told to read
can only be written on `/admin/members/<id>`. Either the queue gets a note field
or the member-facing copy should stop promising one. **Still open at `6880039`,
and now the only open half:** the sub-question "is that note internal or
member-facing?" was answered by #249 — it is member-facing, and the control says
so and previews it (D10). What is left is purely *where* it can be written. The
thread #250 added to the detail page is not an answer to this while migration
076 is unapplied (§0.3), and would not be an answer afterwards either: a thread
message and `admin_notes` are different columns.

**3.3 — Should an application be payable while it is `under_review`?**
`checkout/route.ts:332-334` allows it, which is what lets a member pay after staff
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
`uploadPaper` (`digital-application-workspace.tsx:317-342`) puts the file in
Storage and a row in `documents` immediately, but the packet only references it
after a Save. A member who uploads and then closes the tab has an orphan file and
an orphan `documents` row, and must re-upload. The message does say "Save or
submit when ready" — but the save is what matters and nothing enforces it.
**The autosave did not close this.** #255 watches `documents` only, so an
attached paper packet is the one thing on this page that can change without any
autosave firing and without the leave-warning appearing — see the second half of
**D2**. A member in Paper mode who uploads and closes the tab is in exactly the
position D2 described, at `6880039`.

**3.6 — Is 2000 characters the right bound for a form answer (D7)?**
And should the limit be visible? The bound lives only in the server action
(`forms/actions.ts:71`); nothing the member can see knows it exists.

---

## 4. What this audit could not verify from the code

1. **Whether migration 058's CHECK constraints are live.** The one fact that
   decides whether an initial packet can be saved at all.
   `APPLY-PENDING-MIGRATIONS.sql:59-61` states they could not be read from
   production, and `058…sql:7` records `app_type = 'initial'` being rejected on
   December 11. §0.4 gives the one-minute check.
2. **Whether migrations 056 and 074's indexes are live.** Both add indexes,
   which PostgREST does not expose (`APPLY-PENDING-MIGRATIONS.sql:60`). They are
   the database half of the double-charge protection in D3. The repository
   itself can say no more than that (`:140`); the owner's measurement of
   2026-12-12 puts 074 in the not-applied list, which §0.3 records as such and
   marks as coming from outside this repository.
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
8. **`docs/05-live-test-results.md`**, cited by `058…sql:4` as the record of the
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

## 5. Verified at `main` `677a505` — changes next to this flow

Five changes were put to this pass for the record. Each was read at `677a505`
before being written down, and each line below cites what was read. Four of the
five are real; the fifth is not on `main` yet, and saying so is the point of
checking.

**They are listed separately because four of them are not in this flow.** §1 is
a script for the certification application; the staff planner, the invoice
automation and the signup trigger are neighbouring code. Nothing here changes a
step or a verdict in §1 or §2 — recorded so that the next person does not have
to re-measure them, and so the header's claim that "#260 touches no file cited
here" is qualified rather than quietly wrong.

**5.1 — The staff planner refuses to plan on a table it could not read (#260).**
`src/lib/assistant/planning-tools.ts`. `gather()` issues six reads in one
`Promise.all` and binds every error (`:580-588`); five of them —  `profiles`,
`certifications`, `ceu_records`, `documents`, `applications` — are collected into
an `unreadable: string[]` with the Postgres text going to `console.error` and
never into a tool result, because the model would read it out to whoever asked
(`:593-604`). `cert_schedules` keeps the separate degraded form #234 gave it
(`scheduleReadFailed`). `create_plan` then answers `plan_unavailable` rather than
building a plan, excluding `profiles` because no step names a field of it
(`:708-715`); `draft_message` answers `draft_unavailable`, and widens its
blockers to the whole list when a plan is requested inside the letter
(`:750-758`). Before this, `?? []` made every failed read look like an empty
table, and ABCAC's signature went on a letter telling a member to do work they
may already have done.

**5.2 — `mark_invoice_paid` tells a failed read from a missing invoice, and
re-checks the Stripe reference it stamps (#261).**
`src/lib/automation/registry.ts:222-282`. The pre-read binds its error and
returns `read_failed` (`:236-237`), distinct from the `not_found` a genuinely
absent row gets (`:239`) — a distinction the rest of the registry still makes
only on the second half (`:87`, `:145`, `:303`, and others). And the staged
`stripeSessionId` is re-validated at execute time through
`isRealStripeReference`, refusing with `bad_args` rather than dropping silently
(`:267-268`), because `stripe_payment_intent` is the column every money surface
reads to tell a Stripe-collected payment from one the office marked by hand, and
a receipt asserting ABCAC collected money nobody collected is the one document
that cannot be taken back. The column is still only written when it is empty
(`:269`).

**5.3 — Migration 078 pins the signup trigger's `search_path` (#262).**
`supabase/migrations/078_handle_new_user_search_path.sql`. **Not applied**, like
074 to 077 — already recorded in §0.3 with its catalogue citation. It is security
hardening rather than a feature, its own entry states that no part of the portal
waits on it, and nothing in this flow reads it.

**5.4 — `checkout-settle` stops writing the empty string into
`invoices.stripe_payment_intent` (#263).** `src/lib/checkout-settle.ts:302-309`.
The column is now set only when the session actually carried an intent. **It was
not a live defect and should not be re-escalated as one:** the same update stamps
a real `stripe_session_id`, and `invoiceSettledThroughStripe` is an OR over the
two columns, so the invoice always read as settled through Stripe and no receipt
or revenue figure was ever wrong — the code says so itself, measured
(`:283-292`). Note for anyone comparing it with 5.2: this value is **not** put
through `isRealStripeReference`, deliberately, because it comes straight back
from the Stripe API and is real by construction, whereas the registry's arrives
on a staged action a dispatcher executes later (`:294-301`). The one citation
this pass had to move for it is the `submitted → under_review` compare-and-set,
now `checkout-settle.ts:332-341` (§0.2 and §1 step 10).

**5.5 — A named, ordered `DRAFT_WINDOW` for the draft-reuse read: NOT ON `main`.**
Put to this pass as landed, and it is not there. At `677a505` there is no
`DRAFT_WINDOW` anywhere under `src/` (`grep -rn DRAFT_WINDOW src/` returns
nothing), and the draft-reuse read in `saveDigitalApplication` is unchanged:
`.eq("status", "draft").limit(5)` with no `.order(...)`
(`forms/actions.ts:152-159`). So the second half of **D12** stands exactly as
that entry describes it — a member with more than five draft rows for one
workflow can still get a duplicate insert instead of a reuse, silently. If that
work is in flight on a branch, this section should be re-read when it merges;
until then, do not treat D12's remainder as closed.

---

## Appendix — verified by running, not by reading

- `npx tsc --noEmit` — clean at `main` `6880039`, and again on the merge with
  `677a505` that this pass was finally gated on (and at `d1bb07b` before both).
- `npx vitest run --dir tests` and `npx vitest run` (the whole suite, as CI runs
  it) — **203 files, 4425 tests at `main` `6880039`**, and **206 files, 4484
  tests on the merge with `677a505`**, all passing. It was 194 files and 4200
  tests at `d1bb07b`; the files between them are #251 to #263,
  `tests/packet-autosave.test.ts` among them. A documentation pass should not
  move these numbers, and it did not — every one of those tests belongs to
  somebody else's PR.
- `npx next lint` — no warnings or errors.
- `npx next build` — 130/130 static pages.
- Native field counts per form (`listNativeFields`): initial-general 93,
  initial-cac-supplement 195, initial-cadac-aadc-supplement 195, initial-cprs 114,
  initial-ccs 196, initial-ccjp 186, initial-cps 296, each recert packet 137,
  board-member 23, ceu-workshop 57, testing-special-accommodations 34. All are
  below the 800-annotation cap in `sanitizeAnnotations`, so that cap cannot
  silently drop an answer.
