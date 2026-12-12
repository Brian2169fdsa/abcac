# The member payment path, end to end

> Walked and fixed on **2026-12-12** against the code in this repo (no live
> Stripe call, no email sent — every claim below is from the code, the schema,
> the migrations and the test suite). The owner's stated priority is that "the
> member portal can be used and they can register and pay for testing and ceus
> all the way through and use the rest." This is what a member can actually pay
> for today, which route takes the money, which record it stamps, and what is
> still blocked and on whom.

---

## 1. Every payment type, as a row

| # | What the member clicks | Route | Record it stamps | Completes today? |
|---|---|---|---|---|
| 1 | **Exam registration** — `/account/testing` → "Save & Continue to Payment", or "Complete payment" on a saved request → `/account/testing/checkout` | `POST /api/stripe/checkout` (`testingRequestId`) → `form_type testing_preregistration` | `testing_requests` → `status`/`payment_status` = `paid`, `paid_at`, `stripe_session_id`; plus a `member_tasks` row for staff, a ClickUp task, and one member notification | **Yes** |
| 2 | **Exam + ABCAC credential** — same form, "Also apply for an ABCAC professional credential" | Same route; adds the certification-only price as a second line item | Same as #1 (one request, two line items) | **Yes** |
| 3 | **Initial certification packet fee** — `/account/certification` → packet → "pay your fee" → `/account/payments?product=…&application=…` | `POST /api/stripe/checkout` (`applicationId`) → `form_type application_fee` | `applications` → `status` `submitted` → `under_review`, `stripe_session_id`; one member notification | **Yes** |
| 4 | **Two-year recertification fee** — `/account/renew` (redirects to `/account/certification`) or `/account/renewals` → "Start Renewal" → packet → pay | Same as #3 (`app_type renewal`) | Same as #3 | **Yes** |
| 5 | **CEU workshop endorsement** (3 tiers) — `/ceu` or `/account/forms?workflow=ceu:workshop` → packet → pay | Same as #3 (`app_type ceu_workshop`) | Same as #3 | **Yes** |
| 6 | **Annual CEU-provider credential fee** ($500/yr, Stripe **subscription**) — `/ceu` → "Submit Annual Provider Fee", or directly on `/account/payments` | `POST /api/stripe/checkout` (slug only) → `form_type general_payment` | `payments` + `payment_submissions` only — by design, there is no workflow record. Renewals arrive as `invoice.paid` and write a further `payments` row | **Yes**, but see §3.1 |
| 7 | **Certification Sync** ($15 × months) — `/account/certification-sync` → "Submit and pay" / "Pay … securely" | `POST /api/stripe/checkout` (`syncApplicationId`) → `form_type certification_sync` | `applications` (`app_type cert_sync`) → `under_review`, `stripe_session_id`; staff task detail updated | **Yes** |
| 8 | **IC&RC reciprocity transfer out of AZ** ($150) — `/account/requests` → Reciprocity form, **or** "Pay $150 fee" on an awaiting-payment request | `POST /api/stripe/checkout` (`reciprocityRequestId`) → `form_type reciprocity_request` | `reciprocity_requests` → `payment_status` = `paid`, `stripe_session_id` | **Yes** — the resume button is new (§2.4) |
| 9 | **Printed certificate copy** ($25) — `/account/payments` | `POST /api/stripe/checkout` (slug only) → `form_type general_payment` | `payments` + `payment_submissions` only; the print-request automation picks it up | **Yes** (only offered to a member who holds a certification) |
| 10 | **Staff-raised invoice** — `/account/invoices` → "Pay Now" | `POST /api/stripe/invoice-checkout` → `form_type invoice` | `invoices` → `status` = `paid`, `paid_at`, `stripe_payment_intent`, `stripe_session_id` | **Yes** |

Nothing in the catalog is unreachable, and nothing reachable fails to check out.
`/account/ceus` itself **takes no money** — it is the CEU tracker. The two
CEU-related fees are #5 (workshop endorsement, an application fee) and #6 (the
annual provider fee).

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
5. **`APPLY-PENDING-MIGRATIONS.sql` is stale.** It stops at 072 and contains
   neither 073 nor the new 074. Apply **074 on its own** from
   `supabase/migrations/`, and read its header first: it fails loudly (and
   changes nothing else) if any exam request has somehow already been paid for
   twice, with the query to check for that in the comments.

6. **Does reinstating a lapsed credential carry a different CE requirement?**
   `cert_schedules` holds one requirement per credential and no reinstatement
   variant, so every surface now measures a lapsed holder against the schedule
   for the credential they held (§2.9). ABCAC's own FAQ says staff decide
   "whether additional reinstatement steps are required", so the portal cannot
   be more specific than it is. If the answer is "back hours" or "a fresh
   cycle", it needs a column on `cert_schedules` and a migration — this is the
   one unanswered question that changes what ~144 invitees are told about the
   money they are about to pay.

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
