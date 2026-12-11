# Payments test: what was proven locally, and the real test-mode pass that is still yours to do

The member payment flow was run end to end **with online payment switched on**, on one machine,
against a local stand-in for Stripe. No Stripe key was used and nothing left the machine.

This page says what that run exercised, what a stand-in cannot prove, and the exact steps for a real
Stripe **test-mode** pass on a Vercel preview before payments are switched on in production.

**Result (2026-12-11):** 65 browser tests, run twice in a row on a fresh build: 65 passed, then 65
passed again. Unit tests: 148 files, 2,830 tests pass. The first full run found the app defects listed
under "What the run found and fixed" below; each was fixed in the app, not worked around in a test.

## How to run it

The local Supabase stack must already be up (`docs/ship/11-local-test-stack.md`). Then:

```bash
scripts/local-stack/e2e-payments.sh            # build with payments on, serve on :3300, run once
scripts/local-stack/e2e-payments.sh --runs 2   # twice in a row
scripts/local-stack/e2e-payments.sh --no-build # reuse the last build
scripts/local-stack/e2e-payments.sh --keep     # leave the app and the stand-in running to click around
```

The script:

1. checks the local stack answers. It does **not** start, wipe or re-seed it, and it does not touch a
   dev server on :3000 or the seven seeded accounts;
2. builds a production copy of the working tree with `NEXT_PUBLIC_PAYMENTS_ENABLED=true` (the flag is
   fixed at build time, so the payments-off build on :3000 / :3200 is a different build and is not
   affected);
3. starts the stand-in, `scripts/local-stack/stripe-stub/server.mjs`, on `127.0.0.1:4242`;
4. serves the build on `http://localhost:3300` with `STRIPE_SECRET_KEY=sk_test_local_stub`, a local
   webhook secret, and `STRIPE_API_BASE_URL=http://127.0.0.1:4242`;
5. runs `playwright test --project=payments` (`e2e/payments/**`);
6. stops the two processes it started.

The tests create their own accounts (`pay-<label>-<run id>@test.local`, members and staff) through
the local service-role API and delete them when the run ends.

### Why the app can be pointed at a stand-in, and why production cannot

`src/lib/stripe-api-base.ts` reads `STRIPE_API_BASE_URL`. It is honoured **only** when all of these
hold, and ignored otherwise:

- the secret key starts with `sk_test_` (a live key is never sent anywhere but Stripe);
- the address is exactly `http://127.0.0.1[:port]` or `http://localhost[:port]` (no other host, no
  path, no user name, no look-alike spelling such as `127.1` or `localhost.example.com`);
- the app is not running on Vercel (`VERCEL` / `VERCEL_ENV` unset).

`tests/stripe-api-base.test.ts` covers the guard (56 cases). Do not set `STRIPE_API_BASE_URL` in
Vercel; if someone does, it is ignored.

## What the stand-in is

A plain Node server that implements only the Stripe calls this app makes, and checks them the way
Stripe does (form-encoded body, required parameters, price ids that exist, sane quantities and
amounts, metadata limits of 50 keys / 40-character keys / 500-character values, absolute return
addresses). A request Stripe would refuse is refused with a Stripe-shaped error.

- **Checkout:** create, retrieve, list, expire a Checkout Session; line items.
- **A hosted checkout page** showing what would be charged, with four buttons: **Pay**, **Cancel**,
  **Card declined**, **Pay later (async)**. Pay sends correctly signed webhooks in Stripe's order
  (`payment_intent.succeeded`, `charge.succeeded`, `checkout.session.completed`; for a subscription
  `customer.subscription.created`, `invoice.paid`, `checkout.session.completed`) and then returns the
  browser to the app.
- **Control endpoints** the tests use to play Stripe's part afterwards: deliver the same event again,
  hold a webhook back and deliver it late, expire a session, clear or fail a delayed payment, refund
  (part or all), open and close a dispute (won or lost), renew / fail / cancel a subscription, send an
  event with a bad signature, send an event for a session the app never created.
- Webhooks are signed with the `stripe` package's own test-signing helper, so the app's signature
  check is the real one.

## What was exercised

All of it as a signed-in member (and a staff account for Finance), in a real browser, with payments on.

