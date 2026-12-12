// ABCAC — content engine list view: filter and page through every item.
//
// Filters are GET params so a filtered view is linkable and survives a reload,
// matching the automation console's history table.

import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getContentSettings } from "@/lib/content/settings";
import { PLATFORM_OPTIONS, STATUS_OPTIONS, zonedDateTime } from "@/lib/content/display";
import { ContentStatusBadge, PlatformBadge, PromoBadge } from "../badges";
import { AiNotice } from "../ai-notice";
import { ContentTabs } from "../content-tabs";
import {
  CONTENT_LOAD_ERROR,
  CONTENT_NOT_SET_UP_BODY,
  CONTENT_NOT_SET_UP_TITLE,
  isMissingTable,
} from "@/lib/content/setup-state";
import { logAndMask } from "@/lib/member-safe-error";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface SearchParams {
  platform?: string;
  status?: string;
  q?: string;
  kind?: string;
  page?: string;
}

interface ItemRow {
  id: string;
  platform: string;
  status: string;
  topic: string | null;
  category: string | null;
  title: string | null;
  scheduled_at: string;
  parent_item_id: string | null;
  skip_reason: string | null;
}

function hrefFor(sp: SearchParams, page: number): string {
  const qs = new URLSearchParams();
  if (sp.platform) qs.set("platform", sp.platform);
  if (sp.status) qs.set("status", sp.status);
  if (sp.q) qs.set("q", sp.q);
  if (sp.kind) qs.set("kind", sp.kind);
  if (page > 1) qs.set("page", String(page));
  const s = qs.toString();
  return s ? `/admin/content/list?${s}` : "/admin/content/list";
}

export default async function AdminContentList({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};
  const platform = (sp.platform ?? "").trim();
  const status = (sp.status ?? "").trim();
  const query = (sp.q ?? "").trim();
  const kind = (sp.kind ?? "").trim(); // "" | "standalone" | "promo"
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);

  const sb = createSupabaseServerClient();
  const settings = await getContentSettings(sb);
  const tz = settings.timezone;

  let base = sb
    .from("content_items")
    .select(
      "id, platform, status, topic, category, title, scheduled_at, parent_item_id, skip_reason",
      { count: "exact" },
    );

  // Only filter on values the schema actually allows, so a hand-edited URL
  // cannot turn into a confusing empty table.
  if (PLATFORM_OPTIONS.some((o) => o.value === platform)) base = base.eq("platform", platform);
  if (STATUS_OPTIONS.some((o) => o.value === status)) base = base.eq("status", status);
  if (kind === "standalone") base = base.is("parent_item_id", null);
  if (kind === "promo") base = base.not("parent_item_id", "is", null);
  if (query) {
    const escaped = query.replace(/[%_,()]/g, " ");
    base = base.or(`topic.ilike.%${escaped}%,title.ilike.%${escaped}%`);
  }

  const { data, count, error } = await base
    .order("scheduled_at", { ascending: true })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

  const rows = (data as ItemRow[] | null) ?? [];
  const total = count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="px-5 py-8 sm:px-8">
      <h1 className="text-2xl font-bold">Content items</h1>
      <p className="mt-1 text-sm text-muted">
        Every planned, drafted and published item. Times shown in {tz}.
      </p>

      <div className="mt-6">
        <ContentTabs />
      </div>

      <AiNotice />

      <form method="get" className="mb-5 flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Platform
          <select
            name="platform"
            defaultValue={platform}
            className="mt-1 block min-w-[11rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          >
            <option value="">All platforms</option>
            {PLATFORM_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Status
          <select
            name="status"
            defaultValue={status}
            className="mt-1 block min-w-[10rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Kind
          <select
            name="kind"
            defaultValue={kind}
            className="mt-1 block min-w-[10rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          >
            <option value="">All items</option>
            <option value="standalone">Standalone only</option>
            <option value="promo">Promos only</option>
          </select>
        </label>

        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Topic or title
          <input
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search…"
            className="mt-1 block min-w-[14rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          />
        </label>

        <button
          type="submit"
          className="min-h-10 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-600"
        >
          Apply
        </button>
        {platform || status || query || kind ? (
          <Link
            href="/admin/content/list"
            className="min-h-10 py-2.5 text-sm font-semibold text-muted hover:text-brand"
          >
            Clear
          </Link>
        ) : null}
      </form>

      {error ? (
        isMissingTable(error.message) ? (
          <div className="mb-6 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
            <p className="font-semibold text-ink">{CONTENT_NOT_SET_UP_TITLE}</p>
            <p className="mt-1 text-muted">{CONTENT_NOT_SET_UP_BODY}</p>
          </div>
        ) : (
          <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm font-semibold text-accent">
            {logAndMask("admin/content:list", error, CONTENT_LOAD_ERROR)}
          </p>
        )
      ) : null}

      <p className="mb-3 text-sm text-muted">
        {total} item{total === 1 ? "" : "s"}
        {total > PAGE_SIZE ? ` · page ${page} of ${lastPage}` : ""}
      </p>

      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[48rem] text-sm">
          <thead className="border-b border-line bg-bg/60 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Scheduled</th>
              <th className="px-4 py-2.5 font-semibold">Platform</th>
              <th className="px-4 py-2.5 font-semibold">Topic</th>
              <th className="px-4 py-2.5 font-semibold">Status</th>
              <th className="px-4 py-2.5 font-semibold" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted">
                  No items match these filters.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-b border-line/60 last:border-0">
                  <td className="whitespace-nowrap px-4 py-2.5 text-ink/80">
                    {zonedDateTime(row.scheduled_at, tz)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <PlatformBadge platform={row.platform} />
                      {row.parent_item_id ? <PromoBadge /> : null}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="block max-w-[22rem] truncate font-semibold text-ink">
                      {row.title ?? row.topic ?? <span className="text-muted">No topic</span>}
                    </span>
                    {row.category ? (
                      <span className="block text-xs text-muted">{row.category}</span>
                    ) : null}
                    {row.status === "skipped" && row.skip_reason ? (
                      <span className="block text-xs text-muted">Skipped: {row.skip_reason}</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5">
                    <ContentStatusBadge status={row.status} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <Link
                      href={`/admin/content/${row.id}`}
                      className="font-semibold text-brand hover:underline"
                    >
                      Open
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {lastPage > 1 ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          {page > 1 ? (
            <Link href={hrefFor(sp, page - 1)} className="text-sm font-semibold text-brand hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          {page < lastPage ? (
            <Link href={hrefFor(sp, page + 1)} className="text-sm font-semibold text-brand hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </div>
  );
}
