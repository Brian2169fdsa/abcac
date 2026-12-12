// ABCAC — every column the admin console names must exist in the database.
//
// ── The bug class this exists for ───────────────────────────────────────────
// A Supabase query names its columns in a STRING:
//
//   sb.from("documents").select("id, reviewed_at").order("created_at")
//
// TypeScript sees string literals and is satisfied. `next lint` is satisfied.
// `next build` compiles it. Then PostgREST answers
//
//   400  column documents.created_at does not exist
//
// and the page renders an empty table — or, where the handler throws, a stack
// trace in front of whoever opened it. Nothing in the toolchain can catch this,
// because nothing in the toolchain knows what the database looks like.
//
// So this test reads the schema out of supabase/migrations/ (the files the
// owner actually applies) and checks every `.select()`, `.eq()`, `.order()`,
// `.in()`, `.or()`, `.insert()` and `.update()` in the admin console against
// it. A rename that updates the migration but misses a query, or a query
// written against a column that was never added, fails here.
//
// ── The second half: ambiguous embeds ───────────────────────────────────────
// PostgREST resolves `select=*,profiles(first_name)` by finding ONE foreign key
// between the two tables. When a later migration adds a SECOND one it refuses
// the whole query (PGRST201) and `data` comes back null. Queries that were
// correct when written break with no edit, somewhere else in the tree:
//
//   reciprocity_requests.reviewed_by   → migration 017
//   certifications.revoked_by          → migration 062
//   testing_requests.*_by              → migration 059
//
// That is how /admin's expiring panel and the Requests page's reciprocity card
// came to render empty. The second describe block below fails on any bare embed
// of a table the parent has two foreign keys into, so the next migration that
// adds a reviewer column breaks a test instead of a screen.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import { loadSchema, resolveEmbed } from "./helpers/db-schema";
import {
  extractQueries,
  parseLogicalFilter,
  parseSelectList,
  type Query,
} from "./helpers/supabase-queries";
import { PROFILE_EMBEDS } from "@/lib/profile-embed";

const ROOT = path.join(__dirname, "..");

/**
 * What gets scanned.
 *
 * It started as the admin route tree, the admin components and the admin API
 * routes — and missed a real one: `src/lib/admin-analytics.ts` selected
 * `created_at` from `ceu_records`, which has `submitted_at` and has never had a
 * `created_at`. The whole select 400s, so every CEU trend on the AI Agent
 * workspace read zero. It sat outside the scan because the query lives in a
 * shared library module, not in a page.
 *
 * So the scan is the whole application now. A query is checkable wherever it
 * is written, the parse is cheap, and the alternative is a list of directories
 * that has to be remembered every time a query moves into a helper.
 */
const SCANNED_ROOTS = [
  "src/app",
  "src/components",
  "src/lib",
];

