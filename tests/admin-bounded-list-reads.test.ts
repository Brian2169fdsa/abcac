// ABCAC — no admin console list reads a whole table, and no bounded list
// presents itself as the whole table.
//
// ── The class of defect ─────────────────────────────────────────────────────
// Two separate silences, both of which make a console page lie quietly.
//
//   1. PostgREST applies a server-side row ceiling. A request that would
//      return more rows than the ceiling allows comes back SHORTER: HTTP 200,
//      no error, no flag in the body. supabase-js hands that to the page as an
//      ordinary array, so a page that asks for a whole table renders a prefix
//      of it as though it were the table. `/admin/ceus` asked for every row of
//      ceu_records ordered by submitted_at DESC, which means the rows a
//      truncated answer drops are the OLDEST — exactly the submissions a
//      member has been waiting on longest. That submission would sit there for
//      ever, on a page reporting a clear desk. The project's ceiling is not in
//      this repository (there is no supabase/config.toml and no migration sets
//      one), which is the reason a page must not depend on knowing it.
//
//   2. supabase-js RESOLVES a failed query: `const { data } = await …` throws
//      nothing, discards the error, and leaves `data` null. A refused or failed
//      read then renders as an empty queue — an administrator concluding there
//      is no work to do when the truth is the list could not be read.
//
// Both are fixed in the same place: every console list read is bounded,
// ordered on a total key, counted, and its error bound; and every bounded list
// says what it is showing out of what exists and links to the rest.
//
// No real member data appears here: every id, name and total is invented.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The admin pages and components are compiled with the classic JSX runtime and
// carry no `import React`, so the factory resolves against the global at call
// time. Nothing is RENDERED here (there is no jsdom and no
// react-testing-library): the component is invoked as the plain function it is
// and the element tree it RETURNS is walked for the strings and links it would
// print.
(globalThis as unknown as { React: typeof React }).React = React;
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import {
  ADMIN_LIST_PAGE_SIZE,
  PENDING_STATUS_FILTER,
  adminListHref,
  adminListPage,
  adminListRange,
  adminListSummary,
  adminListWindow,
  type AdminListWindow,
} from "@/lib/admin-list-window";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { ceuQueueWindows, CEU_QUEUE_LOAD_ERROR, CEU_QUEUE_EMPTY } from "@/lib/admin-ceu-queue";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b/i;

let logged: string[] = [];
let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = [];
  spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => spy.mockRestore());

// ── adminListPage ──────────────────────────────────────────────────────────

describe("adminListPage", () => {
  it("is 1 when no page was asked for", () => {
    expect(adminListPage(undefined)).toBe(1);
    expect(adminListPage("")).toBe(1);
  });

  it("reads a page number", () => {
    expect(adminListPage("2")).toBe(2);
    expect(adminListPage("17")).toBe(17);
  });

  it("clamps a hand-edited URL to 1 rather than computing a negative range", () => {
    // PostgREST rejects a negative range, so "?page=-3" would have been a 400
    // on a staff page instead of the first page.
    expect(adminListPage("-3")).toBe(1);
    expect(adminListPage("0")).toBe(1);
    expect(adminListPage("bogus")).toBe(1);
  });

  it("reads the first element of a doubled-up param", () => {
    expect(adminListPage(["4", "9"])).toBe(4);
  });
});

// ── adminListRange ─────────────────────────────────────────────────────────

describe("adminListRange", () => {
  it("is the first page's inclusive range by default", () => {
    expect(adminListRange(1)).toEqual({ from: 0, to: ADMIN_LIST_PAGE_SIZE - 1 });
  });

  it("steps by a whole page, with no row shared between two pages and none skipped", () => {
    const first = adminListRange(1);
    const second = adminListRange(2);
    expect(second.from).toBe(first.to + 1);
    expect(second.to - second.from + 1).toBe(ADMIN_LIST_PAGE_SIZE);
  });

  it("honours a wider page size", () => {
    expect(adminListRange(2, 200)).toEqual({ from: 200, to: 399 });
  });

  it("never produces a negative range", () => {
    expect(adminListRange(0).from).toBe(0);
    expect(adminListRange(-5).from).toBe(0);
  });
});

