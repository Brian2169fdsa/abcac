"use client";

/**
 * One change request, and the conversation about it.
 *
 * This is the half of the feature that makes it worth having. A request that
 * only ever reads "declined" teaches nobody anything; what staff need is the
 * sentence after it — "not making this because the renewal date comes from
 * IC&RC and we can't edit it here". So the thread shows the original request,
 * then every message in order, each attributed: the requester is "You", the
 * site owner is "ABCAC", the assistant is "Assistant", and anything the system
 * wrote (a status change, say) is a plain italic note rather than a speaker.
 * Under the status chip sits `statusHelp`, so "Needs more info" always arrives
 * with what that means for the person reading it.
 *
 * The reply box is how the requester answers the owner's question. Same table,
 * same thread, so the decision and the reasoning behind it stay together.
 *
 * Deliberately NOT imported by anything but the widget, and it imports nothing
 * from the widget: a cycle between the two would leave whichever module vitest
 * loaded first holding half-initialised bindings.
 */

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Loader2, Send } from "lucide-react";

import {
  CHANGE_REQUEST_LIMITS,
  priorityLabel,
  statusHelp,
  statusLabel,
  statusTone,
  validateReply,
  type ChangeRequestMessageRow,
  type ChangeRequestRow,
} from "@/lib/change-requests";
import { formatDateTimeWithYear } from "@/lib/format";

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Who said it, in the words the reader uses. `author_role` is a free `text`
 * column as far as this component is concerned (the CHECK lives in the
 * database), so an unrecognised value is labelled honestly rather than being
 * quietly attributed to ABCAC — putting words in the owner's mouth is the one
 * wrong answer here.
 */
export function authorLabel(role: string | null | undefined): string {
  switch (role) {
    case "requester":
      return "You";
    case "owner":
      return "ABCAC";
    case "assistant":
      return "Assistant";
    case "system":
      return "Note";
    default:
      return "Unknown";
  }
}

/** System lines are notes about the request, not messages in it. */
export function isSystemNote(role: string | null | undefined): boolean {
  return role === "system";
}

/** The owner's voice: shown on the left with a brand edge so it stands out. */
export function isOwnerVoice(role: string | null | undefined): boolean {
  return role === "owner";
}

/**
 * A plain sentence for a failed thread call. A 4xx from the API carries
 * `{ error }` already written for a person; anything else gets wording from
 * here, never a status code and never a database message (CLAUDE.md).
 */
export function threadErrorMessage(status: number, payload?: unknown): string {
  const given = (payload ?? {}) as Record<string, unknown>;
  const error = typeof given.error === "string" ? given.error.trim() : "";
  if (error) return error;
  if (status === 401) return "Your session ended. Sign in again.";
  if (status === 403) return "That request isn't yours to read.";
  if (status === 404) return "That request no longer exists.";
  return "Couldn't load that request. Try again in a moment.";
}

/** `{ request, messages }`, defensively. */
export function readThread(payload: unknown): {
  request: ChangeRequestRow | null;
  messages: ChangeRequestMessageRow[];
} {
  const given = (payload ?? {}) as Record<string, unknown>;
  const request =
    given.request && typeof given.request === "object" && !Array.isArray(given.request)
      ? (given.request as ChangeRequestRow)
      : null;
  const messages = Array.isArray(given.messages)
    ? (given.messages as unknown[]).filter(
        (m): m is ChangeRequestMessageRow =>
          !!m && typeof m === "object" && typeof (m as ChangeRequestMessageRow).body === "string",
      )
    : [];
  return { request, messages };
}

/** Every timestamp in the thread goes through @/lib/format — see CLAUDE.md. */
export function threadDateLabel(iso: string | null | undefined): string {
  return formatDateTimeWithYear(iso);
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

export function ChangeRequestThread({
  requestId,
  onBack,
}: {
  requestId: string;
  onBack: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<ChangeRequestRow | null>(null);
  const [messages, setMessages] = useState<ChangeRequestMessageRow[]>([]);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/change-requests/${encodeURIComponent(requestId)}`, {
        headers: { Accept: "application/json" },
      });
      const payload = (await res.json().catch(() => ({}))) as unknown;
      if (!res.ok) {
        setError(threadErrorMessage(res.status, payload));
        return;
      }
      const thread = readThread(payload);
      setError(null);
      setRequest(thread.request);
      setMessages(thread.messages);
    } catch {
      setError("Couldn't load that request. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [requestId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send() {
    if (sending) return;
    const checked = validateReply({ body: reply });
    if (!checked.ok) {
      setReplyError(checked.error);
      return;
    }
    setSending(true);
    setReplyError(null);
    try {
      const res = await fetch(`/api/change-requests/${encodeURIComponent(requestId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: checked.body }),
      });
      const payload = (await res.json().catch(() => ({}))) as { message?: ChangeRequestMessageRow };
      if (!res.ok) {
        setReplyError(threadErrorMessage(res.status, payload));
        return;
      }
      setReply("");
      if (payload.message) {
        const added = payload.message;
        setMessages((prev) => (prev.some((m) => m.id === added.id) ? prev : [...prev, added]));
      } else {
        void load();
      }
    } catch {
      setReplyError("That reply couldn't be sent. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-brand hover:text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> All requests
      </button>

      {loading && !request && (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading…
        </div>
      )}

      {error && (
        <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[13px] text-accent-strong">
          {error}
        </p>
      )}

      {request && (
        <>
          <div className="rounded-xl border border-line bg-surface p-3">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">{request.title}</h3>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTone(request.status)}`}
              >
                {statusLabel(request.status)}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-muted">{statusHelp(request.status)}</p>
            <p className="mt-2 whitespace-pre-wrap text-[13px] text-ink">{request.body}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
              <span className="break-all">{request.page_label || request.page_path}</span>
              <span aria-hidden>·</span>
              <span>{priorityLabel(request.priority)} priority</span>
              <span aria-hidden>·</span>
              <span>{threadDateLabel(request.created_at)}</span>
            </div>
          </div>

          <div className="space-y-2">
            {messages.length === 0 && (
              <p className="text-[13px] text-muted">No replies yet. ABCAC will answer here.</p>
            )}
            {messages.map((m) =>
              isSystemNote(m.author_role) ? (
                <p key={m.id} className="px-1 text-[12px] italic text-muted">
                  {m.body} <span className="not-italic">· {threadDateLabel(m.created_at)}</span>
                </p>
              ) : (
                <div
                  key={m.id}
                  className={`rounded-xl border px-3 py-2 ${
                    isOwnerVoice(m.author_role) ? "border-brand/40 bg-brand/5" : "border-line bg-surface"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                    <span className="font-semibold text-ink">{authorLabel(m.author_role)}</span>
                    <span>{threadDateLabel(m.created_at)}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink">{m.body}</p>
                </div>
              ),
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cr-reply" className="block text-[12px] font-semibold text-ink">
              Reply
            </label>
            <div className="flex items-end gap-2">
              <textarea
                id="cr-reply"
                value={reply}
                rows={2}
                maxLength={CHANGE_REQUEST_LIMITS.message}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Answer ABCAC, or add something you forgot…"
                className="max-h-32 flex-1 resize-y rounded-xl border border-line bg-bg px-3 py-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <button
                type="button"
                onClick={() => void send()}
                disabled={sending || !reply.trim()}
                aria-label="Send reply"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-white transition-colors hover:bg-brand-600 disabled:opacity-50"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Send className="h-4 w-4" aria-hidden />
                )}
              </button>
            </div>
            {replyError && (
              <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[13px] text-accent-strong">
                {replyError}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
