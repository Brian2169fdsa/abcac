// ABCAC — paged reads for the automation engine and its cron routes.
//
// PostgREST returns at most 1,000 rows per request. A scan that does not page
// silently stops there (or at an arbitrary `.limit()` window), and every row
// past it is never processed.

/** PostgREST's per-request row cap. */
export const SWEEP_PAGE_SIZE = 1000;
/** Hard stop so a runaway scan can never loop forever (50,000 rows). */
const SWEEP_MAX_PAGES = 50;

/**
 * Read EVERY row of a scan, one page at a time. `page(from, to)` must return a
 * stably ordered `.range(from, to)` query. A failed page throws — a partial
 * scan must never be mistaken for a complete one.
 */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error?: unknown }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < SWEEP_MAX_PAGES; i++) {
    const from = i * SWEEP_PAGE_SIZE;
    const { data, error } = await page(from, from + SWEEP_PAGE_SIZE - 1);
    if (error) {
      const message = (error as { message?: string } | null)?.message;
      throw new Error(message || "scan_failed");
    }
    const rows = (Array.isArray(data) ? data : []) as T[];
    out.push(...rows);
    if (rows.length < SWEEP_PAGE_SIZE) break;
  }
  return out;
}
