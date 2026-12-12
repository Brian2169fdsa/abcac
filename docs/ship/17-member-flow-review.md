# 17 — Member portal flow review

Scope: the signed-in member portal (`/account/**`), looked at the way a member uses it — arrive to do one thing, do it, pay if needed, see what happens next. Both payment states were checked (`NEXT_PUBLIC_PAYMENTS_ENABLED` off and on).

Rule followed: fix what is safe without touching the data model, API contracts or business rules. Anything bigger is in "Left for the owner" with a recommendation.

"Clicks" below count button/link presses from the dashboard, not form fields.

## What changed, in one paragraph

The dashboard now opens with one **Start here** card: the single most pressing thing with a button that goes straight to it. Three lists that repeated the same items (Action Items, Complete your profile, Recent Activity) are gone from the dashboard. Renew and apply links open the Certification page with the choice already made. Fees shown in the portal come from the product catalog instead of being typed into pages. The fee prompt on Application Status is at the top of each application. A printed certificate can be ordered from the certificate page. The reciprocity link lands on the reciprocity form.

## Links the public site can use

| Purpose | Link |
|---|---|
| Apply, chooser already on "Initial Certification" | `/account/certification?path=initial` |
| Apply for a known credential | `/account/certification?path=initial&credential=CAC` (CAC, CADAC, AADC, CCS, CCJP, CPRS, CPS, PRA) |
| Renew, chooser already on "Recertification" | `/account/certification?path=renewal` |
| Renew a known credential | `/account/certification?path=renewal&credential=CADAC` (PRA has no renewal packet and is ignored) |
| Straight into a packet | `/account/forms?workflow=initial%3Acac` (existing) |
| Already applied, pay the fee | `/account/applications` (fee prompt is first on each card; `#pay-<application id>` jumps to one) |
| Reciprocity form | `/account/requests#reciprocity` |
| Printed certificate copy | `/account/payments?product=printed-certificate-copy` or `/account/certifications#printed-copy` |

An unknown `path` or `credential` is ignored and the plain chooser shows.

## Task by task

### 1. Finish onboarding and wait for approval
- Before: fill the registration form → "Your account is under review … You'll receive an email". Nothing said whether anything else was needed or who to ask.
- After: same steps. The wait screen now adds that there is nothing more to do, what opens after approval, and the ABCAC email and phone for corrections. First-time applicants are told to leave the "certifications you hold" section blank.
- Left for the owner: no timeframe is given for approval; a member who arrived from a public-site button loses that destination (every page sends them to onboarding until approved).

### 2. Start and submit an application (each credential)
- Before: dashboard → Certification → Initial Certification → choose credential → Start Application (4 clicks). The dashboard gave an applicant "Renew Certification" as a shortcut.
- After: Start here "Start application" → choose credential → Start Application (3). From a public link with the credential named: 1 click. Shortcuts now match the member (not certified: Apply, Exam Registration, Application Status).
- The chooser now shows the fee for the chosen credential, from the catalog, before the member starts.
- An applicant whose application is approved is no longer told to start another one; the card points to Exam Registration and says nothing is needed if the exam is already passed.
- Fixed name: AADC is "Advanced Alcohol and Drug Counselor".

### 3. Pay the application fee
- On: after submitting, the packet page shows "Final step: pay your fee". Buttons now carry the amount ("Application + in-person exam fee — $375.00"). Then payment details → Proceed to Payment → card page. The payment page shows the fee being paid first under "Your payment"; the rest of the catalog is below under "Other ABCAC fees". The credential is filled in from the application.
- Returning later to pay: Application Status. Before, the pay box sat under the timeline and three status tiles. After, a banner at the top names the application waiting for its fee and the pay box is first on the card.
- Off: no pay buttons; the standard "Online payment opens shortly" notice (check or money order) appears in the same place, first on the card.
- Left for the owner: three fee choices are offered after submission; "Fee: Not recorded" wording.

### 4. Request an exam and pay the exam fee
- Steps unchanged: Exam Registration → fill the form → Save & Continue to Payment → Continue to secure payment. Off: the request saves and the page shows the amount and how to pay; no pay button.
- After: when a saved request is unpaid, Start here says "Pay for your exam registration" and links there.

### 5. Log CEUs
- Steps unchanged: Log CEU Hours → fill → submit (2). Start here shows "Log N more CEU hours" for a holder when nothing more urgent is open.
- Left for the owner: the "Renewal compliance" card repeats the tiles above it.