| Area | What the tests do |
|---|---|
| Menu | Payments and Certification Sync are in the member menu. |
| Catalog | Every catalog product has a test price id except the gap below; no price id points at a product that is not in the catalog; amounts match. |
| Public hand-off | Every `/store/<slug>` page (14) sends a signed-out visitor to sign in and then to the right portal page. One full pass: store page, sign in, pay. |
| Every pay entry point | Application fee for each priced choice (three initial, renewal, three CEU workshop), exam registration in person and remote (remote with a credential adds the certification fee), invoice Pay Now, reciprocity out of Arizona, printed certificate copy, CEU provider yearly fee, Certification Sync (quantity = the months in the plan the server computed). For each: the product, price id, quantity and total on the checkout page. |
| Successful payment | "Payment confirmed", then: application moves to under review; exam request is paid and staff get the SMT pre-registration task; invoice is paid; reciprocity fee is paid; sync request moves to under review. The member sees the payment under Invoices & Receipts with the right amount; staff see it in Finance as "Card (Stripe)"; the member gets an in-portal "Payment received" notice. |
| Cancel | Nothing is paid; trying again returns to the same checkout, which can then be paid. |
| Expired checkout | The payment form is closed (which releases the Certification Sync edit lock); a new checkout can be started. |
| Declined card | The member is told; nothing is recorded; a second attempt on the same page works. |
| Delayed (bank) payment | Shown as "Payment processing", not as paid; a second payment is refused while it clears; if it fails the member gets a notice and can pay again; if it clears the record is marked paid then. |
| Paying twice | Every pay surface refuses a record that is already paid, with a sentence saying so. Two tabs land on the same checkout and only one payment results. |
| Webhook delivered twice | One payment, one notice, one staff task. |
| Bad signature | Answered 400, nothing recorded; the genuine delivery then works. |
| Unknown session, unhandled events | Never answered with an error. |
| Out of order | A refund that arrives before the payment's own webhook is answered with an error so Stripe retries it; once the payment is recorded the retry applies. |
| Tampering | An application cannot be settled with an unrelated cheap product (409). Another member's application, invoice, exam request, reciprocity or sync request is refused. Ids smuggled in as metadata are dropped. Quantity and invoice amount come from the server. |
| Refunds | Partial then full: Finance nets the amount, the member's page says "Partially refunded" / "Refunded", the staff task and member notice are created once. An invoice paid by card follows its payment to refunded and can no longer be paid. |
| Disputes | Opened: "In dispute", out of revenue, staff alerted. Won: back to paid. Lost: "Dispute lost". |
| Subscription | Renewal paid, renewal declined (then paid on retry: "Failed — later paid"), cancelled. |
| Finance totals | The four money tiles equal the totals computed from the database with the app's own rule (`src/lib/payment-amounts.ts`). |
| Payments off | Unchanged: the flag is still read in the same place; the off build is a separate build. The payments suite skips itself unless it is run by the script above. |

## What the run found and fixed

| What a member or staff would have seen | Fix |
|---|---|
| Paid for a printed copy, an invoice, a reciprocity fee or Certification Sync: no notice in the portal that the money arrived (only exam and application fees had one), and no email when Resend is off. | The webhook now adds a "Payment received" notice for every recorded payment, and "Renewal payment received" for a subscription renewal. |
| Every press of a pay button opened a new Stripe checkout that stayed payable for 24 hours. Two tabs, the back button, or a retry after Cancel could each be paid: the same fee charged twice, with nobody told (except for exams). | One open checkout per record (`src/lib/stripe-open-checkout.ts`): a second start returns to the open one; a different fee choice closes the earlier one; a payment still being confirmed is refused with a sentence. If two payments still land on one record, staff get a "Possible duplicate payment" task. |
| A refund or dispute that reached the portal before the payment's own webhook was accepted and silently dropped: Finance kept showing the payment as paid. | The webhook answers with an error so Stripe redelivers; the retry applies once the payment is recorded. |
| A bank payment still clearing was shown as "Payment confirmed. A receipt has been emailed to you." | The page says "Payment processing" and that it is not marked paid yet. |
| A bank payment that failed: nothing told the member; the record just stayed unpaid. | A "Payment did not go through" notice linking back to the record. |
| "A receipt has been emailed to you" was shown even when the portal cannot send email. | The page says the receipt is under Invoices & Receipts unless email is configured. |
| A refused second payment showed "Could not start checkout. Please try again." (and similar) on the Payments page, exam payment page and Certification Sync. | The server's sentence is shown: "The fee for this application has already been paid. You do not need to pay again." |
| A reciprocity request whose checkout was cancelled had no way to pay later; the only route was to submit a second request. | A "Pay $150.00 fee" button on the unpaid request. |
| An invoice with a long description (over 250 characters) could not be paid: Stripe refuses the name. | Names and metadata are shortened to Stripe's limits (`src/lib/stripe-metadata.ts`). |
| Certification Sync kept offering "Pay $X securely" and "if you have not already paid" after payment. | The page says the payment was received and removes the button. |
| A second, differently numbered Stripe event for a session already recorded would have recorded the money twice. | One payment per Checkout Session. |

