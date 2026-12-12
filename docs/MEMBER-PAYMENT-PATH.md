# The member payment path, end to end

> Walked and fixed on **2026-12-12** against the code in this repo (no live
> Stripe call, no email sent — every claim below is from the code, the schema,
> the migrations and the test suite). The owner's stated priority is that "the
> member portal can be used and they can register and pay for testing and ceus
> all the way through and use the rest." This is what a member can actually pay
> for today, which route takes the money, which record it stamps, and what is
> still blocked and on whom.

> **Correction — 2026-12-12, same day.** The **"Completes today?"** column in
> §1 was a statement about **the code in this repository**, and as that it is
> accurate. It was not a statement about the **deployed** database, and it read
> as one — "today" to the owner means the production schema he is about to
> invite members onto. Sixteen migration files numbered above 057 sit on `main`
> (058–066, 068, 070–075; **067 and 069 do not exist** — reserved by streams
> that needed no database change, never used), the owner applies migrations by
> hand, and **for most of them nothing in this repository establishes whether
> they have been run.** Measured against a schema that has not had them, **four**
> of the ten payment types cannot complete — #1, #2, #3 and #10 — and #10 cannot
> even be **created**, because staff can no longer raise an invoice by hand.
> Three more (#4, #5, #7) turn on a live constraint whose definition nobody has
> been able to dump. The column is therefore now **two** columns: what the code does,
> and what the deployed schema allows. **§1.1** gives the row-by-row evidence
> and **§3.1.7** the ranked "which migration first" answer and the reason the
> applied set is genuinely unknown. A member must also be **approved by staff**
> before almost any of this is reachable at all — §3.1.1.
>
> Nothing else was changed. No finding, recommendation, caveat or open question
> in this document has been removed, reworded or softened.

> **The deployed schema has since been MEASURED — 2026-12-12, later the same
> day.** The correction above says the repository establishes nothing about
> which migrations have been run, and that was true when it was written. It is
> no longer. A read-only probe of production's REST schema answered it, and the
> method was calibrated before it was trusted, because here a wrong method
> reads as a wrong answer: a missing column answers 400 (42703), a missing
> table 404 (PGRST205), and a real one 200.
>
> **Applied** — re-running any of them is a no-op: 055, 057, **058's one
> column** (`documents.request_id`), 059, 060, 061, 062 (including the
> `directory_credentials` view), 063, 064, 065, **066, all three CEU columns
> AND the whole `CERT_SCHEDULE_SELECT`**, 068 (both `stripe_session_id`
> columns), 070, 071's tables, 073.
>
> **Not applied: 074, 075, 076, 077, 078.** Those five files are in
> `supabase/migrations/`; it is production that lacks them.
>
> **Still unknown, and not to be guessed:** 058's CHECK constraints — the live
> constraint the correction above says nobody has dumped is still undumped —
> and the seed **rows** of 071/072, because those tables are readable only to
> `authenticated`, the probe used the anon key, and "zero rows" there means
> "invisible to anon", not "empty".
>
> So every "Without 066 …" and "if the pending set is pending" reading below is
> now answerable: for 058 to 073 it is not pending. The ranking in §4 is
> superseded except for 074 and 075. Nothing else in this document has been
> removed, reworded or softened; the five notes this measurement bears on say
> so where they stand.

---

## 1. Every payment type, as a row

Two columns, not one. **Code path** is what this repository does — the original
column, unchanged. **Deployed schema** is whether that path can complete against
a production database that has not had the pending migrations; §1.1 is the
evidence for each cell, and every "unestablished" there is something no file in
this repo can settle.

| # | What the member clicks | Route | Record it stamps | Code path | Deployed schema |
|---|---|---|---|---|---|
| 1 | **Exam registration** — `/account/testing` → "Save & Continue to Payment", or "Complete payment" on a saved request → `/account/testing/checkout` | `POST /api/stripe/checkout` (`testingRequestId`) → `form_type testing_preregistration` | `testing_requests` → `status`/`payment_status` = `paid`, `paid_at`, `stripe_session_id`; plus a `member_tasks` row for staff, a ClickUp task, and one member notification | **Yes** | **No — waits on 059** |
| 2 | **Exam + ABCAC credential** — same form, "Also apply for an ABCAC professional credential" | Same route; adds the certification-only price as a second line item | Same as #1 (one request, two line items) | **Yes** | **No — waits on 059** |
| 3 | **Initial certification packet fee** — `/account/certification` → packet → "pay your fee" → `/account/payments?product=…&application=…` | `POST /api/stripe/checkout` (`applicationId`) → `form_type application_fee` | `applications` → `status` `submitted` → `under_review`, `stripe_session_id`; one member notification | **Yes** | **No — waits on 058** |
| 4 | **Two-year recertification fee** — `/account/renew` (redirects to `/account/certification`) or `/account/renewals` → "Start Renewal" → packet → pay | Same as #3 (`app_type renewal`) | Same as #3 | **Yes** | **Unestablished — 058** |
| 5 | **CEU workshop endorsement** (3 tiers) — `/ceu` or `/account/forms?workflow=ceu:workshop` → packet → pay | Same as #3 (`app_type ceu_workshop`) | Same as #3 | **Yes** | **Unestablished, likely No — 058** |
| 6 | **Annual CEU-provider credential fee** ($500/yr, Stripe **subscription**) — `/ceu` → "Submit Annual Provider Fee", or directly on `/account/payments` | `POST /api/stripe/checkout` (slug only) → `form_type general_payment` | `payments` + `payment_submissions` only — by design, there is no workflow record. Renewals arrive as `invoice.paid` and write a further `payments` row | **Yes**, but see §3.1 | Yes — no pending column on this path |
| 7 | **Certification Sync** ($15 × months) — `/account/certification-sync` → "Submit and pay" / "Pay … securely" | `POST /api/stripe/checkout` (`syncApplicationId`) → `form_type certification_sync` | `applications` (`app_type cert_sync`) → `under_review`, `stripe_session_id`; staff task detail updated | **Yes** | **Unestablished — 058** |
| 8 | **IC&RC reciprocity transfer out of AZ** ($150) — `/account/requests` → Reciprocity form, **or** "Pay $150 fee" on an awaiting-payment request | `POST /api/stripe/checkout` (`reciprocityRequestId`) → `form_type reciprocity_request` | `reciprocity_requests` → `payment_status` = `paid`, `stripe_session_id` | **Yes** — the resume button is new (§2.4) | Yes — its columns are from 017 |
| 9 | **Printed certificate copy** ($25) — `/account/payments` | `POST /api/stripe/checkout` (slug only) → `form_type general_payment` | `payments` + `payment_submissions` only; the print-request automation picks it up | **Yes** (only offered to a member who holds a certification) | Yes — no pending column on this path |
| 10 | **Staff-raised invoice** — `/account/invoices` → "Pay Now" | `POST /api/stripe/invoice-checkout` → `form_type invoice` | `invoices` → `status` = `paid`, `paid_at`, `stripe_payment_intent`, `stripe_session_id` | **Yes** | **No — waits on 058 and 068** |

Nothing in the catalog is unreachable, and nothing reachable fails to check out
**in this repository's code** — that is what the walk established and it still
stands. Against a production schema without the pending migrations it is not
true: #1, #2, #3 and #10 cannot complete, #10 cannot even be created, and #4,
#5 and #7 turn on a live constraint whose contents nobody has dumped. §1.1 is
the evidence.

`/account/ceus` itself **takes no money** — it is the CEU tracker. The two
CEU-related fees are #5 (workshop endorsement, an application fee) and #6 (the
annual provider fee).