// ── adminListWindow: the failed read ───────────────────────────────────────

describe("a failed read is not an empty list", () => {
  it("returns the staff load sentence and no rows", () => {
    const view = adminListWindow({
      data: null,
      error: { code: "42501", message: "permission denied for table invoices" },
      count: null,
    }, { page: 1, context: "admin/invoices:list" });
    expect(view.loadError).toBe(ADMIN_LOAD_ERROR);
    expect(view.rows).toEqual([]);
  });

  it("does not claim a total it could not read", () => {
    const view = adminListWindow({
      data: null,
      error: { message: "boom" },
      count: 900,
    }, { page: 1, context: "admin/invoices:list" });
    expect(view.total).toBe(0);
    expect(view.hasMore).toBe(false);
  });

  it("says in ABCAC's own words that this is not a statement that there are no records", () => {
    expect(ADMIN_LOAD_ERROR).toMatch(/not a statement that there are no records/i);
    expect(ADMIN_LOAD_ERROR).not.toMatch(DB_WORDS);
  });

  it("keeps the provider's real words for whoever has to fix it, under the caller's tag", () => {
    adminListWindow({
      data: null,
      error: { code: "42P01", message: 'relation "invoices" does not exist' },
    }, { page: 1, context: "admin/invoices:list" });
    const log = logged.join("\n");
    expect(log).toContain("admin/invoices:list");
    expect(log).toContain("42P01");
  });

  it("lets a page supply its own sentence", () => {
    const view = adminListWindow({ data: null, error: { message: "x" } }, {
      page: 1,
      context: "admin/ceus:pending",
      loadError: CEU_QUEUE_LOAD_ERROR,
    });
    expect(view.loadError).toBe(CEU_QUEUE_LOAD_ERROR);
  });

  it("a genuinely empty read is still empty, and nothing is logged", () => {
    const view = adminListWindow({ data: [], error: null, count: 0 }, { page: 1, context: "c" });
    expect(view.loadError).toBeNull();
    expect(view.rows).toEqual([]);
    expect(view.total).toBe(0);
    expect(logged).toEqual([]);
  });

  it("a null data with no error reads as empty rather than crashing", () => {
    expect(adminListWindow({ data: null, error: null, count: 0 }, { page: 1, context: "c" }).rows).toEqual([]);
  });
});

// ── adminListWindow: the window itself ─────────────────────────────────────

const rowsOf = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `row-${offset + i + 1}` }));

describe("the window is the page's own, never the provider's", () => {
  it("never hands back more rows than the page asked for", () => {
    // Defence in depth: whatever the provider returns, the page renders a page.
    const view = adminListWindow({ data: rowsOf(130), error: null, count: 130 }, {
      page: 1,
      context: "c",
      pageSize: 50,
    });
    expect(view.rows).toHaveLength(50);
  });

  it("counts the whole table, not the window", () => {
    const view = adminListWindow({ data: rowsOf(50), error: null, count: 312 }, {
      page: 1,
      context: "c",
      pageSize: 50,
    });
    expect(view.total).toBe(312);
    expect(view.lastPage).toBe(7);
    expect(view.hasMore).toBe(true);
    expect(view.firstShown).toBe(1);
    expect(view.lastShown).toBe(50);
  });

  it("places a later page's rows at their real positions in the list", () => {
    const view = adminListWindow({ data: rowsOf(50, 100), error: null, count: 312 }, {
      page: 3,
      context: "c",
      pageSize: 50,
    });
    expect(view.firstShown).toBe(101);
    expect(view.lastShown).toBe(150);
    expect(view.hasMore).toBe(true);
  });

  it("a list that fits on one page has nothing more to reach", () => {
    const view = adminListWindow({ data: rowsOf(12), error: null, count: 12 }, {
      page: 1,
      context: "c",
      pageSize: 50,
    });
    expect(view.hasMore).toBe(false);
    expect(view.lastPage).toBe(1);
  });

  it("without a count it claims no more than the rows in hand", () => {
    // A select that did not ask for a count cannot know the total, so the
    // window must not let the page say it is showing all of them on a guess.
    const view = adminListWindow({ data: rowsOf(50), error: null }, {
      page: 1,
      context: "c",
      pageSize: 50,
    });
    expect(view.total).toBe(50);
  });

  it("a page past the end of the list shows nothing but still reports the total", () => {
    const view = adminListWindow({ data: [], error: null, count: 312 }, {
      page: 40,
      context: "c",
      pageSize: 50,
    });
    expect(view.rows).toEqual([]);
    expect(view.total).toBe(312);
    expect(view.hasMore).toBe(true);
  });
});

