"use client";

// The topic pool the planner draws from. Staff add backlog topics and retire
// ones they no longer want in rotation.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { createTopic, setTopicActive } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

export interface TopicRow {
  id: string;
  topic: string;
  source: string;
  category: string | null;
  priority: number;
  active: boolean;
  notes: string | null;
}

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can change the topic pool.",
  topic_required: "Enter a topic.",
  topic_too_long: "Keep the topic under 200 characters.",
  topic_exists: "That topic is already in the pool.",
};

const SOURCE_LABEL: Record<string, string> = {
  blog_category: "Blog category",
  service: "ABCAC service",
  backlog: "Staff backlog",
};

export function TopicsPanel({
  rows,
  categories,
}: {
  rows: TopicRow[];
  categories: string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [topic, setTopic] = useState("");
  const [category, setCategory] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add() {
    setError(null);
    startTransition(async () => {
      const res = await createTopic(topic, category);
      if (res.ok) {
        setTopic("");
        setCategory("");
        router.refresh();
      } else {
        setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  function flip(id: string, active: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await setTopicActive(id, active);
      if (res.ok) router.refresh();
      else setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
    });
  }

  const activeCount = rows.filter((r) => r.active).length;

  return (
    <div>
      {/* Write gate — branch 2 (admin-capabilities.tsx): the topic pool is the
          record the planner draws from, so the table stays readable. */}
      <ReadOnlyFieldset action="Adding and retiring topics">
        <div className="mb-6 rounded-xl border border-line bg-surface p-5">
          <h2 className="text-sm font-bold">Add a topic</h2>
          <p className="mt-0.5 text-xs text-muted">
            A subject line, not a claim — no fees, hour counts or statistics. Those live in ABCAC
            facts and must be confirmed before any article can quote them.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <input
              type="text"
              value={topic}
              maxLength={200}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. Documenting supervised work experience"
              className="min-w-[20rem] flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              aria-label="New topic"
            />
            <input
              type="text"
              list="content-topic-categories"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="Category (optional)"
              className="min-w-[14rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              aria-label="Category"
            />
            <datalist id="content-topic-categories">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <Button size="sm" disabled={pending || !topic.trim()} onClick={add}>
              {pending ? "Saving…" : "Add topic"}
            </Button>
          </div>
          {error ? <p className="mt-2 text-sm font-semibold text-accent">{error}</p> : null}
        </div>

        <p className="mb-3 text-sm text-muted">
          {activeCount} active of {rows.length}. The planner needs roughly 25 active topics to fill 90
          days at the default cadence without repeating one inside the no-repeat window.
        </p>

        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[42rem] text-sm">
            <thead className="border-b border-line bg-bg/60 text-left">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Topic</th>
                <th className="px-4 py-2.5 font-semibold">Source</th>
                <th className="px-4 py-2.5 font-semibold">Category</th>
                <th className="px-4 py-2.5 font-semibold">In rotation</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-muted">
                    No topics yet. They are seeded by migration 071.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.id} className="border-b border-line/60 last:border-0">
                    <td className="px-4 py-2.5">
                      <span className={row.active ? "font-semibold text-ink" : "text-muted"}>
                        {row.topic}
                      </span>
                      {row.notes ? (
                        <span className="mt-0.5 block text-xs text-muted">{row.notes}</span>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">
                      {SOURCE_LABEL[row.source] ?? row.source}
                    </td>
                    <td className="px-4 py-2.5 text-muted">{row.category ?? "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => flip(row.id, !row.active)}
                        className={
                          "rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-50 " +
                          (row.active
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-accent hover:text-accent"
                            : "border-line bg-bg text-muted hover:border-brand hover:text-brand")
                        }
                      >
                        {row.active ? "Active" : "Retired"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </ReadOnlyFieldset>
    </div>
  );
}