### 1.1 The "Deployed schema" column, row by row

Each cell below was checked against the migration files and the code, not
against a live database — **nothing in this repository can read production.**
That is the whole reason three cells read "unestablished" rather than "No".

| Rows | Verdict | What breaks, and where |
|---|---|---|
| **1, 2** — exam registration | **No — 059** | `createTestingRequest` names `azbbhe_reference` in the insert object on **every** save (`src/app/(portal)/account/testing/actions.ts:144`), and that column is added by `059_testing_azbbhe_and_exam_results.sql:24`. PostgREST rejects an insert naming a column it cannot see, so no registration can be saved. The resume path fails too: `/account/testing` selects **eight** of 059's twelve new columns (`page.tsx:25`), so a request that somehow existed could not be listed either. Neither the Checkout route (`route.ts:200`) nor `/account/testing/checkout` (`page.tsx:25`) names a 059 column, so the break is entirely at the creating and listing ends. |
| **3** — initial certification fee | **No — 058** | The live `applications_app_type_check` **rejected `initial`** — 058's own header records that failure (lines 7, 46-47). With no `applications` row the Checkout route refuses the product outright: `productRequiresApplication` (`src/lib/portal-routing.ts:110`) covers every `initial-certification*` slug, and `src/app/api/stripe/checkout/route.ts:323-327` answers `409 application_required`. The fee is unpayable, not merely awkward. |
| **4** — recertification fee | **Unestablished — 058** | `renewal` **was** accepted live on 2026-12-11 (058 header, line 46), and it is the one `app_type` the header reports present in the live table. But the route also requires the application to read `submitted` or `under_review` (`route.ts:332-334`), and 058 §2 says the live `applications_status_check` is **precautionary** — if it predates the draft feature it "would reject every Save draft". Whether `draft` and `submitted` pass live is not established by any file here. |
| **5** — CEU workshop endorsement | **Unestablished, likely No — 058** | Same gate as #3, via `applicationTypeForProduct` → `ceu_workshop` (`portal-routing.ts:106`). **No live write of `ceu_workshop` was ever attempted**, so unlike #3 there is no direct evidence. 058's header is explicit that the live constraint's definition **could not be dumped** (lines 19-25) and that the allowed set is "inferred, not confirmed". An `IN` list narrow enough to reject `initial` very probably rejects `ceu_workshop`, but that is an inference and is recorded here as one. |
| **7** — Certification Sync | **Unestablished — 058** | Same gate, via `app_type cert_sync`. Also never attempted live, and for the same reason not settleable from the files. 058 adds `cert_sync` to the constraint it writes, so applying it closes the question either way. |
| **10** — staff-raised invoice | **No — 058 *and* 068** | **Two** independent breaks. (a) `invoices.invoice_number` is `TEXT UNIQUE NOT NULL` with no default (`001_initial_schema.sql:163`) and both staff-facing creators deliberately stopped computing it — `src/components/admin/create-invoice-form.tsx:34` and `src/lib/assistant/admin-tools.ts:531` insert `member_id + description + amount_cents + status` only. 055 moved generation into a trigger; 058's header concludes 055 **was never applied** (lines 150-159), so there is no trigger to fill the column and the insert fails its own `NOT NULL`. There is then **no invoice for a member to pay**. (b) Even for an invoice raised another way, settling it writes `invoices.stripe_session_id` (`src/lib/checkout-settle.ts:280`), added by `068_checkout_session_linkage.sql:43`. That error is **bound**: `retryable()` (`checkout-settle.ts:140-144`) excludes only unique violations, so a missing column becomes a `failure`, `settleWorkflowRecord` returns it, and the webhook throws `RecordSettlementError` and answers **500** (`src/app/api/stripe/webhook/route.ts:102-108, 477`). **This break is loud, not silent** — Stripe retries while the member has been charged and the invoice still reads as owed. |
| **6, 8, 9** | Yes | No column on these paths comes from a migration above 057 that this repo flags as pending. #8's `reciprocity_requests.payment_status` / `.stripe_session_id` are from `017_reciprocity_requests.sql:33`; #6 and #9 settle no workflow record at all. The standing caveat in §3.1.7 still applies: the applied set is unknown, so "Yes" here means "no pending migration is named on this path", not "proved against production". |