// ── adminListSummary: the honesty half ─────────────────────────────────────

describe("a bounded list never presents itself as whole", () => {
  const partial: Pick<AdminListWindow<unknown>, "total" | "page" | "lastPage" | "firstShown" | "lastShown"> = {
    total: 312,
    page: 1,
    lastPage: 7,
    firstShown: 1,
    lastShown: 50,
  };

  it("names the total, the span shown, and the page, when rows are not shown", () => {
    const text = adminListSummary(partial, "invoice");
    expect(text).toContain("1–50");
    expect(text).toContain("312");
    expect(text).toContain("page 1 of 7");
  });

  it("says the rows it is not showing are elsewhere, not gone", () => {
    expect(adminListSummary(partial, "invoice")).toMatch(/not missing/i);
  });

  it("never says 'All' about a list it is only showing part of", () => {
    expect(adminListSummary(partial, "invoice")).not.toMatch(/^All /);
  });

  it("says so plainly when every row really is on the page", () => {
    expect(adminListSummary({ total: 12, page: 1, lastPage: 1, firstShown: 1, lastShown: 12 }, "invoice"))
      .toBe("All 12 invoices.");
  });

  it("is silent about an empty list, which the page states in its own words", () => {
    expect(adminListSummary({ total: 0, page: 1, lastPage: 1, firstShown: 0, lastShown: 0 }, "invoice")).toBe("");
  });

  it("tells staff where the rows are when the URL asked for a page past the end", () => {
    const text = adminListSummary({ total: 312, page: 40, lastPage: 7, firstShown: 0, lastShown: 0 }, "invoice");
    expect(text).toMatch(/past the end/i);
    expect(text).toContain("312");
  });

  it("uses the singular for one row", () => {
    expect(adminListSummary({ total: 1, page: 1, lastPage: 1, firstShown: 1, lastShown: 1 }, "invoice"))
      .toBe("All 1 invoice.");
  });

  it("takes an irregular plural so a queue can describe itself in English", () => {
    expect(
      adminListSummary(partial, "submission waiting for a decision", "submissions waiting for a decision"),
    ).toContain("submissions waiting for a decision");
  });
});

// ── adminListHref ──────────────────────────────────────────────────────────

describe("adminListHref", () => {
  it("drops the parameter on the first page so page one has one URL", () => {
    expect(adminListHref("/admin/invoices", {}, "page", 1)).toBe("/admin/invoices");
  });

  it("keeps every other parameter the page is filtered by", () => {
    const href = adminListHref("/admin/ceus", { pending: "2", decided: "5" }, "decided", 6);
    expect(href).toContain("pending=2");
    expect(href).toContain("decided=6");
    expect(href).not.toContain("decided=5");
  });

  it("reads the first element of a doubled-up param", () => {
    expect(adminListHref("/admin/inbox", { q: ["a", "b"] }, "page", 2)).toBe("/admin/inbox?q=a&page=2");
  });
});

// ── the pending / decided split ────────────────────────────────────────────

describe("PENDING_STATUS_FILTER", () => {
  it("matches an undecided row by a null status or a pending one, case-insensitively", () => {
    expect(PENDING_STATUS_FILTER).toContain("status.is.null");
    expect(PENDING_STATUS_FILTER).toContain("status.ilike.pending");
  });

  it("is a literal, so the schema test can resolve it", () => {
    expect(typeof PENDING_STATUS_FILTER).toBe("string");
    expect(PENDING_STATUS_FILTER).not.toContain("${");
  });
});