function walk(dir: string): string[] {
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const FILES = SCANNED_ROOTS.flatMap((rel) => {
  const dir = path.join(ROOT, rel);
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  return walk(dir);
}).sort();

const relative = (file: string) => file.replace(`${ROOT}/`, "");

const QUERIES: Query[] = FILES.flatMap((file) => extractQueries(file));

// ---------------------------------------------------------------------------

describe("the scan itself reaches the console", () => {
  it("found the admin sources", () => {
    // A refactor that moves the code must move this list, not silently reduce
    // the test to checking nothing.
    expect(FILES.length).toBeGreaterThan(250);
  });

  it("found the queries in them", () => {
    expect(QUERIES.length).toBeGreaterThan(400);
  });

  it("parsed a schema worth checking against", () => {
    const schema = loadSchema();
    expect(schema.tables.size).toBeGreaterThan(30);
    // Spot-check the parser against columns and a view that are unmistakably
    // in the migrations, so a parser that silently reads nothing cannot make
    // every assertion below pass by vacuity.
    expect(schema.tables.get("profiles")).toContain("account_status");
    expect(schema.tables.get("documents")).toContain("uploaded_at");
    expect(schema.tables.get("certifications")).toContain("revoked_by");
    expect(schema.tables.get("cert_renewal_candidates_v")).toContain("days_until_due");
    // …and against a column that does NOT exist, so "contains everything" is
    // not how it passes either. `documents` tracks time via uploaded_at.
    expect(schema.tables.get("documents")).not.toContain("created_at");
  });
});

// ---------------------------------------------------------------------------

describe("every table the admin console queries exists in supabase/migrations", () => {
  it("names no unknown table", () => {
    const schema = loadSchema();
    const unknown = QUERIES.filter((q) => !schema.tables.has(q.table)).map(
      (q) => `${relative(q.file)}:${q.line} → ${q.table}`,
    );
    expect([...new Set(unknown)].sort()).toEqual([]);
  });
});

describe("every column the admin console names exists on the table it names it on", () => {
  it("names no unknown column", () => {
    const schema = loadSchema();
    const problems: string[] = [];

    for (const query of QUERIES) {
      if (!schema.tables.has(query.table)) continue; // reported above
      for (const ref of query.columns) {
        // An embed may be named by the RELATION (`profiles(...)`) or by the
        // foreign-key COLUMN (`supervisor:supervisor_id(...)`, which is how the
        // member cockpit reads a supervision record's supervisor). Both are
        // valid PostgREST; resolveEmbed turns either into the real table.
        const target =
          ref.table === query.table ? query.table : resolveEmbed(query.table, ref.table);
        if (!target) {
          problems.push(
            `${relative(query.file)}:${ref.line} — ${query.table}.${ref.via}() embeds ` +
              `"${ref.table}", which is neither a table/view nor a foreign-key column of ` +
              `${query.table}`,
          );
          continue;
        }
        const columns = schema.tables.get(target);
        if (!columns) {
          problems.push(
            `${relative(query.file)}:${ref.line} — ${target} is not in supabase/migrations`,
          );
          continue;
        }
        if (!columns.has(ref.column)) {
          problems.push(
            `${relative(query.file)}:${ref.line} — ${target}.${ref.column} ` +
              `(via .${ref.via}()) is not in supabase/migrations`,
          );
        }
      }
    }

    // A failure here is a PostgREST 400 waiting to happen: either add the
    // column in a migration (075 or higher) or fix the query.
    expect([...new Set(problems)].sort()).toEqual([]);
  });
});

describe("no admin query hides its columns behind an expression", () => {
  it("resolves every select / filter / order argument to a literal", () => {
    // A computed `.select(buildColumns())` or `.eq(sortKey, v)` cannot be
    // checked, so it would be a hole in the test above. Shared select strings
    // are therefore written as named string constants (AUDIT_LOG_SELECT,
    // CERT_SCHEDULE_SELECT, …), which the extractor resolves. Insert/update
    // PAYLOADS are exempt: they are built from typed objects and spreads, and
    // their literal keys are still checked.
    const READ_METHODS = new Set([
      "select",
      "eq",
      "neq",
      "gt",
      "gte",
      "lt",
      "lte",
      "like",
      "ilike",
      "is",
      "in",
      "not",
      "order",
      "or",
      "and",
      "filter",
    ]);

    // Two filters are genuinely computed, each from a closed set that has its
    // own test. They are listed by file and method rather than waved through,
    // so a THIRD one fails here and has to be justified the same way.
    const ALLOWED = new Set([
      // .or(buildMemberSearchFilter(q)) — the filter grammar is built and
      // sanitized in src/lib/member-search.ts (tests/member-search.test.ts).
      "src/components/admin/admin-search.tsx — profiles.or()",
      // .eq(column, true) — `column` comes from the AUDIENCES map, whose two
      // values are checked against notification_preferences just below.
      "src/app/api/admin/announcements/route.ts — notification_preferences.eq()",
      // .or(buildMemberSearchFilter(q)) again — the AI agent's find_member uses
      // the same builder as the admin search page, on purpose.
      "src/lib/assistant/admin-tools.ts — profiles.or()",
      // .eq(column, value) over a literal list of three Stripe reference
      // columns, which are checked against `payments` just below.
      "src/app/api/stripe/webhook/route.ts — payments.eq()",
    ]);

    const opaque = QUERIES.flatMap((q) =>
      q.dynamic
        .filter((method) => READ_METHODS.has(method))
        .map((method) => ({
          key: `${relative(q.file)} — ${q.table}.${method}()`,
          where: `${relative(q.file)}:${q.line} — ${q.table}.${method}() is computed`,
        })),
    ).filter((entry) => !ALLOWED.has(entry.key));

    expect([...new Set(opaque.map((e) => e.where))].sort()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("no admin query leaves a profiles embed ambiguous", () => {
  /** table → the FK columns it has pointing at `target`. */
  function foreignKeysTo(table: string, target: string): string[] {
    const fks = loadSchema().references.get(table);
    if (!fks) return [];
    return [...fks.entries()].filter(([, t]) => t === target).map(([column]) => column);
  }

  it("hints the foreign key whenever the parent has two routes to the same table", () => {
    const problems: string[] = [];

    for (const query of QUERIES) {
      // Re-read the raw select text: the parsed refs have already had the
      // `!hint` stripped, so the hint has to be seen in the string.
      const selects = [...query.text.matchAll(/\.select\(\s*(["'`])((?:[^\\]|\\.)*?)\1/g)].map(
        (m) => m[2],
      );
      for (const select of selects) {
        for (const ref of parseSelectList(select, query.table)) {
          if (ref.table === query.table) continue; // not an embed
          const routes = foreignKeysTo(query.table, ref.table);
          if (routes.length < 2) continue;
          // Two or more FKs: the embed must name one, either as a constraint
          // (`profiles!x_member_id_fkey`) or as a column (`profiles:member_id`).
          const hinted = new RegExp(
            `(?:^|[\\s,(])(?:[a-z_]+\\s*:\\s*)?${ref.table}\\s*!|(?:^|[\\s,(])[a-z_]+\\s*:\\s*(?:${routes.join("|")})\\s*\\(`,
          ).test(select);
          if (!hinted) {
            problems.push(
              `${relative(query.file)}:${query.line} — ${query.table} has ` +
                `${routes.length} foreign keys into ${ref.table} (${routes.join(", ")}), ` +
                `so the bare \`${ref.table}(...)\` embed fails the WHOLE query (PGRST201). ` +
                `Use a hint from src/lib/profile-embed.ts.`,
            );
          }
        }
      }
    }

    expect([...new Set(problems)].sort()).toEqual([]);
  });

  it("the known two-FK tables really do have two routes into profiles", () => {
    // Guards the test above from the other direction: if one of these tables
    // ever loses its second FK, the assertion is no longer testing anything
    // and the hint constants are dead weight.
    for (const table of Object.keys(PROFILE_EMBEDS)) {
      expect(foreignKeysTo(table, "profiles").length, table).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("src/lib/profile-embed.ts names foreign keys that exist", () => {
  const migrations = readdirSync(path.join(ROOT, "supabase", "migrations"))
    .filter((name) => name.endsWith(".sql"))
    .map((name) => readFileSync(path.join(ROOT, "supabase", "migrations", name), "utf8"))
    .join("\n");

  for (const [table, embed] of Object.entries(PROFILE_EMBEDS)) {
    it(`${table}: the hinted constraint matches its declaration`, () => {
      const hint = /profiles!([a-z0-9_]+)\(/.exec(embed);
      expect(hint, `${embed} must carry a !constraint hint`).not.toBeNull();
      const constraint = hint![1];

      // Postgres names an unnamed inline FK `<table>_<column>_fkey`, so the
      // hint is only right while the column is still declared that way.
      const match = new RegExp(`^${table}_([a-z0-9_]+)_fkey$`).exec(constraint);
      expect(match, `${constraint} is not <${table}>_<column>_fkey`).not.toBeNull();
      const column = match![1];

      expect(loadSchema().references.get(table)?.get(column)).toBe("profiles");

      // And the declaration really is unnamed, i.e. Postgres generated the
      // default. A later migration that adds `CONSTRAINT <name> FOREIGN KEY`
      // for this column would change the generated name and break the hint.
      // A later migration that re-declares this FK under a DIFFERENT name
      // would silently break the hint. Scoped to this table: migration 065
      // re-creates notifications_member_id_fkey by name, and an unscoped
      // search matched that for every table.
      const renamed = new RegExp(
        `ALTER\\s+TABLE\\s+(?:public\\.)?${table}\\b[\\s\\S]{0,400}?` +
          `ADD\\s+CONSTRAINT\\s+(?!${constraint}\\b)\\S+\\s+FOREIGN\\s+KEY\\s*\\(\\s*${column}\\s*\\)`,
        "i",
      );
      expect(
        renamed.test(migrations),
        `${table}.${column} is given an FK name other than ${constraint}`,
      ).toBe(false);
    });
  }

  it("every embed projects only real profiles columns", () => {
    const profiles = loadSchema().tables.get("profiles")!;
    for (const [table, embed] of Object.entries(PROFILE_EMBEDS)) {
      const inner = /\(([^)]*)\)/.exec(embed)?.[1] ?? "";
      const columns = inner.split(",").map((c) => c.trim()).filter(Boolean);
      expect(columns.length, `${table} embed selects nothing`).toBeGreaterThan(0);
      for (const column of columns) {
        expect(profiles.has(column), `profiles.${column} (${table} embed)`).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe("the one computed admin filter still names real columns", () => {
  it("every announcement audience maps to a notification_preferences column", () => {
    // /api/admin/announcements does `.eq(column, true)` where `column` comes
    // from its AUDIENCES map, so the column names live in TypeScript rather
    // than in the query string and the scan above cannot see them. A renamed
    // opt-in column would make "Send Announcement" deliver to nobody — a
    // silent zero-recipient success, which is the worst shape of failure on
    // that page.
    const source = readFileSync(
      path.join(ROOT, "src/app/api/admin/announcements/route.ts"),
      "utf8",
    );
    const map = /const AUDIENCES[\s\S]*?=\s*\{([\s\S]*?)\n\};/.exec(source);
    expect(map, "AUDIENCES map not found — has the route been restructured?").not.toBeNull();

    const columns = [...map![1].matchAll(/column:\s*"([a-z_]+)"/g)].map((m) => m[1]);
    expect(columns.length).toBeGreaterThan(0);

    const prefs = loadSchema().tables.get("notification_preferences")!;
    for (const column of columns) {
      expect(prefs.has(column), `notification_preferences.${column}`).toBe(true);
    }
  });
});

describe("the other computed filters also name real columns", () => {
  it("the Stripe webhook's payment-lookup columns exist on payments", () => {
    // The webhook tries three Stripe references in turn, from a literal array,
    // so the column names are in TypeScript and the scan cannot read them. A
    // renamed reference column would make refund and dispute events silently
    // match no payment — the money would move in Stripe and the ledger would
    // not follow.
    const source = readFileSync(
      path.join(ROOT, "src/app/api/stripe/webhook/route.ts"),
      "utf8",
    );
    const block = /const attempts: Array<\[string, string\]> = \[\];([\s\S]*?)\n\s*for \(/.exec(
      source,
    );
    expect(block, "the attempts list has moved — re-point this test").not.toBeNull();
    const columns = [...block![1].matchAll(/push\(\["([a-z_]+)"/g)].map((m) => m[1]);
    expect(columns.length).toBe(3);

    const payments = loadSchema().tables.get("payments")!;
    for (const column of columns) {
      expect(payments.has(column), `payments.${column}`).toBe(true);
    }
  });

  it("buildMemberSearchFilter only ever names profiles columns", async () => {
    // Used by the admin search page AND the AI agent's find_member, so one
    // wrong column name there breaks member lookup in two places at once.
    const { buildMemberSearchFilter } = await import("@/lib/member-search");
    const filter = buildMemberSearchFilter("ada lovelace", { extraColumns: ["cert_number"] });
    expect(filter).toBeTruthy();

    const profiles = loadSchema().tables.get("profiles")!;
    const legacy = loadSchema().tables.get("legacy_members")!;
    for (const column of parseLogicalFilter(filter!)) {
      // `cert_number` is passed in by the legacy-roster page, which queries
      // legacy_members rather than profiles.
      expect(
        profiles.has(column) || legacy.has(column),
        `${column} is on neither profiles nor legacy_members`,
      ).toBe(true);
    }
  });
});
