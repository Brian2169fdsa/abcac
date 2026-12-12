"use client";

/**
 * One application's (or exam registration's) conversation with ABCAC.
 *
 * Both sides of the portal render this same component: the member page passes
 * `side="member"`, the admin console passes `side="admin"`. Only two things
 * differ between them — which bubbles sit on the right, and the placeholder —
 * so one component rather than two keeps the two views from drifting into
 * disagreeing about what was said.
 *
 * WHY THE POSTING IS A SERVER ACTION PASSED IN
 *   The insert must run under the caller's own rights so migration 076's RLS
 *   decides whether it is allowed, and `author_role` must be settled on the
 *   server from the session's role — a member must not be able to post ABCAC's
 *   answer by editing a form field. So this component never touches Supabase;
 *   it hands text to an action its page supplies and renders what comes back.
 *
 * WHAT IT REFUSES TO PRETEND
 *   A failed post leaves the text in the box and says so. A failed read is the
 *   page's business, but when the page hands one down, this component says the
 *   thread could not be loaded rather than drawing an empty, reassuring panel —
 *   "no messages" and "we could not look" are different sentences.
 *
 *   And on the MEMBER side it does not stop at saying so. This panel is the
 *   channel, so when the channel is what failed, a member is given the two
 *   routes that do not go through it (see REACH_ABCAC_LOAD / REACH_ABCAC_POST).
 *   The alternative is a member who asked ABCAC for help, was told to try
 *   again, and waited.
 */

import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { siteConfig } from "@/lib/site-config";
import {
  THREAD_BODY_MAX,
  authorLabel,
  type ThreadMessageRow,
  type ThreadSide,
} from "@/lib/application-threads";

