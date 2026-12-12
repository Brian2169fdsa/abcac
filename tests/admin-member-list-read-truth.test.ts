// ABCAC — an empty admin member list is never allowed to mean two things.
//
// ── The class of defect ─────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query. It hands back `{ data: null, error }`
// and throws nothing, so
//
//     const { data } = await query;
//     const rows = data ?? [];
//
// discards the failure completely and an enclosing try/catch never sees it.
// `/admin/members` was written that way twice over: once for the directory
// itself and once for the certificate-issuing picker. On a refused or failed
// read of `profiles` both came back null, `rows` became `[]`, and the page
// rendered its empty state —
//
//     "No members match your filters."
//     "Try a different search term or clear the filters above."
//
// — to an administrator looking at a production roster of 288 real members.
// Nothing anywhere on the screen distinguished "the database refused the read"
// from "your search matched nobody", and the two call for opposite reactions:
// the first means stop and reload before acting, the second means try another
// term. The picker failed the same way, silently: "— Select member —" with no
// member in it, so a certification simply could not be issued and the screen
// did not say why.
//
// `/admin/compliance` carried the same swallow with a worse consequence. Its
// CEU read is `(ceusRes.data ?? [])`, and an empty array is not "this member
// earned no hours" — it is "the hours could not be read". The table scored
// every member against it and printed **Behind** for the entire roster: not a
// blank screen staff can see through, but a confident, fabricated
// non-compliance finding, on the screen renewal decisions are made from.
//
// ── What this file proves ──────────────────────────────────────────────────
//   1. A failed directory read prints the staff load sentence and NOT the
//      "no members match your filters" copy.
//   2. A read that succeeded and genuinely matched nobody still prints that
//      copy, and never the load sentence — the fix did not swap one lie for
//      another.
//   3. The picker's error is bound separately from the list's, so one failing
//      read cannot be reported as the other and neither can go unreported.
//   4. No Postgres text reaches a console screen, in either page.
//   5. /admin/compliance refuses to score anybody over a read it did not get,
//      and says so in place of "No members with active certifications found."
//
// There is no jsdom and no react-testing-library here (project rule): each
// page is an async server component, so it is invoked as the plain function it
// is and the element tree it RETURNS is walked for the strings it would print.
// The Supabase fake is local to this file on purpose — tests/helpers belongs to
// another change in flight.
//
// Every id, name and email below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The admin pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// ── The local fake ─────────────────────────────────────────────────────────

interface QueryResult {
  data: unknown;
  error: unknown;
  count?: number | null;
}

/**
 * A PostgREST query builder that answers a queued result per `.from()` call.
 *
 * Every filter/order method returns the chain, and the chain is thenable, so
 * `await sb.from(t).select(c).order(x).eq(a, b)` resolves exactly the way
 * supabase-js does — including the part that matters here: a FAILED query
 * resolves, it does not reject.
 */
function fakeClient(results: QueryResult[]) {
  const tables: string[] = [];
  let next = 0;
  const from = (table: string) => {
    tables.push(table);
    const result = results[next++] ?? { data: [], error: null };
    const chain: Record<string, unknown> = {
      then: (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject),
    };
    for (const method of ["select", "order", "or", "eq", "neq", "in", "not", "range", "limit", "gte", "lte"]) {
      chain[method] = () => chain;
    }
    return chain;
  };
  return { client: { from }, tables };
}

let active: ReturnType<typeof fakeClient>;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

import AdminMembers from "@/app/(admin)/admin/members/page";
import AdminCompliancePage from "@/app/(admin)/admin/compliance/page";
import { adminReadError } from "@/lib/admin-list-window";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";

// ── The sentinel ───────────────────────────────────────────────────────────
// A real PostgREST failure shape. Its `message` is the string that must never
// reach a console screen, distinctive enough that finding it can only mean a
// leak.
const PG_MESSAGE = 'permission denied for table profiles';
const dbError = () => ({
  code: "42501",
  message: PG_MESSAGE,
  details: "Failing statement: select * from profiles",
  hint: null,
});

/** Words only a database writes. */
const DB_WORDS = /permission denied|relation "|constraint|violates|PGRST|42501|Failing statement|postgres|supabase/i;

/** The copy that is true of a search that matched nobody and false of a failure. */
const FILTER_EMPTY = "No members match your filters.";

// ── Harness ────────────────────────────────────────────────────────────────

/**
 * Every string the returned element tree would print.
 *
 * A plain function component in the tree is INVOKED, because the sentence that
 * matters here is inside `MemberListTable` rather than on the page itself. A
 * client component cannot be: `useState` outside a renderer throws, and there
 * is no renderer in this project's test setup, so one that throws falls back to
 * having its props walked — which is all a `<IssueCertForm members={…} />` has
 * to contribute anyway.
 */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { type?: unknown; props?: Record<string, unknown> };
    if (typeof element.type === "function" && element.props) {
      try {
        printedStrings((element.type as (p: unknown) => unknown)(element.props), out, depth + 1);
      } catch {
        /* a client component — its props are walked below instead */
      }
    }
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

