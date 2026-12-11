# 12 — Public-site crawl

Run: December 11, 2026, against a production build (`next build` + `next start`) of this branch
with a dummy backend (`NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co`, dummy anon key, no
service key, `NEXT_PUBLIC_PAYMENTS_ENABLED=false`). No live service was contacted.

## How to re-run

```
next build && next start -p 3100          # with the dummy env above
BASE_URL=http://localhost:3100 node e2e/public/crawl.mjs
```

The script (`e2e/public/crawl.mjs`) needs only Playwright; it uses axe-core if it is installed.
It writes `crawl-out/report.md` and `crawl-out/report.json` (override with `OUT_DIR`), saves
full-page screenshots if `SHOT_DIR` is set, and exits 1 if any error-level finding remains.
It submits the contact form once (to `BASE_URL` only), so do not point it at production.

## Result

- **53 pages** opened at desktop (1280x800) and phone (iPhone 13, 390x844): 106 page loads, all HTTP 200.
- **111 internal link targets** resolved: none broken. 25 are portal hand-offs (`/account/...`),
  which redirect a signed-out visitor to `/portal?next=...` with the destination kept.
- **10 external links** (IC&RC, AZBBHE, Prometric): all `https://`, well-formed, none placeholder. Not fetched.
- **48 probes** (404, old routes, /verify and /directory with odd input, off-site `next=` values,
  contact form, skip link, focus ring, button contrast, mobile menu by keyboard): all pass after the fixes below.
- First run: 59 errors, 78 warnings. Final run: **0 errors**, 55 warnings (50 of them the same low-resolution logo; see "Left").
- No console errors or warnings on any page. No failed requests from the browser. No missing images,
  no image without alt text, no empty headings, no broken `#anchors`, no `#`/placeholder links.
- **No payment form on the public site**: no card field, no payment iframe, no checkout call on any
  public page. Every pay button leads into the Member Portal.

## Pages

