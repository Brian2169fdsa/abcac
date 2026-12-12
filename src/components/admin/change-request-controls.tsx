"use client";

// The write controls on a single change request, plus "Copy for Claude".
//
// ── THE TWO HALVES ───────────────────────────────────────────────────────────
// Reading and copying are read-only, so the limited-staff tier keeps them.
// Answering — status, decision note, reply — is admin-only: staff hold
// SELECT-only RLS policies (migration 064), so their UPDATE would match zero
// rows and PostgREST would return no error at all, i.e. the control would
// report success and nothing would have happened. The gate therefore calls
// `useCanWrite()` once, unconditionally, in a WRAPPER, and then mounts the
// write controls or the notice — never an early return inside a component that
// has its own hooks.
//
// ── DECLINING ────────────────────────────────────────────────────────────────
// The textarea nags, but the rule lives in `setRequestStatus`. What is enforced
// here is only the courtesy of not making a round trip to be told off.
//
// ── ERRORS ───────────────────────────────────────────────────────────────────
// Every failure is rendered from a known code. An unrecognised string — which
// is where a Postgres message would arrive — renders a plain sentence instead,
// so a raw database error can never reach the screen.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ReadOnlyNotice, useCanWrite } from "@/components/admin/admin-capabilities";
import {
  CHANGE_REQUEST_PRIORITIES,
  CHANGE_REQUEST_STATUSES,
  parseTriage,
  priorityLabel,
  statusLabel,
  type ChangeRequestMessageRow,
  type ChangeRequestRow,
} from "@/lib/change-requests";
import { pageFiles, pageLabel } from "@/lib/change-request-pages";
import {
  replyToRequest,
  setRequestPriority,
  setRequestStatus,
} from "@/app/(admin)/admin/change-requests/actions";

// ─────────────────────────────────────────────────────────────────────────────
// Copy for Claude — a pure markdown builder
// ─────────────────────────────────────────────────────────────────────────────

/** How a thread turn is attributed in the pasted block and on screen. */
const ROLE_LABEL: Record<string, string> = {
  requester: "Requester",
  owner: "ABCAC (owner)",
  assistant: "AI assistant",
  system: "System",
};

