# Launch runbook: taking the member portal live

> **Read this first.** This runbook was written from the code and the launch documents on
> 2026-12-11. The steps have not been click-tested in a browser, and dashboards (Supabase, Vercel,
> Stripe, Resend) rename their menus from time to time. If a menu name does not match, look for the
> closest one and ask the developer before guessing.

It follows and stays consistent with:

- `docs/LAUNCH-CHECKLIST-2026-09.md` (the agreed plan: open the portal with online payment off, turn payments on later)
- `docs/ship/06-verified-state-2026-12.md` (what was actually found in production on 2026-12-11)
- the apply script `docs/ship/apply-046-068.sql` (the only SQL file in `docs/ship` that changes anything; it replaces the earlier `apply-046-048`, `-060`, `-061`, `-064`, `-065`, `-066` and `-067` scripts, which have been removed)
- the read-only check `docs/ship/13-pre-merge-database-check.sql` (the other SQL file in `docs/ship`; it only reads and says whether the database is ready for the new code)

Related guides: [08-staff-guide.md](08-staff-guide.md) for staff, [09-member-guide.md](09-member-guide.md) for members.

"Your site address" below means the web address members will use for the portal. This runbook does not choose it for you. Decide it before step 6.

## The order at a glance

| # | Step | Roughly how long |
|---|---|---|
| 1 | Rotate the Supabase service-role key | 20 min |
| 2 | Run the apply script and read the VERIFY summary | 10 min |
| 3 | Confirm the latest code is deployed | 10 min |
| 4 | Set up Resend (email) | 30 min plus DNS waiting |
| 5 | Set the Vercel environment variables and redeploy | 30 min |
| 6 | Connect your site address | 15 min plus DNS waiting |
| 7 | Supabase sign-in settings: email sender, URLs, email templates | 30 min |
| 8 | Create a test member and a test staff login | 15 min |
| 9 | Smoke test | 30 min |
| 10 | Review the roster | 30 min |
| 11 | Send invitations in batches | several days |
| 12 | Watch for two days | — |
| Later | Turn on online payments | half a day |

Do not send any invitations (step 11) until steps 1 to 10 are done and confirmed.

---

## Step 1. Rotate the Supabase service-role key

**Why.** The service-role key is the master key to the database. It was committed in the old `abcac-member-portal` repository's history, and as of 2026-12-11 it still worked. Anyone who finds it can read or change every member record. Do this first.

**Before you click, know this.** In Supabase the service-role key and the public "anon" key are made from the same secret. Replacing the secret replaces **both** keys, and signs out everyone who is signed in. Only five people have ever signed in, so that is fine now and will be much less fine after launch.

**Where to click**

