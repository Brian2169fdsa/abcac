# Member sign-up — the path as it actually is

December 12, 2026. An audit of the whole "a credential holder arrives at the
site, creates an account, and ends up inside the portal able to use it" path,
plus the fixes made tonight. Nothing in here was run against the live Supabase
project — this is read from the code, the schema and the migrations, and
verified by `npx tsc --noEmit`, `npx vitest run --dir tests` and
`npx next build`. The dashboard settings in
[What the owner must check](#what-the-owner-must-check) are the part that cannot
be verified from the repository, and two of them can break the flow on their
own.

---

## 1. The path, step by step

| # | What the member does | What runs | Where they end up |
|---|---|---|---|
| 1 | Clicks **Create an account** on a public page or `/portal` | `src/app/(site)/portal/page.tsx`, `authHref()` in `src/lib/portal-routing.ts` | `/signup?next=<the thing they were doing>` |
| 2 | Fills the form: first/last name, email, phone, "I am…" (applying / active holder / reciprocity transfer), certification number(s) if a holder, password ×2, ethics+terms checkbox | `src/app/signup/page.tsx` | — |
| 3 | Submits | `supabase.auth.signUp()` with the names, phone, `cert_status` and `cert_numbers` in `options.data`, and `emailRedirectTo` = `<origin>/auth/callback?next=<next>` | one of four outcomes — see §2 |
| 4 | The `auth.users` row appears | **Trigger `on_auth_user_created` → `public.handle_new_user()`** (`supabase/migrations/001_initial_schema.sql`, current body in `021_signup_cert_numbers.sql`) | a `public.profiles` row with the signup metadata and `account_status = 'pending'`, plus a `notification_preferences` row |
| 5 | Opens the confirmation email | `src/app/auth/callback/route.ts` — `exchangeCodeForSession(code)` for a PKCE `?code=`, `verifyOtp()` for a `?token_hash=&type=` link | session cookies set, redirected to `next` (default `/account`) — except a `recovery` or `invite` link, which always lands on `/reset-password` whatever `next` said, because its owner has no password yet |
| 6 | Lands on `/account` | `src/middleware.ts` — the approval gate reads `profiles.account_status`; it is `pending`, and `/account` is not exempt | redirected to **`/account/onboarding`** |
| 7 | Sees "Complete your registration" | `src/app/(portal)/account/onboarding/page.tsx` + `src/components/onboarding-flow.tsx`. The portal shell shows the restricted sidebar (one item: *Your Registration*) and the "Finish your registration" banner, from `describeAccountApproval()` | — |
| 8 | Fills name / DOB / address / credentials and submits | `UPDATE profiles SET … account_status='pending', account_submitted_at=now()`. The column guard (`036_guard_profile_member_columns.sql`) permits exactly this: a member may move their own status to `pending` and nothing else | state becomes `under_review`; the page swaps the form for "Your account is under review" |
| 9 | Waits | ABCAC staff open `/admin/approvals` and approve | `account_status='approved'`; trigger `trg_notify_account_status` (048) posts the "Your ABCAC account is approved" notification |
| 10 | Returns | the gate opens; `/account/onboarding` now redirects to `/account` | the full portal |

Getting back in later: `/login` (`src/app/login/page.tsx`) → `signInWithPassword`
→ `next`, then the same gate decides onboarding vs. portal. Forgot the
password: `/forgot` → `resetPasswordForEmail` with
`redirectTo=/auth/callback?next=/reset-password` → the callback exchanges the
code → `/reset-password` sets the new password → `/account`.

### Is there a redirect loop?

No. The gate's only destination is `/account/onboarding`, and that path is the
first entry in `APPROVAL_GATE_EXEMPT_PATHS` (`src/lib/account-approval.ts`),
which `src/middleware.ts` imports — one list, no second copy. The middleware
clears the query string when it redirects, so the exact-match exemption is what
the next request is tested against. The reverse direction is guarded too: the
onboarding page redirects an **approved** account to `/account`, and the gate
never sends an approved account to onboarding.

Every state the member can be parked in points at somewhere the gate allows:
`registration_incomplete`, `under_review` and `changes_requested` all point at
`/account/onboarding`; `on_hold` points at the public `/contact`.
`tests/signup-flow.test.ts` walks this as a sequence and asserts the no-loop
property for every state, rather than checking one request.

**One deliberate fail-open, left as it is:** the gate only redirects when it
actually read a profile row (`if (profile && profile.account_status !==
"approved")`). If that read fails or returns nothing, the member is let through
rather than walled off — the same decision `accountApprovalState(null)` makes
("defaults a profile it cannot read to approved", tested in
`tests/account-approval.test.ts`). Changing it would mean a transient Supabase
read error bounces 288 real, approved members onto a registration form. The
cost is that an account with **no** profile row roams a portal that cannot find
its data; §3 covers how that is now recoverable.

---

## 2. The four things `signUp()` can mean — and the roster trap

This was the worst defect found, and the likeliest way a demo goes wrong.

`scripts/invite-legacy-members.ts --create-only` created an `auth.users` row for
**every person on the legacy roster who had an email address** — 283 of them as
of the import report of 2026-07-20 (`docs/MEMBER-DATA-REPORT.md`; the figure of
312 quoted elsewhere is from a later count and nothing in the code depends on
which is right) — real addresses, `email_confirm: true`, no
password, pre-approved profiles, and *no email was ever sent to them*
(`docs/LEGACY-IMPORT-RUNBOOK.md`). They do not know they have an account. The
obvious thing for one of them to do on abcac.org is click **Create an account**.

Supabase will not create a second account for an address it already has, and it
says so in one of two ways depending on the project's **Confirm email** setting:

- **Confirm email ON** — `signUp()` returns **no error at all**, a `user`
  object whose `identities` array is **empty**, no session, and sends no mail.
  This is the anti-enumeration response.
- **Confirm email OFF** — `signUp()` returns the error `User already
  registered` (code `user_already_exists`).

**Before tonight:** the page only looked at `error`. With Confirm email ON — the
Supabase default, and the setting that makes the rest of this flow work — the
member saw **"Check your email"** and then waited forever for a message that was
never sent. Silent, total dead end, for the single largest group of real users.
With Confirm email OFF they got the raw string "User already registered", which
is both a CLAUDE.md violation and useless advice.

**Now:** `classifySignUp()` in `src/lib/auth-feedback.ts` reads both shapes, and
`/signup` renders **one screen for `account_exists` and `confirm_email` alike**:
"Check your email", then *"if that address is new to ABCAC, a confirmation link
is on its way"* and *"if ABCAC already holds a record for that address, no new
account was created and no email was sent … do not create a second account: set
a password instead"*, with a **Set a password instead** button to
`/forgot?email=<the address they typed>` and a sign-in link.

**Why one screen and not two** (changed December 12, 2026, second pass): a
screen that appears only for an address that already has an account is an
email-enumeration oracle — anyone could type addresses at `/signup` and read
back which of them hold an ABCAC credential. Supabase obfuscates the duplicate
signup for exactly that reason; `classifySignUp()` has to see through the
obfuscation to avoid promising an email that was never sent, but what it learns
must not be rendered, logged in the browser, or hinted at by a heading. So the
copy names both possibilities and confirms neither, both halves are always
shown, and both actions are offered. The same rule now applies on `/forgot`
(which used to print "ABCAC already has an account for *&lt;the address in the
query string&gt;*" — a sentence it had no business asserting, and which a
stranger could put any address into) and on `/login`, which now carries the
roster note under the form **for every visitor**. See the header comment of
`src/lib/auth-feedback.ts`.

From there: reset link → `/reset-password` → `/account`, and because the legacy
import pre-approved those profiles, **they go straight into the full portal, not
into onboarding.** Contact ABCAC is on every one of these screens for the people
this will not fit (no longer has the mailbox).

The four outcomes `classifySignUp()` distinguishes:

| Outcome | When | What the member gets |
|---|---|---|
| `account_exists` | either shape above | the one post-submit screen (below) → **Set a password instead** |
| `signed_in` | `signUp()` returned a session, i.e. **Confirm email is OFF** | sent straight to `next` — previously they were told to check an inbox nothing was sent to |
| `confirm_email` | a real identity was created, no session | the same one post-submit screen, byte for byte — "Check your email", the roster possibility, password reset, Contact |
| `error` | anything else | one plain sentence; the provider's text goes to the console via `logAndMask` |

---

## 3. Everything that was fixed

1. **Duplicate-email dead end** (§2) — `src/lib/auth-feedback.ts` (new),
   `src/app/signup/page.tsx`, `src/app/forgot/page.tsx`.
2. **Raw provider errors shown to members**, against the CLAUDE.md rule.
   `/signup`, `/login` and `/forgot` all did `setError(error.message)`, so a
   member could read `Database error saving new user`. They now log the real
   text with `logAndMask` and show copy from `authErrorMessage()`, which returns
   only sentences written in that module — a caller cannot leak the input by
   forwarding the return value. The two failures a new member actually hits get
   useful copy instead of jargon: *Invalid login credentials* → "The email or
   password you entered is not correct… or use Forgot password", *Email not
   confirmed* → "Open the confirmation link ABCAC emailed you".
3. **"Confirm email OFF" told the member to check their email** — the signup
   page now routes a returned session straight to the portal.
4. **`/auth/callback` ignored the provider's own error** — when a link is
   expired or already used, Supabase redirects *to the callback* with
   `?error=access_denied&error_code=otp_expired` and no code. The route fell
   through to `return NextResponse.redirect(next)`, i.e. it sent an
   unauthenticated member to a gated page, who was then bounced to `/portal`
   with no explanation of why their link did not work. It now sends them to
   `/login?error=link_expired` (or `/forgot?error=reset_link_invalid` for a
   recovery link) with copy that says what to do. The reason strings live in
   `AUTH_LINK_REASONS` beside the copy, shared with the pages that render them,
   and a test asserts every reason the route emits has copy.
5. **Raw Postgres text in the onboarding form** —
   `src/components/onboarding-flow.tsx` did `setError(err.message)` on a failed
   write. Now `logAndMask("onboarding submit", err)`.
6. **The onboarding form could silently save nothing.** PostgREST does not
   treat an `UPDATE` that matches zero rows as an error, so a member with no
   `profiles` row would have pressed *Submit for Approval* forever and been
   told nothing was wrong. The update now asks for the row back
   (`.select("id")`), and if nothing came back it inserts the member's own
   profile row — RLS allows only `id = auth.uid()`, so this can only ever create
   the signed-in member's own row. Combined with the fail-open gate in §1, an
   account that somehow has no profile can now fix itself instead of being stuck.

### Second pass, December 12, 2026 — the rest of the entry path

7. **`/reset-password` was NOT sound** (this document said it was). It did
   `setError(error.message)`, so a member read Supabase's own text — *"Auth
   session missing!"*, *"New password should be different from the old
   password"* — which is the same CLAUDE.md violation item 2 above fixed on the
   other pages. It now logs through `logAndMask` and shows
   `authErrorMessage(…, RESET_GENERIC_ERROR)`.
8. **`/reset-password` read `getUser()` without binding its error** — the
   silent-failure pattern of #206/#211. supabase-js resolves a failed call, and
   reports "no session" as an *error* (`AuthSessionMissingError`, status 400),
   so `const { data } = …` collapsed three outcomes into two: a request that
   merely failed (offline, 5xx) was shown as **"This reset link is invalid or
   has expired"**, which is false and sends the member to `/forgot` for another
   link that fails the same way. `recoverySessionState()` now separates *no
   session* from *could not ask*, and the second says so and offers a retry.
9. **`/auth/callback` forwarded a link carrying no `code` and no `token_hash`
   to `next`** — a gated page, with no session, so the member was bounced on by
   the middleware having been told nothing. It now redirects to
   `/login?error=link_incomplete` (or `/forgot` for a recovery link).
10. **A verified `recovery` or `invite` link went wherever `next` pointed.**
    The email templates are edited in the Supabase dashboard, not here: a
    template without our `?next=` leaves `next` at `/account`, so the link
    signed the member in and dropped them on their dashboard **without ever
    asking for a password**. For a pre-created roster account that is a trap —
    no password is ever set, so the next visit is another lock-out. Those two
    link types now always land on `/reset-password`, and their failures go to
    `/forgot` rather than a `/login` form they cannot use.
11. **Accessibility and double-submit on all four forms** — the error region of
    each form is now a `role="alert"` region containing the message (so it is
    announced), the submit button carries `aria-busy`, each handler returns
    early if a submit is already in flight, and `/reset-password` finally has
    the masthead the other three have had since PR #202 (those five routes sit
    outside every route group, so the way back to the site has to be on the
    page).

