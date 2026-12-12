// Admin → Change Requests → one request.
//
// Everything needed to answer a request without asking a follow-up question:
// what was asked, which page it was raised from, the SOURCE FILES that draw
// that page (this is the part that makes a request actionable rather than a
// wish), whatever the assistant made of it, and the whole conversation.
//
// `ai_triage` is free-form jsonb written by a model and is frequently null —
// the assistant is optional, a request is never blocked on it. It is read
// through `parseTriage`, which turns anything unexpected into "no triage"
// rather than throwing inside this render.

import Link from "next/link";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDateTimeWithYear } from "@/lib/format";
import {
  parseTriage,
  priorityLabel,
  statusHelp,
  statusLabel,
  statusTone,
  type ChangeRequestMessageRow,
} from "@/lib/change-requests";
import { pageFiles, pageLabel } from "@/lib/change-request-pages";
import { getRequest } from "@/lib/change-requests-server";
import { ChangeRequestControls } from "@/components/admin/change-request-controls";

export const dynamic = "force-dynamic";

/**
 * How a thread turn is attributed. Deliberately duplicated from the client
 * controls rather than imported from them: importing a plain function across a
 * "use client" boundary yields a client-reference proxy that throws "is not a
 * function" when called during a server render (see the note in lib/format.ts).
 */
const ROLE_LABEL: Record<string, string> = {
  requester: "Requester",
  owner: "ABCAC (owner)",
  assistant: "AI assistant",
  system: "System",
};

function roleLabelFor(role: string | null | undefined): string {
  return ROLE_LABEL[String(role ?? "")] ?? "Unknown";
}

/** The owner's own turns are the ones that answer; they read differently. */
function turnTone(role: string): string {
  if (role === "owner") return "border-brand/30 bg-brand/[0.04]";
  if (role === "assistant") return "border-info/30 bg-info/[0.04]";
  if (role === "system") return "border-line bg-bg";
  return "border-line bg-surface";
}

function Panel({
  title,
  children,
  note,
}: {
  title: string;
  children: React.ReactNode;
  note?: string;
}) {
  return (
    <section className="mb-6 rounded-xl border border-line bg-surface">
      <div className="border-b border-line px-5 py-3">
        <h2 className="font-semibold">{title}</h2>
        {note ? <p className="mt-0.5 text-xs leading-5 text-muted">{note}</p> : null}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink">{children}</dd>
    </div>
  );
}