1. Sign in to Supabase and open the ABCAC project.
2. Go to **Project Settings**, then the API keys / JWT keys page.
3. Choose the option that generates a new JWT secret (it may be worded "Generate a new secret" or "Rotate"). Confirm.
4. Wait until the project reports it is healthy again.
5. On the API keys page, copy the new **anon** key and the new **service_role** key.
6. In Vercel → your project → **Settings** → **Environment Variables**, replace the values of:
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` (new anon key)
   - `SUPABASE_SERVICE_ROLE_KEY` (new service_role key)
7. Redeploy (Vercel → **Deployments** → the latest one → **Redeploy**). The anon key is built into the site, so a redeploy is required.
8. Update the same two keys anywhere else they are kept: your own `.env.local` file, any n8n workflow or other tool that talks to Supabase, and the old static portal if it is still in use anywhere.

If your Supabase dashboard offers the newer "publishable / secret" keys instead, stop and ask the developer which path to take. The goal is the same either way: the old service-role key must stop working.

**How to confirm it worked**

- Ask the developer to try the **old** service-role key against the project. It must be refused ("Invalid API key" or 401).
- Open your site, sign in, and confirm your name appears in the top bar.
- Never paste either key into a document, an email or a chat.

## Step 2. Run the apply script and read the VERIFY summary

**Why.** It brings the live database up to date with the code: members can no longer approve their own CEUs or documents, the duplicate reminder schedule is removed, members get notified of staff decisions, invoice numbers are assigned automatically, and several smaller safety fixes. It does not delete or rewrite any member, credential, CEU, document or invoice. It is safe to run more than once.

**Where to click**

1. In the repository, open `docs/ship/apply-046-068.sql` and copy the **entire** file.
2. Supabase → **SQL Editor** → **New query**.
3. Paste the whole file. Click **Run**. It should finish in a few seconds.

To double-check at any time, before or after, paste `docs/ship/13-pre-merge-database-check.sql` into a new query the same way: it only reads, and its first and last rows say either **READY TO MERGE** or **NOT READY** with the missing pieces listed in between. Do not merge the new code until it says READY TO MERGE.

**How to confirm it worked**

The table shown at the end is the VERIFY summary. Read the **result** column.

- Every row must say **OK** or **info**. There are 31 OK rows (numbered 1 to 31) and 7 info rows (32 to 38).
- Rows marked **info** are just counts for your records (approved accounts, active credentials, accounts created but not yet emailed, roster rows still needing review, credential schedules). Write them down. You will use two of them in steps 10 and 11.
- The last row (38, "Rules from the original database nobody has reviewed yet") should show 0. If it shows anything else, nothing is broken: send that row to the developer.
- If any row says **PROBLEM**, stop and send the developer a screenshot of the table. One case is not urgent: row 29 ("064: one automation run per workflow and record") says PROBLEM with a number of duplicate pairs when old duplicate automation runs kept one index from being created. Everything else was still applied; send the row on and carry on.

**If it shows an error instead of a table**

- Nothing was changed. The script is all-or-nothing.
- "lock timeout" means the database was busy. Wait a minute and run the whole file again.
- "PREFLIGHT FAILED" means an older database update is missing. Send the full message to the developer.
- Do not run parts of the file by hand and do not delete lines to get past an error.

**Changing a staff role from the SQL Editor (only if you are locked out)**

Normally a superadmin changes roles in the Admin Console (Members → **Role management**). If no superadmin can sign in, note that a plain `UPDATE profiles SET portal_role = …` in the SQL Editor reports "Success" and silently changes nothing: a database safeguard puts the old role back unless the change comes from a superadmin or the server. To make the first (or a replacement) superadmin, the person must already have signed up once; then run this as one query, with their email in place of the example:

```sql
BEGIN;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
UPDATE public.profiles SET portal_role = 'superadmin' WHERE email = 'person@example.org';
COMMIT;
SELECT email, portal_role FROM public.profiles WHERE portal_role = 'superadmin';
```

The table shown at the end lists every superadmin; the person's email must be in it. If it is not, the email did not match an account (check spelling and capitals). The safeguard stays switched on throughout, and the setting on the second line ends with the `COMMIT`. (Tested in the dry run, `docs/ship/07-migration-dry-run.md`, tests O1–O5.)

## Step 3. Confirm the latest code is deployed

1. The verified-state document notes that the launch code was waiting to be merged (PR #170 plus a follow-up). Ask the developer to confirm these are merged.
2. Vercel → **Deployments**. The top Production deployment should be green ("Ready") and newer than that merge.

**How to confirm:** open your site, add `/login`, and the **Member Login** page loads.

## Step 4. Set up Resend (email)

**Why.** Every email the portal sends goes through Resend: approvals, receipts, request decisions, reminders, announcements and the invitation campaign. Without it the portal still works, but silently sends no email.

1. Create an account at resend.com.
2. **Domains** → **Add Domain** → enter `abcac.org`.
3. Resend shows DNS records. Add them at your DNS host exactly as shown.
4. Wait until Resend shows the domain as **Verified**.
5. **API Keys** → create a key. Copy it once; you will paste it in step 5 and step 7.

**How to confirm:** the domain says Verified in Resend. A real test email is part of step 9.

## Step 5. Vercel environment variables

**Where:** Vercel → your project → **Settings** → **Environment Variables**. Add each one for the **Production** environment. After any change, **redeploy**, or the change has no effect. Variables whose names start with `NEXT_PUBLIC_` are built into the site, so they always need a redeploy.

This is the complete list of variables the code reads (found by searching `src`, `scripts` and the Next.js config for `process.env.`). A blank template with the same list is in `.env.example`.

### Must be set for launch

| Variable | What it is for | If it is missing |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Address of the Supabase project (database and sign-in). | Nobody can sign in. The portal and admin pages cannot load any data. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public key the site uses to talk to Supabase. Safe to expose. | Same as above. |
| `SUPABASE_SERVICE_ROLE_KEY` | Master key used only on the server for staff actions (approve, invite, record a payment, issue a credential), reminders, announcements and recording Stripe payments. **Secret.** Use the new value from step 1. | Staff actions fail, reminders and announcements fail, card payments cannot be recorded. Also see the next row. |
| `IDENTITY_HEADER_SECRET` | A long random string used to prove to each page who is signed in. Recommended. If you leave it out, `SUPABASE_SERVICE_ROLE_KEY` is used for this job instead. | **At least one of these two must be set and readable by the site's middleware.** If neither is, signed-in pages render as if nobody is signed in: the top bar says "Member" instead of the person's name, the home page shows "We couldn't load your records just now", and staff do not see the Admin Console button. |
| `NEXT_PUBLIC_SITE_URL` | Your site address, with `https://` and no slash at the end. Used for every link inside emails, invitations and staff tasks. | Links in emails can point to the wrong place (a Vercel address, or `http://localhost:3000`). Invitation links fail. |
| `NEXT_PUBLIC_PAYMENTS_ENABLED` | The online-payment switch. **Set to `false` for launch.** | Payments count as ON. Members see Pay buttons that fail, because Stripe is not set up yet. The 2026-12-11 check found this was **not** set in production. |
| `PORTAL_ACCOUNT_APPROVAL_REQUIRED` | Whether new sign-ups wait for staff approval. Set to `true`. | Approval is still required (that is the default). Only the exact value `false` turns it off. Set it anyway so the choice is visible. |
| `CRON_SECRET` | A long random string that lets Vercel's scheduler run the daily jobs. | The daily reminder run and the daily automation summary do not run. The 2026-12-11 check found this was **not** set and no reminder had ever been sent. |
| `RESEND_API_KEY` | The key from step 4. **Secret.** | No emails are sent from the portal. In-portal notices and messages still work. |
| `RESEND_FROM_EMAIL` | The "from" address, for example `noreply@` your verified domain. | Falls back to `noreply@abcac.org`. Emails fail if that domain is not verified in Resend. |
| `RESEND_REPLY_TO_EMAIL` | Optional. The address a person reaches when they press Reply on a portal email. | Replies go to the board's contact email set in the site settings. |