**Deliberately not changed:** the `handle_new_user` trigger (it exists, it is on
`auth.users`, it copies every metadata key the form sends, it sets
`account_status='pending'`, and `ON CONFLICT … DO NOTHING` makes it
re-entrant — it is correct, so there is **no migration to run for this work**);
the gate's fail-open (§1, and the middleware is out of scope for the second
pass); the exempt-path list; the restricted sidebar; the `/portal` gateway. The
first pass also listed `/reset-password` here as "sound" — it was not; see items
7 and 8.

---

## 4. What the owner must check

Nothing in this list is in the repository, and the first two can break sign-up
on their own.

1. **Authentication → URL Configuration → Redirect URLs.** The signup form sends
   `emailRedirectTo = <the origin the member is on>/auth/callback?next=…`. If
   that URL is not allowlisted, Supabase **silently** redirects to the Site URL
   instead, and the member lands on the ABCAC homepage — signed in, with no idea
   where to go, and `next` lost. Allowlist the production callback and the
   deployment the demo runs on, e.g. `https://abcac.org/auth/callback*` and the
   Vercel domain's equivalent. Confirm **Site URL** is the production site.
2. **Authentication → Providers → Email → "Confirm email".** Know which way it
   is set, because it changes what the member sees at step 3:
   - **ON** (Supabase default, and what the "Check your email" screen assumes):
     every signup needs a working outbound email. Which means **check the SMTP
     sender**. Supabase's built-in sender is rate-limited to a handful of
     messages per hour and is not meant for production; if ABCAC's custom SMTP
     (Resend) is not configured and its domain verified, confirmation emails
     will not arrive and *no one can finish signing up*. The import runbook
     already warns that the email domain/DNS cutover was outstanding.
   - **OFF**: signup is instant and the new code sends the member straight into
     the portal. For a demo with unverified email this is the safer setting.
