/**
 * ADMIN CONSOLE → one bounded, ordered, honest window over a growing table.
 *
 * ── Why an unbounded list read is a correctness bug, not a slow page ────────
 * PostgREST applies a server-side row ceiling (Supabase calls it "max rows").
 * When a request would return more rows than the ceiling allows, the response
 * is simply shorter: HTTP 200, no error, no flag in the body. `supabase-js`
 * hands that back as a perfectly ordinary `data` array. So a console page that
 * asks for a whole table gets a prefix of it and renders that prefix as though
 * it were the table. A queue page then looks complete and is not, and the
 * member whose submission fell past the cut waits forever, because no screen
 * anywhere says a row is missing.
 *
 * The project's ceiling is NOT declared in this repository — there is no
 * `supabase/config.toml`, and no migration sets one — so it is whatever the
 * hosted project is configured with, and it can be changed in the dashboard
 * without a commit. That is the point: a correct page cannot depend on knowing
 * the number. It asks for a window it chose itself, learns the true total from
 * the same round trip, and says which it is showing.
 *
 * ── And why the order has to be in the query ────────────────────────────────
 * Without `.order()` PostgreSQL may return rows in any order it likes, and it
 * will change that order as the table is written to, vacuumed or re-planned.
 * Two loads of the same page then show different rows, and with a bound they
 * show a different SUBSET. A queue whose membership is not stable cannot be
 * worked through: an item can be read, left for later, and never seen again.
 * So every window here is ordered by a column in the query, not sorted after
 * the fact — sorting a truncated window only rearranges the wrong rows.
 *
 * ── What the caller gets ───────────────────────────────────────────────────
 * `adminListWindow` turns one `{ data, error, count }` result into the rows to
 * render, the true total, and either a load sentence (the read failed) or a
 * summary sentence (what is shown out of what exists). It binds the error,
 * because supabase-js RESOLVES a failed query: `const { data } = await …`
 * discards it and leaves `data` null, which renders a database failure as an
 * empty queue — an administrator concluding there is no work to do when the
 * truth is that the list could not be read.
 *
 * Pure functions, no database and no React, so the bounding, the paging
 * arithmetic and every sentence are testable directly.
 */

import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";

/**
 * Rows per page for a console list. Deliberately far below any plausible
 * PostgREST ceiling, so the window is decided here and never by the server.
 * It matches the content engine's list view, which already pages this way.
 */
export const ADMIN_LIST_PAGE_SIZE = 50;

/** One `{ data, error, count }` from a `.select(cols, { count: "exact" })`. */
export interface AdminListResult {
  data: unknown;
  error: unknown;
  count?: number | null;
}

/** A bounded, ordered window over a table, and what to say about it. */
export interface AdminListWindow<T> {
  /** The rows to render — never more than `pageSize`. */
  rows: T[];
  /** Every row that matches, not just the ones shown. 0 when the read failed. */
  total: number;
  /** 1-based page actually read. */
  page: number;
  pageSize: number;
  /** Last page that holds a row; 1 when the list is empty. */
  lastPage: number;
  /** 1-based position of the first and last row shown; 0 when none is. */
  firstShown: number;
  lastShown: number;
  /** True when rows exist that this page does not show. */
  hasMore: boolean;
  /** Staff sentence when the read failed. Null when it succeeded. */
  loadError: string | null;
}

/**
 * The page number a `?page=` parameter asks for: 1 for anything that is not a
 * whole number above zero, so a hand-edited or doubled-up URL cannot produce a
 * negative range (which PostgREST rejects) or a confusing empty table.
 */
export function adminListPage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number.parseInt(String(value ?? "1"), 10);
  return Number.isFinite(n) && n > 1 ? n : 1;
}

/** The inclusive `.range(from, to)` for a page. */
export function adminListRange(
  page: number,
  pageSize: number = ADMIN_LIST_PAGE_SIZE,
): { from: number; to: number } {
  const p = Math.max(1, Math.trunc(page) || 1);
  const size = Math.max(1, Math.trunc(pageSize) || ADMIN_LIST_PAGE_SIZE);
  const from = (p - 1) * size;
  return { from, to: from + size - 1 };
}

/**
 * The window to render, from one bounded read.
 *
 * `context` is the server-log tag — the provider's real words go there and
 * never to the screen, because staff forward screenshots to the administrator.
 * `loadError` overrides the sentence for a page that has its own wording.
 */