To make a long random string for `IDENTITY_HEADER_SECRET` and `CRON_SECRET`, use a password manager's generator with 40 or more characters. Use a different one for each.

### Set later, when payments are turned on

| Variable | What it is for | If it is missing |
|---|---|---|
| `STRIPE_SECRET_KEY` | Stripe secret key. **Secret.** Whether it is a test or live key decides which price list the site uses. | Every checkout fails with "payments not configured". Harmless while payments are switched off. |
| `STRIPE_WEBHOOK_SECRET` | Lets the site trust payment notices from Stripe. **Secret.** | Stripe's notices are rejected, so card payments are taken but never recorded in the portal. Never turn payments on without it. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe's public key. | Nothing visible today: no page currently reads it. Set it alongside the secret key so it is there when needed. |

### Optional

| Variable | What it is for | If it is missing |
|---|---|---|
| `ANTHROPIC_API_KEY` | Powers the "Need help?" chat assistant and the staff AI Agent chat. **Secret.** | The chat shows a polite "not configured" message. Everything else works. |
| `CLICKUP_API_TOKEN`, `CLICKUP_LIST_ID` | Copies new staff tasks into a ClickUp list. Both are needed. **The token is secret.** | Tasks stay in the portal only. |
| `ASSISTANT_STAFF_WRITES_ENABLED` | Lets the staff AI assistant change things: approve or reject accounts and CEUs, issue a credential, decide a verification, send a member a message, create an invoice. Set it to `true` only if the board wants that. | The staff assistant is read-only. It can look things up, summarise, plan and draft text, and it refuses to change anything. This is the safe default; leave it unset for launch. |
| `NEXT_PUBLIC_AGENT_WORKSPACE_ENABLED` | Set to `false` to hide the staff **AI Agent** page and menu item. | The page is shown. |
| `NEXT_PUBLIC_ADMIN_REPORTS_DASHBOARD_ENABLED` | Set to `false` to hide the charts on the staff **Reports** page. The CSV exports stay. | The charts are shown. |

### Set automatically. Do not add these

| Variable | Note |
|---|---|
| `NODE_ENV` | Set by the build. Hides a developer-only page in production. |
| `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL` | Set by Vercel. Used as a fallback for links only when `NEXT_PUBLIC_SITE_URL` is missing. |

### Used only when running scripts on a computer. Not needed in Vercel

