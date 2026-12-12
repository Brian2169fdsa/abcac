// ABCAC — the real Postgres schema, read out of supabase/migrations/.
//
// WHY THIS EXISTS. A Supabase query names its columns in a string:
//
//   .from("documents").select("id, reviewed_at").eq("status", "pending")
//
// TypeScript sees a string literal and is happy. PostgREST, asked for a column
// that does not exist, answers 400 `column documents.reviewed_at does not
// exist` — the page then renders empty, or the `throw` in the handler becomes a
// stack trace in front of a board member. Nothing in `tsc`, `next lint` or
// `next build` catches it, because nothing in the toolchain knows what the
// database looks like.
//
// So this module builds the schema from the migrations the owner actually
// applies, and `tests/admin-query-schema.test.ts` checks every admin query
// against it. It is a text parser, deliberately: there is no database to
// introspect in CI, and the migrations are the source of truth the owner runs.
//
// It understands the DDL shapes this repo uses and nothing more:
//   CREATE TABLE [IF NOT EXISTS] public.t (...)        — column list
//   ALTER TABLE public.t ADD COLUMN [IF NOT EXISTS] c  — one or many per stmt
//   ALTER TABLE public.t DROP COLUMN [IF EXISTS] c
//   ALTER TABLE public.t RENAME COLUMN a TO b
//   CREATE [OR REPLACE] VIEW public.v AS SELECT ...    — projected aliases
// A new shape that this cannot read shows up as a missing column, i.e. as a
// loud test failure rather than a silent pass.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "supabase", "migrations");

/** Migration filenames in apply order. */
export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/**
 * Strip `--` line comments and `/* *\/` block comments, and blank out string
 * literals so that prose or a quoted value can never parse as DDL.
 */
export function stripSql(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
      continue;
    }
    if (two === "/*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (sql[i] === "$" && sql.slice(i, i + 2) === "$$") {
      // Function body: keep it, it may contain DDL we care about.
      out += "$$";
      i += 2;
      continue;
    }
    if (sql[i] === "'") {
      // Replace the literal with an empty one, preserving statement shape.
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          j += 2;
          continue;
        }
        if (sql[j] === "'") break;
        j += 1;
      }
      out += "''";
      i = j + 1;
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

/** Split a parenthesised list on top-level commas. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of body) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/** Read the balanced parenthesised body starting at `open` (index of "("). */
function balanced(sql: string, open: number): { body: string; end: number } | null {
  if (sql[open] !== "(") return null;
  let depth = 0;
  for (let i = open; i < sql.length; i += 1) {
    if (sql[i] === "(") depth += 1;
    else if (sql[i] === ")") {
      depth -= 1;
      if (depth === 0) return { body: sql.slice(open + 1, i), end: i };
    }
  }
  return null;
}

const TABLE_CONSTRAINT_KEYWORDS = new Set([
  "primary",
  "unique",
  "check",
  "foreign",
  "constraint",
  "exclude",
  "like",
]);

const QUALIFIED = /(?:public\.)?"?([a-z_][a-z0-9_]*)"?/i;

function tableName(raw: string): string {
  const m = QUALIFIED.exec(raw.trim());
  return m ? m[1].toLowerCase() : raw.trim().toLowerCase();
}

/** The alias a view SELECT-list item projects, or null when it cannot be read. */
function viewAlias(item: string): string | null {
  const text = item.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const as = /\bAS\s+"?([a-z_][a-z0-9_]*)"?\s*$/i.exec(text);
  if (as) return as[1].toLowerCase();
  // No alias: a bare column, possibly qualified (c.cert_number).
  const bare = /^(?:[a-z_][a-z0-9_]*\.)?"?([a-z_][a-z0-9_]*)"?$/i.exec(text);
  if (bare) return bare[1].toLowerCase();
  return null;
}

export interface Schema {
  /** table/view name → set of column names. */
  tables: Map<string, Set<string>>;
  /** table/view name → the migration file that first created it. */
  createdIn: Map<string, string>;
  /**
   * table → (FK column → referenced table). PostgREST lets a select embed name
   * the foreign-key COLUMN instead of the table —
   * `select=*,supervisor_id(first_name)` on supervision_records — so resolving
   * an embed needs the FK map, not just the column list.
   */
  references: Map<string, Map<string, string>>;
}

let cached: Schema | null = null;