export function adminListWindow<T>(
  result: AdminListResult,
  options: { page: number; context: string; pageSize?: number; loadError?: string },
): AdminListWindow<T> {
  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? ADMIN_LIST_PAGE_SIZE) || ADMIN_LIST_PAGE_SIZE);
  const page = Math.max(1, Math.trunc(options.page) || 1);

  if (result.error) {
    return {
      rows: [],
      total: 0,
      page,
      pageSize,
      lastPage: 1,
      firstShown: 0,
      lastShown: 0,
      hasMore: false,
      loadError: logAndMask(options.context, result.error, options.loadError ?? ADMIN_LOAD_ERROR),
    };
  }

  const rows = ((result.data as T[] | null) ?? []).slice(0, pageSize);
  // `count` is only present when the select asked for it. Without it the true
  // total is unknown, so claim no more than the rows in hand — never a total
  // that would let the page say "showing all of them" on a guess.
  const counted = typeof result.count === "number" && result.count >= 0 ? result.count : null;
  const offset = (page - 1) * pageSize;
  const total = counted ?? offset + rows.length;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const firstShown = rows.length ? offset + 1 : 0;
  const lastShown = rows.length ? offset + rows.length : 0;

  return {
    rows,
    total,
    page,
    pageSize,
    lastPage,
    firstShown,
    lastShown,
    hasMore: total > lastShown || firstShown > 1,
    loadError: null,
  };
}

/**
 * What the page prints above the table when the read succeeded.
 *
 * The rule is that a partial list never presents itself as whole: as soon as
 * there is a row this page does not show, the sentence says how many there are
 * and that the remainder is on another page rather than gone.
 */
export function adminListSummary(
  window: Pick<AdminListWindow<unknown>, "total" | "page" | "lastPage" | "firstShown" | "lastShown">,
  noun: string,
  nounPlural: string = `${noun}s`,
): string {
  const { total, page, lastPage, firstShown, lastShown } = window;
  if (total === 0) return "";
  const word = total === 1 ? noun : nounPlural;
  if (firstShown === 1 && lastShown === total) return `All ${total} ${word}.`;
  if (lastShown === 0) {
    return `Page ${page} is past the end of this list. There ${total === 1 ? "is" : "are"} ${total} ${word}, on page${lastPage === 1 ? "" : "s"} 1${lastPage === 1 ? "" : `–${lastPage}`}.`;
  }
  return `Showing ${firstShown}–${lastShown} of ${total} ${word} — page ${page} of ${lastPage}. The ${word} not listed here are on the other pages, not missing.`;
}

/**
 * The PostgREST `or` filter for a review queue's undecided rows: a null status
 * (every review table defaults its status in the migration that created it) or
 * the pending status itself, matched without regard to case. A literal, so
 * tests/admin-query-schema.test.ts can resolve it and check `status` against
 * the schema rather than waving a computed filter through.
 *
 * A review queue has to be read as two windows — undecided oldest-first and
 * decided newest-first — because the only ordering a single query can apply is
 * by date, and the rows a date-ordered window drops are the oldest ones. Those
 * are precisely the items somebody has been waiting on longest. Sorting the
 * window afterwards rearranges the rows that survived; it cannot bring back the
 * one that did not.
 */
export const PENDING_STATUS_FILTER = "status.is.null,status.ilike.pending";

/**
 * A link to another page of the same list, keeping every other parameter the
 * page is filtered by. `page` 1 drops the parameter so the first page has one
 * canonical URL.
 */
export function adminListHref(
  basePath: string,
  current: Record<string, string | string[] | undefined>,
  pageParam: string,
  page: number,
): string {
  const qs = new URLSearchParams();
  for (const [key, raw] of Object.entries(current)) {
    if (key === pageParam) continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) qs.set(key, value);
  }
  if (page > 1) qs.set(pageParam, String(page));
  const search = qs.toString();
  return search ? `${basePath}?${search}` : basePath;
}

/**
 * The staff sentence for a console read that is NOT paged, or null when it
 * came back.
 *
 * `adminListWindow` above binds the error of a read that asked for a page.
 * Some console reads deliberately ask for a whole table instead — the member
 * pickers need every member to be choosable, and the compliance table has to
 * score every active credential against every approved CEU record before it
 * can print a single row. Those reads have the same swallow and the same
 * consequence: `const { data } = await sb…` resolves, discards the error and
 * leaves `data` null, so the page renders the empty-state sentence it keeps
 * for a genuinely empty table. On `/admin/members` that sentence was "No
 * members match your filters." over a roster of 288.
 *
 * So the rule is the same here as it is for a window: the real provider text
 * goes to the server log under `context` and never to the screen, because
 * staff forward console screenshots to the administrator.
 */
export function adminReadError(
  result: { error: unknown },
  context: string,
  loadError: string = ADMIN_LOAD_ERROR,
): string | null {
  return result.error ? logAndMask(context, result.error, loadError) : null;
}