Two further notes on this table, both load-bearing:

- **One blocked row is a staff-side break, not a member-side one.** #10 fails
  first because **staff cannot raise an invoice by hand at all** — the admin
  Create Invoice form and the assistant's `create_invoice` tool both fail. The
  automation registry's own `create_invoice` supplies `"INV-AUTO-…"` itself
  (`src/lib/automation/registry.ts:202-205`) and the scheduled-reminders edge
  function writes its own number, so those two paths still work. "Staff cannot
  raise an invoice" is true of every path a human uses, and not of all of them.
- **066 is not in this table because it takes no money. It WOULD break the
  pages a payer reads if it were outstanding, and it has since been measured
  applied (see the measurement block at the top) — so what follows is the
  reasoning, not a live defect.** `066_ceu_schedule_requirements.sql:64-66` adds
  `ceu_clinical_supervision_required`, `ceu_in_service_max` and
  `ceu_requirements_confirmed`, all three named in `CERT_SCHEDULE_SELECT`
  (`src/lib/schedules.ts:58`). Without 066 that select fails on **five**
  surfaces, not the two usually cited: `/account/ceus`, `/account/renewals`,
  the member **dashboard** (`account/page.tsx:187`), `/admin/schedules` and
  `/admin/compliance`. §2.9's work on `/account/renewals` is the page a lapsed
  holder lands on to spend money, so this is in the payment path even though no
  charge passes through it.

### Where each type lands after Stripe

| Type | `success_url` | `cancel_url` | Can the member resume? |
|---|---|---|---|
| 1, 2 | `/checkout/success` | `/account/testing` | Yes — "Complete payment" on the saved request |
| 3, 4, 5 | `/checkout/success` | `/account/applications` | Yes — the fee buttons stay on the application |
| 6, 9 | `/checkout/success` | `/account/payments` | Yes — the product is still listed |
| 7 | `/checkout/success` | `/account/certification-sync` | Yes — "Pay … securely" stays on the submitted request |
| 8 | `/checkout/success` | `/account/requests` | Yes — **as of this change** (§2.4) |
| 10 | `/account/invoices?paid=1` | `/account/invoices` | Yes — "Pay Now" stays on the open invoice |

`/checkout/cancel` used to exist but **nothing linked to it**: every
`cancel_url` goes back to the portal page the member started from, which is the
better behaviour, and Stripe only ever sends a member to a `cancel_url` this
code sets. It was dead code and has been **deleted** (2026-12-12); the page map
was regenerated with `npx tsx scripts/build-page-map.ts`.

---

## 2. Defects found and fixed

### 2.1 The success page claimed money had arrived when it had not

`/checkout/success` said "Payment confirmed … A receipt has been emailed to
you" from the mere fact that it had rendered. Three sessions reach it where
that is false:

- **A delayed payment method (ACH / bank debit).** Stripe completes the
  Checkout Session *before* the money clears, and
  `/api/stripe/webhook` deliberately skips such a session
  (`payment_status === "unpaid"` → "waiting for async payment"). Nothing is
  marked paid and no receipt is sent — and the member had just been told both
  had happened.
- **An expired session** (24h unpaid) whose success URL is still open. No
  charge was ever made.