export function authorRoleLabel(role: string | null | undefined): string {
  return ROLE_LABEL[String(role ?? "")] ?? "Unknown";
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Strip every email address from free text except the requester's own.
 *
 * This block is pasted into a development session OUTSIDE the portal, so it
 * must carry no contact details but the one belonging to the person who asked
 * for the change. Free text — a request body, a thread reply, a model's triage
 * summary — can mention anybody, so the addresses are removed rather than
 * trusted. The requester's own address survives because a developer needs
 * somebody to go back to.
 */
export function redactOtherEmails(text: string, allow: string | null | undefined): string {
  const keep = (allow ?? "").trim().toLowerCase();
  return text.replace(EMAIL_RE, (match) =>
    keep && match.toLowerCase() === keep ? match : "[email removed]",
  );
}

/**
 * The whole request as ONE self-contained markdown block: what was asked, where
 * from, which files draw that page, what the assistant made of it, and the
 * entire conversation. One paste is meant to be enough to start the work, with
 * no follow-up questions — which is why the source files are in it, and why
 * nothing is summarised away.
 *
 * Pure: no DOM, no clipboard, no React. The button below is a thin wrapper.
 */
export function changeRequestMarkdown(
  request: ChangeRequestRow,
  messages: ChangeRequestMessageRow[],
): string {
  const allow = request.requester_email;
  const safe = (text: string | null | undefined) => redactOtherEmails(String(text ?? ""), allow);

  const raisedBy =
    [request.requester_name, request.requester_email].filter(Boolean).join(" · ") || "Unknown";

  const files = pageFiles(request.page_path);
  const triage = parseTriage(request.ai_triage);

  const lines: string[] = [
    `# Change request: ${safe(request.title)}`,
    "",
    "## What was asked",
    "",
    safe(request.body),
    "",
    "## Where it was raised",
    "",
    `- Route: \`${request.page_path}\``,
    `- Page: ${pageLabel(request.page_path)}`,
    ...(request.page_title ? [`- Document title: ${safe(request.page_title)}`] : []),
    `- Surface: ${request.surface}`,
    `- Raised by: ${safe(raisedBy)}`,
    "",
    "## Source files behind that page",
    "",
    ...(files.length
      ? files.map((f) => `- \`${f}\``)
      : ["- (This route is not in the page map — it may be new, an API route, or a redirect.)"]),
    "",
  ];

  if (triage) {
    lines.push("## AI triage", "");
    if (triage.summary) lines.push(safe(triage.summary), "");
    if (triage.category) lines.push(`- Category: ${safe(triage.category)}`);
    if (triage.effort) lines.push(`- Effort: ${safe(triage.effort)}`);
    if (triage.model) lines.push(`- Model: ${triage.model}`);
    if (triage.category || triage.effort || triage.model) lines.push("");
    if (triage.files?.length) {
      lines.push("Files the assistant suggested:", "");
      lines.push(...triage.files.map((f) => `- \`${f}\``));
      lines.push("");
    }
    if (triage.questions?.length) {
      lines.push("Open questions from the assistant:", "");
      lines.push(...triage.questions.map((q) => `- ${safe(q)}`));
      lines.push("");
    }
  }

  lines.push("## Conversation", "");
  if (messages.length === 0) {
    lines.push("(No replies yet — the description above is the whole request.)", "");
  } else {
    for (const m of messages) {
      const who = authorRoleLabel(m.author_role);
      const name = m.author_name ? ` — ${safe(m.author_name)}` : "";
      lines.push(`### ${who}${name}`, "", safe(m.body), "");
    }
  }

  lines.push(
    "---",
    "",
    `- Request id: \`${request.id}\``,
    `- Status: ${statusLabel(request.status)}`,
    `- Priority: ${priorityLabel(request.priority)}`,
  );

  return lines.join("\n");
}

function CopyForClaude({
  request,
  messages,
}: {
  request: ChangeRequestRow;
  messages: ChangeRequestMessageRow[];
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy() {
    const markdown = changeRequestMarkdown(request, messages);
    setFailed(false);
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard access can be refused (insecure origin, permission policy).
      setFailed(true);
    }
  }

  return (
    <div>
      <Button size="sm" variant="outline" onClick={copy}>
        {copied ? "Copied" : "Copy for Claude"}
      </Button>
      <p className="mt-1.5 text-xs leading-5 text-muted">
        {failed
          ? "Your browser would not let the page write to the clipboard. Select the request and copy it by hand."
          : "Puts the request, the page it came from, that page’s source files and the whole thread on the clipboard as one markdown block."}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Write controls
// ─────────────────────────────────────────────────────────────────────────────

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again and retry.",
  forbidden: "Answering change requests is not available with your access.",
  bad_request: "That request could not be identified. Reload the page and try again.",
  bad_status: "That is not a status this console recognises.",
  bad_priority: "That is not a priority this console recognises.",
  request_not_found: "This request is no longer there. It may have been deleted.",
  decision_note_required:
    "Declining needs a written reason — it is what the person who asked for the change gets told.",
  decision_note_too_long: "That reason is too long. Trim it and post the rest as a reply.",
  reply_empty: "Write a reply first.",
  reply_too_long: "That reply is too long. Trim it and post the rest separately.",
};

const GENERIC_ERROR = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

/**
 * Known code → sentence.
 *
 * The actions answer with snake_case codes of their own; the data layer answers
 * with a sentence it has already put through `logAndMask`. So a value that is
 * not one of our codes and not a single bare token is a message meant to be
 * read, and anything else falls back to the plain sentence — a raw database
 * error has no route to the screen either way.
 */
function errorText(code: string): string {
  const known = ERROR_TEXT[code];
  if (known) return known;
  if (!code || /^[a-z0-9_]+$/.test(code)) return GENERIC_ERROR;
  return code;
}

function ChangeRequestWriteControls({
  requestId,
  status,
  priority,
  decisionNote,
}: {
  requestId: string;
  status: string;
  priority: string;
  decisionNote: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [nextStatus, setNextStatus] = useState(status);
  const [note, setNote] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const declining = nextStatus === "declined";
  const noteMissing = declining && !note.trim();

  function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, success: string) {
    setError(null);
    setDone(null);
    startTransition(async () => {
      const res = await fn();
      if (!res.ok) {
        setError(errorText(res.error));
        return;
      }
      setDone(success);
      router.refresh();
    });
  }

  function saveStatus() {
    // The server refuses this too — this only saves a round trip.
    if (noteMissing) {
      setDone(null);
      setError(errorText("decision_note_required"));
      return;
    }
    run(
      () => setRequestStatus(requestId, nextStatus, note),
      nextStatus === status ? "Saved." : `Status set to ${statusLabel(nextStatus)}.`,
    );
  }

  function postReply() {
    run(async () => {
      const res = await replyToRequest(requestId, reply);
      if (res.ok) setReply("");
      return res;
    }, "Reply posted.");
  }

  return (
    <div className="space-y-6">
      {/* ── Status + decision note ── */}
      <div>
        <h3 className="text-sm font-semibold">Answer this request</h3>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-muted">
            Status
            <select
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value)}
              disabled={pending}
              className="min-h-10 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
            >
              {CHANGE_REQUEST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-muted">
            Priority
            <select
              defaultValue={priority}
              onChange={(e) =>
                run(() => setRequestPriority(requestId, e.target.value), "Priority saved.")
              }
              disabled={pending}
              className="min-h-10 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
            >
              {CHANGE_REQUEST_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {priorityLabel(p)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="mt-4 block">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted">
            Decision note{declining ? " (required to decline)" : " (optional)"}
          </span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={pending}
            rows={3}
            placeholder={
              declining
                ? "Why this is not being made. The person who asked for it reads this."
                : "Anything the requester should know about this decision."
            }
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"
          />
        </label>
        {declining ? (
          <p className="mt-1 text-xs leading-5 text-muted">
            A decline is never sent bare: the reason is saved with the decision and posted to the
            thread, so the requester is told why.
          </p>
        ) : null}
        {decisionNote ? (
          <p className="mt-1 text-xs leading-5 text-muted">
            A decision note is already on record. A new one replaces it.
          </p>
        ) : null}

        <div className="mt-3">
          <Button size="sm" onClick={saveStatus} disabled={pending}>
            {pending ? "Saving…" : "Save decision"}
          </Button>
        </div>
      </div>

      {/* ── Reply ── */}
      <div className="border-t border-line pt-5">
        <h3 className="text-sm font-semibold">Reply to the requester</h3>
        <label className="mt-2 block">
          <span className="sr-only">Reply</span>
          <textarea
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            disabled={pending}
            rows={4}
            placeholder="Ask a question, or say what is happening with this."
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"
          />
        </label>
        <div className="mt-2">
          <Button size="sm" variant="outline" onClick={postReply} disabled={pending || !reply.trim()}>
            {pending ? "Posting…" : "Post reply"}
          </Button>
        </div>
      </div>

      {error ? <p className="text-sm font-medium text-brand">{error}</p> : null}
      {done ? <p className="text-sm text-muted">{done}</p> : null}
    </div>
  );
}

/**
 * The controls block on a request's page. Copying is read-only and stays for
 * every tier; answering is admin-only and is not drawn for limited staff,
 * because their write would fail silently rather than visibly.
 */
export function ChangeRequestControls({
  request,
  messages,
}: {
  request: ChangeRequestRow;
  messages: ChangeRequestMessageRow[];
}) {
  const canWrite = useCanWrite();
  return (
    <div className="space-y-6">
      <CopyForClaude request={request} messages={messages} />
      <div className="border-t border-line pt-5">
        {canWrite ? (
          <ChangeRequestWriteControls
            requestId={request.id}
            status={request.status}
            priority={request.priority}
            decisionNote={request.decision_note}
          />
        ) : (
          <ReadOnlyNotice action="Answering change requests" />
        )}
      </div>
    </div>
  );
}