| Variable | Used by | Note |
|---|---|---|
| `SUPABASE_URL` | The roster import, invitation, certificate repair and schedule import scripts. | Same value as `NEXT_PUBLIC_SUPABASE_URL`. Most scripts accept either. |
| `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `NEXT_PUBLIC_SITE_URL` | The invitation script (step 11). | Put them in a local `.env.local` file. Never commit that file. |
| `STRIPE_SECRET_KEY`, `SITE_URL` | The Stripe setup scripts. | `SITE_URL` is your site address. Set it explicitly; the script has a built-in default that may not be the address you chose. |
| `CERT_SCHEDULES_CSV` | The schedule import script. | Optional path to a CSV file. |

**How to confirm step 5 worked** (after redeploying)

1. Sign in on your site. Your name shows in the top bar, not "Member". This proves the identity secret is readable.
2. Open any page with a fee, for example **Invoices & Receipts** with an unpaid invoice. It shows "Online payment opens shortly" instead of a working Pay button. This proves payments are off.
3. Ask the developer to open your site address + `/api/cron/reminders` in a browser. It should answer `unauthorized`. If it answers `cron_not_configured`, `CRON_SECRET` did not take effect.
4. The next morning, Vercel → your project → **Cron Jobs** (or **Logs**) shows the two daily jobs ran without an error.

One more place holds settings. Emails about CEU, document and application decisions, the welcome email, and the "needs review" emails to staff are sent by two small programs inside Supabase (Edge Functions named `events` and `admin-notify`), not by Vercel. They cannot read the Vercel variables above. They read their own secrets, set in Supabase → **Edge Functions** → **Secrets**:

| Supabase function secret | What it is for | If it is missing |
|---|---|---|
| `SITE_URL` | Your site address, with `https://` and no slash at the end. It must be the same address as `NEXT_PUBLIC_SITE_URL`. Every link in these emails is built from it. | The emails are still sent, but with no link in them. |
| `RESEND_API_KEY` | The same Resend key as in Vercel. **Secret.** | These emails are not sent. Portal notices still appear. |
| `RESEND_FROM_EMAIL` | The same sender address as in Vercel. | A built-in sender address is used, which may not be on your verified domain. |
| `ADMIN_EMAIL` | Optional. Where staff alerts go if no admin account exists yet. | Alerts go to admin and superadmin accounts only. |

Ask the developer to confirm these are set, and that `SITE_URL` is your site address. This was not visible in the 2026-12-11 check. A third function in the repository, `scheduled-reminders`, is retired: do not deploy it or schedule it (reminders come from the Vercel cron jobs).

## Step 6. Connect your site address

1. Vercel → your project → **Settings** → **Domains** → add your site address.
2. Vercel shows a DNS record. Create it at your DNS host.
3. Wait until Vercel shows the domain as valid.
4. Make sure `NEXT_PUBLIC_SITE_URL` (step 5) is exactly this address, then redeploy.

**How to confirm:** your site address opens the site with a padlock in the browser, and `/login` shows **Member Login**.

Then add a "Member Portal" link on the public abcac.org website that points to your site address + `/portal`. The 2026-12-11 check found that no page on abcac.org links to the portal yet.

## Step 7. Supabase sign-in settings

All three parts are in Supabase → **Authentication**.

**7a. Email sender (SMTP)**

Supabase's built-in mailer only allows a few emails an hour. Without this, password emails stall as soon as members start arriving.

1. Open the SMTP settings and enable **custom SMTP**.
2. Host `smtp.resend.com`, port `465`, username `resend`, password = your Resend API key.
3. Sender address = the same address as `RESEND_FROM_EMAIL`.
4. Save.

**7b. URL configuration**

1. Open **URL Configuration**.
2. **Site URL** = your site address.
3. Under **Redirect URLs**, add your site address + `/auth/callback` and your site address + `/auth/confirm` (the email links in step 7c use the second one). Also add your site address + `/**` so that the links the portal builds (which carry extra information after `/auth/callback`) are always accepted.
4. Save.

**7c. Email templates**

The wording and the links inside the sign-up, password-reset and invitation emails are set here. Use the exact templates in [email-templates.md](email-templates.md). They are maintained in that file and not repeated here. Do not skip this: the invitation and password-reset links only work on any device once these templates are pasted in. After pasting, send yourself one of each and open it on a phone.