| Route | Status | Title | Meta desc. | h1 | Phone overflow | Console errors (desktop/phone) | axe violations (desktop/phone) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/` | 200 | ABCAC — Arizona Board for Certification of Addiction Counselors | 173 chars | 1 | none | 0/0 | 0/0 |
| `/blog` | 200 | Knowledge Center \| ABCAC | 131 chars | 1 | none | 0/0 | 0/0 |
| `/blog/42-cfr-part-2-enforceable-arizona-sud-providers` | 200 | 42 CFR Part 2 Is Now Enforceable: What Arizona SUD Providers Must Do \| ABCAC | 169 chars | 1 | none | 0/0 | 0/0 |
| `/blog/ai-scribes-therapy-room-benefits-risks-consent` | 200 | AI Scribes in the Therapy Room: Benefits, Risks, and the Consent Problem \| ABCAC | 157 chars | 1 | none | 0/0 | 0/0 |
| `/blog/arizona-addiction-counselor-license-ladder-lact-laac-liac` | 200 | The Arizona Addiction-Counselor Licensing Ladder: LACT → LAAC → LIAC Explained \| ABCAC | 158 chars | 1 | none | 0/0 | 0/0 |
| `/blog/arizona-overdose-deaths-rising-national-decline` | 200 | Why Arizona's Overdose Numbers Are Rising While the Nation's Fall \| ABCAC | 161 chars | 1 | none | 0/0 | 0/0 |
| `/blog/certification-sync` | 200 | Certification Sync: one renewal date for all your credentials \| ABCAC | 110 chars | 1 | none | 0/0 | 0/0 |
| `/blog/certification-vs-licensure-arizona-addiction-counselors` | 200 | Certification vs. Licensure in Arizona: The One Distinction Every Addiction Counselor Must Understand \| ABCAC | 178 chars | 1 | none | 0/0 | 0/0 |
| `/blog/contingency-management-methamphetamine-arizona` | 200 | Contingency Management: The Best Tool We Underuse for Meth Addiction \| ABCAC | 181 chars | 1 | none | 0/0 | 0/0 |
| `/blog/counseling-compact-live-arizona-lpc` | 200 | The Counseling Compact Is Live in Arizona: What LPCs Can (and Can't) Do Now \| ABCAC | 161 chars | 1 | none | 0/0 | 0/0 |
| `/blog/digital-certificates` | 200 | ABCAC is going digital: certificates now issued electronically \| ABCAC | 108 chars | 1 | none | 0/0 | 0/0 |
| `/blog/how-to-become-addiction-counselor-arizona-2026` | 200 | Getting Started as an Addiction Counselor in Arizona: The Complete 2026 Roadmap \| ABCAC | 168 chars | 1 | none | 0/0 | 0/0 |
| `/blog/icrc-adc-exam-format-scoring-domains` | 200 | Inside the IC&RC ADC Exam: Format, Scoring, and the 4 Domains \| ABCAC | 164 chars | 1 | none | 0/0 | 0/0 |
| `/blog/icrc-exam-prep` | 200 | Preparing for your IC&RC certification exam \| ABCAC | 98 chars | 1 | none | 0/0 | 0/0 |
| `/blog/sb1062-lisac-to-liac-arizona-addiction-counselors` | 200 | From LISAC to LIAC: What SB1062 Changed for Arizona Addiction Counselors \| ABCAC | 164 chars | 1 | none | 0/0 | 0/0 |
| `/board-application` | 200 | Board Member Application \| ABCAC | 162 chars | 1 | none | 0/0 | 0/0 |
| `/certification-payment` | 200 | Initial Certification Fees \| ABCAC | 166 chars | 1 | none | 0/0 | 0/0 |
| `/certification-renewal` | 200 | Certification Renewal \| ABCAC | 146 chars | 1 | none | 0/0 | 0/0 |
| `/certification-sync` | 200 | Certification Sync \| ABCAC | 125 chars | 1 | none | 0/0 | 0/0 |
| `/ceu` | 200 | CEU Providers & Workshop Endorsement \| ABCAC | 139 chars | 1 | none | 0/0 | 0/0 |
| `/checkout/cancel` | 200 | Payment Cancelled \| ABCAC | 150 chars | 1 | none | 0/0 | 0/0 |
| `/checkout/success` | 200 | Payment Confirmed \| ABCAC | 150 chars | 1 | none | 0/0 | 0/0 |
| `/code-of-ethics` | 200 | Code of Ethics \| ABCAC | 93 chars | 1 | none | 0/0 | 0/0 |
| `/contact` | 200 | Contact Us \| ABCAC | 113 chars | 1 | none | 0/0 | 0/0 |
| `/directory` | 200 | Counselor Directory \| ABCAC | 109 chars | 1 | none | 0/0 | 0/0 |
| `/faq` | 200 | FAQ \| ABCAC | 121 chars | 1 | none | 0/0 | 0/0 |
| `/forgot` | 200 | ABCAC — Arizona Board for Certification of Addiction Counselors | 150 chars | 1 | none | 0/0 | 0/0 |
| `/ic-rc` | 200 | IC&RC Credentials, Exams & International Certificates \| ABCAC | 171 chars | 1 | none | 0/0 | 0/0 |
| `/initial-certification` | 200 | Initial Certification \| ABCAC | 149 chars | 1 | none | 0/0 | 0/0 |
| `/login` | 200 | ABCAC — Arizona Board for Certification of Addiction Counselors | 150 chars | 1 | none | 0/0 | 0/0 |
| `/portal` | 200 | Member Portal \| ABCAC | 117 chars | 1 | none | 0/0 | 0/0 |
| `/privacy` | 200 | Privacy Policy \| ABCAC | 78 chars | 1 | none | 0/0 | 0/0 |
| `/reciprocity` | 200 | IC&RC Reciprocity Transfers \| ABCAC | 156 chars | 1 | none | 0/0 | 0/0 |
| `/remote-or-inperson` | 200 | Remote or In-Person \| ABCAC | 209 chars | 1 | none | 0/0 | 0/0 |
| `/signup` | 200 | ABCAC — Arizona Board for Certification of Addiction Counselors | 150 chars | 1 | none | 0/0 | 0/0 |
| `/store` | 200 | Fees \| ABCAC | 180 chars | 1 | none | 0/0 | 0/0 |
| `/store/annual-credential-fee-approved-ceu-providers` | 200 | Fee: Annual Credential Fee – Approved CEU Providers \| ABCAC | 117 chars | 1 | none | 0/0 | 0/0 |
| `/store/certification-certification-only-fee-already-passed-icrc-exam` | 200 | Fee: Certification Certification-Only Fee – Already Passed IC&RC Exam \| ABCAC | 103 chars | 1 | none | 0/0 | 0/0 |
| `/store/certification-renewal-2-year-credential-renewal-fee` | 200 | Fee: Certification Renewal – 2-Year Credential Renewal Fee \| ABCAC | 99 chars | 1 | none | 0/0 | 0/0 |
| `/store/certification-sync` | 200 | Fee: Certification Sync \| ABCAC | 116 chars | 1 | none | 0/0 | 0/0 |
| `/store/ceu-workshop-endorsement-9-15-contact-hours` | 200 | Fee: CEU Workshop Endorsement (9–15 Contact Hours) \| ABCAC | 104 chars | 1 | none | 0/0 | 0/0 |
| `/store/ceu-workshop-endorsement-more-than-15-contact-hours` | 200 | Fee: CEU Workshop Endorsement (More Than 15 Contact Hours) \| ABCAC | 97 chars | 1 | none | 0/0 | 0/0 |
| `/store/ceu-workshop-endorsement-up-to-8-contact-hours` | 200 | Fee: CEU Workshop Endorsement (Up to 8 Contact Hours) \| ABCAC | 96 chars | 1 | none | 0/0 | 0/0 |
| `/store/icrc-reciprocity-transfer` | 200 | Fee: IC&RC Reciprocity Transfer \| ABCAC | 109 chars | 1 | none | 0/0 | 0/0 |
| `/store/initial-certification-full-application-exam-fee` | 200 | Fee: Initial Certification – Full Application & Exam Fee \| ABCAC | 136 chars | 1 | none | 0/0 | 0/0 |
| `/store/initial-certification-full-application-exam-fee-remote-proctored-exam` | 200 | Fee: Initial Certification – Full Application & Exam Fee (Remote Proctored Exam) \| ABCAC | 117 chars | 1 | none | 0/0 | 0/0 |
| `/store/peer-recovery-associate-application-fee` | 200 | Fee: Peer Recovery Associate (PR-A) Application Fee \| ABCAC | 116 chars | 1 | none | 0/0 | 0/0 |
| `/store/printed-certificate-copy` | 200 | Fee: Printed Certificate Copy \| ABCAC | 133 chars | 1 | none | 0/0 | 0/0 |
| `/store/testing-for-licensure-with-azbbhe` | 200 | Fee: Testing for Certification with ABCAC and/or Licensure with AZBBHE – In Person \| ABCAC | 104 chars | 1 | none | 0/0 | 0/0 |
| `/store/testing-for-licensure-with-azbbhe-remote-proctored-exam` | 200 | Fee: Testing for Certification with ABCAC and/or Licensure with AZBBHE – Remote Proctored Exam \| ABCAC | 90 chars | 1 | none | 0/0 | 0/0 |
| `/terms` | 200 | Terms of Use \| ABCAC | 91 chars | 1 | none | 0/0 | 0/0 |
| `/testing` | 200 | IC&RC Exam Testing \| ABCAC | 153 chars | 1 | none | 0/0 | 0/0 |
| `/verify` | 200 | Verify a Certification \| ABCAC | 171 chars | 1 | none | 0/0 | 0/0 |

Sign-in pages (`/login`, `/signup`, `/portal`) were opened once each; their `?next=` variants are
covered in the hand-off table.

## Which public pages need the database, and what they show without it

| Page | Needs data for | Without the database |
| --- | --- | --- |
| `/directory` | the list of counselors | "The directory is temporarily unavailable" with a link to the official verification request (fixed; it used to say "No counselors match your search") |
| `/verify?cert=...` / `?name=...` | the lookup result | "The lookup is temporarily unavailable ... this is not a result either way" (fixed; it used to say "No publicly listed credential found", which reads as "not certified") |
| `/verify` request form | saving the request | "Sorry, we could not submit your request. Please try again later." |
| `/contact` form | saving the message | "Sorry, your message could not be sent..." with the office email and phone (fixed wording) |
| chat bubble (every page) | the AI assistant | "The AI assistant isn't enabled yet. Please check back soon." |
| `/login`, `/signup`, `/forgot` | sign-in | shows the browser's raw text "Failed to fetch" (left; see below) |

Every other public page is static and does not depend on the database.

## Hand-offs into the portal

"Lands on" is where a signed-out visitor ends up. `%253A` is a correctly double-encoded `:`
inside `next`; it decodes back to the original workflow key after sign-in.

| Link target | Lands on (signed out) | Link text | Linked from |
| --- | --- | --- | --- |
| `/account` | `/portal?next=%2Faccount` | Member Portal; Open Member Portal; Member Portal Sign In; Go to Member Portal | /, /initial-certification, /certification-renewal (+47) |
| `/account/certification` | `/portal?next=%2Faccount%2Fcertification` | Continue with In-Person Package; Continue with Remote Package; Continue with Certification Only; Sign In to Pay Renewal Fee; Start Your Renewal | /initial-certification, /certification-renewal, /certification-payment |
| `/account/forms` | `/portal?next=%2Faccount%2Fforms` | Sign In to Apply; Begin Your Application; Sign In to Submit Documents | /initial-certification, /certification-renewal |
| `/account/forms?workflow=board%3Amember` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dboard%253Amember` | Start the Board Application in the Member Portal; Start the Board Application | /board-application |
| `/account/forms?workflow=ceu%3Aworkshop` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dceu%253Aworkshop` | Apply With This Tier; Complete Workshop Form in the Member Portal | /ceu |
| `/account/forms?workflow=initial%3Aaadc` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Aaadc` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Acac` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Acac` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Acadac` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Acadac` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Accjp` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Accjp` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Accs` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Accs` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Acprs` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Acprs` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Acps` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Acps` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=initial%3Apra` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dinitial%253Apra` | Apply in the Member Portal | /initial-certification |
| `/account/forms?workflow=renewal%3Accjp` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Drenewal%253Accjp` | Complete in the Member Portal | /certification-renewal |
| `/account/forms?workflow=renewal%3Accs` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Drenewal%253Accs` | Complete in the Member Portal | /certification-renewal |
| `/account/forms?workflow=renewal%3Acounselor` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Drenewal%253Acounselor` | Complete in the Member Portal | /certification-renewal |
| `/account/forms?workflow=renewal%3Acprs` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Drenewal%253Acprs` | Complete in the Member Portal | /certification-renewal |
| `/account/forms?workflow=renewal%3Acps` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Drenewal%253Acps` | Complete in the Member Portal | /certification-renewal |
| `/account/forms?workflow=testing%3Aaccommodations` | `/portal?next=%2Faccount%2Fforms%3Fworkflow%3Dtesting%253Aaccommodations` | Complete Form in the Member Portal | /testing |
| `/account/payments` | `/portal?next=%2Faccount%2Fpayments` | View Payments; Return to Member Portal | /checkout/success, /checkout/cancel |
| `/account/payments?product=annual-credential-fee-approved-ceu-providers` | `/portal?next=%2Faccount%2Fpayments%3Fproduct%3Dannual-credential-fee-approved-ceu-providers` | Pay Annual Provider Fee in the Member Portal | /ceu |
| `/account/payments?product=printed-certificate-copy` | `/portal?next=%2Faccount%2Fpayments%3Fproduct%3Dprinted-certificate-copy` | Member Portal | / |
| `/account/requests` | `/portal?next=%2Faccount%2Frequests` | Submit Inbound Notice; Start Outbound Transfer; Open Reciprocity Request; Start Reciprocity Request | /reciprocity |
| `/account/testing?mode=in_person` | `/portal?next=%2Faccount%2Ftesting%3Fmode%3Din_person` | Start In-Person Pre-Registration; Start In-Person Pre-Registration — $225.00 | /testing, /remote-or-inperson |
| `/account/testing?mode=remote` | `/portal?next=%2Faccount%2Ftesting%3Fmode%3Dremote` | Start Remote Pre-Registration; Start Remote Pre-Registration — $275.00 | /testing, /remote-or-inperson |
| `/forgot` | 200 (page) | Forgot password? | /login |
| `/login` | 200 (page) | Back to sign in | /forgot |
| `/login?next=%2Faccount` | 200 (page) | Sign in | /portal, /signup |
| `/login?next=%2Faccount%2Fcertification` | 200 (page) | Sign In to Continue | /store/initial-certification-full-application-exam-fee, /store/initial-certification-full-application-exam-fee-remote-proctored-exam, /store/certification-certification-only-fee-already-passed-icrc-exam (+2) |
| `/login?next=%2Faccount%2Fcertification-sync` | 200 (page) | Sign In to Continue | /store/certification-sync |
| `/login?next=%2Faccount%2Fforms%3Fworkflow%3Dceu%253Aworkshop` | 200 (page) | Sign In to Continue | /store/ceu-workshop-endorsement-up-to-8-contact-hours, /store/ceu-workshop-endorsement-9-15-contact-hours, /store/ceu-workshop-endorsement-more-than-15-contact-hours |
| `/login?next=%2Faccount%2Fpayments` | 200 (page) | Sign In to the Member Portal | /store |
| `/login?next=%2Faccount%2Fpayments%3Fproduct%3Dannual-credential-fee-approved-ceu-providers` | 200 (page) | Sign In to Continue | /store/annual-credential-fee-approved-ceu-providers |
| `/login?next=%2Faccount%2Fpayments%3Fproduct%3Dprinted-certificate-copy` | 200 (page) | Sign In to Continue | /store/printed-certificate-copy |
| `/login?next=%2Faccount%2Frequests` | 200 (page) | Sign In to Continue | /store/icrc-reciprocity-transfer |
| `/login?next=%2Faccount%2Ftesting` | 200 (page) | Sign In to Continue | /store/testing-for-licensure-with-azbbhe, /store/testing-for-licensure-with-azbbhe-remote-proctored-exam |
| `/portal?next=%2Faccount%2Fcertification-sync` | 200 (page) | Start your sync request | /certification-sync |
| `/signup?next=%2Faccount` | 200 (page) | Create an account | /portal |
| `/signup?next=%2Faccount%2Fcertification` | 200 (page) | Create Your Free Account | /store/initial-certification-full-application-exam-fee, /store/initial-certification-full-application-exam-fee-remote-proctored-exam, /store/certification-certification-only-fee-already-passed-icrc-exam (+2) |
| `/signup?next=%2Faccount%2Fcertification-sync` | 200 (page) | Create Your Free Account | /store/certification-sync |
| `/signup?next=%2Faccount%2Fforms%3Fworkflow%3Dceu%253Aworkshop` | 200 (page) | Create Your Free Account | /store/ceu-workshop-endorsement-up-to-8-contact-hours, /store/ceu-workshop-endorsement-9-15-contact-hours, /store/ceu-workshop-endorsement-more-than-15-contact-hours |
| `/signup?next=%2Faccount%2Fpayments` | 200 (page) | Create an Account | /store |
| `/signup?next=%2Faccount%2Fpayments%3Fproduct%3Dannual-credential-fee-approved-ceu-providers` | 200 (page) | Create Your Free Account | /store/annual-credential-fee-approved-ceu-providers |
| `/signup?next=%2Faccount%2Fpayments%3Fproduct%3Dprinted-certificate-copy` | 200 (page) | Create Your Free Account | /store/printed-certificate-copy |
| `/signup?next=%2Faccount%2Frequests` | 200 (page) | Create Your Free Account | /store/icrc-reciprocity-transfer |
| `/signup?next=%2Faccount%2Ftesting` | 200 (page) | Create Your Free Account | /store/testing-for-licensure-with-azbbhe, /store/testing-for-licensure-with-azbbhe-remote-proctored-exam |

Checked and correct: each initial-certification credential goes to its own form
(`workflow=initial:cac` ... `initial:pra`), each renewal track to its own (`renewal:counselor`,
`ccs`, `cps`, `ccjp`, `cprs`), testing to `/account/testing` with `mode=in_person` or
`mode=remote`, reciprocity to `/account/requests`, sync to `/account/certification-sync`, the
board application to `workflow=board:member`, and the two direct-pay items (printed certificate
copy, CEU provider annual fee) to `/account/payments?product=<slug>`. An off-site or script
`next=` value on `/portal`, `/login` or `/signup` is dropped.

Old routes: `/portal/index.html` and `/portal/admin.html` return 404; `/portal/admin` redirects to
`/admin`; `/contact-us`, `/newpage`, `/home`, `/product/<slug>` redirect to their new pages.
`/board-application` is an information page whose only action is the portal hand-off (no public form).

## Defects fixed

| # | Defect | Fix |
| --- | --- | --- |
| 1 | `/verify` reported "No publicly listed credential found" and `/directory` "No counselors match your search" when the register could not be read at all. A visitor would take that as "not certified". | `src/lib/directory.ts:102` (`lookupCredentialsResult`) and `:158` (`searchDirectory`) now flag a failed read; `src/app/(site)/verify/page.tsx:168` and `src/app/(site)/directory/page.tsx:172` show a "temporarily unavailable" notice. Tests added in `tests/directory-lib.test.ts`. |
| 2 | Phone menu was not usable by keyboard or screen reader: not announced as a dialog, focus stayed on the page behind it, Tab walked out of it, and focus was lost on close. | `src/components/mobile-nav.tsx:96` (dialog role and label) and `:29-62` (focus moves in, Tab is kept inside, focus returns to the menu button). |
| 3 | `/certification-sync` scrolled sideways on a phone (60px). | `src/app/(site)/certification-sync/page.tsx:126,138` and `src/components/certification-sync-calculator.tsx:54-73`. |
| 4 | `/faq` had no main heading (`h1`). | `src/components/faq-section.tsx:34`, `src/app/(site)/faq/page.tsx:14`. |
| 5 | Low-contrast text on the navy footer and FAQ panels (4.26:1; 4.5:1 needed) on every page. | `src/components/site-footer.tsx:29,65`, `src/components/faq-section.tsx:32,36`. |
| 6 | Heading order skipped levels: footer "Quick links" was an `h4` under an `h2` on every page; the home page jumped from `h1` to `h3`. | `src/components/site-footer.tsx:65`, `src/app/(site)/page.tsx:146`. |
| 7 | Home page title read "ABCAC — Arizona Board ... \| ABCAC" (name twice). | `src/app/(site)/page.tsx:29`. |
| 8 | Contact form: the failure message was not announced to screen readers, gave no other way to reach the office, and the same "error sending" text appeared for a blank (spaces-only) field. The sending spinner had no name. | `src/components/contact-form.tsx:22-25,69-79`. Same announcements added to `src/components/verify-form.tsx:60,124`. |
| 9 | Wide tables in two blog articles could not be scrolled by keyboard on a phone. | `src/components/article-body.tsx:24`, `src/components/blog/article-content.tsx:68`. |
| 10 | The 404 page used the generic site title. | `src/app/not-found.tsx:4-7` ("Page not found", not indexed). |
| 11 | `/store/certification-sync` and `/certification-sync` had the same title. | `src/app/(site)/store/[slug]/page.tsx:16` (fee pages are now titled "Fee: ..."). |
| 12 | Terms, Privacy and Code of Ethics were missing from the sitemap; the internal `/styleguide` page was open to search engines. | `src/app/sitemap.ts:27-29`, `src/app/robots.ts:22-23`. |
| 13 | Two Prometric phone links were not in international format. | `src/app/(site)/testing/page.tsx:386-387`. |
| 14 | Stale comment said the header button pointed to `/contact`. | `src/lib/nav.ts:8`. |

## Left as is

| Item | Where | Why |
| --- | --- | --- |
| Sign-in, sign-up and forgot-password show the raw text "Failed to fetch" if the sign-in service cannot be reached. They also have no page title of their own and no `<main>` landmark. | `src/app/login/page.tsx:50`, `src/app/signup/page.tsx:101`, `src/app/forgot/page.tsx:42` | Outside this pass (portal sign-in files, being edited by another workstream on the same day). Suggested fix: show "We could not reach the sign-in service. Please try again in a few minutes." for network errors, and add a small `layout.tsx` with a title per page. |
| The ABCAC wordmark file is 163x56 pixels, so it is slightly soft on phones and high-density screens. | `public/brand/abcac-wordmark-maroon.png`, used by `src/components/brand-logo.tsx` | Needs artwork: an SVG or a PNG at least 500px wide. |
| Store pages for the two testing fees hand off to `/account/testing` without `mode=remote` / `mode=in_person` (the `/testing` page buttons do carry it). | `getProductPortalDestination` in `src/lib/portal-routing.ts` | Shared portal routing, outside this pass. The member can still pick the mode in the portal. |
| The 404 page has no site header or footer. | `src/app/not-found.tsx` | Design choice; it has "Back to Home" and "Contact Us". |
| Chat panel is not announced as a dialog. | `src/components/assistant/chat-widget.tsx` | Shared with the portal; outside this pass. |
| axe reports the large watermark numerals on the home page as low contrast. | `src/app/(site)/page.tsx:247` | Decorative and hidden from screen readers; the crawl now skips hidden decoration. |
| `/styleguide` is still reachable by URL. | `src/app/styleguide/page.tsx` | Now hidden from search engines. Remove the page if it should not be public at all. |

## Needs an owner or content decision

1. **Logo artwork**: supply a sharper wordmark (see above).
2. **Chat bubble**: it says "Need help? Send a message to our team." but opens an AI assistant, which answers "isn't enabled yet" until an AI key is configured. Either enable it before launch, hide the bubble until then, or reword it. The panel footer reads "Powered by Phoenix Creative Works"; confirm that credit is wanted.
3. **Home page figures**: "1200+ Certified Professionals", "57 IC&RC Member Boards", "100% Ethics Compliance Rate ... since 2022", "Trusted by 1,200+" (`src/app/(site)/page.tsx:41-44`, `src/lib/site-config.ts:9`). Please confirm each is accurate, the 100% claim especially.
4. **Testimonials** on the home page use initials ("T. Raymond, AADC & CPRS" etc., `src/lib/faqs.ts:44`). Confirm ABCAC has permission to publish them.
5. **Copyright year** in the footer is fixed text, "© 2026" (`src/lib/site-config.ts:22`); it will need changing in January.
6. **Sitemap and robots addresses** come from `NEXT_PUBLIC_SITE_URL`. If it is not set in production they will point at `http://localhost:3000`.
7. **Directory before the database is ready**: if the public directory view is missing in production, `/directory` and `/verify` lookups will now say "temporarily unavailable" rather than "no match".