### 6. Renew and pay the renewal invoice
- Before: Renewals → Start Renewal → the Certification chooser with nothing chosen → Recertification → choose credential → Start Recertification (5 clicks, choosing the credential the member had just clicked on).
- After: Start Renewal (dashboard card, credential card or Renewals page) → Start Recertification (2). The credential is preselected.
- The "$150" renewal fee on the chooser comes from the catalog. With payments off the chooser says how payment works for now.
- Renewal invoice: Start here "Pay your invoice — $150.00 due" → Invoices & Receipts → Pay Now (on) or the check/money order notice in the row (off).
- An expired member is offered "Renew" rather than "Apply".

### 7. Reciprocity (into / out of Arizona) and its fee
- Before: "IC&RC Transfer" opened the top of the Requests page; the reciprocity form is the third form down. The credential had to be typed.
- After: the link lands on the reciprocity form (checked at 1280 and 390 wide: the heading sits below the fixed header). The member's credentials are offered, and filled in when there is only one.
- On: one button, "Submit & Pay $150". Off: submit, with the notice shown beside the button; an unpaid outbound request in the list now has a "How to pay the $150.00 fee" link (before it showed no way forward).

### 8. Order a printed certificate copy
- Before: only reachable through the Payments page, which is hidden from the menu when payments are off — so, off, there was no way to find it.
- After: Certificate & Wallet Card has "Need a printed certificate?" with the catalog price. On: "Order a printed copy — $25.00" → Proceed to Payment (2 clicks). Off: "How to order a printed copy" → name, price and the check/money order instructions.

### 9. Certification sync
- Steps unchanged. The "$15" on the dashboard and in the checkout form now come from the catalog.

### 10. Verification request
- Steps unchanged (form → Submit). The success message now also says what happens next.

### 11. Name change
- No change. Clear as it is.

### 12. Upload a document
- Before: the upload form was below the checklist and the list of documents.
- After: the request from ABCAC (if any) and the upload form are first. Start here shows "Upload the document ABCAC requested" ahead of everything else.

### 13. Read messages
- Unchanged page. An unread message appears on Start here.

### 14. Find invoices and receipts
- Unchanged page. The dashboard's Payment History footer pointed to "tabs above" that do not exist; it now links to Invoices & Receipts.

## Dashboard
- Added: Start here (one action, in this order: document requested, item sent back, unread message, exam to pay, invoice to pay, draft application, expired credential, renewal due, approved application awaiting exam, start an application, CEU hours, profile).
- Removed: Action Items, Complete your profile card, Recent Activity (all repeated Your Next Steps or Your activity). "Tasks for You" shows only when there are tasks.
- Your Next Steps: links say what they do ("Upload →", "Renew →", "How to pay →") instead of "Go →"; finished steps fold into "N completed steps".
- "IC&RC Status" tile renamed "Certification Status".

## Left for the owner

1. **Menu names.** "Certification" (apply/renew) sits beside "Certificate & Wallet Card" and "Application Status". Recommend renaming "Certification" to "Apply or Renew". "Payments" and "Invoices & Receipts" should be one item, "Payments & Receipts". "Continuing Education Unit Tracker" → "CEU Tracker". Activity / Notifications / Messages overlap. Not done: browser tests and the shared plan wording name these labels.
2. **"Fee: Not recorded"** on Application Status reads like a fault. Recommend "Not paid yet".
3. **Three fee choices after applying.** Recommend asking the exam plan in the packet so only one fee is shown.
4. **Payment details form** asks name, email and phone again (prefilled) before the card page. Recommend skipping it when the profile is complete.
5. **Paused-payment notice** says "Your form or request is saved" even where nothing was submitted (printed copy), and repeats in full in every unpaid invoice row. Recommend one notice above the table and a neutral first sentence.
6. **Next Steps with payments off** sends an unpaid invoice to the Payments page; Invoices & Receipts already shows it. Recommend pointing there (Start here already does). The plan text also says "from the Certification tab". Both live in `src/lib/member-plan.ts`.
7. **Pending approval:** state a timeframe, and return the member to where they were headed once approved.
8. **Dashboard length.** Payment History duplicates Invoices & Receipts, and Insights repeats Next Steps. Recommend removing both from the dashboard.
9. **CEU page:** remove the "Renewal compliance" card that repeats the tiles.
10. **Public site buttons** that still go to `/account/forms` or the plain chooser can use the links in the table above.

## How this was checked
- `npx tsc --noEmit`, `npx vitest run` (149 files, 2856 tests), `npx next lint`: all clean.
- New tests: `tests/account-next-action.test.ts` (Start here order, link shapes, catalog fee labels, and a scan that the touched pages hold no typed-in dollar amounts).
- Browser, local test stack only: holder, applicant, candidate, expired and pending accounts at 1280 wide, a selection at 390; payments off, then on.
- One browser test changed to match the new renewal link: `e2e/journeys/05-renewal.spec.ts`. The browser test suite itself was not run for this review.
- Not checked: the card page itself (no Stripe test key locally), and the paid state after a real card payment.