3. **`PORTAL_ACCOUNT_APPROVAL_REQUIRED`.** Unset or anything other than the
   exact string `"false"` means the gate is **ON**: every brand-new signup lands
   on `/account/onboarding` and stays there until a staff member approves it at
   `/admin/approvals`. That is correct for production, but it means a sign-up
   demo ends on "Your account is under review" unless someone approves it live
   (which is a fine thing to show, if it is the thing you meant to show). Set it
   to `false` only for a demo where a new account must reach the full portal by
   itself.
4. **Tell the roster.** They have accounts they have never been told about.
   Until the password-setup campaign goes out (their rows have an account but no
   `invited_at`), every one of them who tries to register meets the
   "Check your email — or set a password instead" screen, which is a correct,
   working path forward but still a surprise. Anyone whose roster email is an
   address they no longer read cannot self-serve at all and must be handled by
   staff. If the campaign uses **invite mode** rather than a reset link, note
   that the invite link now lands on `/reset-password` as it should (§3.10) —
   previously it dropped the member on `/account` with no password set.
5. **No migration is pending from this work.** Do not apply anything for the
   sign-up path.

---

## 5. Still open, and on whom

| Item | Owner | Note |
|---|---|---|
| Confirmation-email deliverability end to end | owner | unverifiable from here; see §4.2. The single biggest remaining unknown on this path |
| A real end-to-end run against the live project | owner | no usable Supabase key exists in this environment, so every finding above is from code, schema and migrations |
| `handle_new_user()` is `SECURITY DEFINER` with **no** `SET search_path` | needs a migration + an owner apply | the other trigger functions in 036/048 all set it. Hygiene, flagged by Supabase's own linter; not touched tonight because the function works and a pre-demo migration is a worse risk than the one it removes |
| A pending account can still pay | ABCAC policy | recorded, not a bug: `CHECKOUT_ENFORCES_APPROVAL = false` in `src/lib/account-approval.ts`, pinned by `tests/account-approval.test.ts` |
| Opening a confirmation link on a **different device** than the one that signed up | by design (PKCE) | the code verifier is a cookie in the signing-up browser. The exchange fails; the member now gets an explanation and a route back in, instead of a dead end |
| Password rules | owner | the form enforces 8 characters client-side; the project's own minimum may differ. A rejection is shown as "too weak… at least 8 characters, mixing letters and numbers" rather than the provider's text |
| A member whose roster email is dead | staff | cannot self-serve; `/signup` and the reset page both offer Contact ABCAC |

