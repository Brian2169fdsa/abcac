"use client";

// Edit an item's content by hand. Opens collapsed on an item that has nothing
// written yet, so the page still reads as a plan rather than an empty form.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { WRITER_MODEL_NAME } from "@/lib/content/model";
import { updateContentDraft, type DraftInput } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can edit content.",
  not_found: "This item no longer exists.",
  not_editable: "A published item cannot be edited — its text is what went out.",
  title_too_long: "Keep the title under 300 characters.",
  body_too_long: "That body is too long to save.",
  invalid_slug:
    "A URL slug can use lowercase letters, numbers and single hyphens only — for example exam-fees-explained.",
  slug_taken: "Another article already uses that URL slug.",
  bad_request: "Something was missing from that request.",
};

export function DraftEditor({
  itemId,
  platform,
  status,
  initial,
}: {
  itemId: string;
  platform: string;
  status: string;
  initial: DraftInput;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const hasContent = Boolean(initial.title || initial.body);
  const [open, setOpen] = useState(hasContent);
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const isBlog = platform === "blog";
  const willReopen =
    (status === "approved" || status === "scheduled") &&
    (form.title !== initial.title || form.body !== initial.body);

  function set<K extends keyof DraftInput>(key: K, value: DraftInput[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  }

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const res = await updateContentDraft(itemId, form);
      if (res.ok) {
        setSaved(true);
        router.refresh();
      } else {
        setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  if (status === "published") {
    return (
      <article className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-4 text-sm leading-relaxed text-ink/90">
        {initial.body || <span className="text-muted">No body was recorded.</span>}
      </article>
    );
  }

  if (!open) {
    return (
      <div className="rounded-xl border border-line bg-surface p-4 text-sm">
        <p className="text-muted">
          Nothing written yet. {WRITER_MODEL_NAME} will draft this item once generation is
          switched on — or you can write it yourself now.
        </p>
        {/* Write gate — branch 2 (admin-capabilities.tsx): the note above stays. */}
        <ReadOnlyFieldset action="Writing a draft">
          <Button size="sm" variant="outline" className="mt-3" onClick={() => setOpen(true)}>
            Write it now
          </Button>
        </ReadOnlyFieldset>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      {error ? (
        <p className="mb-4 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-sm font-semibold text-accent">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          Saved.
        </p>
      ) : null}

      {/* Write gate — branch 2: the draft text IS the record, so the fields
          stay on screen and go dead rather than disappearing. */}
      <ReadOnlyFieldset action="Editing a draft">
        <div className="space-y-4">
          <label className="block">
            <span className="text-sm font-semibold">Title</span>
            <input
              type="text"
              value={form.title}
              maxLength={300}
              onChange={(e) => set("title", e.target.value)}
              placeholder="Headline"
              className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-semibold">Topic</span>
              <input
                type="text"
                value={form.topic}
                onChange={(e) => set("topic", e.target.value)}
                className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Category</span>
              <input
                type="text"
                value={form.category}
                onChange={(e) => set("category", e.target.value)}
                className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
          </div>

          {isBlog ? (
            <>
              <label className="block">
                <span className="text-sm font-semibold">URL slug</span>
                <span className="mt-0.5 block text-xs text-muted">
                  The public address: /blog/{form.slug || "…"}
                </span>
                <input
                  type="text"
                  value={form.slug}
                  onChange={(e) => set("slug", e.target.value)}
                  placeholder="exam-fees-explained"
                  className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
                />
              </label>

              <label className="block">
                <span className="text-sm font-semibold">Excerpt</span>
                <span className="mt-0.5 block text-xs text-muted">
                  The summary shown on the blog index and in search results.
                </span>
                <textarea
                  rows={2}
                  value={form.excerpt}
                  onChange={(e) => set("excerpt", e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
            </>
          ) : null}

          <label className="block">
            <span className="text-sm font-semibold">
              {isBlog ? "Article body" : "Post text"}
            </span>
            <span className="mt-0.5 block text-xs text-muted">
              {isBlog
                ? "Markdown, the same as the articles already on /blog."
                : "Plain text, as it will appear on the platform."}
            </span>
            <textarea
              rows={isBlog ? 22 : 6}
              value={form.body}
              onChange={(e) => set("body", e.target.value)}
              className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm leading-relaxed text-ink"
            />
          </label>
        </div>

        {willReopen ? (
          <p className="mt-4 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-sm text-accent">
            Saving this will send the item back to <span className="font-semibold">needs review</span>{" "}
            and clear its approval. The accuracy check was run against the previous text, so edited
            copy has to be checked and approved again.
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={pending} onClick={save}>
            {pending ? "Saving…" : "Save"}
          </Button>
          {!hasContent ? (
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-sm font-semibold text-muted hover:text-brand"
            >
              Cancel
            </button>
          ) : null}
          <span className="text-xs text-muted">
            Staff edits are never overwritten by the model.
          </span>
        </div>
      </ReadOnlyFieldset>
    </div>
  );
}