- **A session that could not be read**, or no `session_id` at all.

The receipt line was wrong even on the happy path: the receipt is sent by the
webhook, which lands *after* the redirect.

**Fixed.** `src/lib/checkout-outcome.ts` decides between `paid` / `processing`
/ `incomplete` / `unknown` from `payment_status` and `status`, and the page
renders that. Only `paid` may say "Payment confirmed"; the receipt is now "on
its way". The "what happens next" steps are hidden for a checkout that charged
nothing. Pinned by `tests/checkout-outcome.test.ts`.

### 2.2 `/checkout/success` was only dynamic by accident

The `searchParams` read sits behind `isStripeConfigured`, so a build **without**
`STRIPE_SECRET_KEY` never touches the query string and Next prerenders the page
as static content — verified: `next build` on this tree with no Stripe key
emits a static `/checkout/success.html`. One cached page would then be served
to every payer. **Fixed** with `export const dynamic = "force-dynamic"`.

### 2.3 An exam seat could be paid for twice

The exam was the only one of the four single-record flows with no
duplicate-payment guard. The others call `hasPaidSubmissionForRecord` and are
backed by migration 056's partial unique index; the exam relied solely on
`testing_requests.status = 'awaiting_payment'` — and that status is written by
the **webhook**. In the window between the member paying and the webhook
landing, `/account/testing` still offered "Complete payment", so a member could
open and pay a second session for the same seat: **$225–$425 charged twice**,
the most expensive double charge in the catalog.

**Fixed** in two places, exactly as 056 did for the other three:

- `src/app/api/stripe/checkout/route.ts` now calls
  `hasPaidSubmissionForRecord(…, "testing_requests", …)` and answers
  `409 already_paid`.
- `supabase/migrations/074_guard_duplicate_testing_payments.sql` adds the
  DB-level backstop (a separate index — 056's is left untouched, so applying
  074 cannot disturb the guard already live on the other three flows).

The checkout button now says "This exam registration has already been paid"
rather than inviting a retry.

### 2.4 The IC&RC transfer fee had no way to be paid a second time

`ReciprocityForm` saves the request first and then starts Checkout. On *any*
failure — a transient error, payments paused, an unseeded price — it falls back
to "ABCAC will invoice you the $150 transfer fee". Cancelling at Stripe lands
the member back on `/account/requests` the same way. In both cases the request
sat in the history list reading **"Awaiting payment" with no way to pay it**:
unlike `/account/testing` and `/account/certification-sync`, the reciprocity fee
had no resume path anywhere in the portal. The member could only wait for staff
to invoice them by hand — which is the manual work the automation review calls
the biggest cost in the office.

**Fixed.** `src/components/account/reciprocity-pay-button.tsx` is rendered on
exactly the rows `reciprocityStaffStatus().awaitingPayment` is true for (the
same predicate the admin queue reads). The amount is read from the catalog, not
typed.

`ReciprocityForm` no longer answers every Checkout refusal with the invoice
promise either. It keeps that note for the one case where it is true — online
payment paused — and otherwise says the request is saved and then translates the
route's code through `checkoutErrorMessage`, the same map the resume button and
the other four pay surfaces read. So a fee the guard refused as already paid is
no longer promised a second invoice, and a transient failure points the member
at the resume button instead of at staff.

### 2.5 "Pay Now" on an invoice the member does not owe

`/api/stripe/invoice-checkout` refuses a voided / cancelled / refunded invoice
(`409 invoice_not_payable`), but `/account/invoices` decided whether to render
"Pay Now" from `status !== 'paid'` alone — and its local closed-out list was
missing `refunded` entirely. So a member looking at a bill ABCAC had voided or
already refunded got a working-looking button whose only possible outcome was
the alert "Could not start checkout."

**Fixed.** `src/lib/invoice-payability.ts` holds the one list; the member page,
the checkout route and the admin billing action all read it. Closed-out
invoices now read "Closed by ABCAC — nothing to pay". A status word this file
has never met stays **payable**, so a bill can never become unpayable because
of a spelling.

### 2.6 Duplicate member notifications from the webhook

Two direct `notifications.insert` calls bypassed `ensureNotification`. Stripe
can deliver `checkout.session.completed` **and**
`checkout.session.async_payment_succeeded` for one session, and a redelivery
after a run that failed *after* writing `payments` is not stopped by the
event-id guard — so the member could be told the same thing twice.

**Fixed.** Both go through `ensureNotification`. Because that helper
de-duplicates on member + **title** within five minutes, a constant title would
have swallowed a *distinct* second payment (a member paying for two exam seats
in that window would have heard about one). `src/lib/payment-notifications.ts`
therefore keys each title to the record it is about — so a replay collapses and
two records never do. Both halves are tested in `tests/stripe-webhook.test.ts`
against the real helper.

### 2.7 The exam checkout page quoted hand-typed prices