export default async function AdminChangeRequestPage({ params }: { params: { id: string } }) {
  const sb = createSupabaseServerClient();
  const found = await getRequest(sb, params.id);
  // `ok: true, request: null` is "no such request, or none you may read" — RLS
  // cannot tell those apart, so it is a 404. A read that FAILED is a different
  // thing and must not masquerade as one.
  if (!found.ok) {
    return (
      <>
        <div className="mb-2">
          <Link href="/admin/change-requests" className="text-sm text-brand hover:underline">
            &larr; All change requests
          </Link>
        </div>
        <h1 className="text-2xl font-bold">Change request</h1>
        <p className="mt-2 max-w-2xl text-muted">{found.error}</p>
      </>
    );
  }
  if (!found.request) notFound();

  const request = found.request;
  const messages = found.messages;
  const triage = parseTriage(request.ai_triage);
  const files = pageFiles(request.page_path);
  const thread: ChangeRequestMessageRow[] = messages;

  return (
    <>
      <div className="mb-2">
        <Link href="/admin/change-requests" className="text-sm text-brand hover:underline">
          &larr; All change requests
        </Link>
      </div>

      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-bold">{request.title}</h1>
        <span
          className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusTone(request.status)}`}
        >
          {statusLabel(request.status)}
        </span>
        <span className="rounded-full border border-line px-2.5 py-0.5 text-xs font-semibold text-muted">
          {priorityLabel(request.priority)}
        </span>
      </div>
      <p className="mb-6 text-muted">{statusHelp(request.status)}</p>

      <Panel title="The request">
        <p className="whitespace-pre-wrap text-sm leading-6 text-ink">{request.body}</p>
        <dl className="mt-4 grid gap-x-6 gap-y-3 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Raised by">
            {request.requester_name || request.requester_email || "—"}
            {request.requester_name && request.requester_email ? (
              <span className="mt-0.5 block text-xs text-muted">{request.requester_email}</span>
            ) : null}
          </Field>
          <Field label="Raised">{formatDateTimeWithYear(request.created_at)}</Field>
          <Field label="Last activity">{formatDateTimeWithYear(request.updated_at)}</Field>
          <Field label="Decided">
            {request.decided_at ? formatDateTimeWithYear(request.decided_at) : "Not yet"}
          </Field>
        </dl>
        {request.decision_note ? (
          <div className="mt-4 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-accent-strong">
              Decision note on record
            </div>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-ink">
              {request.decision_note}
            </p>
          </div>
        ) : null}
      </Panel>

      <Panel
        title="The page it was raised from"
        note="The route, what that page is called in the console, and the source files that draw it."
      >
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Route">
            <Link href={request.page_path} className="text-brand hover:underline">
              {request.page_path}
            </Link>
          </Field>
          <Field label="Page">{pageLabel(request.page_path)}</Field>
          {request.page_title ? <Field label="Document title">{request.page_title}</Field> : null}
          <Field label="Surface">
            <span className="capitalize">{request.surface}</span>
            {request.viewport ? (
              <span className="text-muted"> &middot; viewport {request.viewport}</span>
            ) : null}
          </Field>
        </dl>

        <div className="mt-4 border-t border-line pt-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">
            Source files
          </div>
          {files.length === 0 ? (
            <p className="mt-1 text-sm text-muted">
              This route is not in the page map, so the files behind it are not known here. It may
              be a new page, an API route, or a redirect.
            </p>
          ) : (
            <ul className="mt-1.5 space-y-0.5">
              {files.map((f) => (
                <li key={f} className="font-mono text-xs leading-5 text-ink">
                  {f}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      {triage ? (
        <Panel
          title="AI triage"
          note="The assistant's reading of this request, captured when it was raised. Advisory, not a decision."
        >
          {triage.summary ? (
            <p className="whitespace-pre-wrap text-sm leading-6 text-ink">{triage.summary}</p>
          ) : null}
          <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-3">
            {triage.category ? <Field label="Category">{triage.category}</Field> : null}
            {triage.effort ? <Field label="Effort">{triage.effort}</Field> : null}
            {triage.at ? <Field label="Triaged">{formatDateTimeWithYear(triage.at)}</Field> : null}
          </dl>
          {triage.files?.length ? (
            <div className="mt-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                Files the assistant suggested
              </div>
              <ul className="mt-1.5 space-y-0.5">
                {triage.files.map((f) => (
                  <li key={f} className="font-mono text-xs leading-5 text-ink">
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {triage.questions?.length ? (
            <div className="mt-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                Open questions
              </div>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                {triage.questions.map((q) => (
                  <li key={q} className="text-sm leading-6 text-ink">
                    {q}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {triage.model ? (
            <p className="mt-4 text-xs text-muted">Model: {triage.model}</p>
          ) : null}
        </Panel>
      ) : null}

      <Panel title="Conversation" note="Oldest first. Every turn is labelled with who wrote it.">
        {thread.length === 0 ? (
          <p className="text-sm text-muted">
            Nothing has been said yet beyond the request itself. A reply below is the first thing
            the person who raised it will see.
          </p>
        ) : (
          <ol className="space-y-3">
            {thread.map((m) => (
              <li key={m.id} className={`rounded-xl border px-4 py-3 ${turnTone(m.author_role)}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                    {roleLabelFor(m.author_role)}
                    {m.author_name ? (
                      <span className="font-normal normal-case tracking-normal"> &middot; {m.author_name}</span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted">{formatDateTimeWithYear(m.created_at)}</span>
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-ink">{m.body}</p>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Panel
        title="Answer"
        note="A decline needs a written reason: the requester reads it in their own pop-out."
      >
        <ChangeRequestControls request={request} messages={thread} />
      </Panel>
    </>
  );
}
