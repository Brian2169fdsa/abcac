# Verified state of the launch — 2026-12-11

What was checked against production on 2026-12-11, and what is left. Every line
under "Verified" was observed directly (HTTP probes of the deployed app, a full
crawl of abcac.org, read-only queries of the production Supabase project). Nothing
here was taken from earlier status documents.

## Verified

### Public website (abcac.org)

- Still the Duda site. 43 pages crawled. No page links to the member portal.
- Its "Sign in" is Duda's own membership login, unrelated to the portal accounts.
- Renewal and application flows are still download-a-PDF, upload through a Duda
  form, pay through the Duda store.
- Placeholder content is live: "(Insert actual payment link here)" on
  `/reciprocity`; "10 Street Name, City Name", 555-555-5555 and "Book an Audit" in
  the header; four SEO template blog posts; store categories Yoga, Apparel,
  Personal Training, Accessories, Material, Online Classes; `/newpage` titled
  "Testing".
- `portal.abcac.org` does not exist in DNS (NXDOMAIN).

### Deployed app (abcac.vercel.app)

- `/`, `/portal`, `/login`, `/signup`, `/forgot`, `/verify`, `/directory`,
  `/store`, `/testing`, `/certification-payment` return 200.
- `/account` redirects to `/portal?next=/account`; `/admin` redirects to
  `/login?next=/admin`.
- `POST /api/stripe/checkout` without a session returns 401
  `authentication_required`, not 503 `payments_paused`. So
  `NEXT_PUBLIC_PAYMENTS_ENABLED=false` is **not** set in production (or the
  deployment predates the switch).
- `/api/cron/reminders` returns 503: `CRON_SECRET` is not set, reminders are not
  running. `reminder_log` has 0 rows.

### Production database

| Check | Result |
|---|---|
| Auth users / profiles | 332 / 332 (326 approved, 6 pending) |
| Users who have ever signed in | 5 (latest 2026-11-21) |
| Staff roles | 1 admin, 1 superadmin |
| Certifications | 300 (156 active, 144 expired) |
| CEU records | 81 (57 approved, 24 pending) |
| Applications | 8, all still `submitted` (April–June 2026) |
| Invoices | 34 (28 paid, 6 unpaid), none with a Stripe payment intent |
| Payments | 63, every one a `cs_demo_` seed row — no real Stripe payment exists |
| Legacy roster | 455 rows, 312 claimed, **0 invited**, 10 in `review` |
| Migration 049 (`certifications.source_application_id`) | not applied |
| Migration 050 (`verification_requests.letter_path`) | not applied |
| Migration 051 (`testing_request_id`) | not applied |
| Migrations 046–048, 052–056 | could not be determined over REST (triggers/functions only) |

### Code

- `main` is 9 commits behind `claude/tender-allen-fr2r8i` (PR #170, mergeable,
  checks green). Those commits include the live Stripe provisioning script and
  the Certification Sync pricing fix.
- `src/data/stripe-price-map.live.json` is `{}`.
- Test suite on the launch branch: 1,027 passing; `tsc --noEmit` clean.

### Not verified

- No sign-in was performed as a member or as staff, so no flow was exercised in a
  browser against production.
- Whether Resend / Supabase custom SMTP is configured, and the Supabase Auth
  redirect allow-list, are not visible from outside.

## What is left, in order

Owner actions (nobody else can do these):

1. Rotate the Supabase service-role key. It was committed in the old
   `abcac-member-portal` repository and still works. Update
   `SUPABASE_SERVICE_ROLE_KEY` in Vercel afterwards.
2. Run `docs/ship/apply-046-068.sql` in the Supabase SQL Editor and check the
   VERIFY summary (rows 1–31 must read OK). The script was dry-run on a local
   PostgreSQL 16; see `docs/ship/07-migration-dry-run.md`.
3. Merge PR #170 and the follow-up PR that adds this document.
4. Vercel production environment: `NEXT_PUBLIC_PAYMENTS_ENABLED=false`,
   `PORTAL_ACCOUNT_APPROVAL_REQUIRED=true`, `CRON_SECRET`, `RESEND_API_KEY`,
   `RESEND_FROM_EMAIL`, `NEXT_PUBLIC_SITE_URL`. Redeploy.
5. Resend domain verification for abcac.org, then Supabase Auth custom SMTP.
6. Supabase Auth URL configuration: Site URL and `/auth/callback` redirect for
   the production host.
7. DNS: create `portal.abcac.org` and attach it to the Vercel project.
8. Smoke test on production as a member and as staff
   (`LAUNCH-CHECKLIST-2026-09.md`, step 8).
9. Classify the 10 roster rows in `review`, then send invitations in batches.
10. On abcac.org: add a "Member Portal" link to `portal.abcac.org`, replace the
    Duda sign-in, and remove the placeholder content listed above.

Turning payments on afterwards: `LAUNCH-CHECKLIST-2026-09.md`, "Turning payments
on". The 8 applications that have sat in `submitted` since spring should be
reviewed by staff as part of the smoke test.
