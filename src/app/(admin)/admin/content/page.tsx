// ABCAC — content engine calendar: the next three months at a glance.
//
// Read-only surface. Rescheduling and skipping happen on an item's own page,
// reached by clicking a cell entry.

import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getContentSettings } from "@/lib/content/settings";
import { buildCalendar, calendarRange, WEEKDAY_LABELS, type CalendarItemLike } from "@/lib/content/calendar";
import { zonedMonthLabel, zonedTime, zoneAbbreviation } from "@/lib/content/display";
import { PlatformBadge } from "./badges";
import { AiNotice } from "./ai-notice";
import { ContentTabs } from "./content-tabs";
import { PlannerButton } from "./planner-button";
import {
  CONTENT_LOAD_ERROR,
  CONTENT_NOT_SET_UP_BODY,
  CONTENT_NOT_SET_UP_TITLE,
  isMissingTable,
} from "@/lib/content/setup-state";
import { logAndMask } from "@/lib/member-safe-error";

export const dynamic = "force-dynamic";

const MONTHS_SHOWN = 3;

interface SearchParams {
  start?: string;
}

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-muted">{hint}</div> : null}
    </div>
  );
}

export default async function AdminContentCalendar({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};
  const sb = createSupabaseServerClient();
  const settings = await getContentSettings(sb);
  const tz = settings.timezone;

  // ?start=YYYY-MM lets staff page forward/back through the calendar.
  const parsedStart = /^(\d{4})-(\d{2})$/.exec(sp.start ?? "");
  const now = new Date();
  const from = parsedStart
    ? new Date(Date.UTC(Number(parsedStart[1]), Number(parsedStart[2]) - 1, 1, 12))
    : now;

  const { start, end } = calendarRange(from, MONTHS_SHOWN, tz);

  const { data, error } = await sb
    .from("content_items")
    .select("id, platform, status, topic, title, scheduled_at, parent_item_id")
    .gte("scheduled_at", start.toISOString())
    .lte("scheduled_at", end.toISOString())
    .order("scheduled_at");

  const items = (data as CalendarItemLike[] | null) ?? [];
  const months = buildCalendar(items, { from, months: MONTHS_SHOWN, timeZone: tz, today: now });

  const counts = items.reduce<Record<string, number>>((acc, i) => {
    acc[i.status] = (acc[i.status] ?? 0) + 1;
    return acc;
  }, {});
  const planned = counts.planned ?? 0;
  const skipped = counts.skipped ?? 0;

  // Month navigation keys.
  const first = months[0];
  const prevKey = first
    ? new Date(Date.UTC(first.year, first.month - 2, 1, 12)).toISOString().slice(0, 7)
    : null;
  const nextKey = first
    ? new Date(Date.UTC(first.year, first.month, 1, 12)).toISOString().slice(0, 7)
    : null;

  return (
    <div className="px-5 py-8 sm:px-8">
      <div className="mb-1 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Content calendar</h1>
          <p className="mt-1 text-sm text-muted">
            Blog and social content for the next {MONTHS_SHOWN} months. All times{" "}
            {zoneAbbreviation(tz)} ({tz}).
          </p>
        </div>
        <PlannerButton />
      </div>

      <div className="mt-6">
        <ContentTabs />
      </div>

      <AiNotice />

      {settings.paused ? (
        <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm font-semibold text-accent">
          The content engine is paused. Planned items stay on the calendar, but nothing will be
          generated or published until it is resumed in Settings.
        </p>
      ) : null}

      {error ? (
        isMissingTable(error.message) ? (
          <div className="mb-6 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
            <p className="font-semibold text-ink">{CONTENT_NOT_SET_UP_TITLE}</p>
            <p className="mt-1 text-muted">{CONTENT_NOT_SET_UP_BODY}</p>
          </div>
        ) : (
          <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm font-semibold text-accent">
            {logAndMask("admin/content:calendar", error, CONTENT_LOAD_ERROR)}
          </p>
        )
      ) : null}

      <div className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Items in view" value={items.length} hint={`${MONTHS_SHOWN} months`} />
        <StatCard label="Planned" value={planned} hint="not yet drafted" />
        <StatCard label="Published" value={counts.published ?? 0} />
        <StatCard label="Skipped" value={skipped} />
      </div>

      {items.length === 0 && !error ? (
        <div className="mb-8 rounded-xl border border-line bg-surface p-6 text-sm text-muted">
          <p className="font-semibold text-ink">Nothing on the calendar yet.</p>
          <p className="mt-1">
            Use <span className="font-semibold">Fill calendar</span> above to lay out the next 90
            days at the configured cadence. You can change the cadence first in{" "}
            <Link href="/admin/content/settings" className="font-semibold text-brand hover:underline">
              Settings
            </Link>
            .
          </p>
        </div>
      ) : null}

      <div className="mb-4 flex items-center justify-between gap-3">
        <Link
          href={prevKey ? `/admin/content?start=${prevKey}` : "/admin/content"}
          className="text-sm font-semibold text-brand hover:underline"
        >
          ← Earlier
        </Link>
        {parsedStart ? (
          <Link href="/admin/content" className="text-sm font-semibold text-muted hover:text-brand">
            Back to today
          </Link>
        ) : null}
        <Link
          href={nextKey ? `/admin/content?start=${nextKey}` : "/admin/content"}
          className="text-sm font-semibold text-brand hover:underline"
        >
          Later →
        </Link>
      </div>

      <div className="space-y-8">
        {months.map((month) => (
          <section key={month.key}>
            <h2 className="mb-3 text-lg font-bold">
              {zonedMonthLabel(month.anchor, tz)}{" "}
              <span className="text-sm font-semibold text-muted">
                — {month.itemCount} item{month.itemCount === 1 ? "" : "s"}
              </span>
            </h2>

            <div className="overflow-x-auto">
              <div className="min-w-[46rem]">
                <div className="grid grid-cols-7 gap-px border-b border-line pb-1">
                  {WEEKDAY_LABELS.map((label) => (
                    <div
                      key={label}
                      className="px-2 text-[11px] font-bold uppercase tracking-wide text-muted"
                    >
                      {label}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-px bg-line">
                  {month.weeks.flat().map((day) => (
                    <div
                      key={day.date}
                      className={
                        "min-h-[6.5rem] bg-surface p-1.5 " +
                        (day.inMonth ? "" : "bg-bg/60 ") +
                        (day.isToday ? "ring-2 ring-inset ring-brand" : "")
                      }
                    >
                      <div
                        className={
                          "mb-1 text-[11px] font-bold " +
                          (day.isToday ? "text-brand" : day.inMonth ? "text-ink/70" : "text-muted/50")
                        }
                      >
                        {day.dayOfMonth}
                      </div>
                      <ul className="space-y-1">
                        {day.items.map((item) => (
                          <li key={item.id}>
                            <Link
                              href={`/admin/content/${item.id}`}
                              className="block rounded-md px-1 py-0.5 hover:bg-brand/[0.06]"
                              title={`${zonedTime(item.scheduled_at, tz)} — ${item.title ?? item.topic ?? "Untitled"}`}
                            >
                              <span className="flex flex-wrap items-center gap-1">
                                <PlatformBadge platform={item.platform} short />
                                {item.parent_item_id ? (
                                  <span className="text-[10px] font-semibold text-muted">promo</span>
                                ) : null}
                              </span>
                              <span
                                className={
                                  "mt-0.5 block truncate text-[11px] leading-tight " +
                                  (item.status === "skipped"
                                    ? "text-muted line-through"
                                    : "text-ink/80")
                                }
                              >
                                {item.title ?? item.topic ?? "No topic"}
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
