# In-app change requests

A floating button sits in the **bottom-left corner of every signed-in page** —
the member portal and the admin console alike. Staff click it, say what they
want changed about the page they are looking at, and the request lands in the
admin console for ABCAC to answer.

It exists so that feedback from the people actually using the portal arrives
attached to the screen it is about, instead of as a text message saying "the
table on the thing is wrong".

---

## What a person sees

**New request.** The panel opens showing which page they are on. They can talk
to the AI assistant about the change first — it knows the route and the source
files behind that page, so it can tell them whether what they want is a copy
change, a new field, or a new screen, and it drafts a title and description
they can accept with one click. Or they can skip the conversation entirely and
type the request straight into the form. **Both paths work.** The assistant is
a convenience; the form is the feature.

**My requests.** Everything they have raised, with its status and ABCAC's
replies. This is where they find out *why* something was declined, which is the
part that usually goes missing.

## What ABCAC sees

**Admin → Change Requests.** A queue filtered by status, each row showing the
page it came from with a link to go look at it. Opening one shows the request,
the page context, the source files behind that page, the assistant's reading of
it, and the whole conversation.

From there: reply, set a status, or decline. **Declining requires a written
reason** — the portal will not let a request be closed with silence.

There is also a **Copy for Claude** button, which puts the whole request, its
page context, its files and its thread on the clipboard as one markdown block,
ready to paste into a development session.

---

## Statuses

| Status | Means |
| --- | --- |
| New | Received, nobody has looked at it |
| Needs more info | ABCAC has a question before it can move |
| Accepted | Agreed, queued to be built |
| In progress | Being built now |
| Shipped | Live on the site |
| Declined | Not being made — the reason is in the thread |

---

## How it is put together

| Piece | File |
| --- | --- |
| Tables, RLS | `supabase/migrations/073_change_requests.sql` |
| Statuses, validation, labels (pure) | `src/lib/change-requests.ts` |
| Data layer | `src/lib/change-requests-server.ts` |
| Model prompt + triage | `src/lib/change-request-assistant.ts` |
| Route → source files | `src/lib/page-map.generated.ts`, `src/lib/change-request-pages.ts` |
| The pop-out | `src/components/change-request/` |
| The console | `src/app/(admin)/admin/change-requests/` |
| HTTP | `src/app/api/change-requests/` |

### How the assistant can "see the codebase"

At runtime on Vercel there is no repository to search — the server runs a
bundle. So `scripts/build-page-map.ts` walks `src/app` at development time and
writes `src/lib/page-map.generated.ts`: every route, its readable name, and the
first-party modules behind it. The assistant is handed the entry for whichever
page the request came from.

**After adding or moving a page, run:**

```bash
npx tsx scripts/build-page-map.ts
```

`tests/page-map.test.ts` fails if the committed index has drifted from the
tree, so a stale map cannot reach production and make the assistant name a file
that no longer exists.

---

## Who can do what

| | Raise a request | See all requests | Reply as ABCAC | Set status |
| --- | --- | --- | --- | --- |
| Member | own only | no | no | no |
| Limited staff | yes | yes (read-only) | no | no |
| Admin | yes | yes | yes | yes |
| Superadmin | yes | yes | yes | yes |

Enforced in the database by row-level security, not only in the interface: a
requester holds no UPDATE grant on `change_requests` at all, and the message
policy refuses a requester posting a turn under the `owner` role, so nothing
can be made to read as ABCAC's answer.

---

## Before it works in production

1. **Apply migration 073.** Until then the pop-out opens and every submission
   fails. It is part of `APPLY-PENDING-MIGRATIONS.sql`'s successor — run it in
   the Supabase SQL editor with the rest.
2. **`ANTHROPIC_API_KEY` in Vercel** — *optional*. Without it the assistant
   says plainly that it is not switched on and the form still files requests
   normally. With it, requests arrive already triaged.

## What this does not do

- It does not make changes. It captures them and tracks the answer.
- It does not notify anyone by email. Requests are found in the console, and
  replies in the pop-out.
- It is not a member support channel. Members have `/account/messages` for
  that; this is for the people running the portal.