## 6. Tests

`tests/auth-entry-flows.test.ts` (24 tests, node env, no DOM) covers the second
pass: `recoverySessionState()` over the five shapes `getUser()` actually
returns including the retryable-fetch one, that the "we could not check" copy
does not claim the link is dead, `linkNeedsPassword()` /
`verifiedLinkDestination()` for recovery, invite, signup and email links, that
every reason string `/auth/callback` hands to `failure()` has member-facing copy
(reading both arms of each ternary, which the older scan did not), that
`/signup` has one post-submit screen holding both halves of the copy and logs
nothing about which outcome it was, that the copy on all three surfaces names
the roster possibility without confirming it for a given address, and that each
of the four forms has an announced error region, a pending state, a
double-submit guard, the masthead, no `alert()` and no `toLocaleDateString`.
Every one of those behaviours was re-broken individually and the suite was
re-run to confirm the test that covers it fails.

`tests/signup-flow.test.ts` (30 tests, node env, no DOM) covers the decisions
rather than the markup: both duplicate-email shapes and the copy that results,
the other three `signUp()` outcomes, that `authErrorMessage()` never returns its
input for ten real Supabase/Postgres strings, the callback's redirect targets
and that every `?error=` reason it emits has member-facing copy, the gate walked
as a four-step sequence for a brand-new account including the no-loop property
for every state, and that the profile-creation trigger exists on `auth.users`
and reads exactly the metadata keys the form sends.
