// ABCAC — the STAFF member record must not render a read that did not answer
// as "this member has none of that".
//
// ── The defect ──────────────────────────────────────────────────────────────
// src/app/(admin)/admin/members/[id]/page.tsx assembled a member's whole
// record out of twenty-three reads, twenty of them through a local `safeList`
// that logged the error and then returned `[]` — the same `[]` an empty table
// returns. supabase-js RESOLVES a failed query (`{ data: null, error }`,
// nothing thrown; postgrest-js only throws under `throwOnError`, which this
// repo never sets), so there was nothing to catch and nothing left to consult:
//
//   • "No certifications issued." over a credential holder;
//   • "No payments recorded." over paid fees, under a $0.00 total;
//   • "Nothing due — this member is all caught up." over a lapsing credential
//     and three unanswered document requests;
//   • "This member has no certifications yet. Issue one from the Issue
//     Certification form." — next to a one-click Issue shortcut that was
//     offered precisely BECAUSE the certifications read had failed, which
//     writes a duplicate credential;
//   • a 404 for one of 288 real members, because `maybeSingle()` answers
//     `data: null, error: null` for "no such row" and `data: null, error` for
//     "nobody could read it", and the page treated both as the first;
//   • the notification-preferences panel showing the schema defaults as the
//     member's own choices, over a Save button that writes them.
//
// ── What is pinned, in BOTH directions ──────────────────────────────────────
// Refusing to make a TRUE statement is as much a bug as making a false one, so
// every surface is asserted twice: a failed read must say so, and a genuinely
// empty table must still print its ordinary empty state with no refusal and
// none of the amber load-fault palette anywhere on the page. The failed-read
// direction also checks that the OTHER thirteen surfaces keep their ordinary
// empty states, so one broken read cannot blanket the page in refusals.
//
// And the TREATMENT, not only the words. A refusal is useless in the muted
// cell an empty state uses, because that cell is what a reader has learnt
// means "this member has none": the two have to look different, since the
// right reaction to each is the opposite of the other. So every table carries
// both states — `empty` for the member who genuinely has none, `loadError` for
// the read that did not answer — and which prop the refusal arrived in is
// asserted at the call site, then the element the page built is rendered to
// prove the amber is really this table's and not the banner's.
//
// ── Three test-design traps this file is built to avoid ─────────────────────
// 1. PINNING OUTPUT ON A PROP. `<DataTable empty="No invoices." />` puts that
//    string in the element's props whether or not anything prints it, and a
//    walker that reads props cannot tell the two apart — which is how two
//    assertions on main were green over markup that printed nothing. Every
//    positive assertion here runs through `deepCollapsedStrictAsync`, which
//    CALLS function components and contributes nothing for one it could not
//    call, so what it returns is text something really printed. Negative
//    assertions use the lenient walk, which sees props too and is therefore
//    harder to pass. The two places where a value can only ever BE a prop (a
//    client component's array, and which of two string props a refusal was
//    handed to) assert on the prop deliberately and say so.
// 2. A FIXTURE THAT CANNOT FAIL. The surface table below is written out here,
//    not read off the page, then cross-checked against the source in both
//    directions and pinned by length — so deleting a section from page.tsx
//    cannot quietly shorten the loop.
// 3. A SOURCE ASSERTION SATISFIED BY A COMMENT. page.tsx explains this defect
//    at length and quotes the strings at issue, so every source assertion runs
//    over `blankComments()`.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// page is an async server component, invoked as the plain function it is.
//
// Every id, name, figure and row below is synthetic. No real member data
// appears anywhere in this file.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import {
  deepCollapsed,
  deepCollapsedAsync,
  deepCollapsedStrictAsync,
  deepPrintedStrings,
  findElement,
} from "./helpers/element-walk";

const MEMBER_ID = "00000000-0000-4000-8000-0000000000a1";

let active: FakeClient;
/** Everything the page sent to console.error during one render. */
let logged: string[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

// The real notFound() throws a Next-internal error; this keeps that shape so a
// test can tell "the page 404ed" from "the page rendered something".
const NOT_FOUND = "NEXT_NOT_FOUND";
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error(NOT_FOUND);
  },
}));

import {
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNAVAILABLE_STAFF_NOTE,
  REQUIREMENT_UNSET_LABEL,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT } from "@/lib/schedules";
import { IssueCertForm } from "@/components/admin/issue-cert-form";
import {
  ADMIN_CEU_HOURS_UNREADABLE_NOTE,
  emptyStateText,
  mergeUnreadable,
  safeListWithStatus,
  safeRowWithStatus,
  SURFACE_LABELS,
  surfaceLabel,
  unreadableBanner,
  unreadableNotice,
  unreadableSentence,
} from "@/lib/admin-read-truth";

import AdminMemberPage from "@/app/(admin)/admin/members/[id]/page";
import { DataTable } from "@/components/admin/member-detail-section";

const ROOT = path.resolve(__dirname, "..");
const PAGE_FILE = "src/app/(admin)/admin/members/[id]/page.tsx";
const pageSource = () => blankComments(readFileSync(path.join(ROOT, PAGE_FILE), "utf8"));

// ── The strings at issue ────────────────────────────────────────────────────

/** The clause every refusal on this page carries. */
const REFUSAL = "could not be read just now";
/** The clause that stops a reader concluding "none" from a blank. */
const NOT_A_CLAIM = "That is not a statement that this member has none";
/** The repo's load-fault palette (src/app/(portal)/account/certification-sync). */
const AMBER_FAULT = "border-amber-300 bg-amber-50";
/** The page-level banner's opening. */
const BANNER = "Part of this page could not be read:";

/** A real PostgREST failure shape; its text must never reach a staff screen. */
const PG_MESSAGE = 'relation "public.certifications" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select * from certifications",
  hint: null,
});
/**
 * Postgres tells. `console.error` JSON-escapes the quotes in `relation
 * "public.x"`, so the quoted form would never match a log assertion either —
 * every fragment here is unquoted on purpose.
 */