const textOf = (node: unknown) => printedStrings(node).join(" ");

let logged: string[] = [];
let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = [];
  spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const line = args.map(String).join(" ");
    // React's own "Invalid hook call" notice, from the client components the
    // harness tries to invoke. Keeping it out means `logged` holds the app's
    // log lines only, and an assertion about them cannot pass on React noise.
    if (line.includes("Invalid hook call")) return;
    logged.push(line);
  });
});
afterEach(() => spy.mockRestore());

/** Render /admin/members over queued results: [directory, picker]. */
async function members(results: QueryResult[]) {
  active = fakeClient(results);
  return textOf(await AdminMembers({ searchParams: Promise.resolve({}) }));
}

/** Two synthetic directory rows. */
const ROSTER = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    first_name: "Ada",
    last_name: "Placeholder",
    email: "ada@example.invalid",
    cert_status: "active",
    account_status: "approved",
    portal_role: "member",
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    first_name: "Bo",
    last_name: "Placeholder",
    email: "bo@example.invalid",
    cert_status: "active",
    account_status: "approved",
    portal_role: "member",
  },
];

// ── adminReadError, the pure part ──────────────────────────────────────────

describe("adminReadError", () => {
  it("is null for a read that came back, even an empty one", () => {
    expect(adminReadError({ error: null }, "ctx")).toBeNull();
    expect(adminReadError({ error: undefined }, "ctx")).toBeNull();
  });

  it("is the staff sentence for a read that failed", () => {
    expect(adminReadError({ error: dbError() }, "ctx")).toBe(ADMIN_LOAD_ERROR);
  });

  it("logs the provider's real words under the context and returns none of them", () => {
    const shown = adminReadError({ error: dbError() }, "admin/example:load");
    expect(logged.join(" ")).toContain(PG_MESSAGE);
    expect(logged.join(" ")).toContain("admin/example:load");
    expect(shown).not.toMatch(DB_WORDS);
  });

  it("takes a page's own wording in place of the generic sentence", () => {
    expect(adminReadError({ error: dbError() }, "ctx", "Could not read the roster.")).toBe(
      "Could not read the roster.",
    );
  });
});

// ── /admin/members ─────────────────────────────────────────────────────────

describe("/admin/members, when the directory read fails", () => {
  const failed = (): QueryResult[] => [
    { data: null, error: dbError() },
    { data: [], error: null },
  ];

  it("says the directory could not be read", async () => {
    const text = await members(failed());
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(text).toMatch(/could not be read/i);
  });

  it("does NOT print the sentence that belongs to a search matching nobody", async () => {
    // This is the whole defect. `data` was null, `rows` was [], and the table's
    // empty state told an administrator their filters matched nobody out of
    // 288 real members.
    expect(await members(failed())).not.toContain(FILTER_EMPTY);
  });

  it("does not invite staff to try a different search term over a failed read", async () => {
    expect(await members(failed())).not.toMatch(/different search term/i);
  });

  it("leaks no Postgres text to the screen, and logs it instead", async () => {
    const text = await members(failed());
    expect(text).not.toMatch(DB_WORDS);
    expect(logged.join(" ")).toContain(PG_MESSAGE);
    expect(logged.join(" ")).toContain("admin/members:list");
  });
});

describe("/admin/members, when the directory read succeeds", () => {
  it("still says the filters matched nobody for a genuinely empty result", async () => {
    // The fix must not swap one lie for the other: an empty read is a real and
    // useful state, and it keeps its own words.
    const text = await members([
      { data: [], error: null },
      { data: [], error: null },
    ]);
    expect(text).toContain(FILTER_EMPTY);
    expect(text).not.toContain(ADMIN_LOAD_ERROR);
  });

  it("lists the members it read", async () => {
    const text = await members([
      { data: ROSTER, error: null },
      { data: ROSTER, error: null },
    ]);
    expect(text).toContain("Ada Placeholder");
    expect(text).toContain("Bo Placeholder");
    expect(text).not.toContain(FILTER_EMPTY);
    expect(text).not.toContain(ADMIN_LOAD_ERROR);
  });
});