describe("the CEU queue from its two bounded windows", () => {
  const win = <T,>(rows: T[], total: number, loadError: string | null = null): AdminListWindow<T> => ({
    rows,
    total,
    page: 1,
    pageSize: ADMIN_LIST_PAGE_SIZE,
    lastPage: Math.max(1, Math.ceil(total / ADMIN_LIST_PAGE_SIZE)),
    firstShown: rows.length ? 1 : 0,
    lastShown: rows.length,
    hasMore: total > rows.length,
    loadError,
  });

  const pendingRows = [
    { id: "pending-old", status: "pending", submitted_at: "2026-01-05T10:00:00Z" },
    { id: "pending-new", status: "pending", submitted_at: "2026-10-20T10:00:00Z" },
  ];
  const decidedRows = [
    { id: "decided-new", status: "approved", submitted_at: "2026-11-01T10:00:00Z" },
    { id: "decided-old", status: "rejected", submitted_at: "2026-02-01T10:00:00Z" },
  ];

  it("opens on the work, longest wait first, then the decided history", () => {
    const view = ceuQueueWindows(win(pendingRows, 2), win(decidedRows, 2));
    expect(view.rows.map((r) => r.id)).toEqual(["pending-old", "pending-new", "decided-new", "decided-old"]);
  });

  it("reports the database's pending total, not the length of one page of it", () => {
    // This is the number staff act on. Counting the window would have said
    // "50 waiting" over a backlog of 231.
    const view = ceuQueueWindows(win(pendingRows, 231), win(decidedRows, 4000));
    expect(view.pending).toBe(231);
  });

  it("a failed pending read is the load sentence, never an empty queue", () => {
    const view = ceuQueueWindows(win([], 0, CEU_QUEUE_LOAD_ERROR), win(decidedRows, 2));
    expect(view.loadError).toBe(CEU_QUEUE_LOAD_ERROR);
    expect(view.loadError).not.toBe(CEU_QUEUE_EMPTY);
    expect(view.rows).toEqual([]);
    expect(view.pending).toBe(0);
  });

  it("a failed decided read is a load error too — the page is not half-right", () => {
    const view = ceuQueueWindows(win(pendingRows, 2), win([], 0, CEU_QUEUE_LOAD_ERROR));
    expect(view.loadError).toBe(CEU_QUEUE_LOAD_ERROR);
    expect(view.rows).toEqual([]);
  });
});

// ── the pager component ────────────────────────────────────────────────────

function textOf(node: unknown): string {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  const el = node as { props?: { children?: unknown } };
  return el.props ? textOf(el.props.children) : "";
}

function hrefsOf(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) hrefsOf(child, out);
    return out;
  }
  const el = node as { props?: { href?: unknown; children?: unknown } };
  if (el.props && typeof el.props.href === "string") out.push(el.props.href);
  if (el.props) hrefsOf(el.props.children, out);
  return out;
}

describe("AdminListPager", () => {
  const list = (over: Partial<AdminListWindow<unknown>> = {}): AdminListWindow<unknown> => ({
    rows: [],
    total: 312,
    page: 2,
    pageSize: 50,
    lastPage: 7,
    firstShown: 51,
    lastShown: 100,
    hasMore: true,
    loadError: null,
    ...over,
  });

  it("renders nothing at all for a list that fits on one page", () => {
    const node = AdminListPager({
      list: list({ total: 0, firstShown: 0, lastShown: 0, hasMore: false, lastPage: 1, page: 1 }),
      noun: "invoice",
      prevHref: null,
      nextHref: null,
    });
    expect(node).toBeNull();
  });

  it("prints the summary sentence", () => {
    const node = AdminListPager({ list: list(), noun: "invoice", prevHref: "/a?page=1", nextHref: "/a?page=3" });
    expect(textOf(node)).toContain("51–100 of 312 invoices");
  });

  it("offers both links when there are rows on either side", () => {
    const node = AdminListPager({ list: list(), noun: "invoice", prevHref: "/a", nextHref: "/a?page=3" });
    expect(hrefsOf(node)).toEqual(["/a", "/a?page=3"]);
  });

  it("offers no next link on the last page", () => {
    const node = AdminListPager({
      list: list({ page: 7, firstShown: 301, lastShown: 312 }),
      noun: "invoice",
      prevHref: "/a?page=6",
      nextHref: null,
    });
    expect(hrefsOf(node)).toEqual(["/a?page=6"]);
  });
});

