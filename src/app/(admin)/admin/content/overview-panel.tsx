// ABCAC — the content engine's panel on the admin command center.
//
// Self-contained: it does its own reads so adding it to /admin is a two-line
// change to a page several workstreams touch.
//
// IMPORTANT — it must never break the command center. The engine's tables
// arrive in migrations 070-072, which the owner applies by hand, so until that
// happens every query here fails with "relation does not exist". That case is
// detected and rendered as a setup notice rather than an error, because /admin
// is the first screen staff see and one unapplied migration should not take it
// down.

import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getContentSettings } from "@/lib/content/settings";
import { platformLabel, zonedDateTime } from "@/lib/content/display";
import { ContentStatusBadge, PlatformBadge } from "./badges";
import {
  CONTENT_LOAD_ERROR,
  CONTENT_NOT_SET_UP_BODY,
  CONTENT_NOT_SET_UP_TITLE,
  isMissingTable,
} from "@/lib/content/setup-state";
import { logAndMask } from "@/lib/member-safe-error";

const UPCOMING = 6;
const DAY_MS = 86_400_000;

/**
 * Re-exported from @/lib/content/setup-state, which is where the four
 * /admin/content pages read it from too — one definition of "not installed
 * yet", not five. Kept exported here because the guarantee that an unapplied
 * migration must not take the command center down is covered by a test against
 * this module.
 */
export { isMissingTable };

function Shell({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <span className="font-semibold">Content engine</span>
        {action}
      </div>
      {children}
    </div>
  );
}

export async function ContentEnginePanel() {
  const sb = createSupabaseServerClient();
  const now = new Date();

  const upcoming = await sb
    .from("content_items")
    .select("id, platform, status, topic, title, scheduled_at, parent_item_id")
    .gte("scheduled_at", now.toISOString())
    .not("status", "in", "(published,skipped)")
    .order("scheduled_at", { ascending: true })
    .limit(UPCOMING);

  if (upcoming.error) {
    if (isMissingTable(upcoming.error.message)) {
      return (
        <Shell>
          <div className="px-5 py-5 text-sm">
            <p className="font-semibold text-ink">{CONTENT_NOT_SET_UP_TITLE}</p>
            <p className="mt-1 text-muted">{CONTENT_NOT_SET_UP_BODY}</p>
          </div>
        </Shell>
      );
    }
    // Any other failure: the Postgres text goes to the server log, never onto
    // /admin, which is the first screen staff see.
    return (
      <Shell>
        <p className="px-5 py-5 text-sm font-semibold text-accent">
          {logAndMask("admin/content:panel", upcoming.error, CONTENT_LOAD_ERROR)}
        </p>
      </Shell>
    );
  }

  const settings = await getContentSettings(sb);
  const tz = settings.timezone;
  const rows =
    (upcoming.data as {
      id: string;
      platform: string;
      status: string;
      topic: string | null;
      title: string | null;
      scheduled_at: string;
      parent_item_id: string | null;
    }[] | null) ?? [];

  // Counts worth seeing at a glance. `head: true` fetches no rows, only the
  // count, so these stay cheap on the busiest page in the console.
  const [dueThisWeek, needsReview, failed, factsTotal, factsVerified] = await Promise.all([
    sb
      .from("content_items")
      .select("*", { count: "exact", head: true })
      .gte("scheduled_at", now.toISOString())
      .lte("scheduled_at", new Date(now.getTime() + 7 * DAY_MS).toISOString())
      .not("status", "in", "(published,skipped)")
      .then(({ count }) => count ?? 0),
    sb
      .from("content_items")
      .select("*", { count: "exact", head: true })
      .eq("status", "needs_review")
      .then(({ count }) => count ?? 0),
    sb
      .from("content_items")
      .select("*", { count: "exact", head: true })
      .eq("status", "failed")
      .then(({ count }) => count ?? 0),
    sb
      .from("abcac_facts")
      .select("*", { count: "exact", head: true })
      .then(({ count }) => count ?? 0),
    sb
      .from("abcac_facts")
      .select("*", { count: "exact", head: true })
      .eq("verified", true)
      .then(({ count }) => count ?? 0),
  ]);

  return (
    <Shell
      action={
        <Link href="/admin/content" className="text-sm font-semibold text-brand hover:text-brand-600">
          Open calendar →
        </Link>
      }
    >
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-b border-line px-5 py-3 text-sm">
        <span>
          <span className="font-bold">{dueThisWeek}</span>{" "}
          <span className="text-muted">due in the next 7 days</span>
        </span>
        {needsReview > 0 ? (
          <Link href="/admin/content/list?status=needs_review" className="font-semibold text-accent hover:underline">
            {needsReview} needing review
          </Link>
        ) : null}
        {failed > 0 ? (
          <Link href="/admin/content/list?status=failed" className="font-semibold text-red-700 hover:underline">
            {failed} failed
          </Link>
        ) : null}
        <Link
          href="/admin/content/facts"
          className={
            "font-semibold hover:underline " + (factsVerified === 0 ? "text-accent" : "text-muted")
          }
        >
          {factsVerified}/{factsTotal} ABCAC facts confirmed
        </Link>
      </div>

      {settings.paused ? (
        <p className="border-b border-line bg-accent/[0.06] px-5 py-2.5 text-sm font-semibold text-accent">
          Paused — nothing will be generated or published.
        </p>
      ) : null}

      {factsVerified === 0 && factsTotal > 0 ? (
        <p className="border-b border-line px-5 py-2.5 text-sm text-muted">
          No ABCAC facts confirmed yet, so no article may state a fee, CE-hour count, credential
          requirement or timeline.{" "}
          <Link href="/admin/content/facts" className="font-semibold text-brand hover:underline">
            Confirm them →
          </Link>
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="px-5 py-5 text-sm">
          <p className="text-muted">
            Nothing scheduled.{" "}
            <Link href="/admin/content" className="font-semibold text-brand hover:underline">
              Fill the calendar →
            </Link>
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line/60">
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                href={`/admin/content/${row.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm hover:bg-brand/[0.04]"
              >
                <span className="w-44 shrink-0 text-muted">{zonedDateTime(row.scheduled_at, tz)}</span>
                <PlatformBadge platform={row.platform} short />
                <span className="min-w-0 flex-1 truncate font-semibold text-ink">
                  {row.title ?? row.topic ?? "No topic"}
                </span>
                {row.parent_item_id ? (
                  <span className="text-xs text-muted" title={`Promotes a blog article`}>
                    promo
                  </span>
                ) : null}
                <ContentStatusBadge status={row.status} />
                <span className="sr-only">{platformLabel(row.platform)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}