`/account/testing/checkout` computed `(remote ? 275 : 225) + (credential ? 150
: 0)` in literals. A catalog price change would have shown the member one total
and charged another. **Fixed**: `testingCheckoutTotalCents` reads the catalog —
the same source of truth the route resolves Stripe price ids from — and the page
says "Total shown at checkout" rather than quoting a figure it cannot stand
behind.

### 2.8 `/admin/renewals` counted fabricated money

The page folded portal-paid renewal fees into the pipeline by reading `payments`
**naively** — the one revenue figure left on the site that did. The 63
pre-existing `payments` rows are seeded `cs_demo_*` fabrications, so demo money
was being added to "Collected renewal revenue" **and** fabricated members were
being advanced to "Paid — processing". **Fixed** by filtering with
`countsTowardRevenue` from `src/lib/figures.ts` (the same predicate
`/admin/finance` already uses). The rows themselves are untouched — deleting
them is the owner's call.

### 2.9 `/account/renewals` told a lapsed holder ABCAC had published nothing

The money page a lapsed member lands on scored CEU compliance against
**active credentials only**. Roughly 144 of the 260 live certifications are
recorded expired — the legacy roster about to be invited — so for the majority
of invitees the page said the renewal requirement "has not been published yet"
about a credential such as a CAC, whose 40 / 3 / 3 schedule has been published
for years. It told the member to wait for ABCAC when reinstating is the exact
thing they opened the page to do, and its empty state sent them to
`/account/apply` to "start an application" while `/account/certification`
told the same member they did **not** need an initial application.

**Fixed** by adopting the shared rule rather than writing a second copy of it:
the page now reads `governingCredential()` and `standingNote()` from
`src/lib/ceu-compliance.ts` (the same functions the dashboard, `/account/ceus`
and `/account/certification` read), selects **all** certifications instead of
filtering to `status = "active"`, blames an unpublished requirement only when
the holder's credential is active, hides the Clinical Supervision tile for
someone with no credential (the gate `/account/ceus` uses), and points a lapsed
holder at `/account/certification` to recertify. The "Active certifications"
table still lists only active rows — that heading is still true.

The page also had **no load-error handling**: a failed `certifications` read was
rendered as "you have no certifications", which under the new rule becomes the
worse sentence "you do not hold an ABCAC credential yet". It now captures the
three Supabase errors, logs them through `logAndMask` and shows
`MEMBER_LOAD_ERROR`, the same as `/account/ceus`.

**Caveat passed through, not solved:** whether reinstatement after a lapse
carries a different CE requirement (back hours, a fresh cycle) is **not**
expressed in `cert_schedules`, and nothing in the migrations or docs confirms
or contradicts it. The public FAQ on `/certification-renewal` says only that
staff "can explain the options that apply to your credential and whether
additional reinstatement steps are required". Showing a lapsed holder the
schedule for the credential they held is the best available answer; the empty
state now adds that ABCAC will confirm any additional reinstatement steps.
**This needs the administrator's answer before it is written into
`cert_schedules`.**

### 2.10 Pay buttons raised browser `alert()` dialogs

`PayInvoiceButton` raised `alert("Could not start checkout.")` for every cause
— including an invoice ABCAC had already voided or refunded, where retrying can
only fail the same way — and `ReceiptDownload` raised one for a blocked pop-up.
An `alert()` loses the member's place in the table and cannot be read again once
dismissed. **Fixed:** both now render the failure inline next to the button
(`role="alert"`), and the per-code copy moved into
`src/lib/checkout-error-copy.ts`, which the invoice, exam-seat and reciprocity
buttons all read. A test asserts no `alert()` call is left in any of the four
member pay/receipt components, and that every error code the two Checkout routes
can return has had its member-facing wording decided.

---

## 3. What is still blocked, and on whom

### 3.1 On the owner — policy calls, not bugs

1. **A pending account can pay.** `/api/stripe/checkout` requires a signed-in
   member and nothing else: it never looks at `profiles.account_status`. This
   is a recorded fact, pinned by `tests/account-approval.test.ts`
   (`CHECKOUT_ENFORCES_APPROVAL = false`). **Deliberately unchanged** — whether
   ABCAC wants to take money from an unapproved account is an ABCAC decision,
   and flipping it silently would be the wrong kind of fix. To change it, add
   the check to the route and flip that constant.

   **Added 2026-12-12 — staff approval comes first, and a reader working
   through "can a member pay?" needs it here.** The sentence above is about the
   **route**; it is not the whole path. `src/middleware.ts:93-105` redirects any
   signed-in account whose `profiles.account_status` is not `approved` away from
   every path under `/account` except the three in `APPROVAL_GATE_EXEMPT_PATHS`
   (`src/lib/account-approval.ts:68-72`) — `/account/onboarding`,
   `/account/certification-sync`, `/account/forms`, exact matches only. So for a
   brand-new public signup, **staff approval is a required step before almost
   any payment page is reachable at all**, whatever the migrations say. Three
   consequences worth stating precisely rather than rounding off:
   - **#7 is the exception, and it completes.** `/account/certification-sync`
     is exempt *and* starts Checkout with its own `fetch("/api/stripe/checkout")`
     from the page (`certification-sync-form.tsx:160`), so an unapproved
     account can reach it and pay. That is `CHECKOUT_ENFORCES_APPROVAL = false`
     in practice, not in theory.
   - **`/account/forms` is exempt but dead-ends.** Its fee step is a **link** to
     `/account/payments?product=…` (`digital-application-workspace.tsx:433`),
     and `/account/payments` is **not** exempt — so an unapproved member in the
     packet is bounced to onboarding at the moment they click to pay.
   - **The gate is on pages, not on the API.** The middleware's approval branch
     is guarded by `path.startsWith("/account")`, so `/api/stripe/checkout`
     itself is never gated by it. The gate is a navigation control, not an
     authorization boundary, and should not be relied on as one.

   The gate is also conditional on `PORTAL_ACCOUNT_APPROVAL_REQUIRED` (default
   on) and fails **open** when the `profiles` read returns no row — deliberate,
   so a transient error cannot lock an approved member out of their own portal.