// ── the pages ──────────────────────────────────────────────────────────────

/** Every console read that lists a growing table, and how many reads of it. */
const BOUNDED_READS: Array<{ file: string; table: string; reads: number }> = [
  { file: "src/app/(admin)/admin/ceus/page.tsx", table: "ceu_records", reads: 2 },
  { file: "src/app/(admin)/admin/testing/page.tsx", table: "testing_requests", reads: 1 },
  { file: "src/app/(admin)/admin/inbox/page.tsx", table: "contact_messages", reads: 2 },
  { file: "src/app/(admin)/admin/invoices/page.tsx", table: "invoices", reads: 1 },
  { file: "src/app/(admin)/admin/documents/page.tsx", table: "documents", reads: 2 },
  { file: "src/app/(admin)/admin/documents/page.tsx", table: "document_requests", reads: 1 },
  { file: "src/app/(admin)/admin/requests/page.tsx", table: "name_change_requests", reads: 1 },
  { file: "src/app/(admin)/admin/requests/page.tsx", table: "verification_requests", reads: 1 },
  { file: "src/app/(admin)/admin/requests/page.tsx", table: "reciprocity_requests", reads: 1 },
  { file: "src/app/(admin)/admin/approvals/page.tsx", table: "profiles", reads: 1 },
  { file: "src/app/(admin)/admin/applications/page.tsx", table: "applications", reads: 1 },
];

/** Each `.from("<table>")` query chain in a file, cut at the next read or `;`. */
function chainsFor(source: string, table: string): string[] {
  const needle = `.from("${table}")`;
  const out: string[] = [];
  let at = source.indexOf(needle);
  while (at > -1) {
    const semi = source.indexOf(";", at);
    const nextRead = source.indexOf(".from(", at + needle.length);
    const ends = [semi, nextRead].filter((n) => n > -1);
    out.push(source.slice(at, ends.length ? Math.min(...ends) : source.length));
    at = source.indexOf(needle, at + needle.length);
  }
  return out;
}

