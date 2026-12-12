# ABCAC Content Engine — Operations Runbook

How to switch the blog + social content engine on, what it does once running,
what staff can change, and what to do when something looks wrong. Companion to
the code in `src/lib/content/`, the admin screens at `/admin/content`, and
migrations `070`–`072`.

Written for the owner, who applies migrations by hand.

---

## 1. What exists today

| Built | Not built yet |
| --- | --- |
| Data model, RLS, accuracy constraints (`070`) | Writing drafts with Claude |
| Default cadence + topic pool (`071`) | Illustrations |
| 47 ABCAC facts, **all unverified** (`072`) | Publishing to `/blog` |
| The planner — fills the calendar 90 days ahead | The scheduler / auto-publish |
| Dashboard: calendar, list, item page, topics, facts, settings | Facebook and LinkedIn connections |
| Reschedule, skip, and **edit content by hand** | Failure alerts, post metrics |

Every item the planner creates is `planned`. **Nothing in the engine can post
anything anywhere yet** — there is no publishing code and no social connection.
Switching it on is therefore safe: the worst it can do is put rows on a
calendar only staff can see.

---

## 2. Apply the migrations

They are **not** applied yet.

**Use `APPLY-PENDING-MIGRATIONS.sql` at the repository root.** Another
workstream generated it, and it bundles every migration production has not had
— including the content engine's `070`, `071` and `072` — in dependency order.
Paste the whole file into **Supabase → SQL Editor** and run it once. I have
diffed the three content-engine sections in that bundle against the repository
files: they are identical, so running it gives you exactly the engine described
here.

Follow that file's own guidance on backups and on the two sections that rebuild
a view (`062` and `066`); those are not the content engine's.

Only if you would rather apply the engine alone, run these three in order
instead:

```
supabase/migrations/070_content_engine.sql       tables, constraints, RLS, storage bucket
supabase/migrations/071_content_engine_seed.sql  default cadence + 49 topics
supabase/migrations/072_abcac_facts_seed.sql     47 ABCAC facts, all unverified
```

They depend on nothing from `058`–`068`, so they can go first — but the overall
history is easier to reason about later if everything goes in numeric order.

All three are idempotent — `CREATE … IF NOT EXISTS`, `CREATE OR REPLACE`,
`ON CONFLICT DO NOTHING` — so a re-run is safe. `072` in particular will not
overwrite a fact you have already corrected or confirmed.

`070` also creates a public storage bucket `content-images` (10 MB cap, PNG /
JPEG / WebP only, admin-only writes) for illustrations later.

---

## 3. Verify

```sql
select
  (select count(*) from content_settings)             as settings,   -- expect 1
  (select count(*) from content_cadence)              as cadence,    -- expect 4
  (select count(*) from content_topics)               as topics,     -- expect 49
  (select count(*) from abcac_facts)                  as facts,      -- expect 47
  (select count(*) from abcac_facts where verified)   as confirmed,  -- expect 0
  (select count(*) from content_items)                as items;      -- expect 0
```

`confirmed = 0` is correct, not a problem — see §6.

RLS spot-check: sign in as a member and load `/admin/content`. You should be
refused by the admin layout, and the tables return nothing even if a query got
through. Every content table is admin-only via `public.is_admin()`.

---

## 4. Fill the calendar

Go to **`/admin/content`** and press **Fill calendar**.

That lays out roughly 95–100 items across the next 90 days at the default
cadence (the exact count depends on which weekday you start from):

| Platform | Cadence | Time (America/Phoenix) |
| --- | --- | --- |
| Blog article | 1/week, Tuesday | 8:00 AM |
| Facebook Page post | 3/week, Mon/Wed/Fri | 11:30 AM |
| LinkedIn post | 3/week, Tue/Thu/Sat | 9:00 AM |
| LinkedIn article | 2/month, 1st + 3rd Thursday | 9:00 AM |

Each blog article also gets one Facebook and one LinkedIn post promoting it, on
publish day or the day after. Those are marked `promo` and share the article's
topic. Every other social slot is standalone with its own topic.