export interface ApplicationThreadProps {
  messages: ThreadMessageRow[];
  side: ThreadSide;
  /** Set when the page could not read the thread. Replaces the message list. */
  loadError?: string | null;
  /** Set when some messages could not be stamped read; shown as a caveat. */
  readStampError?: string | null;
  /** Posts one message as the signed-in caller. Resolves, never throws. */
  post: (body: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}

const EMPTY_MEMBER =
  "No messages yet. Ask anything about this application — the administrator will answer here.";
const EMPTY_ADMIN = "No messages yet on this record.";

/**
 * WHERE A MEMBER GOES WHEN THIS PANEL IS THE THING THAT IS BROKEN.
 *
 * Every other read failure in the portal can say "refresh in a moment", because
 * the member has somewhere else to be. This panel cannot: it IS how they reach
 * ABCAC about this record, and the failure this repo expects first is migration
 * 076 being unapplied — under which refreshing never works, and "please try
 * again" is a loop with a person in it. So a member who cannot be shown their
 * thread, or whose message could not be stored, is given the two channels that
 * do not depend on this table at all.
 *
 * Composed from `siteConfig.contact` rather than typed out, so the portal
 * cannot start quoting a number the footer has stopped using.
 *
 * Shown to the MEMBER only. The administrator is ABCAC and does not need to be
 * told how to email it; the staff screens carry their own sentence
 * (THREAD_LOAD_ERROR_STAFF), which points at the server log instead.
 */
const REACH_ABCAC_LOAD =
  `This is a problem at our end, not with your application. If you need an answer now, `
  + `email ${siteConfig.contact.email} or call ${siteConfig.contact.phone} and the administrator `
  + `will pick it up there.`;
const REACH_ABCAC_POST =
  `Nothing was stored, so the administrator cannot see it yet. Your text is still in the box — `
  + `if sending keeps failing, do not retype it here: email ${siteConfig.contact.email} or call `
  + `${siteConfig.contact.phone} instead.`;

export function ApplicationThread({
  messages,
  side,
  loadError,
  readStampError,
  post,
}: ApplicationThreadProps) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // Separate from `error` on purpose. "Write your message first." is a failure
  // too, and appending "email ABCAC" to it would send somebody to the phone
  // over an empty textarea. This flag is set ONLY where the store refused a
  // message that had text in it — the case where the member has done everything
  // right and the portal still has nothing to show the administrator.
  const [postFailed, setPostFailed] = useState(false);
  // An explicit flag rather than useTransition: React 18 ends a transition's
  // pending state at the first await, so the button would stop saying "Sending"
  // while the post was still in flight — and a member would press it twice.
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    setSent(false);
    setPostFailed(false);
    if (!text) {
      setError("Write your message first.");
      return;
    }
    setError(null);
    setPending(true);
    try {
      const result = await post(text);
      if (result.ok) {
        // Cleared only on a confirmed post. On a failure the text stays in the
        // box, because retyping a question you already asked is the one thing
        // a messaging panel must never make someone do.
        setBody("");
        setSent(true);
        return;
      }
      setError(result.error);
      setPostFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-6">
      <h3 className="font-display text-lg font-bold text-ink">
        {side === "member" ? "Messages about this application" : "Messages with this member"}
      </h3>
      <p className="mt-1 text-sm text-muted">
        {side === "member"
          ? "Everything here is tied to this one application, so the administrator can see what you are asking about."
          : "This thread belongs to this record only. The member sees your replies in their portal."}
      </p>

      {readStampError && (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {readStampError}
        </p>
      )}

      {loadError ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p>{loadError}</p>
          {side === "member" && <p className="mt-2">{REACH_ABCAC_LOAD}</p>}
        </div>
      ) : messages.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line bg-bg px-4 py-6 text-center text-sm text-muted">
          {side === "member" ? EMPTY_MEMBER : EMPTY_ADMIN}
        </p>
      ) : (
        <ol className="mt-4 space-y-3">
          {messages.map((message) => {
            const mine =
              side === "member" ? message.author_role === "member" : message.author_role !== "member";
            return (
              <li
                key={message.id}
                className={`flex flex-col ${mine ? "items-end" : "items-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl border px-4 py-3 text-sm ${
                    mine
                      ? "border-brand/20 bg-brand/[0.06] text-ink"
                      : "border-line bg-bg text-ink"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{message.body}</p>
                </div>
                <p className="mt-1 text-xs text-muted">
                  {authorLabel(message)} · {formatDateTime(message.created_at, "")}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      {/* The composer is the write region, so it is wrapped rather than hidden:
          the conversation above it is record data and must stay on screen. See
          the rule in src/components/admin/admin-capabilities.tsx — a container
          that also shows record data keeps its controls and disables them.

          WHY THIS IS SAFE ON THE MEMBER SIDE TOO. `CanWriteContext` defaults to
          `true`, so outside the admin layout's provider this renders its
          children and nothing else: a member's markup is byte-for-byte what it
          would be without the wrapper. Inside the admin console the provider
          narrows it for the limited-staff tier, which migration 076 grants
          SELECT but not INSERT on this table — so the UI stops advertising a
          reply the database would refuse, and there is still exactly one
          definition of "may write". */}
      <ReadOnlyFieldset action="Replying on an application thread">
      <form onSubmit={onSubmit} className="mt-5">
        <label htmlFor="application-thread-body" className="text-sm font-semibold text-ink">
          {side === "member" ? "Ask the administrator" : "Reply to the member"}
        </label>
        <textarea
          id="application-thread-body"
          name="body"
          rows={4}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={THREAD_BODY_MAX}
          placeholder={
            side === "member"
              ? "What would you like to ask about this application?"
              : "Type your reply…"
          }
          className="mt-2 w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        {error && <p className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
        {postFailed && side === "member" && (
          <p className="mt-2 text-sm text-amber-900">{REACH_ABCAC_POST}</p>
        )}
        {sent && !error && (
          <p className="mt-2 text-sm font-semibold text-success">
            {side === "member"
              ? "Sent. The administrator will see it with this record."
              : "Sent. The member sees it in their portal, with this record."}
          </p>
        )}
        <div className="mt-3">
          <Button type="submit" disabled={pending}>
            {pending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> Sending…
              </>
            ) : (
              <>
                <Send className="mr-2 h-4 w-4" aria-hidden /> Send message
              </>
            )}
          </Button>
        </div>
      </form>
      </ReadOnlyFieldset>
    </div>
  );
}
