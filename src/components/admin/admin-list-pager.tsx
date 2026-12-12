/**
 * ADMIN CONSOLE → the one place a bounded list says what it is showing.
 *
 * Every console list read is bounded (see src/lib/admin-list-window.ts), and a
 * bounded list that does not say so is worse than an unbounded one: the
 * administrator reads it as the whole table. This prints the summary sentence
 * and the two links that reach the rest, and it renders nothing at all when a
 * list fits on one page, so short lists are unchanged.
 *
 * Links only — no write control of any kind — so the console's write gate
 * (src/components/admin/admin-capabilities.tsx) has nothing to govern here and
 * this must not grow one.
 */

import Link from "next/link";
import { adminListSummary, type AdminListWindow } from "@/lib/admin-list-window";

export function AdminListPager({
  list,
  noun,
  nounPlural,
  prevHref,
  nextHref,
}: {
  list: AdminListWindow<unknown>;
  /** What one row is called, e.g. "submission". */
  noun: string;
  nounPlural?: string;
  /** Link to the previous page, or null on the first one. */
  prevHref: string | null;
  /** Link to the next page, or null on the last one. */
  nextHref: string | null;
}) {
  const summary = adminListSummary(list, noun, nounPlural);
  if (!summary) return null;

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted">{summary}</p>
      {list.hasMore && (
        <div className="flex items-center gap-4">
          {prevHref ? (
            <Link href={prevHref} className="text-sm font-semibold text-brand hover:underline">
              ← Previous page
            </Link>
          ) : (
            <span className="text-sm text-muted">← Previous page</span>
          )}
          {nextHref ? (
            <Link href={nextHref} className="text-sm font-semibold text-brand hover:underline">
              Next page →
            </Link>
          ) : (
            <span className="text-sm text-muted">Next page →</span>
          )}
        </div>
      )}
    </div>
  );
}
