# 01 — Owner / Config Checklist (no code required)

These are the steps only the owner can do (credentials, DNS, deploy). The app **degrades gracefully**
until each is done — nothing crashes, but the corresponding feature is inert. Do these in order; most
are same-day once you have the accounts.

Legend: 🔴 = hard launch blocker · 🟠 = required for that feature to work · 🟢 = recommended.

---

## A. Payments — Stripe 🔴

Without this, online payment does not work: the live price list (`src/data/stripe-price-map.live.json`)
is currently empty (`{}`). There are two price lists, one for Stripe's test mode
(`stripe-price-map.test.json`, already filled in) and one for real payments (`stripe-price-map.live.json`).

- [ ] 🔴 Create/confirm the live Stripe account; get `STRIPE_SECRET_KEY` (`sk_live_…`) and
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_live_…`).
- [ ] 🔴 Run the seeder against live Stripe and commit the result:
  ```bash
  STRIPE_SECRET_KEY=sk_live_... npm run seed:stripe
  # with a live key this writes src/data/stripe-price-map.live.json — commit & deploy it
  # (with a test key it writes src/data/stripe-price-map.test.json instead)
  ```
  Verify every catalog slug gets a price ID — **especially** `icrc-reciprocity-transfer`,
  `certification-sync`, and the renewal-fee slug.
- [ ] 🔴 Register the webhook endpoint in Stripe → your site address + `/api/stripe/webhook`.
  Select exactly these ten events (this is the list the code in
  `src/app/api/stripe/webhook/route.ts` handles; anything else is ignored):
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.expired`
  - `checkout.session.async_payment_failed`
  - `invoice.paid`
  - `invoice.payment_failed`
  - `charge.refunded`
  - `charge.dispute.created`
  - `charge.dispute.closed`
  - `customer.subscription.deleted`

  Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET`. If the refund, dispute and failed
  payment events are left out, refunds and chargebacks made in Stripe will not show in the portal.
- [ ] 🟠 **Confirm the Next.js route is the registered endpoint**, not the legacy Supabase
  `stripe-webhook` Edge Function (which is invoice-only and does not write `payments`). Retire or
  disable the Edge one to avoid a split-brain. *(This was flagged in every prior audit — verify it.)*

## B. Email — Resend 🟠

Without a key + verified domain, **all transactional email silently no-ops** (approvals, receipts,
reminders, request decisions, digests).

- [ ] 🟠 `RESEND_API_KEY` set in Vercel.
- [ ] 🟠 `RESEND_FROM_EMAIL` set (a no-reply address on your own sending domain).
- [ ] 🟠 Verify **your sending domain** in Resend (SPF/DKIM DNS records).

## C. AI navigators — Anthropic 🟠

- [ ] 🟠 `ANTHROPIC_API_KEY` set. Without it, `/api/assistant` returns 503 and the chat widgets
  degrade gracefully. This key also powers automation document-vision.
- [ ] 🟢 Leave `ASSISTANT_STAFF_WRITES_ENABLED` unset unless the board wants the staff assistant to
  change records. Unset, the staff assistant is read-only: it can look things up and draft text, and
  it cannot approve, issue, message or invoice.

## D. Environment variables (Vercel + local `.env.local`) 🔴

- [ ] 🔴 `NEXT_PUBLIC_SITE_URL`
- [ ] 🔴 `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- [ ] 🔴 `SUPABASE_SERVICE_ROLE_KEY` (server-only — powers admin writes + automation)
- [ ] 🔴 Stripe keys (A) + `STRIPE_WEBHOOK_SECRET`
- [ ] 🟠 Resend keys (B), `ANTHROPIC_API_KEY` (C)
- [ ] 🟠 `CRON_SECRET` — the `/api/cron/*` routes fail-closed (503) until set. Configure the same
  bearer token in the Vercel cron config so the scheduled reminders + automation digest can run.
- [ ] 🟢 Confirm no secret is exposed under a `NEXT_PUBLIC_` name.

## E. Database — Supabase 🔴

One project, ref `ajgqqfggdctmcqhbmptb`. Migrations are the source of truth.

- [ ] 🔴 Bring the database up to date with the **apply script**, `docs/ship/apply-046-064.sql`.
  Open it, copy the whole file, paste it into Supabase → SQL Editor → New query, and press Run once.
  It applies database updates 046 through 064 in one go and is safe to run again. The table shown at
  the end is the check: all 26 numbered rows must say **OK** (7 more rows marked **info** are counts
  for your records). If any row says **PROBLEM**, stop and send it to the developer. Step 2 of
  [`10-launch-runbook.md`](10-launch-runbook.md) walks through this. (The script first checks, without
  changing anything, that everything it relies on from updates 001 through 045 is already in place,
  and stops with a clear message if it is not.)
- [ ] 🟠 **Import the cert schedules** (per-credential renewal/CEU rules):
  ```bash
  SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run import:cert-schedules
  ```
  Confirm CAC/CADAC/AADC/CCS/CCJP/CPRS/CPS rows against the real due-dates spreadsheet
  (`data/cert-schedules.sample.csv` is only a sample).
- [ ] 🔴 **Promote the admin login** after they sign up + confirm email:
  ```sql
  update public.profiles
    set portal_role='admin', account_status='approved'
    where email='<the admin's email address>';
  ```
- [ ] 🟢 **Seed a second (reserve) superadmin** so there is no single point of failure
  (`portal_role='superadmin'`). Document service-role recovery.

## F. Edge Functions + scheduled automation 🟠

- [ ] 🟠 Deploy `admin-notify` and `events` only. Give them their own secrets in Supabase
  (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `SITE_URL` = the same address as `NEXT_PUBLIC_SITE_URL`);
  without `SITE_URL` their emails go out with no links. **Do not deploy `scheduled-reminders`** — reminders run from the Vercel cron (`/api/cron/reminders`, deduplicated, in-portal + email). Migration 047 removes the old pg_cron schedule.
- [ ] 🟠 Create Vault secrets `edge_functions_url` + `service_role_key` (gate the DB notify triggers).
- [ ] 🟠 Confirm the `abcac-daily-reminders` pg_cron job is **absent** after migration 047 (`select jobname from cron.job;`). Two engines on the same schedule would double-send every reminder.
- [ ] 🟢 **Do not** also run the optional n8n `ABCAC-01-RENEWAL-ALERTS` workflow — run one reminder
  path, not both (double-send risk). Use the Vercel cron.

## G. Supabase Auth config 🔴

- [ ] 🔴 Site URL = your site address (the same as `NEXT_PUBLIC_SITE_URL`).
- [ ] 🔴 Add both `/auth/callback` and `/auth/confirm` redirect URLs (production + Vercel preview +
  `http://localhost:3000`). The links in the sign-up, invitation and password-reset emails use
  `/auth/confirm`.
- [ ] 🔴 Paste the email templates from [`email-templates.md`](email-templates.md) section 4, so those
  links work on any device.
- [ ] 🔴 Enable email confirmations.

## H. Domain cutover 🟠

- [ ] 🟠 The public domain currently points at the **old website**. Cut over to the Vercel app when
  launch-ready. Until then, test on the Vercel address of the project.

---

### Owner config: definition of done
All 🔴 checked, a live test checkout succeeds end-to-end (checkout → webhook → `payments` row →
receipt email), the admin can log in and see real queues, and a reminder email actually sends.
See [`04-launch-readiness.md`](04-launch-readiness.md).
