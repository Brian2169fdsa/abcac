# 16 — Pathway map: original abcac.org → new site → Member Portal

Checked: December 12, 2026.

**What this is.** Every thing a visitor could apply for, request or pay for on the original
abcac.org, and where the same thing lives on the new site. The new public site takes no payments.
It explains each service and sends the visitor to the Member Portal, where the form is filled in
and the fee is paid.

**How the original was read.** 26 pages of the live abcac.org were fetched on December 12, 2026
(anonymous, read-only): the home page, the sitemap, every service page, the store and all 11
product pages. All loaded. The PDF forms linked from those pages were not opened; only their
names and links were read.

**How the new site was read.** From the code on this branch: every button on the public pages,
the address it points to, whether that portal page exists, and the fee in the catalog
(`src/data/products.json`, read through `src/lib/catalog.ts`).

## How a visitor gets from a public page to the right portal page

1. The visitor presses a button on a public page. The button points at a portal page
   (`/account/...`).
2. If they are not signed in, they see the gateway page (`/portal`) with **Create an account** and
   **Sign in**. The page they were heading for is kept.
3. **Sign in:** they land on that page.
4. **Create an account:** they get a confirmation email. See "Not confirmed" below: with the email
   wording currently recommended in `docs/ship/email-templates.md`, the confirmation link goes to
   the portal home, not to the page they were heading for.

## The map

"Matches" means the same service at the same fee. "Differs" means the fee or the rules are not the
same as the original; each of those is in the owner list below.