/** Parse every migration, in order, into the schema they produce. */
export function loadSchema(): Schema {
  if (cached) return cached;

  const tables = new Map<string, Set<string>>();
  const createdIn = new Map<string, string>();
  const references = new Map<string, Map<string, string>>();

  const addReference = (table: string, column: string, target: string) => {
    let fks = references.get(table);
    if (!fks) {
      fks = new Map<string, string>();
      references.set(table, fks);
    }
    fks.set(column, target);
  };

  const ensure = (name: string, file: string): Set<string> => {
    let cols = tables.get(name);
    if (!cols) {
      cols = new Set<string>();
      tables.set(name, cols);
      createdIn.set(name, file);
    }
    return cols;
  };

  for (const file of migrationFiles()) {
    const sql = stripSql(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));

    // ── CREATE TABLE ────────────────────────────────────────────────────────
    const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:public\.)?"?[a-z_][a-z0-9_]*"?)\s*\(/gi;
    for (let m = createRe.exec(sql); m; m = createRe.exec(sql)) {
      const open = m.index + m[0].length - 1;
      const block = balanced(sql, open);
      if (!block) continue;
      const name = tableName(m[1]);
      const cols = ensure(name, file);
      for (const item of splitTopLevel(block.body)) {
        const first = item.trim().split(/\s+/)[0]?.replace(/"/g, "").toLowerCase();
        if (!first) continue;
        if (TABLE_CONSTRAINT_KEYWORDS.has(first)) continue;
        if (!/^[a-z_][a-z0-9_]*$/.test(first)) continue;
        cols.add(first);
        const ref = /\bREFERENCES\s+((?:public\.)?"?[a-z_][a-z0-9_]*"?)/i.exec(item);
        if (ref) addReference(name, first, tableName(ref[1]));
      }
      createRe.lastIndex = block.end;
    }

    // ── ALTER TABLE ... (ADD|DROP|RENAME) COLUMN ───────────────────────────
    // One statement can carry several clauses, so take the whole statement.
    const alterRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:public\.)?"?[a-z_][a-z0-9_]*"?)([\s\S]*?);/gi;
    for (let m = alterRe.exec(sql); m; m = alterRe.exec(sql)) {
      const name = tableName(m[1]);
      const body = m[2];
      const cols = tables.get(name);
      if (!cols) continue; // ALTER of a table created outside these migrations.

      const addRe =
        /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?([^,;]*)/gi;
      for (let a = addRe.exec(body); a; a = addRe.exec(body)) {
        cols.add(a[1].toLowerCase());
        const ref = /\bREFERENCES\s+((?:public\.)?"?[a-z_][a-z0-9_]*"?)/i.exec(a[2] ?? "");
        if (ref) addReference(name, a[1].toLowerCase(), tableName(ref[1]));
      }

      const dropRe = /DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
      for (let d = dropRe.exec(body); d; d = dropRe.exec(body)) cols.delete(d[1].toLowerCase());

      const renameRe = /RENAME\s+COLUMN\s+"?([a-z_][a-z0-9_]*)"?\s+TO\s+"?([a-z_][a-z0-9_]*)"?/gi;
      for (let r = renameRe.exec(body); r; r = renameRe.exec(body)) {
        cols.delete(r[1].toLowerCase());
        cols.add(r[2].toLowerCase());
      }
    }

    // ── CREATE [OR REPLACE] VIEW ───────────────────────────────────────────
    const viewRe =
      /CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:public\.)?"?[a-z_][a-z0-9_]*"?)([\s\S]*?);/gi;
    for (let m = viewRe.exec(sql); m; m = viewRe.exec(sql)) {
      const name = tableName(m[1]);
      const cols = ensure(name, file);
      // The view's own projection is its last top-level SELECT list: take the
      // final `SELECT ... FROM` at paren depth 0 of the view body.
      const body = m[2];
      const projection = finalSelectList(body);
      if (!projection) continue;
      // A REPLACE redefines the view, so start from the new projection.
      cols.clear();
      for (const item of splitTopLevel(projection)) {
        const alias = viewAlias(item);
        if (alias) cols.add(alias);
      }
    }
  }

  cached = { tables, createdIn, references };
  return cached;
}

/**
 * The SELECT list of a view body's outermost SELECT — i.e. the one whose
 * `SELECT` sits at parenthesis depth 0 after any leading CTEs.
 */
function finalSelectList(body: string): string | null {
  let depth = 0;
  let selectAt = -1;
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "(") depth += 1;
    else if (body[i] === ")") depth -= 1;
    else if (depth === 0 && /^select\b/i.test(body.slice(i, i + 7))) {
      selectAt = i + 6;
    }
    if (selectAt !== -1 && depth === 0 && /^\s+from\b/i.test(body.slice(i, i + 6))) {
      return body.slice(selectAt, i);
    }
  }
  return null;
}

/** True when the parsed schema has this table or view. */
export function hasTable(table: string): boolean {
  return loadSchema().tables.has(table.toLowerCase());
}

/** True when the parsed schema has this column on this table or view. */
export function hasColumn(table: string, column: string): boolean {
  const cols = loadSchema().tables.get(table.toLowerCase());
  return Boolean(cols && cols.has(column.toLowerCase()));
}

/**
 * The table a `relation(...)` embed resolves to: the relation itself when it is
 * a table or view, otherwise the table its foreign-key column points at.
 * Returns null when it is neither — which is the bug worth catching.
 */
export function resolveEmbed(parent: string, relation: string): string | null {
  const schema = loadSchema();
  const name = relation.toLowerCase();
  if (schema.tables.has(name)) return name;
  const target = schema.references.get(parent.toLowerCase())?.get(name);
  return target ?? null;
}

/** The migration that first created a table or view (for "needs 0NN" reporting). */
export function createdInMigration(table: string): string | undefined {
  return loadSchema().createdIn.get(table.toLowerCase());
}
