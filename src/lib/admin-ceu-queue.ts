/**
 * ADMIN → CEU REVIEW: what the queue shows and in what order.
 *
 * ── Why a failed read is the defect that matters most here ──────────────────
 * supabase-js RESOLVES a failed query: it returns `{ data: null, error }` and
 * throws nothing. `/admin/ceus` read its rows as `const { data } = await …`, so
 * a refused or failed read left `rows` empty and the page printed its empty
 * state — "No CEU submissions." — to a reviewer with a real backlog in front of
 * them. The member side of this was nineteen bugs' worth of work; the staff
 * side costs the member the same thing by a longer route. Hours that are never
 * reviewed are never approved, approved hours are the only ones
 * `computeCompliance` counts, and an unapproved hour shows on the member's own
 * tracker as an hour they still owe. Nobody is told anything is wrong: the
 * queue looks done.
 *
 * So the page destructures `error`, says so in its own words, and the empty
 * state is kept for the one case it is true.
 *
 * ── And why the order changed ──────────────────────────────────────────────
 * The queue was ordered by submitted_at alone, newest first, with every decided
 * record mixed in. After a few hundred submissions the work still owed a
 * decision is wherever it happens to fall, and there was no count of it
 * anywhere on the page. Pending first, oldest pending at the top — the member
 * who has waited longest — then everything already decided, newest first.
 *
 * Pure functions, no DB calls, so the ordering and the counts are testable
 * without a client and the page module exports nothing but its component
 * (a route module may not export arbitrary consts).
 */

import type { AdminListWindow } from "@/lib/admin-list-window";
import { logAndMask } from "@/lib/member-safe-error";

/** Shown to staff when the queue itself could not be read. Never the empty state. */
export const CEU_QUEUE_LOAD_ERROR =
  "We could not load the CEU review queue just now. Refresh this page in a moment — this is not an empty queue, and nothing has been lost.";

/** Printed only when the read SUCCEEDED and really returned nothing. */
export const CEU_QUEUE_EMPTY = "No CEU submissions.";

/** The status a record carries before anyone has decided it. */
export const CEU_PENDING = "pending";

/** The columns the queue reads, including the member's name for the first cell. */
export const CEU_QUEUE_SELECT = "*, profiles(first_name,last_name,email)" as const;

export interface CeuQueueRow {
  id: string;
  member_id?: string | null;
  course_name?: string | null;
  provider?: string | null;
  hours?: number | string | null;
  category?: string | null;
  completion_date?: string | null;
  certificate_url?: string | null;
  status?: string | null;
  submitted_at?: string | null;
  profiles?: { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
}

/** A record nobody has decided yet. A null status is pending (migration 001's default). */
export function isPendingCeu(row: Pick<CeuQueueRow, "status">): boolean {
  const status = String(row.status ?? CEU_PENDING).trim().toLowerCase();
  return status === CEU_PENDING;
}

/** How many of these still need a decision — the number staff act on. */
export function countPendingCeus(rows: Pick<CeuQueueRow, "status">[]): number {
  return rows.filter(isPendingCeu).length;
}

function submittedTime(row: Pick<CeuQueueRow, "submitted_at">): number {
  const value = row.submitted_at;
  if (!value) return Number.NaN;
  const time = new Date(value.length <= 10 ? `${value}T00:00:00Z` : value).getTime();
  return Number.isNaN(time) ? Number.NaN : time;
}

/**
 * Pending first (oldest wait at the top), then decided records newest first.
 * A row with no submitted_at sorts last within its group rather than jumping to
 * either end — an unknown date is not evidence of a long wait.
 */
export function sortCeuQueue<T extends Pick<CeuQueueRow, "status" | "submitted_at">>(
  rows: T[],
): T[] {
  return rows.slice().sort((a, b) => {
    const aPending = isPendingCeu(a);
    const bPending = isPendingCeu(b);
    if (aPending !== bPending) return aPending ? -1 : 1;
    const aT = submittedTime(a);
    const bT = submittedTime(b);
    if (Number.isNaN(aT) && Number.isNaN(bT)) return 0;
    if (Number.isNaN(aT)) return 1;
    if (Number.isNaN(bT)) return -1;
    return aPending ? aT - bT : bT - aT;
  });
}

/** The name to print for a submission's member, falling back to their email. */
export function ceuQueueMemberLabel(row: Pick<CeuQueueRow, "profiles">): string {
  const p = row.profiles;
  const name = [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim();
  return name || p?.email || "—";
}

/**
 * Read result for the page: rows plus the one sentence to print if the read
 * failed. The real provider text goes to the server log through logAndMask and
 * never to the screen — staff forward screenshots to the administrator.
 */
export interface CeuQueueView {
  rows: CeuQueueRow[];
  pending: number;
  loadError: string | null;
}

/**
 * The queue from its two bounded windows.
 *
 * ── Why the queue is read as two windows and not one ───────────────────────
 * The page used to ask for every row of `ceu_records` and sort them here.
 * PostgREST applies a row ceiling and answers an over-large request with a
 * silent prefix of the table, so that read was returning an unknown subset —
 * and because the only ordering available in the query is `submitted_at`, the
 * subset it returned was the NEWEST records. Pending-first sorting afterwards
 * cannot rescue that: the oldest pending submission, the one a member has been
 * waiting on longest, is exactly the row that falls past the cut. It would sit
 * there forever, on a page that reported a clear desk.
 *
 * So pending and decided are read separately: pending oldest-first, decided
 * newest-first, each bounded to one page and each with the database's own exact
 * count. `sortCeuQueue` still decides the order of what is shown, `pending` is
 * now the true outstanding total rather than the length of a window, and a
 * failure on either read is the load sentence, never an empty queue.
 */
export function ceuQueueWindows(
  pendingWindow: AdminListWindow<CeuQueueRow>,
  decidedWindow: AdminListWindow<CeuQueueRow>,
): CeuQueueView {
  const loadError = pendingWindow.loadError ?? decidedWindow.loadError;
  if (loadError) return { rows: [], pending: 0, loadError };
  const view = ceuQueueView({ data: [...pendingWindow.rows, ...decidedWindow.rows], error: null });
  return { ...view, pending: pendingWindow.total };
}

export function ceuQueueView(result: { data: unknown; error: unknown }): CeuQueueView {
  if (result.error) {
    return {
      rows: [],
      pending: 0,
      loadError: logAndMask("admin/ceus:list", result.error, CEU_QUEUE_LOAD_ERROR),
    };
  }
  const rows = sortCeuQueue((result.data as CeuQueueRow[]) ?? []);
  return { rows, pending: countPendingCeus(rows), loadError: null };
}
