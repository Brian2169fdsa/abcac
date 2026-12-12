// Admin → Change Requests: the queue.
//
// Requests raised from the in-app "Request a change" pop-out land here, each
// one carrying the page it was raised from. The queue's job is to make the next
// thing to answer obvious, so it opens on the OPEN statuses rather than on
// everything, and every row links both to the request and to the page it is
// about — the owner's first move is usually to go and look at that screen.
//
// Reading is open to the limited-staff tier (migration 073's SELECT policy);
// answering is admin-only and lives on the detail page.

import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDateTimeWithYear } from "@/lib/format";
import {
  CHANGE_REQUEST_STATUSES,
  OPEN_STATUSES,
  priorityLabel,
  statusLabel,
  statusTone,
  type ChangeRequestRow,
} from "@/lib/change-requests";
import { pageLabel } from "@/lib/change-request-pages";
import { listRequests } from "@/lib/change-requests-server";

export const dynamic = "force-dynamic";

/**
 * How many requests the queue reads in one pass — the data layer's own ceiling.
 * The counts strip and the per-tab counts are computed from this set, so the
 * numbers describe exactly the rows below them.
 */
const QUEUE_LIMIT = 200;

type Filter = "all" | "open" | (typeof CHANGE_REQUEST_STATUSES)[number];

const TABS: { key: Filter; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "new", label: "New" },
  { key: "needs_info", label: "Needs info" },
  { key: "accepted", label: "Accepted" },
  { key: "in_progress", label: "In progress" },
  { key: "shipped", label: "Shipped" },
  { key: "declined", label: "Declined" },
  { key: "all", label: "All" },
];

/** The default view is the work still owed an answer, not the archive. */
function parseFilter(raw: string | string[] | undefined): Filter {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "open";
  if (value === "all" || value === "open") return value;
  return (CHANGE_REQUEST_STATUSES as readonly string[]).includes(value)
    ? (value as Filter)
    : "open";
}

function matchesFilter(row: ChangeRequestRow, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return (OPEN_STATUSES as readonly string[]).includes(row.status);
  return row.status === filter;
}

/** One sentence that says what an empty tab means, rather than shrugging. */
function emptyLine(filter: Filter, total: number): string {
  if (total === 0) {
    return "No change requests yet. When somebody uses the “Request a change” button on any signed-in page, their request arrives here.";
  }
  switch (filter) {
    case "open":
      return "Nothing is waiting on you — every change request has been answered.";
    case "new":
      return "No new requests. Everything that has come in has been looked at.";
    case "needs_info":
      return "Nothing is waiting on an answer from the person who asked.";
    case "accepted":
      return "Nothing is sitting accepted and unstarted.";
    case "in_progress":
      return "Nothing is being built right now.";
    case "shipped":
      return "Nothing has shipped yet.";
    case "declined":
      return "Nothing has been declined.";
    default:
      return "No change requests match this view.";
  }
}

function excerpt(body: string, max = 180): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
}

function StatCard({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      <div className="font-display text-3xl font-bold text-brand">{value}</div>
      <div className="mt-1 text-sm font-semibold">{label}</div>
      <div className="mt-0.5 text-xs leading-5 text-muted">{hint}</div>
    </div>
  );
}

export default async function AdminChangeRequestsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const filter = parseFilter(searchParams.status);

  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  // `scope: "all"` is the console's view: every request, whoever raised it.
  // The pop-out reads the same data layer with the requester's own scope.
  const listed = await listRequests(sb, {
    scope: "all",
    userId: user?.id ?? "",
    limit: QUEUE_LIMIT,
  });

  const rows: ChangeRequestRow[] = listed.ok ? listed.requests : [];
  // The data layer masks its own failures (logAndMask), so this is already a
  // sentence a person can read rather than a Postgres message.
  const loadError = listed.ok ? null : listed.error;

  const openCount = rows.filter((r) => (OPEN_STATUSES as readonly string[]).includes(r.status)).length;
  const newCount = rows.filter((r) => r.status === "new").length;

  const counts = new Map<Filter, number>([
    ["all", rows.length],
    ["open", openCount],
  ]);
  for (const s of CHANGE_REQUEST_STATUSES) {
    counts.set(s, rows.filter((r) => r.status === s).length);
  }

  const visible = rows.filter((r) => matchesFilter(r, filter));

  return (
    <>
      <h1 className="text-2xl font-bold">Change Requests</h1>
      <p className="mb-6 max-w-3xl text-muted">
        Changes staff and admins have asked for from inside the portal, each one attached to the
        page it is about. Open a request to read it, answer it, or copy it into a development
        session. Declining asks for a written reason &mdash; the person who raised it is told why.
      </p>

      {loadError ? (
        <p className="mb-6 rounded-xl border border-line bg-surface px-5 py-4 text-sm text-muted">
          {loadError}
        </p>
      ) : null}

      {/* ── Counts strip ── */}
      <section className="mb-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard label="Open" value={openCount} hint="New, needs info, accepted or in progress." />
          <StatCard label="New" value={newCount} hint="Arrived and not yet looked at." />
          <StatCard label="All time" value={rows.length} hint="Every request ever raised." />
        </div>
      </section>

      {/* ── Status filter ── */}
      <section className="mb-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter by status">
          {TABS.map((t) => {
            const active = t.key === filter;
            const href =
              t.key === "open"
                ? "/admin/change-requests"
                : `/admin/change-requests?status=${t.key}`;
            return (
              <Link
                key={t.key}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  "inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm transition-colors " +
                  (active
                    ? "border-accent bg-accent/10 font-semibold text-brand"
                    : "border-line text-ink/75 hover:bg-bg hover:text-brand")
                }
              >
                <span>{t.label}</span>
                <span className="rounded-full bg-muted/15 px-2 py-0.5 text-xs tabular-nums text-muted">
                  {counts.get(t.key) ?? 0}
                </span>
              </Link>
            );
          })}
        </div>
      </section>

      {/* ── Queue ── */}
      <section className="mb-8">
        {visible.length === 0 ? (
          <p className="rounded-xl border border-line bg-surface px-5 py-8 text-center text-muted">
            {emptyLine(filter, rows.length)}
          </p>
        ) : (
          <ul className="space-y-3">
            {visible.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-surface p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/admin/change-requests/${r.id}`}
                      className="font-semibold text-brand hover:underline"
                    >
                      {r.title}
                    </Link>
                    <p className="mt-1 text-sm leading-6 text-muted">{excerpt(r.body)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusTone(r.status)}`}
                    >
                      {statusLabel(r.status)}
                    </span>
                    <span className="rounded-full border border-line px-2.5 py-0.5 text-xs font-semibold text-muted">
                      {priorityLabel(r.priority)}
                    </span>
                  </div>
                </div>

                <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="font-semibold uppercase tracking-wide text-muted">Raised by</dt>
                    <dd className="mt-0.5 text-ink">{r.requester_name || r.requester_email || "—"}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-semibold uppercase tracking-wide text-muted">From page</dt>
                    <dd className="mt-0.5">
                      <Link href={r.page_path} className="text-brand hover:underline">
                        {pageLabel(r.page_path)}
                      </Link>
                      <span className="mt-0.5 block truncate font-mono text-[11px] text-muted">
                        {r.page_path}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold uppercase tracking-wide text-muted">Raised</dt>
                    <dd className="mt-0.5 text-ink">{formatDateTimeWithYear(r.created_at)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