2. **The 63 `cs_demo_*` payments rows ($8,825, ~60 orphaned) are still in the
   table.** Every revenue surface now excludes them by predicate and reports
   the exclusion, but the rows remain. Deleting them is the owner's call.
   **Never read `payments` without `countsTowardRevenue`** —
   `/admin/renewals` was the last place that did (§2.8).
3. **Every member sees the $500/yr CEU-provider subscription** on
   `/account/payments`: `isPortalProductVisible` gates it on nothing, because it
   needs no application and no credential. A counsellor who is not a CEU
   provider can subscribe to it. If that should be restricted, the gate belongs
   in `isPortalProductVisible` and the rule needs an owner decision about who
   qualifies.
4. **A paid renewal / cert-sync / reciprocity fee still waits on a human.**
   Payment moves the record into the review queue; nothing extends a credential
   or notifies the destination board. That is the documented design (staff
   judgment is the gate), not a defect.
5. **`APPLY-PENDING-MIGRATIONS.sql` is stale — and staler than this item said
   (corrected 2026-12-12).** It lives at the **repository root**, not in
   `supabase/migrations/`, and its header records that it was generated from
   `af9b359` and holds **thirteen** files: 058–066, 068, 070–072. Three things
   are missing from it, not one:
   - **073, 074 and 075.** This item previously named only 073 and 074; **075
     is absent too** (§3.2.1 is where it is recorded as unapplied).
   - **049, 050 and 051.** 058's own header states these were never applied
     (line 157). They add `certifications.source_application_id`,
     `verification_requests.letter_path` and `applications.testing_request_id`
     respectively — and that last column is read by `/account/testing`
     (`page.tsx:46-48`, best-effort, so it degrades rather than fails). Running
     the pending file does **not** pick them up.
   - **055**, superseded by 058, so that one needs nothing.

   Apply **074 on its own** from `supabase/migrations/`, and read its header
   first: it fails loudly (and changes nothing else) if any exam request has
   somehow already been paid for twice, with the query to check for that in the
   comments.

6. **Does reinstating a lapsed credential carry a different CE requirement?**
   `cert_schedules` holds one requirement per credential and no reinstatement
   variant, so every surface now measures a lapsed holder against the schedule
   for the credential they held (§2.9). ABCAC's own FAQ says staff decide
   "whether additional reinstatement steps are required", so the portal cannot
   be more specific than it is. If the answer is "back hours" or "a fresh
   cycle", it needs a column on `cert_schedules` and a migration — this is the
   one unanswered question that changes what ~144 invitees are told about the
   money they are about to pay.