## Catalog and price map

- **`peer-recovery-associate-application-fee` (PR-A application fee, $150) has no test price id.**
  A member with a PR-A application who presses "Application fee — $150.00" today sees "This item
  isn't available for checkout yet. Please contact ABCAC." Nothing is charged. `npm run seed:stripe`
  (below) creates the price and closes the gap. The test suite names this gap and fails if it changes.
- No price id in the test map belongs to a product that is not in the catalog.
- **The live price map (`src/data/stripe-price-map.live.json`) is empty.** With a live key every
  checkout would answer "isn't available for checkout yet" until `seed:stripe` is run with the live key.
- The 13 price ids in the test map were created in one particular Stripe test account. If the test
  key you use belongs to a different account, those ids do not exist there: run `seed:stripe` first.

## What a stand-in cannot prove

- **Stripe's own hosted checkout page**: card entry, Apple Pay / Google Pay, address and tax fields,
  how the product names and the ABCAC branding look, the receipt Stripe emails.
- **That the price ids and amounts exist in your Stripe account.** The stand-in trusts the price map
  and the catalog; Stripe will refuse an id it does not know.
- **Real webhook delivery**: that the endpoint address is right, that the signing secret in Vercel
  matches the endpoint, that Vercel answers within Stripe's time limit, and Stripe's retry schedule.
- **Stripe Tax, Stripe receipts, the Billing Portal** (the stand-in only returns an address for it).
- **3-D Secure** and any other bank challenge.
- **Which payment methods are enabled.** The "delayed payment" tests assume a bank-debit method; if
  only cards are enabled in your account those paths never occur.
- **Receipt emails from the portal.** Resend is not configured locally, so no portal email is sent;
  the tests check the in-portal notice instead and that the page does not claim an email was sent.

## Real test-mode pass on a Vercel preview (owner checklist)

Do this once, with Stripe in **test mode** (the toggle at the top of the Stripe dashboard). Nothing
here charges a real card.

### 1. Prices

On your own computer, with the **test** secret key from Stripe → Developers → API keys:

```bash
STRIPE_SECRET_KEY=sk_test_... npm run seed:stripe
```

What `scripts/seed-stripe.ts` does, for each of the 14 products in `src/data/products.json`:

- looks for a Stripe Product whose metadata `slug` equals the catalog slug; if there is none it
  creates one with the catalog name, the catalog short description (first 350 characters) and
  metadata `slug`;
- looks for an active USD price on that product with the same amount (and, for the yearly CEU
  provider fee, the same yearly interval); if there is none it creates one. It never changes or
  deletes an existing price;
- writes every slug → price id to `src/data/stripe-price-map.test.json` (test key) or
  `src/data/stripe-price-map.live.json` (live key). The file is chosen by the key's prefix.

It is safe to run again. Commit the changed map file and push, so the preview is built with it.
Check that the file now has 14 entries, including `peer-recovery-associate-application-fee`.

### 2. Preview environment variables (Vercel → Project → Settings → Environment Variables, "Preview")

| Name | Value |
|---|---|
| `NEXT_PUBLIC_PAYMENTS_ENABLED` | `true` |
| `STRIPE_SECRET_KEY` | the test secret key, `sk_test_...` |
| `STRIPE_WEBHOOK_SECRET` | the signing secret of the test endpoint from step 3, `whsec_...` |
| `NEXT_PUBLIC_SITE_URL` | the preview address, e.g. `https://<your-preview>.vercel.app` |
| `STRIPE_API_BASE_URL` | **leave unset** |

The preview must use a Supabase project you are happy to write test payments to. Redeploy after
changing variables (the payments flag is read at build time).

### 3. Webhook endpoint (Stripe test mode → Developers → Webhooks → Add endpoint)

- Endpoint URL: `https://<your-preview>.vercel.app/api/stripe/webhook`
- Events (ten):
  1. `checkout.session.completed`
  2. `checkout.session.async_payment_succeeded`
  3. `checkout.session.async_payment_failed`
  4. `checkout.session.expired`
  5. `invoice.paid`
  6. `invoice.payment_failed`
  7. `charge.refunded`
  8. `charge.dispute.created`
  9. `charge.dispute.closed`
  10. `customer.subscription.deleted`
- Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET` (step 2) and redeploy.
- If the preview is behind Vercel's deployment protection, Stripe cannot reach it: turn protection
  off for this preview or use a protection-bypass address, otherwise every delivery fails with 401.

### 4. Test cards (any future expiry, any CVC, any postcode)

| Card | Result |
|---|---|
| `4242 4242 4242 4242` | Succeeds |
| `4000 0000 0000 0002` | Declined |
| `4000 0025 0000 3155` | Asks for 3-D Secure; approve it in the pop-up |
| `4000 0000 0000 0259` | Succeeds, then is disputed (to see "In dispute") |

### 5. What to click and what to expect

Sign in as a test member (and have a staff account open in another browser).

1. **Printed certificate copy.** Payments → Printed Certificate Copy → Pay → Proceed to Payment.
   Stripe's page shows "Printed Certificate Copy", $25.00. Pay with 4242. Expect: "Payment
   confirmed"; Invoices & Receipts shows the payment, $25.00, Paid, with a receipt; a "Payment
   received" notice; staff Finance shows it as "Card (Stripe)"; Stripe → Webhooks shows the
   `checkout.session.completed` delivery answered 200.
2. **Application fee.** Submit an initial application, then Application Status → "Application +
   in-person exam — $375.00". Pay. Expect: the application reads "Under review" and Fee "Paid".
3. **Declined card.** Start any payment, pay with 4000 0000 0000 0002. Expect Stripe's decline
   message, and nothing new in Invoices & Receipts or Finance. Pay again with 4242: it goes through.
4. **3-D Secure.** Pay with 4000 0025 0000 3155 and approve. Expect the same result as step 1.
5. **Cancel.** Start a payment and use Stripe's back arrow. Expect to land back in the portal with
   nothing paid; pressing pay again returns to the same Stripe page.
6. **Invoice.** As staff create an invoice for the member; as the member press Pay Now and pay.
   Expect the invoice to read Paid (refresh once if it still reads open).
7. **Exam registration.** Exam Registration → fill the form → Save & Continue to Payment → pay.
   Expect the request to show as paid and a staff task "Pre-register ... exam candidate with SMT".
8. **Reciprocity.** Requests → Transfer OUT of Arizona → Submit & Pay $150 → pay. Expect "fee paid"
   on the request.
9. **Certification Sync** (member with two active credentials). Pick both, sign, Submit and pay.
   Expect the Stripe quantity to equal the months shown, and afterwards "payment ... was received".
10. **CEU provider yearly fee.** Payments → Annual Credential Fee → pay. Expect one payment (not
    two), and "Manage billing / subscription" on Invoices & Receipts opening Stripe's billing portal.
11. **Refund.** In Stripe → Payments, refund part of the step-1 payment, then the rest. Expect
    Finance and the member's page to read "Partially refunded", then "Refunded", with the amounts.
12. **Double payment guard.** After step 2, open the same pay link again. Expect "The fee for this
    application has already been paid. You do not need to pay again."
13. **Webhook health.** Stripe → Developers → Webhooks → your endpoint: every delivery 200. Press
    "Resend" on one `checkout.session.completed`: still one payment in Finance.
14. **Receipt email** (only if `RESEND_API_KEY` is set on the preview): the member receives the
    portal's receipt email. If it is not set, the confirmation page says the receipt is under
    Invoices & Receipts instead of saying one was emailed.

### 6. Going live afterwards

Run `seed:stripe` with the **live** key, commit `stripe-price-map.live.json`, create the same webhook
endpoint in live mode for the production address, set the three production variables
(`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_PAYMENTS_ENABLED=true`) and redeploy.

## Decisions for the owner

- **Simultaneous double start.** Two checkouts started for the same record in the same instant can
  both be created, because the database has no rule against two open payment forms for one record.
  The portal reuses an open checkout in every ordinary case (second tab, back button, retry) and
  refuses a record that is paid or being confirmed; if both sessions are nevertheless paid, both
  payments are recorded and staff get a high-priority task "Possible duplicate payment" to refund
  one. Closing the gap completely needs a small database migration (a unique index on open payment
  forms per record). Say if you want it.
- **Delayed payment methods.** If you enable bank debits in Stripe, members will see "Payment
  processing" and are marked paid only when the bank clears it (days). If you want cards only, keep
  bank methods off in Stripe → Settings → Payment methods.
- **Paid sessions the portal did not start.** A paid Checkout Session with none of the portal's
  details on it (a payment link made in the Stripe dashboard, or another site using the same Stripe
  account) is recorded in Finance as a payment with no payer. That is right for a payment link you
  made for ABCAC; it would be wrong if the Stripe account is shared with anything else. Use a Stripe
  account that only this portal uses.
- **After a full refund** the application or request is left as it is (staff get a task). The
  member's Application Status then reads Fee "Not recorded" while the application stays under
  review. Decide whether staff should also withdraw or reject such an application.