| # | Pathway | Original: page, fee, how it worked | New public page and button | Lands in the portal on | New fee | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Initial certification: CAC, CADAC, AADC, CPRS, CCS, CCJP, CPS | `/initial-certification`. Download the PDF manual(s), then upload through a web form or email them. Pay through **Pay Now** → `/initial-or-renewal-of-cert` → a store product. | `/initial-certification`, one card per credential, **Apply in the Member Portal** | That credential's own application (`/account/forms?workflow=initial:cac` … `initial:cps`) | See rows 2–4 | Matches |
| 2 | Initial fee: application + in-person exam | Store product, **$375** | `/initial-certification#payment-options`, `/certification-payment`, `/store` | Paid from the submitted application (`/account/applications`) | **$375** | Matches |
| 3 | Initial fee: application + remote exam | Store product, **$425** | Same as row 2 | Same as row 2 | **$425** | Matches |
| 4 | Initial fee: certification only (exam already passed) | Store product, **$150**, with a second choice: **"Auto Renew" $140 every 2 years** | Same as row 2 | Same as row 2 | **$150**, one-time only | Differs (no auto-renew price) |
| 5 | Peer Recovery Associate | Home page banner only, named **"Certified Peer Recovery Specialist–Associate (CPRS-A)"**. Its link goes to a section that does not exist. No form and no fee shown. | `/initial-certification#pr-a` (also answers to `#cprs-a`), **Apply in the Member Portal** | The PR-A application (`/account/forms?workflow=initial:pra`) | **$150** | New here. Name and fee to confirm |
| 6 | Renewal: counselor (CAC/CADAC/AADC), CPS, CCS, CCJP, CPRS | `/certification-renewal`. Download the PDF packet, upload through a web form. Pay through **Pay Now**. FAQ also allows check or money order, and mail to the PO Box. **$150**, with a second choice: **"Cert Renewal" $140 every 2 years (auto-renew)**. | `/certification-renewal`, one card per packet, **Complete in the Member Portal**. **Sign In to Pay Renewal Fee** for people who already submitted. | That packet's own form (`/account/forms?workflow=renewal:counselor` …). Payment: `/account/applications`. | **$150**, one-time only | Fee matches. Auto-renew price differs |
| 7 | Exam registration, in person | `/newpage` (Testing): pre-registration web form, then `/remote-or-inperson` → store product. **$225** | `/testing`, `/remote-or-inperson`, **Start In-Person Pre-Registration** | The exam form with in-person chosen (`/account/testing?mode=in_person`) | **$225** | Matches |
| 8 | Exam registration, remote | Same. **$275** ("$50 remote proctoring fee in addition to exam cost") | Same pages, **Start Remote Pre-Registration** | The exam form with remote chosen (`/account/testing?mode=remote`) | **$275** | Matches |
| 9 | Exam plus an ABCAC credential | "For only $150.00 more" on the testing form; paid as the $375 / $425 products | `/testing` (one line under the two options) | Ticked on the exam form | **+$150** on top of row 7 or 8 | Matches |
| 10 | Exam retake | Testing FAQ: wait 90 days, **"retest fee of $225"**, contact ABCAC | `/testing` FAQ: wait 90 days, contact ABCAC. No fee stated. | A new exam pre-registration | $225 in person, $275 remote | Differs slightly (see owner list) |
| 11 | Special testing accommodations | PDF form, emailed to ABCAC when paying for the exam. No fee. | `/testing`, **Complete Form in the Member Portal**, or download the paper form | The accommodations form (`/account/forms?workflow=testing:accommodations`) | None | Matches |
| 12 | Reciprocity into Arizona | `/reciprocity`. Current board starts it. **"Fee: $150 (due upon approval)"**, paid with the certification-only store product. | `/reciprocity`, **Submit Inbound Notice** | The reciprocity form on the Requests page | **No fee** ("ABCAC inbound notice: no fee") | **Differs** |
| 13 | Reciprocity out of Arizona | `/reciprocity`. Email ABCAC for the Reciprocity Request Form. **No fee stated.** | `/reciprocity`, **Start Outbound Transfer** | The reciprocity form on the Requests page | **$150** per credential | **Differs** |
| 14 | IC&RC International Certificate | `/ic-rc` and `/certification-renewal`. Email ABCAC, who "now processes these requests directly". **$30 per certificate.** | `/ic-rc` links to IC&RC's own order form; `/certification-renewal` links to Contact | Not in the portal | **$35** digital, **$45** digital + mailed (shown as IC&RC's prices; not in the catalog) | **Differs** |
| 15 | Certification Sync | Home page: PDF form, upload form, then pay the store product. **$15 per month moved.** | `/certification-sync` (calculator, **Start your sync request**) | The sync request (`/account/certification-sync`) | **$15 per month moved** | Matches |
| 16 | Printed certificate copy | Home page notice: **$25**, by email or "through the ABCAC portal". Not a store product. | Home page notice, `/store/printed-certificate-copy` | The payment page with that item open (`/account/payments?product=printed-certificate-copy`) | **$25** | Matches |
| 17 | CEU provider annual fee | `/ceu`, **Submit $500 Annual CEU Fee** → store product. **$500 per year.** | `/ceu`, **Pay Annual Provider Fee in the Member Portal** | The payment page with that item open | **$500 per year** | Matches |
| 18 | CEU workshop endorsement | `/ceu`. PDF application, emailed or uploaded. Three store products: **$250 / $375 / $500** (up to 8 hours / 9–15 / more than 15). | `/ceu`, **Apply With This Tier**, **Complete Workshop Form in the Member Portal** | The workshop form (`/account/forms?workflow=ceu:workshop`); the tier is chosen at payment | **$250 / $375 / $500** | Matches |
| 19 | Board member application | PDF on most pages, emailed back. No fee. | `/board-application`, **Start the Board Application in the Member Portal** | The board application (`/account/forms?workflow=board:member`) | None | Matches |
| 20 | Contact / help message | Short form on every page; `/contact-us` | `/contact` (old address redirects) | Not in the portal | None | Matches |
| 21 | Fee list | `/store`: a shop with cart and checkout | `/store`: "Fees", a list only. Each fee page has **Sign In** and **Create Your Free Account**. | The portal page for that fee | As above | Matches (no cart, by the owner's rule) |
| 22 | "Choose Your Cert Path" | `/choose-your-cert-path`: two buttons, Initial or Renewal | Home page hero has the same two buttons. The old address is not redirected. | — | — | Missing redirect only |
| 23 | Verification of certification | Not on the original | `/verify`: public lookup and a written-verification request form. Free. | Members can also ask from the Requests page | None | New here |
| 24 | Name change | Not on the original | No public page | The Requests page in the portal | None | New here |

Three catalog items were never store products on the original: the PR-A application fee (row 5),
the printed certificate copy (row 16) and the reciprocity transfer fee (row 13).

## Fee differences (nothing was changed; these are for the owner)

| Item | Original | New | Where each comes from |
| --- | --- | --- | --- |
| Reciprocity into Arizona | $150, due upon approval | No fee | abcac.org `/reciprocity` ("Fee: $150 (due upon approval)"); new `/reciprocity` inbound card and the portal's confirmation message |
| Reciprocity out of Arizona | No fee stated | $150 per credential | abcac.org `/reciprocity`; catalog `icrc-reciprocity-transfer` |
| International Certificate | $30 per certificate, requested from ABCAC | $35 digital / $45 digital + mailed, ordered from IC&RC | abcac.org `/ic-rc`; new `/ic-rc` "Current order options" |
| Renewal, auto-renew choice | $140 every 2 years (instead of $150) | Not offered | abcac.org `/product/certification-renewal-2-year-credential-renewal-fee`; catalog has $150 one-time only |
| Certification only, auto-renew choice | $140 every 2 years (instead of $150) | Not offered | abcac.org `/product/certification-certification-only-fee-already-passed-ic&rc-exam`; catalog has $150 one-time only |
| Exam retake | "Retest fee of $225" | Not stated; a new registration costs $225 in person or $275 remote | abcac.org `/newpage` FAQ; new `/testing` FAQ |
| PR-A / CPRS-A application | No fee shown | $150 | abcac.org home page; catalog `peer-recovery-associate-application-fee` (from the ABCAC-supplied PR-A manual) |
| Initial certification, FAQ wording | "The cost for initial certification is $150 (exam fee not included)" | "$375 in person, $425 remote, $150 certification only" | Same three prices as the original store; only the FAQ sentence is worded differently |

Every other fee is the same on both sites: $375, $425, $150, $150 (renewal), $225, $275,
$15 per month, $25, $250 / $375 / $500, $500 per year.

## Fixed in this pass

| # | What was wrong | Fix |
| --- | --- | --- |
| 1 | All four reciprocity buttons opened the top of the Requests page, which starts with Name Change. The visitor had to scroll to find the reciprocity form. | They now open the reciprocity form itself, and that survives sign-in and sign-up. `src/app/(site)/reciprocity/page.tsx:26,104-107,239,265,298,337`; `src/lib/portal-routing.ts:21-22,40-45` |
| 2 | The reciprocity fee page (`/store/icrc-reciprocity-transfer`) had the same problem. | Same destination. `src/lib/portal-routing.ts:40-45` |
| 3 | The PR-A fee page (`/store/peer-recovery-associate-application-fee`) opened the general certification chooser, where the visitor had to pick "Initial" and then "PR-A" again. | It now opens the PR-A application. `src/lib/portal-routing.ts:25-29` |
| 4 | On Renewal, **Sign In to Pay Renewal Fee** sat under "Already submitted your documentation?" but opened the page for starting a new application. | It now opens the member's applications, where the fee is paid from the submitted packet. `src/app/(site)/certification-renewal/page.tsx:336,345` |
| 5 | On Initial Certification, "Already submitted your documentation?" had no button to the place where the fee is paid. Its main button led to a second public page showing the same three fees. | New main button **Sign In to Pay From Your Application** opens the member's applications. The second fee page is now a small text link. `src/app/(site)/initial-certification/page.tsx:3,463-468` |
| 6 | The Initial Certification Fees page had no route for someone who has already applied. | Added **Already Applied? Sign In to Pay**. `src/app/(site)/certification-payment/page.tsx:82,129` |
| 7 | Testing: beside the $275 remote price, the page said "Remote proctoring fee: $50, in addition to the exam cost", which reads as $325. | Now says the remote price already includes the $50. `src/app/(site)/testing/page.tsx:341` |
| 8 | The original calls the new peer credential "CPRS-A"; the new site only said "PR-A". The original's link (`#cprs-a`) had no matching section. | Added "Also listed as Certified Peer Recovery Specialist–Associate (CPRS-A)" on the home page and the credential card, and made `#cprs-a` work. `src/app/(site)/page.tsx:147`; `src/app/(site)/initial-certification/page.tsx:355-357,365` |
| 9 | Renewal page intro said "secure payment" without saying where. | Now "payment in the Member Portal". `src/app/(site)/certification-renewal/page.tsx:148` |

Tests: `tests/portal-routing.test.ts:3,34-37,45-56` cover fixes 1–3.

## Left as is, with the reason

| Item | Where | Why |
| --- | --- | --- |
| **Sign In to Apply**, **Begin Your Application** (Initial) and **Sign In to Submit Documents** (Renewal) point at `/account/forms`, which forwards to the certification chooser. | `src/app/(site)/initial-certification/page.tsx:456,528`; `src/app/(site)/certification-renewal/page.tsx:325` | The landing page is right; only the address is indirect. The browser tests (`e2e/journeys/10-handoff.spec.ts:69-84`) check these exact addresses and belong to another workstream. |
| The three **Continue with … Package** buttons all open the same chooser; the package is not carried over. | `src/app/(site)/initial-certification/page.tsx:475,483,491`; `src/app/(site)/certification-payment/page.tsx:103` | Same browser test. The page now says the fee is chosen again at payment. Once the chooser's new "open on Initial / Recertification" links are finished (another workstream, `src/components/portal/certification-links.ts`), these and **Start Your Renewal** can use them. |
| `/store` top buttons open the portal Payments page, which only lists the two pay-directly items. | `src/app/(site)/store/page.tsx:29-30` | That page links on to exam registration, sync and reciprocity. |

## For other workstreams (not edited here)

1. **Browser tests to update after fixes 2 and 3:** `e2e/payments/01-menu-catalog-handoff.spec.ts:20`
   (PR-A fee page now goes to `/account/forms?workflow=initial%3Apra`) and `:24` (reciprocity fee
   page now goes to `/account/requests#reciprocity`).
2. **Old addresses:** `/choose-your-cert-path` has no redirect (suggest → `/initial-certification`).
   `/initial-or-renewal-of-cert` redirects to `/initial-certification`; the original page was the
   fee chooser, so `/certification-payment` is the closer match. Both are in `next.config.mjs`.
3. **Portal chooser wording:** `src/components/certification-hub.tsx` lists AADC as "Advanced
   Alcohol & Drug Abuse Counselor". The original and the public pages say "Advanced Alcohol and
   Drug Counselor".
4. **Confirmation email:** see "Not confirmed" below.
5. **Unit test failing from in-progress portal work, not from this pass:**
   `tests/account-dashboard-standing.test.ts:80` expects `/account/certification?path=renewal` and
   gets `/account/certification`.

## Not confirmed

- **Sign-up from a specific page.** The app passes the destination to the confirmation email, and
  the sign-in link on the "Check your email" page keeps it. But the email wording recommended in
  `docs/ship/email-templates.md` (section 4) always continues to the portal home. A new visitor who
  presses "Apply for CADAC", creates an account and confirms by email will land on the portal home
  and must find the application again. This was read from the code and the document, not tested
  against the live sign-in service.
- **Account approval switch.** If `PORTAL_ACCOUNT_APPROVAL_REQUIRED` is turned on, new accounts go
  through onboarding first; whether the destination is kept there was not checked.
- **PDF forms** on the original were not opened, so fees or instructions printed only inside them
  are not in this map.
- No browser test was run in this pass. Type check, lint and unit tests were.

## Owner decisions

1. **Reciprocity fees.** The original charges $150 to transfer **into** Arizona and states no fee
   to transfer **out**. The new site is the other way round: free in, $150 out. Which is right, or
   are both charged?
2. **International Certificate.** $30 through ABCAC (original) or $35 / $45 through IC&RC's own
   form (new)? If ABCAC still processes these itself, it needs a request form and a fee in the
   portal.
3. **Auto-renew at $140 every 2 years** for renewal and for certification-only: keep offering it,
   or drop it? The new site has $150 one-time only.
4. **PR-A or CPRS-A.** Which name should the site use, and is the $150 application fee correct?
   The original shows no fee for it.
5. **Exam retake.** Is a retake the normal registration fee ($225 in person, $275 remote), or a
   flat $225?
6. **Check or money order by mail.** The original renewal FAQ accepts these. Should the public
   pages say so, or is the portal the only route?
7. **Remote exam wording.** Confirm that $275 is the whole remote price ($225 + $50) with nothing
   added later.