**Pressing it twice is safe.** Each row records the slot it was created for, and
that column cannot be changed, so a second press creates nothing. It is also how
you extend the calendar later — run it again and it tops up to the horizon.

What the result panel tells you, and what to do about it:

- **`created` / `already on the calendar`** — normal.
- **`N slots could not get a topic`** — the no-repeat rule (no two items on the
  same topic within 30 days) ran out of eligible topics. Those slots exist with
  no topic rather than being skipped. Add topics in **Topics**, then fill again.
  At the default cadence the pool needs roughly 25 active topics at all times.
- **`N blog articles found no social slot`** — the cadence leaves no Facebook or
  LinkedIn slot on the article's day or the next. Adjust the cadence if you want
  every article promoted.

---

## 5. What staff can do day to day

- **Calendar** (`/admin/content`) — the next 3 months, paged forward and back.
- **List** (`/admin/content/list`) — filter by platform, status, standalone vs
  promo, and search topic or title.
- **Item page** — open any item to **reschedule** or **skip** it.
  - Rescheduling moves only the date shown. The planner remembers the original
    slot, so it will **not** refill the date you moved an item off.
  - Skipping needs a reason. The item stays on the calendar, struck through, and
    nothing will ever be generated or published for it.
  - Un-skipping returns it to `planned` — deliberately *not* to whatever it was
    before. An item that was approved, skipped, then restored has to be looked
    at again rather than silently regaining its approval.
  - A **published** item cannot be moved or skipped. Its date is the record of
    when it actually went out.
- **Editing the content.** Click any item on the calendar to open it, then edit
  the title, topic, category and body — plus the URL slug and excerpt for a
  blog article. Two rules apply:
  - Writing into a `planned` item makes it `drafting`.
  - Editing the title or body of an **approved** or **scheduled** item sends it
    back to `needs_review` and clears both the accuracy check and the approver.
    The check was run against the old text, so edited copy has to be checked
    and approved again. The screen warns before you save.
  - A published item's text is shown read-only.

Every content screen carries a standing notice that this is an automated,
AI-driven system, which model drafts it, and that a person approves every item
before it can publish. Staff should never have to guess whether what they are
reading was machine-written.

Statuses: `planned` → `drafting` → `needs_review` → `approved` → `scheduled` →
`published`, plus `failed` and `skipped`. Only the first is reachable today.

---

## 6. Confirm the ABCAC facts — the important step

`/admin/content/facts`

**This is the gate the whole accuracy story rests on.** A generated article may
state an ABCAC fee, CE-hour count, credential requirement or timeline *only* by
quoting a **confirmed** row in `abcac_facts`. It can never supply a number of
its own.

All 47 rows ship unverified on purpose. They were transcribed from what the site
publishes today — which is **not** the same as being verified. Several were last
reviewed when the marketing site was written.

Until at least one row is confirmed, the writer can quote no ABCAC number at
all. That is the intended starting state, not a bug.

Things flagged in the rows' own notes, worth deciding early:

- **`org.trust_line`** — "Trusted by 1,200+ certified addictions counselors" is
  already published but unsubstantiated here. Check it against the real member
  count, or retire it. The engine is forbidden from inventing statistics; this
  one it would merely be repeating.
- **`fee.remote_proctoring_surcharge`** — $50 on `/testing`, sitting alongside
  the $425 / $275 remote prices. Make sure an article cannot double-count them.
- **`credential.cprs_a.name`** — the short name is confirmed as CPRS-A, but the
  expanded name still reads exactly as `/initial-certification` publishes it
  ("Certified Peer Recovery Specialist", no "-A"). Supply the correct expanded
  form. The site page itself still says CPRS and needs reconciling separately.
- **`exam.scored_question_split`** — IC&RC owns that number, not ABCAC. Check it
  against the current candidate guide.

**Correcting a value clears its confirmation automatically** (a database trigger
does it), so a changed number has to be re-confirmed before it can be quoted. A
verified $150 cannot be edited to $950 and keep its green check.

---

## 7. Settings

`/admin/content/settings`

