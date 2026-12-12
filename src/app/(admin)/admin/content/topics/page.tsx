// ABCAC — the topic pool the planner draws from.

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCategories } from "@/lib/blog";
import { AiNotice } from "../ai-notice";
import { ContentTabs } from "../content-tabs";
import { TopicsPanel, type TopicRow } from "./topics-panel";
import {
  CONTENT_LOAD_ERROR,
  CONTENT_NOT_SET_UP_BODY,
  CONTENT_NOT_SET_UP_TITLE,
  isMissingTable,
} from "@/lib/content/setup-state";
import { logAndMask } from "@/lib/member-safe-error";

export const dynamic = "force-dynamic";

export default async function AdminContentTopics() {
  const sb = createSupabaseServerClient();

  const { data, error } = await sb
    .from("content_topics")
    .select("id, topic, source, category, priority, active, notes")
    .order("active", { ascending: false })
    .order("priority")
    .order("topic");

  const rows = (data as TopicRow[] | null) ?? [];

  // Offer the categories already in use on /blog, so a new topic lands in a
  // real category rather than inventing a near-duplicate.
  let categories: string[] = [];
  try {
    categories = getCategories();
  } catch {
    categories = [];
  }
  const fromRows = rows.map((r) => r.category).filter((c): c is string => Boolean(c));
  const allCategories = Array.from(new Set([...categories, ...fromRows])).sort();

  return (
    <div className="px-5 py-8 sm:px-8">
      <h1 className="text-2xl font-bold">Topics</h1>
      <p className="mt-1 text-sm text-muted">
        What the planner writes about. Drawn from the categories already on the blog, ABCAC&apos;s
        services, and a backlog staff curate.
      </p>

      <div className="mt-6">
        <ContentTabs />
      </div>

      <AiNotice />

      {error ? (
        isMissingTable(error.message) ? (
          <div className="mb-6 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
            <p className="font-semibold text-ink">{CONTENT_NOT_SET_UP_TITLE}</p>
            <p className="mt-1 text-muted">{CONTENT_NOT_SET_UP_BODY}</p>
          </div>
        ) : (
          <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm font-semibold text-accent">
            {logAndMask("admin/content:topics", error, CONTENT_LOAD_ERROR)}
          </p>
        )
      ) : null}

      <TopicsPanel rows={rows} categories={allCategories} />
    </div>
  );
}
