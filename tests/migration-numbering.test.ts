import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
// Migration file numbering.
//
// Two chunks of work were developed on branches at the same time, each took the
// next free migration number, and both landed: main briefly carried
// 059_testing_azbbhe_and_exam_results.sql AND 059_limited_staff_role.sql. The
// owner applies these by hand, in order, so a duplicate number is a real
// hazard — one of the two silently looks "already applied".
//
// These tests fail on a duplicate prefix, so the collision is caught in CI on
// the second PR rather than discovered during a production apply. They also
// pin the header comment inside each file to its own filename, because a
// renumbered file whose header still names the old number sends the next
// reader looking for a migration that does not exist.
// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");

const files = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();

describe("supabase/migrations numbering", () => {
  it("has migration files to check", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("names every file <number>_<slug>.sql", () => {
    const bad = files.filter((name) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(name));
    expect(bad).toEqual([]);
  });

  it("uses each number exactly once", () => {
    const byNumber = new Map<string, string[]>();
    for (const name of files) {
      const number = name.slice(0, 3);
      byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
    }

    const duplicates = [...byNumber.entries()]
      .filter(([, names]) => names.length > 1)
      .map(([number, names]) => `${number}: ${names.join(", ")}`);

    // A failure here means two branches claimed the same number. Renumber the
    // one that merged second to the next free number — and update any prose in
    // src/ or tests/ that names the old number.
    expect(duplicates).toEqual([]);
  });

  it("never lets a file's own header name a different migration", () => {
    const mismatched: string[] = [];

    for (const name of files) {
      const sql = readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");
      // Only the first few lines: a header comment naming a .sql file.
      const header = sql.split("\n").slice(0, 8).join("\n");
      const named = header.match(/\b(\d{3}_[a-z0-9_]+\.sql)\b/);
      if (named && named[1] !== name) {
        mismatched.push(`${name} header says ${named[1]}`);
      }
    }

    expect(mismatched).toEqual([]);
  });
});