| Setting | What it does |
| --- | --- |
| **Time zone** | Read-only. Fixed to ABCAC's operating zone, which the whole portal renders in. |
| **Pause the engine** | Dates stay on the calendar; nothing is generated or published. |
| **Publish approved items automatically** | No effect until publishing ships. |
| **No-repeat window** | Days a topic must stay off the calendar either side of a use. Default 30. Raising it needs a bigger topic pool. |
| **Planning horizon** | How far ahead *Fill calendar* goes. Default 90 days. |
| **Failure alert email** | Where to write when a publish fails. No effect until publishing ships. |
| **Image style guide** | Added to every illustration prompt. No effect until images ship. |

**Cadence** is edited per platform on the same screen. Changing it affects slots
created from then on; items already on the calendar keep their dates.

---

## 8. Safety invariants (enforced in the database, not by convention)

These hold even if a future code path forgets to check:

- **RLS on every table**, admins only, via `public.is_admin()`.
- **Accuracy gate** — an item cannot reach `approved` / `scheduled` /
  `published` unless the accuracy check has run, raised no flags, and a named
  human approved it.
- **Unknown fact keys refused** — a body citing an `abcac_facts` key that does
  not exist cannot be approved. This is the hard floor under "ABCAC facts only
  from `abcac_facts`".
- **Clinical or legal advice needs a public source** before approval.
- **Editing a verified fact un-verifies it.**
- **A blog article needs a slug** before it can be scheduled.
- **A skipped item must say why.**
- **`planned_slot` is immutable**, which is what makes *Fill calendar* idempotent
  and stops a rescheduled or skipped date being refilled.
- **One promo per platform per article**; a blog article cannot be a promo.
- **Social tokens are never stored in plaintext.** They are sealed with
  AES-256-GCM under `CONTENT_TOKEN_ENCRYPTION_KEY`, and the cipher columns are
  revoked from the browser roles, so only the server can read them.
- **No member data is sent to any AI vendor** by this feature.

---

## 9. Troubleshooting

**`/admin` says "Not set up on this database yet"** — migrations `070`–`072`
have not been applied. See §2. This notice is deliberate: an unapplied migration
must not take the command center down.

**`/admin/content` shows an error about a missing relation** — same cause.

**Fill calendar reports 0 created and 0 existing** — no cadence rows and no
topics, i.e. `071` did not apply. Re-run it; it is idempotent.

**Everything has no topic** — the topic pool is empty or everything is retired.
Check **Topics**.

**Times look wrong by several hours** — the engine renders in ABCAC's zone via
`@/lib/format`. If a time looks shifted, check `content_settings.timezone`
matches `DISPLAY_TIME_ZONE`; the settings screen warns when they differ.

**Nothing is being written or published** — correct. Those chunks are not built.

---

## 10. The model

Drafting runs on **Claude Fable 5.2** (`claude-fable-5-2`), named in one place —
`src/lib/content/model.ts` — so the notice staff read, the drafting code and any
audit entry can never disagree about what wrote an article.

Two behaviours of this model the writer has to respect, and which are recorded
alongside the id: thinking is always on, so no `thinking` parameter is sent
(a disabled setting or a token budget is rejected outright — depth is set with
`output_config.effort`); and a safety classifier can decline a request with a
normal 200 response, so `stop_reason` is checked before the content is read.

---

## 11. Still needed from the owner

- An **OpenAI API key** for illustrations (new vendor).
- A **Meta developer app** plus admin access to the ABCAC Facebook Page.
- A **LinkedIn developer app** with Community Management API access.
- `CONTENT_TOKEN_ENCRYPTION_KEY` in the environment before any social account is
  connected. Generate with:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
  Rotating it makes stored tokens unopenable, so accounts must be reconnected.
- **Confirmation of the 47 ABCAC facts** (§6).
- The **staff email** for failure alerts.

Note on LinkedIn: its API cannot publish native long-form articles. A
`linkedin_article` will therefore be a blog post plus a LinkedIn link post with
an explicit title, description and uploaded thumbnail, alongside a "Copy for
LinkedIn" button for staff who want to paste a native article by hand.