7. **Which migrations production has actually had is UNKNOWN — and that, not
   any code defect, is what blocks the payment path (added 2026-12-12).**

   The repo contradicts itself about this, and the contradiction has to be
   resolved by a dump, not by reading:
   - `070_content_engine.sql:23-24` asserts **"Applied to the live DB via the
     Supabase Management API"** and **"Production is at 057"**. 071 and 072
     carry the same "Applied to the live DB" line (`071:24`, `072:21`). That
     line is reproduced verbatim inside `APPLY-PENDING-MIGRATIONS.sql:1479-1480`
     — which **also lists 070–072 as still to be applied.** One of the two is
     wrong and the file cannot tell you which.
   - `058`'s header says 055 "was written but never applied, the same drift that
     left 049/050/051 unapplied" (lines 156-157), and that the five live CHECK
     constraints it realigns **exist in no repo migration at all** (lines
     16-25). If 049/050/051/055 never ran, "production is at 057" is false on
     its face.
   - 058 also records that the live definitions **could not be dumped**:
     "PostgREST exposes no pg_constraint / information_schema, and the service
     key cannot read the OpenAPI schema endpoint" (lines 20-22).
   - The December 11 run that supplies the accept/reject evidence is cited as
     `docs 05-live-test-results.md`. **That file is not in this repository and
     never has been** (no commit in the history adds it). 058's header summary
     of it is the only record here.

   So the honest statement is: **the applied set is unestablished.** What would
   settle it, in one pass and with no guessing — a `pg_constraint` /
   `information_schema` dump taken as the owner, from the Supabase SQL editor
   (not through PostgREST, which is exactly what 058 could not get past):

   ```sql
   -- which CHECK constraints are live, and their real definitions
   select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid)
   from pg_constraint where contype = 'c'
     and conrelid::regclass::text in ('applications','documents',
         'verification_requests','cert_schedules','testing_requests')
   order by 1, 2;
   -- which pending columns already exist
   select table_name, column_name from information_schema.columns
   where table_schema = 'public' and (
     (table_name='testing_requests' and column_name like 'azbbhe%')
     or (table_name='testing_requests' and column_name like 'exam_%')
     or (table_name='cert_schedules'  and column_name in
         ('ceu_clinical_supervision_required','ceu_in_service_max',
          'ceu_requirements_confirmed'))
     or (table_name in ('invoices','applications') and column_name='stripe_session_id')
     or (table_name='applications' and column_name='testing_request_id'))
   order by 1, 2;
   -- is the invoice_number trigger live?
   select tgname from pg_trigger where tgrelid = 'public.invoices'::regclass
     and not tgisinternal;
   ```

   **Ranked by how much of the payment path each unblocks** — this is the "which
   one first" answer, and it is derived from §1.1, not from the file order:

   | Order | Migration | What it unblocks |
   |---|---|---|
   | 1 | **058** | #3 outright; #10 at the staff end (invoices can be raised again); resolves #4, #5 and #7 either way. Also the paper upload and the staff Approve button, which are outside this document's scope. |
   | 2 | **059** | #1 and #2 — the whole exam flow, the owner's stated first priority. |
   | 3 | **068** | #10 at the member end; stops the webhook 500-and-retry loop on a charged member's invoice. |
   | 4 | **066** | The five read surfaces in §1.1's second note, including the dashboard and the `/account/renewals` page a lapsed holder pays from. **Superseded — 066 was measured applied; see the measurement block at the top.** |
   | 5 | **074, 075** | Neither unblocks a payment; both close double-charge races (§2.3, §3.2.1). 075 **fails open** when absent, 074 changes nothing on its own. |
   | — | 060–065, 070–073 | Outside the payment path, or claimed already applied (070–072). |

   **What this item does not claim.** It does not claim any of 058–075 is
   unapplied — and since it was written, 058 to 073 have been measured
   **applied** and 074 to 078 **not** (see the measurement block at the top), so
   rows 1 to 4 of the ranking above are moot and only 074/075 remain live. It
   claims the repo does not establish which are, that 070–072
   assert they *are*, and that the four rows in §1.1 marked "No" or
   "unestablished" follow from the pending set *if* it is pending. The dump
   above turns every one of those into a fact.

### 3.2 Residual risks nobody has closed

1. **Two sessions created in the same instant can still both be paid** — for
   every flow, exam included. The route's check is read-then-create and the
   unique indexes only constrain `status = 'paid'`, so the second payment's
   `payments` row is still recorded while its intake row stays
   `checkout_created`. Migration 056 documents this and names the signal:
   a payment with no settled intake form in `/admin/finance` is a charge that
   needs refunding. Closing it fully means reserving the record at
   session-creation time plus proactively expiring abandoned sessions.

   **Closed for every flow that has a workflow record (2026-12-12).**
   `src/lib/checkout-reservation.ts` reserves `(linked_record_type,
   linked_record_id)` in `checkout_reservations` (migration **075**,
   *unapplied*) *before* Stripe is called, so Postgres decides the race on a
   unique index rather than the route deciding it on a stale read. The lockout
   this could cause is answered two ways: a live reservation hands the member
   back the Checkout URL they already have (so a second click, second tab or
   reload never refuses them), and `expires_at` is the Stripe session's own
   expiry — 30 minutes, Stripe's minimum, set with `expires_at` on
   `sessions.create`. **Nothing has to run the expiry**: a lapsed reservation is
   taken over by the next attempt with an `expires_at < now()` compare-and-set,
   so no cron and no sweep is involved. It is also released early when the
   payment settles, when Stripe expires or fails the session, and when
   `sessions.create` throws. Where 075 is unapplied — as in production today —
   the reservation **fails open** and the behaviour is exactly as it was before.
   A `general_payment` with no linked record is still unreserved, by design:
   there is no record for two sessions to disagree about.