describe("/admin/members binds the picker's read separately from the list's", () => {
  it("reports a failed picker read even when the directory loaded", async () => {
    const text = await members([
      { data: ROSTER, error: null },
      { data: null, error: dbError() },
    ]);
    // The directory is intact, so it is still listed...
    expect(text).toContain("Ada Placeholder");
    // ...and the empty picker says why it is empty rather than offering no
    // member at all in silence.
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(logged.join(" ")).toContain("admin/members:picker");
    expect(text).not.toMatch(DB_WORDS);
  });

  it("reads the two from profiles in that order, so the log context is right", async () => {
    await members([
      { data: [], error: null },
      { data: null, error: dbError() },
    ]);
    expect(active.tables).toEqual(["profiles", "profiles"]);
    expect(logged.join(" ")).toContain("admin/members:picker");
    expect(logged.join(" ")).not.toContain("admin/members:list");
  });
});

// ── /admin/compliance ──────────────────────────────────────────────────────

describe("/admin/compliance scores nobody over a read it did not get", () => {
  /** Queue order: certifications, ceu_records, cert_schedules, profiles. */
  const CERTS = [{ member_id: ROSTER[0].id, cert_type: "LISAC", expiration_date: "2027-06-30" }];

  it("prints the load sentence instead of a compliance finding when the CEU read fails", async () => {
    // The fabricating case: an empty CEU array scored every member Behind.
    active = fakeClient([
      { data: CERTS, error: null },
      { data: null, error: dbError() },
      { data: [], error: null },
    ]);
    const text = textOf(await AdminCompliancePage());
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(text).toMatch(/Nobody has been scored/i);
    expect(text).not.toMatch(/\bBehind\b/);
    expect(text).not.toContain("No members with active certifications found.");
    expect(text).not.toMatch(DB_WORDS);
    expect(logged.join(" ")).toContain("admin/compliance:ceus");
  });

  it("says a failed certifications read is not a statement that nobody is certified", async () => {
    active = fakeClient([
      { data: null, error: dbError() },
      { data: [], error: null },
      { data: [], error: null },
    ]);
    const text = textOf(await AdminCompliancePage());
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(text).not.toContain("No members with active certifications found.");
    expect(logged.join(" ")).toContain("admin/compliance:certifications");
  });

  it("logs every failed read, not just the one whose sentence is shown", async () => {
    // A `??` chain over the three would short-circuit and leave the second and
    // third failures out of the server log — the only place anybody can see
    // what actually went wrong.
    active = fakeClient([
      { data: null, error: dbError() },
      { data: null, error: dbError() },
      { data: null, error: dbError() },
    ]);
    textOf(await AdminCompliancePage());
    const log = logged.join(" ");
    expect(log).toContain("admin/compliance:certifications");
    expect(log).toContain("admin/compliance:ceus");
    expect(log).toContain("admin/compliance:schedules");
  });

  it("keeps its own empty-state words when every read came back empty", async () => {
    active = fakeClient([
      { data: [], error: null },
      { data: [], error: null },
      { data: [], error: null },
    ]);
    const text = textOf(await AdminCompliancePage());
    expect(text).toContain("No members with active certifications found.");
    expect(text).not.toContain(ADMIN_LOAD_ERROR);
  });

  it("binds the profiles read it makes only once there is a certified member", async () => {
    active = fakeClient([
      { data: CERTS, error: null },
      { data: [], error: null },
      { data: [], error: null },
      { data: null, error: dbError() },
    ]);
    const text = textOf(await AdminCompliancePage());
    expect(active.tables).toEqual(["certifications", "ceu_records", "cert_schedules", "profiles"]);
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(logged.join(" ")).toContain("admin/compliance:profiles");
    expect(text).not.toMatch(DB_WORDS);
  });
});

// ── the source, so the shape cannot come back ──────────────────────────────

describe("neither page throws a read's error away any more", () => {
  const FIXED = [
    "src/app/(admin)/admin/members/page.tsx",
    "src/app/(admin)/admin/compliance/page.tsx",
  ];

  /** The file with its comments stripped, so the shape can be documented in one. */
  const codeOf = (rel: string) =>
    read(rel)
      .split("\n")
      .filter((line) => {
        const t = line.trim();
        return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      })
      .join("\n");

  for (const file of FIXED) {
    it(`${file} holds no \`const { data } = await\``, () => {
      // The exact shape that renders a database failure as an empty list.
      expect(codeOf(file), file).not.toMatch(/const \{ data[^}]*\} = await/);
    });

    it(`${file} binds every read through the shared helper`, () => {
      expect(read(file), file).toContain("adminReadError(");
    });

    it(`${file} names no time zone of its own`, () => {
      expect(read(file), file).not.toContain("toLocaleDateString");
      expect(read(file), file).not.toContain("America/Phoenix");
    });
  }

  it("the directory table keeps two distinguishable empty states", () => {
    const source = read("src/components/admin/member-list-table.tsx");
    expect(source).toContain("loadError");
    expect(source).toContain(FILTER_EMPTY);
  });
});