**How to confirm step 7 worked:** this is tested in step 9 (clicks 1 to 3). If the reset email does not arrive within a few minutes, or its link lands on an error, stop and fix this step before inviting anyone.

## Step 8. Create a test member and a test staff login

Use two email addresses you control that are **not** already in the portal.

**Test member** (this also tests sign-up and approval)

1. Open your site address + `/signup`.
2. Fill in the form, choose **Applying for initial certification**, tick the agreement box, click **Create Account**.
3. Open the confirmation email and click the link. It opens on any device once the new email templates are installed; before that, use the same browser you signed up in. On the page that opens, click **Continue**.
4. Sign in. On **Complete your registration**, click **Submit for Approval**.
5. Leave it waiting. You approve it during the smoke test.

**Test staff login**

1. Repeat steps 1 to 4 with the second email address.
2. Sign in as the existing superadmin. Go to **Account Approvals** and click **Approve** on the second account.
3. Go to **Members**, find that account, and change the role drop-down in the **Manage** column from Member to **Admin**. Confirm.
4. Sign out.

**How to confirm:** sign in with the staff test login and open your site address + `/admin`. The Admin Console loads, and the left menu shows the test person's name with the word Admin.

## Step 9. Smoke test

Run these in order. Use one browser for the test member and a different browser (or a private window) for the test staff login. If any expected result does not happen, stop and note the click number.

| # | Who | Do this | You should see |
|---|---|---|---|
| 1 | Member | Go to `/login`, click **Forgot password?**, enter the test member's email, click **Send Reset Link**. | "If an account exists for that email, we've sent a password reset link." An email arrives within a few minutes, from your Resend address. |
| 2 | Member | Click the link in the email (any device once the new email templates are installed; before that, the same browser). A short **Choose your password** page opens; click **Continue**. | After **Continue**: the **Set a new password** page with two password boxes. Not an "invalid or expired" message. (If there is no **Continue** page, the email template from step 7c has not been pasted yet.) |
| 3 | Member | Enter a new password twice, click **Update Password**. | "Password updated." Then, because the account is not approved yet, the **Complete your registration** page showing "Your account is under review". |
| 4 | Staff | Sign in, open `/admin`. Click **Account Approvals**. | The test member is listed. |
| 5 | Staff | Click **Approve**. | The row disappears. The test member receives "Your ABCAC account is approved" by email. |
| 6 | Member | Refresh the page. | The full portal opens. The top bar shows the test member's name, not "Member". |
| 7 | Member | Left menu → **Continuing Education Unit Tracker** → **+ Log CEU Hours**. Fill in a made-up course, 2 hours, a category and a date. Click **Submit**. | The entry is listed as pending. |
| 8 | Member | Left menu → **Document Upload**. Choose a type, pick a small PDF, click **Upload**. | The file is listed as pending. |
| 9 | Member | Left menu → **Messages**. Type a subject and message, click **Send Message**. | "Message sent to ABCAC." |
| 10 | Staff | Left menu → **CEU Review**. Click **Approve** on the test CEU. | Its status changes to approved. |
| 11 | Member | Click the bell at the top. Then open **Continuing Education Unit Tracker**. | A notification about the approved CEU. The approved-hours total has gone up by 2. There is no Edit button on that entry any more. |
| 12 | Staff | Left menu → **Documents**. Under **Document Review**, click **Needs revision** on the test document, type a reason, click OK. | Status shows needs revision with your note. The member sees the note on their Document Upload page. |
| 13 | Staff | Left menu → **Messaging**. Open the test member's thread, type a reply, click **Send Reply**. | The member sees the reply under **Messages**, and the envelope at the top shows 1. |
| 14 | Staff | Left menu → **Invoices**. Pick the test member, description "Test fee", amount `1.00`, click **Create Invoice**. | "Invoice INV-… created." The member sees it under **Invoices & Receipts** with "Online payment opens shortly" where the Pay button would be. |
| 15 | Staff | On that invoice row click **Record offline payment**. Method Check, reference `TEST`, click **Record payment**. | "Offline payment recorded." The member sees the invoice as paid with **Download Receipt**, gets a "Payment received" notification, and receives "Your ABCAC payment receipt" by email. The payment appears in **Finance**. |

Extra checks worth five more minutes:

- As an existing certificate holder (ask one friendly member, or use a real account you control): **Certificate & Wallet Card** → **Certificate PDF** downloads a certificate with the right name and number.
- As staff: **Audit Log** lists the approval, the CEU decision, the invoice and the offline payment you just made.
- As staff: left menu → **Applications**. The verified-state document found 8 applications that have been sitting in "submitted" since spring. Review them now.

**Clean up afterwards:** as the superadmin, set the test staff login's role back to Member unless you want to keep it, then **Deactivate** both test accounts with the reason "launch test". Void nothing; the $1 test invoice is already paid and will show in Finance as a $1 offline payment. Tell your bookkeeper to ignore it.

## Step 10. Review the roster

**Why.** Nobody should receive an invitation who should not, such as deceased or retired members.

1. Sign in as staff. Left menu → **Legacy Records**.
2. The four counts at the top are: Records imported, Active standing, Invited to portal, Accounts created. On 2026-12-11 these were 455 imported, 312 with accounts and 0 invited.
3. Each row's **Standing** is **Active**, **Inactive** or **Review**. The VERIFY summary from step 2 told you how many are still **Review** (10 on 2026-12-11).
4. For each Review row, and for the two known deceased or retired records, decide: Active (should be invited) or Inactive (should not).
5. This page is read-only. To record your decision, give the list to the developer, who changes the standing in the database. (In Supabase this is the `status` value on the `legacy_members` table.)

Safe default: the invitation script only emails people whose standing is **Active**. Review and Inactive rows are skipped unless someone deliberately adds an extra option. So an unreviewed row is not emailed by accident, but a deceased person still marked Active would be.

**How to confirm:** search **Legacy Records** for each name you decided on and check the Standing badge.

## Step 11. Send invitations in batches

This is run by the developer (or whoever is comfortable with a terminal) on a computer, not in a dashboard. It needs a local `.env.local` file containing `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL` and `NEXT_PUBLIC_SITE_URL` (your site address).

1. Rehearse first. This sends nothing and lists who would be emailed:

   ```
   npx tsx scripts/invite-legacy-members.ts --announce --limit 25 --dry-run
   ```

2. Read the list. If a name should not be there, go back to step 10.
3. Send the first real batch by running the same command without `--dry-run`.
4. Each person gets an email titled "Your ABCAC member portal is ready" with a **Set my password** button that opens the Forgot-password page on your site.
5. Send 25 to 50 a day for the first two days. If bounces and questions stay low, raise the number.

Every person emailed is stamped, so running the command again never emails the same person twice.

**How to confirm**

- The command ends with "Done: N/N emailed."
- **Legacy Records** → the **Invited to portal** count has gone up by that number.
- Resend's dashboard shows the emails as delivered, not bounced.

For a single person, staff can use **Members** → **Invite a new member** instead (see the staff guide).

## Step 12. Watch for two days

Check these each morning and afternoon:

- **Resend** → bounces and complaints. A bounce means the address on file is wrong. Contact that member another way.
- **Supabase** → Authentication → logs, for failed password emails.
- Admin Console → **Inbox**, **Messaging** and **Account Approvals**. Expect a few "which email did you use?" messages and a few name-change requests for typos.
- Vercel → **Cron Jobs** or **Logs**: the daily jobs ran.

---

## Later: turning on online payments

Do this only after the launch has been stable for a few days. Until then members pay by check or money order and staff record it (staff guide, "Record a check or money order").

1. **Stripe live keys.** In Stripe, switch to live mode and copy the live secret key and publishable key.
2. **Create the live price list.** The developer runs the Stripe setup script on a computer with the live secret key. It creates every product and price in live Stripe and writes `src/data/stripe-price-map.live.json`. On 2026-12-11 that file was empty, which means no live checkout can work yet. The developer commits the file.
3. **Vercel environment variables.** Set `STRIPE_SECRET_KEY` (live) and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (live).
4. **Stripe webhook.** Stripe → **Developers** → **Webhooks** → **Add endpoint**.
   - Endpoint URL: your site address + `/api/stripe/webhook`
   - Select exactly these events (this is the list the code handles):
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
   - Save, then copy the endpoint's **Signing secret** into Vercel as `STRIPE_WEBHOOK_SECRET`.
   - The refund and dispute events need the database update that is already part of the apply script (step 2). If step 2's summary was all OK, you are covered.
   - Make sure this is the only active endpoint for the portal. If an older one exists (the earlier Supabase-based webhook), disable it.