describe("every console list read is bounded", () => {
  for (const { file, table, reads } of BOUNDED_READS) {
    it(`${file.split("/admin/")[1]} — ${table} asks for a page, not the table`, () => {
      const chains = chainsFor(read(file), table);
      expect(chains).toHaveLength(reads);
      for (const chain of chains) expect(chain).toMatch(/\.range\(/);
    });

    it(`${file.split("/admin/")[1]} — ${table} is ordered on a total key`, () => {
      // Two .order() calls: the column staff read the list by, and `id` as the
      // tiebreaker. Without the tiebreaker two rows written in the same instant
      // can swap places between loads and one of them hides at the page
      // boundary — a bounded list whose membership is not stable cannot be
      // worked through.
      for (const chain of chainsFor(read(file), table)) {
        expect(chain.match(/\.order\(/g) ?? []).toHaveLength(2);
        expect(chain).toMatch(/\.order\("id"/);
      }
    });

    it(`${file.split("/admin/")[1]} — ${table} asks the database how many rows there are`, () => {
      for (const chain of chainsFor(read(file), table)) {
        expect(chain).toContain('count: "exact"');
      }
    });
  }

  it("the messaging thread view reads a bounded window and counts unread in the database", () => {
    const source = read("src/app/(admin)/admin/messaging/page.tsx");
    const chains = chainsFor(source, "messages");
    expect(chains).toHaveLength(2);
    // The list: bounded, newest-first, counted.
    expect(chains[0]).toMatch(/\.range\(from, to\)/);
    expect(chains[0]).toContain('count: "exact"');
    expect(chains[0]).toMatch(/\.order\("id"/);
    // The unread badge is a statement about the whole table, so it is a count
    // in the database and not a filter over one page of messages.
    expect(chains[1]).toContain("head: true");
    expect(chains[1]).toContain('not("is_read", "is", true)');
  });

  it("the thread view is handed its messages oldest-first, as it was before", () => {
    // The window is read newest-first so that truncation drops the OLDEST
    // messages rather than the ones staff need; the order is turned back for
    // the component, which builds each thread in reading order.
    const source = read("src/app/(admin)/admin/messaging/page.tsx");
    expect(source).toContain("list.rows.slice().reverse()");
  });
});

describe("a bound with no order is a defined number of undefined rows", () => {
  // /admin/reports already read `certifications` and `payments` with an
  // explicit .limit(20000) — and no .order() at all. PostgreSQL may return
  // those rows in any order it likes, and changes that order as the table is
  // written to, vacuumed or re-planned, so two loads of the dashboard could
  // aggregate two different 20,000-row subsets of the same table. The bound was
  // never the whole fix; the order is the other half.
  const source = read("src/app/(admin)/admin/reports/page.tsx");

  it("the certifications read is ordered as well as bounded", () => {
    const chain = chainsFor(source, "certifications")[0];
    expect(chain).toMatch(/\.order\("issued_date"/);
    expect(chain).toMatch(/\.limit\(20000\)/);
  });

  it("the payments read is ordered as well as bounded", () => {
    const chain = chainsFor(source, "payments")[0];
    expect(chain).toMatch(/\.order\("created_at"/);
    expect(chain).toMatch(/\.limit\(20000\)/);
  });
});

describe("every console list says what it is showing", () => {
  const PAGES = [
    "src/app/(admin)/admin/ceus/page.tsx",
    "src/app/(admin)/admin/testing/page.tsx",
    "src/app/(admin)/admin/inbox/page.tsx",
    "src/app/(admin)/admin/invoices/page.tsx",
    "src/app/(admin)/admin/documents/page.tsx",
    "src/app/(admin)/admin/requests/page.tsx",
    "src/app/(admin)/admin/approvals/page.tsx",
    "src/app/(admin)/admin/messaging/page.tsx",
    "src/app/(admin)/admin/applications/page.tsx",
  ];

  for (const file of PAGES) {
    it(`${file.split("/admin/")[1]} renders the pager rather than a silent partial list`, () => {
      expect(read(file)).toContain("<AdminListPager");
    });
  }

  it("the CEU queue pages its pending window separately from its decided one", () => {
    // One `?page=` over a date-ordered mixture is what let an old pending
    // submission fall past the cut in the first place.
    const source = read("src/app/(admin)/admin/ceus/page.tsx");
    expect(source).toContain('adminListPage(sp.pending)');
    expect(source).toContain('adminListPage(sp.decided)');
    expect(source).toContain(".or(PENDING_STATUS_FILTER)");
    expect(source).toContain('.not("status", "ilike", CEU_PENDING)');
  });

  it("reads each undecided window OLDEST-first, which is the whole reason for the split", () => {
    // Splitting the queue in two buys nothing unless the undecided window is
    // ordered the other way from the decided one. A window that is bounded,
    // ordered and NEWEST-first drops the oldest undecided row off the end --
    // the submission that has been waiting longest is exactly the one that
    // disappears, and the page still looks complete. Flipping either of these
    // to `ascending: false` left every other test in this file green, so the
    // direction is pinned here rather than taken on trust from the bound.
    const ceus = read("src/app/(admin)/admin/ceus/page.tsx");
    expect(ceus).toMatch(/\.or\(PENDING_STATUS_FILTER\)\s*\.order\("submitted_at", \{ ascending: true \}\)/);
    expect(ceus).toMatch(/\.not\("status", "ilike", CEU_PENDING\)\s*\.order\("submitted_at", \{ ascending: false \}\)/);

    const docs = read("src/app/(admin)/admin/documents/page.tsx");
    expect(docs).toMatch(/\.or\(PENDING_STATUS_FILTER\)\s*\.order\("uploaded_at", \{ ascending: true \}\)/);
    expect(docs).toMatch(/\.not\("status", "ilike", "pending"\)\s*\.order\("uploaded_at", \{ ascending: false \}\)/);
  });

  it("document review splits undecided uploads from decided ones the same way", () => {
    const source = read("src/app/(admin)/admin/documents/page.tsx");
    expect(source).toContain(".or(PENDING_STATUS_FILTER)");
    expect(source).toContain('.not("status", "ilike", "pending")');
  });
});

describe("every console list binds its read error", () => {
  const EMPTY_STATES: Array<{ file: string; expression: string }> = [
    { file: "src/app/(admin)/admin/ceus/page.tsx", expression: "{loadError ? loadError : CEU_QUEUE_EMPTY}" },
    { file: "src/app/(admin)/admin/inbox/page.tsx", expression: '{list.loadError ?? "No messages yet' },
    { file: "src/app/(admin)/admin/documents/page.tsx", expression: '{docsError ?? "No documents."}' },
    { file: "src/app/(admin)/admin/documents/page.tsx", expression: '{requests.loadError ?? "No open requests."}' },
    { file: "src/app/(admin)/admin/requests/page.tsx", expression: '{ncList.loadError ?? "None."}' },
    { file: "src/app/(admin)/admin/requests/page.tsx", expression: '{verList.loadError ?? "None."}' },
    { file: "src/app/(admin)/admin/requests/page.tsx", expression: '{recList.loadError ?? "None."}' },
    { file: "src/app/(admin)/admin/approvals/page.tsx", expression: '{list.loadError ?? "No accounts awaiting approval."}' },
    { file: "src/app/(admin)/admin/applications/page.tsx", expression: '{list.loadError ?? "No applications."}' },
  ];

  for (const { file, expression } of EMPTY_STATES) {
    it(`${file.split("/admin/")[1]} prints the load sentence in place of ${expression.slice(0, 32)}…`, () => {
      expect(read(file)).toContain(expression);
    });
  }

  it("the invoices and messaging lists refuse to render a table over a failed read", () => {
    expect(read("src/app/(admin)/admin/invoices/page.tsx")).toContain("{list.loadError ? (");
    expect(read("src/app/(admin)/admin/messaging/page.tsx")).toContain("{list.loadError ? (");
  });

  it("no page on this list still throws its read's error away", () => {
    for (const file of new Set(BOUNDED_READS.map((r) => r.file))) {
      // `const { data } = await sb…` — the shape that renders a database
      // failure as an empty queue.
      expect(read(file), file).not.toMatch(/const \{ data \} = await sb/);
    }
  });

  it("the member pickers that are not paged still say when they could not be read", () => {
    // `profiles` is roster-sized and read whole on purpose — every member has
    // to be choosable — but a failed read used to leave an empty picker and a
    // dash in every member cell with nothing on the page to say why.
    for (const file of [
      "src/app/(admin)/admin/invoices/page.tsx",
      "src/app/(admin)/admin/documents/page.tsx",
      "src/app/(admin)/admin/messaging/page.tsx",
    ]) {
      expect(read(file), file).toContain("membersError");
      expect(read(file), file).toContain("logAndMask(");
    }
  });
});

describe("the console's own rules still hold on every page touched", () => {
  const ALL = [
    "src/app/(admin)/admin/ceus/page.tsx",
    "src/app/(admin)/admin/testing/page.tsx",
    "src/app/(admin)/admin/inbox/page.tsx",
    "src/app/(admin)/admin/invoices/page.tsx",
    "src/app/(admin)/admin/documents/page.tsx",
    "src/app/(admin)/admin/requests/page.tsx",
    "src/app/(admin)/admin/approvals/page.tsx",
    "src/app/(admin)/admin/messaging/page.tsx",
    "src/components/admin/admin-list-pager.tsx",
    "src/lib/admin-list-window.ts",
  ];

  for (const file of ALL) {
    it(`${file} names no time zone of its own`, () => {
      expect(read(file)).not.toContain("toLocaleDateString");
      expect(read(file)).not.toContain("America/Phoenix");
    });

    it(`${file} grows no second write gate`, () => {
      // useCanWrite / ReadOnlyFieldset / ReadOnlyNotice are each exported once,
      // and a boolean gate prop threaded in from a server component counts as a
      // second definition.
      const source = read(file);
      expect(source).not.toContain("useCanWrite");
      expect(source).not.toMatch(/canWrite=/);
    });
  }

  it("the pager is links only, so there is no write for a gate to govern", () => {
    const source = read("src/components/admin/admin-list-pager.tsx");
    expect(source).not.toContain('"use client"');
    expect(source).not.toMatch(/<(button|form|input|select|textarea)\b/);
  });
});