const DB_WORDS = /does not exist|Failing statement|42P01|42703|PGRST|public\./i;

// ── Fixtures ────────────────────────────────────────────────────────────────

type Resolve = (table: string, op: Op) => QueryResult;

const PROFILE_ROW = {
  id: MEMBER_ID,
  first_name: "Fixture",
  last_name: "Member",
  account_status: "approved",
  created_at: "2026-02-01T10:00:00Z",
};

const ACTIVE_CERT = {
  id: "00000000-0000-4000-8000-0000000000a2",
  member_id: MEMBER_ID,
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  issued_date: "2025-07-01",
  expiration_date: "2027-06-30",
  sync_enabled: false,
};

/** Four distinct published figures, none equal to any earned figure below. */
const PUBLISHED_ROW = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 41,
  ceu_ethics_required: 5,
  ceu_cultural_required: 7,
  ceu_clinical_supervision_required: 9,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

const CEU_RECORDS = [
  { hours: 11, category: "General" },
  { hours: 2, category: "Ethics" },
  { hours: 4, category: "Cultural Diversity" },
  { hours: 6, category: "Clinical Supervision" },
].map((r, i) => ({
  id: `00000000-0000-4000-8000-0000000000b${i}`,
  member_id: MEMBER_ID,
  course_name: `Synthetic course ${i}`,
  provider: "Example Provider",
  completion_date: "2026-01-15",
  status: "approved",
  ...r,
}));

/** Earned hours the fixtures above produce, per CEU tile. */
const CEU_TILES = [
  { tile: "Approved hours", earned: 23, required: 41 },
  { tile: "Ethics", earned: 2, required: 5 },
  { tile: "Cultural Diversity", earned: 4, required: 7 },
  { tile: "Clinical Supervision", earned: 6, required: 9 },
] as const;

const APPROVED_APP = {
  id: "00000000-0000-4000-8000-0000000000c1",
  member_id: MEMBER_ID,
  app_type: "initial",
  cert_type: "CAC",
  status: "approved",
  submitted_at: "2026-03-01T10:00:00Z",
  reviewed_at: "2026-03-09T10:00:00Z",
};

/** Profile answers; everything else is readable and EMPTY. */
const BASE: Resolve = (table) => (table === "profiles" ? { data: PROFILE_ROW } : {});

/** BASE, with `table`'s read failing. */
const failing =
  (table: string, base: Resolve = BASE): Resolve =>
  (t, op) =>
    t === table ? { error: dbError() } : base(t, op);

function client(resolve: Resolve): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    // Deliberately `given.data !== undefined`, never `given.data ?? []`: a
    // fixture that answers `{ data: null }` IS the failed/zero-row shape, and
    // coalescing it to [] would make the failure tests test nothing.
    if (given.data !== undefined || given.error !== undefined || given.count !== undefined) {
      return given;
    }
    return { data: [] };
  });
}

type AdminPage = (props: { params: { id: string } }) => Promise<unknown>;

async function render(resolve: Resolve = BASE): Promise<unknown> {
  active = client(resolve);
  return (AdminMemberPage as unknown as AdminPage)({ params: { id: MEMBER_ID } });
}

/** What a reader actually SEES: only text some component really printed. */
const seen = async (resolve: Resolve = BASE) =>
  deepCollapsedStrictAsync(await render(resolve));

/** The lenient walk — props included — for "this string is nowhere". */
const anywhere = async (resolve: Resolve = BASE) => deepCollapsedAsync(await render(resolve));

beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(" "));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 0. THE HARNESS ITSELF. Without this the rest is decoration.
// ═══════════════════════════════════════════════════════════════════════════