5. **Switch payments on.** In Vercel, set `NEXT_PUBLIC_PAYMENTS_ENABLED` to `true` (or delete it). Redeploy.
6. **Test with real money.** As a member, buy the cheapest item (the $25 printed certificate copy) with a real card.

**How to confirm**

- You return to a **Payment Confirmed** page.
- The payment appears in Admin Console → **Finance** and in the member's **Invoices & Receipts**, with a receipt email.
- Stripe → Webhooks → your endpoint shows the events as delivered (green), with none failing.
- The left menu in the member portal now shows **Payments** and **Certification Sync**.

Certification Sync becomes visible to members as soon as payments are on. Decide beforehand whether that feature is ready to be offered. If it is not, tell the developer before step 5.

Refund the test purchase in Stripe afterwards. It will show as refunded in Finance.

---

## Rollback plan

Nothing in this launch deletes data, so every step can be backed out. Use the smallest rollback that fixes the problem.

| Problem | What to do | Effect |
|---|---|---|
| Something is wrong with online payment | Vercel → set `NEXT_PUBLIC_PAYMENTS_ENABLED` to `false` → redeploy. | Every Pay button becomes the "Online payment opens shortly" notice within a few minutes. Members can still do everything else and pay by check. Nothing already paid is lost. |
| A new version of the site is broken | Vercel → **Deployments** → find the last good deployment → **⋯** → **Promote to Production** (or **Instant Rollback**). | The previous version is live again in about a minute. The database is not touched. |
| Emails are going out wrong | Stop running the invitation script. If needed, remove `RESEND_API_KEY` in Vercel and redeploy. | The portal keeps working and shows in-portal notices, but sends no email. Password-reset emails come from Supabase (step 7a), not from this key, and keep working. |
| The invitation campaign reached the wrong people | Stop the script. Nothing more is sent. Deactivate any account that should not exist (staff guide, "Deactivate or reactivate"). | People already emailed keep their email, but a deactivated account cannot sign in. |
| Reminder emails are wrong or too many | Vercel → remove `CRON_SECRET` → redeploy. | The daily jobs stop. Staff can still send one member's reminders by hand. |
| Automation did something unwanted | Admin Console → **Automation** → **Config** → **Pause engine** (superadmin). | Every workflow stops at once. |
| New sign-ups are a problem | Leave `PORTAL_ACCOUNT_APPROVAL_REQUIRED` at `true`. New accounts cannot see anything until staff approve them. | — |
| Sign-in broke after rotating keys (step 1) | Re-copy the **current** anon and service_role keys from Supabase into Vercel and redeploy. Do not try to go back to the old keys. They are compromised and no longer exist. | Sign-in works again. |
| The apply script (step 2) caused a problem | It is all-or-nothing and only adds rules and columns. There is no "undo" button. Do not attempt to reverse it yourself. Send the developer the VERIFY table and a description of what is failing. | The developer can remove an individual rule if one is truly at fault. |
| You need to take the portal away from members entirely | Remove the "Member Portal" link from the public website, and pause the invitation script. | Members who already have the address can still sign in. To close it completely, ask the developer; there is no single "maintenance mode" switch in the code. |

After any rollback, write down what you did and when, and tell the developer.

---

## Launch-day checklist (tick as you go)

- [ ] 1. Old service-role key is refused. New keys are in Vercel. Redeployed.
- [ ] 2. Apply script run. VERIFY summary all OK. Info counts written down.
- [ ] 3. Latest code deployed and green.
- [ ] 4. Resend domain Verified. API key created.
- [ ] 5. All "must be set" variables in Vercel Production. Redeployed. Name shows in top bar. Pay buttons show the paused notice. `ASSISTANT_STAFF_WRITES_ENABLED` left unset. Supabase function secret `SITE_URL` matches the site address.
- [ ] 6. Site address opens the site. `NEXT_PUBLIC_SITE_URL` matches it. Public website links to it.
- [ ] 7. Supabase SMTP, Site URL, Redirect URLs (including `/auth/confirm`) and email templates done.
- [ ] 8. Test member and test staff login created.
- [ ] 9. All 15 smoke-test clicks passed. Test accounts cleaned up.
- [ ] 10. Roster reviewed. No Review rows left that matter. Deceased and retired records marked Inactive.
- [ ] 11. Dry run read. First batch sent. "Invited to portal" count went up.
- [ ] 12. Two days of watching done, no unresolved bounces or sign-in problems.