2. **A webhook run that dies between the `payments` insert and the record
   update leaves the money recorded and the record unpaid.** The `payments`
   insert *is* the idempotency point, so the redelivery stops there and the
   exam request / application / invoice is never flipped. The intake row still
   reads `paid`, so `/admin/finance` and the admin fee chips show the money —
   but `examPaymentGate` will refuse to pre-register the candidate until staff
   intervene. Narrow, and a real re-architecture to close.

   **Closed (2026-12-12).** The `payments` insert stays the idempotency point —
   it is the only thing that makes the money record exactly-once — but the
   redelivery no longer *stops* there. For `checkout.session.completed` and
   `checkout.session.async_payment_succeeded` the route skips the top-of-route
   `payments` pre-check and lets the duplicate insert tell it "already
   recorded", then **resumes**: `settleWorkflowRecord`
   (`src/lib/checkout-settle.ts`) re-attempts the record transition. Every
   status-guarded update is now a compare-and-set (`.update(...).eq(...)
   .neq("status", …).select("id")`), and the once-only side effects — the staff
   `member_tasks` row, the ClickUp card, the receipt email — hang off whether
   that CAS actually changed a row, so a resumed run finishes the work without
   repeating it. (That also fixed a live bug: `completed` followed by
   `async_payment_succeeded` for one seat used to open two staff tasks and push
   two ClickUp cards.) A record update that fails now throws
   `RecordSettlementError` and the route answers **500**, so Stripe retries at
   all; the old code logged it and answered 200. `src/lib/checkout-reconcile.ts`
   plus `GET /api/stripe/reconcile` is the backstop sweep for anything that
   still slips through; it classifies with `isRealPayment`, never writes
   `payments` or `payment_submissions`, and reports a paid charge whose intake
   row never settled as a refund candidate. **Nothing schedules it yet** —
   `CRON_SECRET` is not set in Vercel (owner's action) and `vercel.json`
   deliberately holds at two cron entries. `invoice.paid` (the one subscription)
   settles no workflow record at all, so it keeps the old pre-check.
3. **A partial refund stops at the money records on purpose.** What a half-
   refunded exam seat means is an ABCAC policy question, and the webhook says
   so rather than guessing.
4. **No refund path in the admin UI.** Refunds are issued in the Stripe
   dashboard; the webhook then carries a *full* refund through to the workflow
   record (`payment_status = 'refunded'`, which `examPaymentGate` checks before
   "paid"). Still no button.

---

## 4. When `NEXT_PUBLIC_PAYMENTS_ENABLED=false`

Checked every entry point. The portal degrades coherently: nothing is lost and
nothing dead-ends.

| Surface | With payments off |
|---|---|
| `POST /api/stripe/checkout`, `POST /api/stripe/invoice-checkout` | `503 payments_paused` |
| `/account/payments` | `PaymentsPausedNotice`; **no product is rendered**, so no form to submit |
| `/account/testing` | Request saves; the row shows "Saved — payment opens shortly" instead of "Complete payment" |
| `/account/testing/checkout` | `PaymentsPausedNotice` in place of the button |
| `/account/invoices` | "Online payment opens shortly" chip in place of "Pay Now" |
| `/account/applications`, the digital packet workspace | `PaymentsPausedNotice` in place of the fee buttons |
| `/account/certification-sync` | Request submits; `PaymentsPausedNotice` in place of "Pay … securely" |
| `/account/requests` (reciprocity) | Request submits with "ABCAC will invoice you the $150 transfer fee"; the new resume button shows the paused chip |

The notice itself names the alternative: a cheque or money order payable to
"ABCAC", PO Box 83165, Phoenix, AZ 85071.

---

## 5. Files that own these decisions

| Decision | File |
|---|---|
| Which record a Checkout session settles, and the fee status staff see | `src/lib/payment-linkage.ts` |
| Which catalog products the portal may offer | `src/lib/portal-routing.ts` |
| What `/checkout/success` is allowed to tell the member | `src/lib/checkout-outcome.ts` *(new)* |
| Which invoices may be offered for payment | `src/lib/invoice-payability.ts` *(new)* |
| The member notices a settled payment owes, and their de-dupe keys | `src/lib/payment-notifications.ts` *(new)* |
| What an exam registration costs | `src/lib/testing-requests.ts` (`testingCheckoutTotalCents`) |
| Which `payments` rows are real money | `src/lib/figures.ts` (`countsTowardRevenue`) |
| Staff gates on an exam request (refund checked **before** paid) | `src/lib/testing-requests.ts` (`examPaymentGate`) |
| One exam seat, one exam fee | `supabase/migrations/074_guard_duplicate_testing_payments.sql` *(new)* |
| Which credential governs a member's renewal, and their standing | `src/lib/ceu-compliance.ts` (`governingCredential`, `standingNote`) |
| What a member is told when a payment will not start | `src/lib/checkout-error-copy.ts` *(new)* |
| One payable Checkout session per record, and when it lapses | `src/lib/checkout-reservation.ts` *(new)*, `supabase/migrations/075_checkout_reservations.sql` *(new, unapplied)* |
| Which record transition a settled payment owes, idempotently | `src/lib/checkout-settle.ts` *(new)* |
| Finding money that landed on a record that never settled | `src/lib/checkout-reconcile.ts` *(new)*, `src/app/api/stripe/reconcile/route.ts` *(new, unscheduled)* |

Tests: `tests/checkout-outcome.test.ts`, `tests/invoice-payability.test.ts`,
`tests/payment-notifications.test.ts`, `tests/member-payment-path.test.ts`
(new), `tests/payment-durability.test.ts` (new), plus additions to
`tests/stripe-checkout.test.ts` and `tests/stripe-webhook.test.ts`.