describe("the walker can tell a string that was PRINTED from one merely passed", () => {
  it("renders a plain component, so a table's empty cell is really text", async () => {
    const table = React.createElement(DataTable, {
      head: ["H"],
      rows: [],
      empty: "PROBE-EMPTY-STATE",
    });
    // Strict: DataTable is a plain function, it is called, and the string is
    // in the <td> it printed.
    expect(await deepCollapsedStrictAsync(table)).toContain("PROBE-EMPTY-STATE");
  });

  it("contributes nothing, in strict mode, for a component it could not call", async () => {
    const Hooky = () => {
      throw new Error("hooks outside a renderer");
    };
    const node = React.createElement(Hooky, { empty: "PROP-ONLY-STRING" });
    // This is the trap: the lenient walk shows a prop nobody printed…
    expect(await deepCollapsedAsync(node)).toContain("PROP-ONLY-STRING");
    // …and the strict walk, which every positive assertion below uses, does not.
    expect(await deepCollapsedStrictAsync(node)).toBe("");
  });

  it("concatenates adjacent text nodes, which is what makes '— / 41' one string", () => {
    // Every figure assertion in group 4 depends on this: the page prints the
    // numerator, the separator and the denominator as three JSX children.
    expect(deepCollapsed(React.createElement("div", null, "—", " / ", "41"))).toBe("— / 41");
    expect(deepCollapsed(React.createElement("div", null, "AB", "CD"))).toBe("ABCD");
    expect(deepCollapsed(React.createElement("p", null, "a   b\n\n  c"))).toBe("a b c");
  });

  it("the fake passes a deliberate null straight through", async () => {
    // The failed-read shape. If the harness turned this into [] the failure
    // tests would all be testing an empty table instead.
    const fake = makeClient(null, () => ({ data: null }));
    const result = await fake.client.from("certifications").select("*");
    expect(result.data).toBeNull();
    expect(deepPrintedStrings(null)).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 0b. THE COMPONENT ITSELF. Two empty states, told apart ON THE SCREEN.
//
// The page knowing the difference is only half of it: for years the refusal
// arrived here folded into `empty`, so the right words printed in the ordinary
// muted empty-state cell and nothing but the page-level banner said otherwise.
// ═══════════════════════════════════════════════════════════════════════════

/** The one cell a table with no rows renders, as the element it really is. */
const emptyCell = (node: unknown) => {
  const hit = findElement(node, "td");
  expect(hit, "a table with no rows rendered no cell at all").toBeTruthy();
  return hit!.props as { className?: unknown; colSpan?: unknown; children?: unknown };
};

describe("DataTable tells a failed read from an empty table", () => {
  const head = ["Credential", "Number"];
  const REFUSED = "Certifications could not be read just now, so nothing is listed here.";
  const ORDINARY = "No certifications issued.";
  const ROWS = [["CAC", "CAC-0000"]];

  it("puts the refusal where the empty state would have gone, in the amber palette", async () => {
    const tree = DataTable({ head, rows: [], empty: ORDINARY, loadError: REFUSED });
    const cell = emptyCell(tree);
    expect(cell.children).toBe(REFUSED);
    expect(String(cell.className)).toContain(AMBER_FAULT);
    expect(cell.colSpan).toBe(head.length);
    // And the ordinary copy is nowhere: the component RAN, so the strict walk
    // is exactly what it printed, and `empty` stayed a prop.
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain(REFUSED);
    expect(printed).not.toContain(ORDINARY);
  });

  it("prints the ordinary empty state, in no amber at all, when nothing failed", async () => {
    // The over-firing twin. A genuinely empty table is a fact about the member
    // that staff act on, and dressing it as a load fault is the opposite error
    // — it sends somebody to reload a page that is already telling the truth.
    const tree = DataTable({ head, rows: [], empty: ORDINARY });
    const cell = emptyCell(tree);
    expect(cell.children).toBe(ORDINARY);
    expect(String(cell.className)).toContain("text-muted");
    expect(String(cell.className)).not.toContain("amber");
    expect(await deepCollapsedStrictAsync(tree)).not.toContain("amber");
  });

  it("reads an explicit null loadError exactly as an absent one", async () => {
    // `unreadableNotice` answers null when the read answered, and null is what
    // every one of the sixteen call sites passes on the happy path.
    const tree = DataTable({ head, rows: [], empty: ORDINARY, loadError: null });
    expect(emptyCell(tree).children).toBe(ORDINARY);
    expect(await deepCollapsedStrictAsync(tree)).not.toContain(AMBER_FAULT);
  });

  it("shows the ROWS when there are rows — loadError replaces the empty state, not the data", async () => {
    const tree = DataTable({ head, rows: ROWS, empty: ORDINARY, loadError: REFUSED });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain("CAC-0000");
    expect(printed).not.toContain(REFUSED);
    expect(printed).not.toContain(ORDINARY);
  });

  it("keeps both states in its type, so a table cannot be added with only one", () => {
    const source = blankComments(
      readFileSync(path.join(ROOT, "src/components/admin/member-detail-section.tsx"), "utf8"),
    );
    // `empty` required and unchanged; `loadError` optional, nullable, and the
    // same prop name and palette as components/admin/member-list-table.tsx.
    expect(source).toContain("empty: string;");
    expect(source).toContain("loadError?: string | null;");
    expect(source).toContain(AMBER_FAULT);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. EVERY SURFACE, BOTH DIRECTIONS.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * THE SURFACE TABLE. One row per table whose read feeds an empty state, with
 * the ordinary copy that must survive a genuinely empty table. Written out
 * here and cross-checked against page.tsx in both directions below.
 *
 * `supervision_records` carries two copies because the page reads that one
 * table twice, in two directions, under two keys; the fake resolves per
 * (table, op), so both reads fail together here.
 */
const SURFACES: ReadonlyArray<{ table: string; copies: string[] }> = [
  { table: "employment_records", copies: ["No employment records."] },
  {
    table: "certifications",
    copies: ["No certifications issued.", "No active certifications to renew."],
  },
  { table: "other_certifications", copies: ["No other certifications recorded."] },
  { table: "ceu_records", copies: ["No CEU records."] },
  { table: "documents", copies: ["No documents uploaded."] },
  { table: "document_requests", copies: ["No document requests."] },
  { table: "applications", copies: ["No applications submitted."] },
  {
    table: "supervision_records",
    copies: ["No supervision provided.", "Not recorded as a supervisee."],
  },
  { table: "name_change_requests", copies: ["No name change requests."] },
  { table: "verification_requests", copies: ["No verification requests."] },
  { table: "reciprocity_requests", copies: ["No reciprocity requests."] },
  { table: "messages", copies: ["No messages."] },
  { table: "invoices", copies: ["No invoices."] },
  { table: "payments", copies: ["No payments recorded."] },
];

const ALL_COPIES = SURFACES.flatMap((s) => s.copies);

describe("the surface table is the page's, not this file's idea of it", () => {
  it("is pinned by length, so deleting a section cannot shorten the loop", () => {
    expect(SURFACES).toHaveLength(14);
    expect(ALL_COPIES).toHaveLength(16);
    expect(new Set(ALL_COPIES).size).toBe(16);
  });

  it("source → fixture: every table's two states are a fixture row", () => {
    // The pair is pinned ADJACENT and in that order, because the two halves of
    // one decision have to be readable together at the call site: `loadError`
    // is what the table says when the read did not answer, `empty` what it
    // says when it answered and found nothing.
    const pairs = Array.from(
      pageSource().matchAll(
        /loadError=\{unreadableNotice\(unreadable, "([a-z_:]+)"\)\}\s*\n\s*empty="([^"]+)"/g,
      ),
      (m) => ({ key: m[1], copy: m[2] }),
    );
    expect(pairs).toHaveLength(16);
    for (const pair of pairs) {
      const table = pair.key.split(":")[0];
      const row = SURFACES.find((s) => s.table === table);
      expect(row, `source names ${table}, which is not in SURFACES`).toBeTruthy();
      expect(row!.copies).toContain(pair.copy);
    }
    // The activity feed is the one surface that is NOT a DataTable: its
    // component takes a single string and has no second state to carry, so it
    // keeps `emptyStateText`, and it is the ONLY remaining caller on the page.
    const folded = Array.from(
      pageSource().matchAll(/emptyStateText\(\s*unreadable,\s*([^,]+),\s*"([^"]+)"/g),
      (m) => m[1].trim(),
    );
    expect(folded).toEqual(["ACTIVITY_SOURCES"]);
  });

  it("fixture → source: every fixture copy is wired beside its own read's refusal", () => {
    const source = pageSource();
    for (const { table, copies } of SURFACES) {
      for (const copy of copies) {
        expect(source).toMatch(
          new RegExp(
            `loadError=\\{unreadableNotice\\(unreadable, "${table}(?::\\w+)?"\\)\\}\\s*\\n\\s*`
              + `empty="${copy.replace(/\./g, "\\.")}"`,
          ),
        );
      }
    }
  });

  it("no table carries an `empty` without a `loadError` beside it", () => {
    // WHAT THIS REPLACES, and why it is not a weaker claim. The old assertion
    // was `not.toMatch(/empty="/)`: with the refusal folded into `empty=`
    // through `emptyStateText`, a bare `empty="No invoices."` was by
    // definition a read nobody had consulted. The guard has MOVED to the other
    // prop — `empty` is now always the ordinary copy and a bare literal is
    // CORRECT there — so the thing that must not happen is a table with no
    // `loadError` at all. Pinned per element, so a seventeenth table added
    // without one fails here rather than shipping a muted empty state over an
    // unreadable surface.
    const source = pageSource();
    const blocks = source.split("<DataTable").slice(1);
    expect(blocks).toHaveLength(16);
    for (const block of blocks) {
      // The element's own closing `/>`: the only one alone on its line, which
      // the nested `<StatusBadge … />` cells are not.
      const end = block.search(/\n[ \t]*\/>/);
      expect(end, `a <DataTable is never closed: ${block.slice(0, 120)}`).toBeGreaterThan(-1);
      const props = block.slice(0, end);
      expect(props, `a DataTable without a loadError: ${props}`).toContain(
        "loadError={unreadableNotice(unreadable, ",
      );
      expect(props, `a DataTable without an empty: ${props}`).toMatch(/empty="/);
    }
    // And none of them hides the refusal in the empty slot any more.
    expect(source).not.toMatch(/empty=\{emptyStateText/);
  });
});

/**
 * Every `<DataTable>` element in a rendered page tree, with its props.
 *
 * ASSERTED ON THE PROPS, DELIBERATELY — the second of the two places in this
 * file that does, and for the same reason the first does. What a reader SEES is
 * covered by the strict walk; the question here is WHICH PROP the refusal
 * arrived in, and that distinction exists only at the call site. `empty` and
 * `loadError` are both strings on the same element, a page that put the refusal
 * in `empty` would print the identical words in the ordinary muted cell, and no
 * walk over printed text can tell those two pages apart until the treatment is
 * examined — which the test below then does, by rendering the element it found.
 *
 * `findElement` in the shared helper returns ONE element; the page has sixteen,
 * so the collection is local to this file.
 */
function dataTableProps(
  node: unknown,
  out: Record<string, unknown>[] = [],
  depth = 0,
): Record<string, unknown>[] {
  if (depth > 60 || node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) dataTableProps(child, out, depth + 1);
    return out;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type === DataTable && element.props) {
    out.push(element.props);
    return out;
  }
  if (element.props) {
    for (const value of Object.values(element.props)) dataTableProps(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") dataTableProps(value, out, depth + 1);
  }
  return out;
}

/** The tables whose ordinary copy belongs to one surface. */
const tablesFor = (all: Record<string, unknown>[], copies: string[]) =>
  all.filter((props) => copies.includes(props.empty as string));

describe("the element collector finds the page's tables", () => {
  it("finds all sixteen, each with both states", async () => {
    // Without this the prop assertions below could pass by finding nothing.
    const tables = dataTableProps(await render());
    expect(tables).toHaveLength(16);
    for (const props of tables) expect(typeof props.empty).toBe("string");
    expect(new Set(tables.map((p) => p.empty as string)).size).toBe(16);
  });
});

describe.each(SURFACES)("$table — the read FAILED", ({ table, copies }) => {
  it("says so, naming the surface, where the empty state would have been", async () => {
    const text = await seen(failing(table));
    expect(text).toContain(REFUSAL);
    expect(text).toContain(NOT_A_CLAIM);
    expect(text).toContain(surfaceLabel(table));
  });

  it("prints none of its ordinary empty-state copy", async () => {
    // The lenient walk, which falls back to PROPS for anything it cannot
    // render — so a copy lingering in the markup of a client component that
    // never ran still fails this. `DataTable` itself is a plain function and
    // does render, so its own `empty` prop is correctly invisible here; that
    // the page now always passes it is pinned on the props directly, below.
    const text = await anywhere(failing(table));
    for (const copy of copies) expect(text).not.toContain(copy);
  });

  it("still prints every OTHER surface's ordinary empty state", async () => {
    // The over-firing guard at page scale: one failed read must not blanket
    // thirteen truthful empty states in refusals.
    const text = await seen(failing(table));
    for (const other of SURFACES) {
      if (other.table === table) continue;
      for (const copy of other.copies) expect(text).toContain(copy);
    }
  });

  it("names the surface in the page-level banner", async () => {
    const text = await seen(failing(table));
    expect(text).toContain(BANNER);
    expect(text).toContain(surfaceLabel(table));
  });

  it("hands the refusal to `loadError`, not disguised as the empty state", async () => {
    const mine = tablesFor(dataTableProps(await render(failing(table))), copies);
    expect(mine, `no table on the page carries ${copies.join(" / ")}`).toHaveLength(copies.length);
    for (const props of mine) {
      expect(props.loadError as string).toContain(REFUSAL);
      expect(props.loadError as string).toContain(NOT_A_CLAIM);
      // And the ordinary copy is still there, unchanged, for the reload that
      // works: this prop never carried the refusal and never loses its own.
      expect(copies).toContain(props.empty as string);
    }
  });

  it("prints that refusal in the load-fault palette, where the empty cell was", async () => {
    // The element the PAGE built, rendered on its own, so the amber found here
    // is this table's own and not the page-level banner's.
    for (const props of tablesFor(dataTableProps(await render(failing(table))), copies)) {
      const printed = await deepCollapsedStrictAsync(DataTable(props as never));
      expect(printed).toContain(AMBER_FAULT);
      expect(printed).toContain(REFUSAL);
      expect(printed).not.toContain(props.empty as string);
    }
  });

  it("leaves every OTHER table's loadError null, which is the 'say the ordinary thing' signal", async () => {
    // The over-firing guard one level below the page-wide one above: not just
    // "the other thirteen still print their copy", but "nothing was handed a
    // refusal it had no read to justify".
    const tables = dataTableProps(await render(failing(table)));
    for (const props of tables) {
      if (copies.includes(props.empty as string)) continue;
      expect(props.loadError, `${String(props.empty)} was refused too`).toBeNull();
    }
  });

  it("leaks no Postgres text to the staff screen, and logs the real reason", async () => {
    const text = await anywhere(failing(table));
    expect(text).not.toContain(PG_MESSAGE);
    expect(text).not.toMatch(DB_WORDS);
    // Unquoted fragments: console.error escapes the quotes in relation "x".
    expect(logged.join("\n")).toContain("does not exist");
    expect(logged.join("\n")).toContain(table);
  });
});

describe("every table readable and genuinely EMPTY", () => {
  it("prints every ordinary empty state", async () => {
    const text = await seen();
    for (const copy of ALL_COPIES) expect(text).toContain(copy);
  });

  it("raises no refusal, no banner and none of the load-fault palette", async () => {
    const text = await anywhere();
    expect(text).not.toContain(REFUSAL);
    expect(text).not.toContain(NOT_A_CLAIM);
    expect(text).not.toContain(BANNER);
    expect(text).not.toContain(AMBER_FAULT);
    expect(text).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });

  it("still says the true things an empty record says", async () => {
    const text = await seen();
    expect(text).toContain("Nothing due — this member is all caught up.");
    expect(text).toContain("No documents on file for this member yet.");
    expect(text).toContain("No recorded activity for this member.");
  });

  it("hands no table a loadError, so all sixteen say the ordinary thing", async () => {
    const tables = dataTableProps(await render());
    expect(tables).toHaveLength(16);
    for (const props of tables) {
      expect(props.loadError, `${String(props.empty)} was refused`).toBeNull();
    }
  });

  it("prints each table's ordinary empty state with none of the fault palette", async () => {
    for (const props of dataTableProps(await render())) {
      const printed = await deepCollapsedStrictAsync(DataTable(props as never));
      expect(printed).toContain(props.empty as string);
      expect(printed).not.toContain(AMBER_FAULT);
    }
  });

  it("logs nothing, because nothing failed", async () => {
    await render();
    expect(logged).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE 404. A missing member and an unreadable one are not the same member.
// ═══════════════════════════════════════════════════════════════════════════

describe("the profiles read", () => {
  it("does NOT 404 when the read failed — it says the record could not be read", async () => {
    const tree = await render(failing("profiles"));
    const text = await deepCollapsedStrictAsync(tree);
    expect(text).toContain("This member's record could not be read just now");
    expect(text).toContain("not a statement that there is no such member");
    expect(text).toContain(AMBER_FAULT);
  });

  it("renders none of the record's sections over a profile it could not read", async () => {
    const text = await anywhere(failing("profiles"));
    expect(text).not.toContain("Client Cockpit");
    expect(text).not.toContain("No certifications issued.");
    expect(text).not.toMatch(DB_WORDS);
  });

  it("stops at the one read, rather than asking twenty more questions about it", async () => {
    active = client(failing("profiles"));
    await (AdminMemberPage as unknown as AdminPage)({ params: { id: MEMBER_ID } });
    expect(active.callsFor("certifications")).toHaveLength(0);
    expect(active.callsFor("payments")).toHaveLength(0);
  });

  it("STILL 404s when the member genuinely does not exist", async () => {
    // The over-firing twin. maybeSingle() answers `data: null, error: null` for
    // zero rows, and that is a real 404 — the fix must not turn it into a
    // "could not be read" page for an id nobody has.
    await expect(render(() => ({ data: null }))).rejects.toThrow(NOT_FOUND);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE VIEWER'S OWN ROLE. The one read that is not about this member.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The page reads `profiles` twice — the member, then the signed-in admin's own
 * role — and the fake resolves per (table, op), so the two are separated by
 * call order. The order is the page's declaration order (member first, viewer
 * second); if that ever changes, these two tests fail rather than quietly
 * measure the wrong read.
 */
function viewerRoleResolve(viewer: QueryResult): Resolve {
  let profileReads = 0;
  return (table) => {
    if (table !== "profiles") return {};
    profileReads += 1;
    return profileReads === 1 ? { data: PROFILE_ROW } : viewer;
  };
}

describe("the signed-in admin's own role", () => {
  it("says the access level could not be read, rather than hiding the section", async () => {
    const text = await seen(viewerRoleResolve({ error: dbError() }));
    expect(text).toContain("Your own access level could not be read just now");
    expect(text).toContain("not a statement that your account may not change roles");
    expect(text).toContain("Role management");
  });

  it("keeps the gate CLOSED all the same", async () => {
    // Fail-closed is right for an authorization boundary; only the sentence
    // changes. The role control itself must not appear.
    const text = await anywhere(viewerRoleResolve({ error: dbError() }));
    expect(text).not.toContain("Change portal role");
  });

  it("says nothing of the sort for an ordinary admin whose role read fine", async () => {
    // The over-firing twin: a non-superadmin is not a read failure.
    const text = await anywhere(viewerRoleResolve({ data: { portal_role: "staff" } }));
    expect(text).not.toContain("Your own access level could not be read");
    expect(text).not.toContain("Role management");
    expect(text).not.toContain(BANNER);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE CEU CARD. Numerator and denominator fail separately.
// ═══════════════════════════════════════════════════════════════════════════

const withCeuData: Resolve = (table) => {
  if (table === "profiles") return { data: PROFILE_ROW };
  if (table === "certifications") return { data: [ACTIVE_CERT] };
  if (table === "ceu_records") return { data: CEU_RECORDS };
  if (table === "cert_schedules") return { data: [PUBLISHED_ROW] };
  return {};
};

describe("the CEU card when the member's HOURS could not be read", () => {
  const resolve: Resolve = (t, op) =>
    t === "ceu_records" ? { error: dbError() } : withCeuData(t, op);

  it("dashes every numerator instead of reporting zero hours", async () => {
    const text = await seen(resolve);
    for (const tile of CEU_TILES) {
      expect(text).toContain(`— / ${tile.required}`);
      expect(text).not.toContain(`0 / ${tile.required}`);
    }
  });

  it("names no figure it did not read", async () => {
    const text = await anywhere(resolve);
    for (const tile of CEU_TILES) expect(text).not.toContain(`${tile.earned} / ${tile.required}`);
  });

  it("badges the card unreadable, in the repo's amber load-fault palette", async () => {
    const text = await seen(resolve);
    expect(text).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(text).toContain(AMBER_FAULT);
  });

  it("does not score the renewal either way", async () => {
    const text = await anywhere(resolve);
    expect(text).not.toContain("Not yet compliant");
    expect(text).not.toMatch(/\bCompliant\b/);
  });

  it("says what happened, in a staff-voiced note about the HOURS", async () => {
    const text = await seen(resolve);
    expect(text).toContain(ADMIN_CEU_HOURS_UNREADABLE_NOTE.replace(/\s+/g, " "));
    // And not the requirement's note: the requirement read fine here.
    expect(text).not.toContain(REQUIREMENT_UNAVAILABLE_STAFF_NOTE.replace(/\s+/g, " "));
  });

  it("does not claim ABCAC published nothing", async () => {
    const text = await anywhere(resolve);
    expect(text).not.toContain(REQUIREMENT_UNSET_LABEL);
    expect(text).not.toContain("/admin/schedules");
  });
});

describe("the CEU card when the member's hours are genuinely zero", () => {
  // The over-firing twin: an EMPTY ceu_records against a PUBLISHED requirement
  // is a real finding — "0 / 41", not yet compliant — and staff act on it.
  const resolve: Resolve = (t, op) =>
    t === "ceu_records" ? { data: [] } : withCeuData(t, op);

  it("still prints the zero against the published figure", async () => {
    const text = await seen(resolve);
    for (const tile of CEU_TILES) expect(text).toContain(`0 / ${tile.required}`);
  });

  it("still scores the renewal", async () => {
    expect(await seen(resolve)).toContain("Not yet compliant");
  });

  it("raises no refusal about the hours", async () => {
    const text = await anywhere(resolve);
    expect(text).not.toContain(ADMIN_CEU_HOURS_UNREADABLE_NOTE.replace(/\s+/g, " "));
    expect(text).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});

describe("the CEU denominator when the CREDENTIAL could not be read", () => {
  // The other half of the same claim: with `certifications` unreadable the page
  // does not know WHICH credential's figures to look up, and
  // findScheduleFor(schedules, null) returns undefined — downstream that is
  // byte-for-byte "ABCAC has published nothing".
  const resolve: Resolve = (t, op) =>
    t === "certifications" ? { error: dbError() } : withCeuData(t, op);

  it("dashes the denominators and never says the requirement is not set", async () => {
    const text = await seen(resolve);
    for (const tile of CEU_TILES) expect(text).toContain(`${tile.earned} / —`);
    expect(await anywhere(resolve)).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("prints the staff note and does not send anybody to retype the schedule", async () => {
    const text = await seen(resolve);
    expect(text).toContain(REQUIREMENT_UNAVAILABLE_STAFF_NOTE.replace(/\s+/g, " "));
    expect(await anywhere(resolve)).not.toContain("/admin/schedules");
  });

  it("keeps the member's own hours, which read fine", async () => {
    const text = await seen(resolve);
    for (const tile of CEU_TILES) expect(text).toContain(String(tile.earned));
  });
});

describe("a credential genuinely absent, with the requirement published", () => {
  // The over-firing twin for the branch above: an EMPTY certifications table is
  // not an unreadable one, and the ordinary unset path must still run.
  const resolve: Resolve = (t, op) =>
    t === "certifications" ? { data: [] } : withCeuData(t, op);

  it("takes the ordinary 'not set' path, with no refusal anywhere", async () => {
    const seenText = await seen(resolve);
    const allText = await anywhere(resolve);
    expect(seenText).toContain(REQUIREMENT_UNSET_LABEL);
    expect(allText).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(allText).not.toContain(REQUIREMENT_UNAVAILABLE_STAFF_NOTE.replace(/\s+/g, " "));
    expect(allText).not.toContain(AMBER_FAULT);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE PANELS WHOSE EMPTY STATE IS A SENTENCE, NOT A ROW.
// ═══════════════════════════════════════════════════════════════════════════

describe("what's due", () => {
  it("refuses to say the member is all caught up over an unreadable read", async () => {
    const text = await anywhere(failing("document_requests"));
    expect(text).not.toContain("Nothing due — this member is all caught up.");
    expect(await seen(failing("document_requests"))).toContain(REFUSAL);
  });

  it("still says it when all four of its reads answered and found nothing", async () => {
    expect(await seen()).toContain("Nothing due — this member is all caught up.");
  });
});

describe("the member's guided plan", () => {
  it("is withheld rather than restarted from step one", async () => {
    const text = await anywhere(failing("applications"));
    expect(text).not.toContain("Submit your certification application");
    expect(await seen(failing("applications"))).toContain(REFUSAL);
  });

  it("is still shown for a member whose tables are simply empty", async () => {
    const text = await seen();
    expect(text).toContain("Submit your certification application");
    expect(text).toContain("Complete your profile");
  });
});

describe("the member's own messages and invoices mirrors", () => {
  it("withhold the mirror rather than showing an empty conversation", async () => {
    const text = await anywhere(failing("messages"));
    expect(text).not.toContain("No messages yet. Messages between this member and ABCAC");
  });

  it("withhold the money panel when either of its two reads failed", async () => {
    for (const table of ["invoices", "payments"]) {
      const text = await anywhere(failing(table));
      expect(text).not.toContain("No invoices yet. Any charges issued by ABCAC");
      expect(text).not.toContain("Total paid");
    }
  });

  it("show both mirrors for a member with nothing in them", async () => {
    const text = await seen();
    expect(text).toContain("No messages yet. Messages between this member and ABCAC");
    expect(text).toContain("No invoices yet. Any charges issued by ABCAC");
  });
});

describe("the payments section's description", () => {
  it("does not promise that every unaccounted row is labelled", async () => {
    const text = await anywhere(failing("payments"));
    expect(text).not.toContain("Every payment row on this member's record.");
    expect(await seen(failing("payments"))).toContain(REFUSAL);
  });

  it("keeps the ordinary description when the read answered", async () => {
    expect(await seen()).toContain("Every payment row on this member's record.");
  });
});

describe("the cert-manage panel, whose empty state is only a sentence", () => {
  it("is replaced, because its [] renders a claim and no controls", async () => {
    const text = await anywhere(failing("certifications"));
    expect(text).not.toContain("This member has no certifications yet.");
  });

  it("is kept for a member who genuinely holds none", async () => {
    expect(await seen()).toContain("This member has no certifications yet.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. THE ONE-CLICK ISSUE SHORTCUT. A duplicate credential, written from a
//    read that never answered.
// ═══════════════════════════════════════════════════════════════════════════

describe("the Issue shortcut for an approved application", () => {
  /**
   * ASSERTED ON THE PROP, DELIBERATELY. `pendingApplications` reaches a client
   * component and can never be rendered in a node environment, so there is no
   * printed text to pin. The element is found by identity and its prop read —
   * which is the honest form of this assertion, not an accident.
   */
  const pending = async (resolve: Resolve) => {
    const hit = findElement(await render(resolve), IssueCertForm);
    expect(hit, "IssueCertForm is no longer on the page").toBeTruthy();
    return hit!.props.pendingApplications as unknown[];
  };

  it("is withheld when certifications could not be read", async () => {
    // issuedApplicationIds is a set DIFFERENCE: an unreadable certifications
    // table empties it, and every approved application then looks un-issued.
    const resolve: Resolve = (t) => {
      if (t === "profiles") return { data: PROFILE_ROW };
      if (t === "applications") return { data: [APPROVED_APP] };
      if (t === "certifications") return { error: dbError() };
      return {};
    };
    expect(await pending(resolve)).toEqual([]);
  });

  it("is withheld when the applications read itself failed", async () => {
    expect(await pending(failing("applications"))).toEqual([]);
  });

  it("is still offered when both reads answered", async () => {
    // The over-firing twin: this shortcut is the point of the form.
    const resolve: Resolve = (t) => {
      if (t === "profiles") return { data: PROFILE_ROW };
      if (t === "applications") return { data: [APPROVED_APP] };
      if (t === "certifications") return { data: [] };
      return {};
    };
    const offered = await pending(resolve);
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatchObject({ id: APPROVED_APP.id, certType: "CAC" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. THE BANNER, and more than one failure at a time.
// ═══════════════════════════════════════════════════════════════════════════

describe("more than one read failing", () => {
  const twoDown: Resolve = (t) =>
    t === "profiles"
      ? { data: PROFILE_ROW }
      : t === "payments" || t === "ceu_records"
        ? { error: dbError() }
        : {};

  it("names both surfaces in one banner", async () => {
    const text = await seen(twoDown);
    expect(text).toContain(BANNER);
    expect(text).toContain(surfaceLabel("payments"));
    expect(text).toContain(surfaceLabel("ceu_records"));
  });

  it("logs both reasons, naming each table, and prints neither", async () => {
    const text = await anywhere(twoDown);
    expect(logged.filter((l) => l.includes("payments"))).not.toHaveLength(0);
    expect(logged.filter((l) => l.includes("ceu_records"))).not.toHaveLength(0);
    expect(text).not.toMatch(DB_WORDS);
  });

  it("still refuses each section separately", async () => {
    const text = await anywhere(twoDown);
    expect(text).not.toContain("No payments recorded.");
    expect(text).not.toContain("No CEU records.");
    expect(text).toContain("No invoices.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. THE HELPER, as a pure function.
// ═══════════════════════════════════════════════════════════════════════════

const thenable = <T,>(result: T): PromiseLike<T> => ({
  then: (onF: (v: T) => unknown) => Promise.resolve(result).then(onF),
}) as PromiseLike<T>;

describe("safeListWithStatus", () => {
  it("reports a failed read as unreadable, with [] rows and never null", async () => {
    const read = await safeListWithStatus(
      thenable({ data: null, error: dbError() }),
      "certifications",
      "test",
    );
    expect(read.rows).toEqual([]);
    expect(read.unreadable).toEqual(["certifications"]);
    expect(read.readFailed).toBe(true);
    expect(logged.join("\n")).toContain("does not exist");
  });

  it("reports an EMPTY readable table as readable", async () => {
    const read = await safeListWithStatus(thenable({ data: [], error: null }), "invoices", "test");
    expect(read.rows).toEqual([]);
    expect(read.unreadable).toEqual([]);
    expect(read.readFailed).toBe(false);
    expect(logged).toEqual([]);
  });

  it("carries `unreadable` on every answer, so a caller cannot overlook it", async () => {
    const read = await safeListWithStatus(thenable({ data: [{ id: "x" }], error: null }), "k", "t");
    expect(Array.isArray(read.unreadable)).toBe(true);
    expect(read.rows).toEqual([{ id: "x" }]);
  });

  it("treats a transport throw as unreadable too", async () => {
    const rejected = (async () => {
      throw new Error("socket hang up");
    })() as unknown as PromiseLike<{ data: unknown; error: unknown }>;
    const read = await safeListWithStatus<unknown>(rejected, "messages", "test");
    expect(read.unreadable).toEqual(["messages"]);
    expect(logged.join("\n")).toContain("socket hang up");
  });
});

describe("safeRowWithStatus", () => {
  it("separates zero rows from a failed read", async () => {
    const missing = await safeRowWithStatus(thenable({ data: null, error: null }), "p", "t");
    expect(missing.row).toBeNull();
    expect(missing.readFailed).toBe(false);
    expect(missing.unreadable).toEqual([]);

    const broken = await safeRowWithStatus(thenable({ data: null, error: dbError() }), "p", "t");
    expect(broken.row).toBeNull();
    expect(broken.readFailed).toBe(true);
    expect(broken.unreadable).toEqual(["p"]);
  });
});

describe("mergeUnreadable / unreadableNotice / unreadableBanner", () => {
  it("merges in declaration order, without repeats", () => {
    expect(
      mergeUnreadable(
        { unreadable: [] },
        { unreadable: ["certifications"] },
        { unreadable: ["payments"] },
        { unreadable: ["certifications"] },
      ),
    ).toEqual(["certifications", "payments"]);
  });

  it("is [] — never undefined — when every read answered", () => {
    const merged = mergeUnreadable({ unreadable: [] }, { unreadable: [] });
    expect(merged).toEqual([]);
    expect(unreadableNotice(merged, "certifications")).toBeNull();
    expect(unreadableBanner(merged)).toBeNull();
    expect(emptyStateText(merged, "invoices", "No invoices.")).toBe("No invoices.");
  });

  it("fires only for the surfaces a section actually needs", () => {
    const unreadable = ["payments"];
    expect(unreadableNotice(unreadable, "invoices")).toBeNull();
    expect(unreadableNotice(unreadable, ["invoices", "payments"])).toContain(REFUSAL);
    expect(emptyStateText(unreadable, "invoices", "No invoices.")).toBe("No invoices.");
    expect(emptyStateText(unreadable, "payments", "No payments recorded.")).toContain(REFUSAL);
  });

  it("names surfaces in staff English, never a raw error", () => {
    const sentence = unreadableSentence(["ceu_records", "payments"]);
    expect(sentence).toContain("CEU records");
    expect(sentence).toContain("payments");
    expect(sentence).toContain(NOT_A_CLAIM);
    expect(sentence).not.toMatch(DB_WORDS);
    expect(unreadableBanner(["cert_schedules"])).toContain("the renewal requirement");
  });

  it("has a label for every surface key the page uses", () => {
    const keys = Array.from(
      pageSource().matchAll(/safeListWithStatus(?:<any>)?\([\s\S]{0,400}?"([a-z_:]+)",\s*READ_CONTEXT/g),
      (m) => m[1],
    );
    expect(keys.length).toBeGreaterThanOrEqual(18);
    for (const key of keys) expect(SURFACE_LABELS[key], `no label for ${key}`).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 9. THE MECHANISM. Every read bound, none swallowed.
// ═══════════════════════════════════════════════════════════════════════════

describe("the page binds every read's error", () => {
  it("has one with-status reader per `.from(` on the page", () => {
    const source = pageSource();
    const froms = (source.match(/\.from\(/g) ?? []).length;
    const readers =
      (source.match(/safeListWithStatus(?:<any>)?\(/g) ?? []).length +
      (source.match(/safeRowWithStatus<any>\(/g) ?? []).length;
    expect(froms).toBe(21);
    expect(readers).toBe(froms);
  });

  it("keeps none of the swallowing helpers it used to carry", () => {
    const source = pageSource();
    expect(source).not.toMatch(/async function safeList\b/);
    expect(source).not.toMatch(/async function safeOne\b/);
    expect(source).not.toMatch(/\bsafeList\(/);
    expect(source).not.toMatch(/\bsafeOne\(/);
  });

  it("destructures no `data` without its `error`", () => {
    // `const { data } = await sb.from(...)` is the whole defect in one line.
    expect(pageSource()).not.toMatch(/const \{ data \} = await/);
    expect(pageSource()).not.toMatch(/const \{ data:/);
  });

  it("carries `unreadable` as a string[] built from the reads themselves", () => {
    const source = pageSource();
    expect(source).toContain("const unreadable: string[] = mergeUnreadable(");
    const args = source
      .slice(source.indexOf("mergeUnreadable("))
      .split(")")[0]
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);
    // One argument per read on the page, the profile and the viewer included.
    expect(args).toHaveLength(21);
    for (const arg of args) expect(arg).toMatch(/Read$/);
  });

  it("still reads cert_schedules the way the sibling suites pin it", () => {
    // #234's signal, unchanged: the flag comes from the bound error, never
    // from the table being empty.
    const source = pageSource();
    expect(source).toContain("const schedulesUnavailable = schedulesRead.readFailed;");
    expect(source).toMatch(/safeListWithStatus\(\s*sb\s*\.from\("cert_schedules"\)/);
    expect(source).toContain(CERT_SCHEDULE_SELECT ? "CERT_SCHEDULE_SELECT" : "");
  });
});
