// Contract for migration 078, in the style of tests/migration-065-contract.test.ts
// and tests/migration-076-contract.test.ts: the SQL *is* the fix, so the fix is
// pinned here rather than described in a doc.
//
// ── What 078 fixes ─────────────────────────────────────────────────────────
// `public.handle_new_user()` is the trigger on every new account: it creates
// the member's `profiles` row and their `notification_preferences` row from
// the auth metadata. It is SECURITY DEFINER, so its body runs with the
// privileges of the function's owner rather than the signing-up user's — and
// an unqualified name inside such a body resolves against whatever
// `search_path` the CALLING session has. A schema earlier on that path can
// shadow `profiles` or `notification_preferences`, and the shadowing object is
// then read or written with the owner's privileges. Supabase's own database
// linter reports this as `function_search_path_mutable`.
//
// It was the ONLY SECURITY DEFINER function in supabase/migrations/ that never
// pinned `search_path` — carried forward unchanged through 001 → 006 → 007 →
// 021. The second group below is the repo-wide guard that keeps it that way:
// it reads every migration, takes the LATEST definition of each SECURITY
// DEFINER function (CREATE OR REPLACE supersedes), and fails if any of them
// leaves the path open. That is the part that earns its keep after today.
//
// ── What 078 must NOT change ───────────────────────────────────────────────
// `ON CONFLICT (id) DO NOTHING` on the profiles insert. The 283 pre-created
// legacy accounts already hold a profiles row with account_status 'approved'.
// If signing up overwrote it, every one of those members would land back
// behind the approval gate at account_status 'pending'. That clause is load
// bearing for real people, and the third group pins it.
//
// No production database is touched by this test or by the migration.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");

/** A migration's SQL with every `--` comment blanked: prose must never parse as SQL. */
function sql(file: string): string {
  return readFileSync(path.join(MIGRATIONS, file), "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

const FILES = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const M021 = sql("021_signup_cert_numbers.sql");
const M078 = sql("078_handle_new_user_search_path.sql");

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE FIX ITSELF
// ═══════════════════════════════════════════════════════════════════════════

describe("the signup trigger's search_path", () => {
  it("021 left it open — this is the state 078 replaces", () => {
    expect(M021).toMatch(/CREATE OR REPLACE FUNCTION public\.handle_new_user\(\)/i);
    expect(M021).toMatch(/SECURITY DEFINER/i);
    expect(M021).not.toMatch(/SET\s+search_path/i);
  });

  it("078 redefines the same function and pins the path", () => {
    expect(M078).toMatch(/CREATE OR REPLACE FUNCTION public\.handle_new_user\(\)/i);
    expect(M078).toMatch(/SECURITY DEFINER/i);
    expect(M078).toMatch(/SET\s+search_path\s*=\s*public,\s*pg_temp/i);
  });

  it("names pg_temp last, so a temporary table cannot shadow a real one", () => {
    const clause = /SET\s+search_path\s*=\s*([^\n]+)/i.exec(M078)?.[1] ?? "";
    const parts = clause.split(",").map((p) => p.trim().replace(/;$/, ""));
    expect(parts[0]).toBe("public");
    expect(parts[parts.length - 1]).toBe("pg_temp");
  });

  it("is re-runnable: CREATE OR REPLACE on the function, and no table DDL", () => {
    expect(M078).not.toMatch(/\bDROP\b/i);
    expect(M078).not.toMatch(/ALTER TABLE/i);
    expect(M078).not.toMatch(/CREATE TABLE/i);
    expect(M078).not.toMatch(/\bDELETE FROM\b/i);
    expect(M078).not.toMatch(/\bTRUNCATE\b/i);
    // One statement: the function. Nothing else rides along.
    expect(M078.match(/CREATE OR REPLACE FUNCTION/gi) ?? []).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE REPO-WIDE GUARD
// ═══════════════════════════════════════════════════════════════════════════

type Definition = { file: string; name: string; definer: boolean; pinned: boolean };

/**
 * Every CREATE [OR REPLACE] FUNCTION in `text`, with whether it is SECURITY
 * DEFINER and whether it pins search_path.
 *
 * Both flags are read from the OPTION positions only — the header before the
 * `$$` body and the trailing clauses after it — never from inside the body.
 * Postgres accepts the options on either side, and this repo uses both styles:
 * 021 writes `$$ LANGUAGE plpgsql SECURITY DEFINER;` after the body, while 076
 * and 078 write the options in the header. A guard that read only the header
 * would not see 021 as SECURITY DEFINER at all and would pass it silently,
 * which is the one thing this guard exists to prevent. And a `SET search_path`
 * executed INSIDE a body is a per-call assignment, not the function's own
 * setting, so it must not satisfy the guard either.
 */
function definitionsIn(file: string, text: string): Definition[] {
  const out: Definition[] = [];
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const rest = text.slice(m.index);
    const open = /AS\s*(\$\w*\$)/i.exec(rest);
    let options: string;
    if (!open) {
      // No dollar-quoted body (an SQL-language one-liner): the whole statement
      // up to its terminating semicolon is options.
      const end = rest.indexOf(";");
      options = end === -1 ? rest : rest.slice(0, end);
    } else {
      const tag = open[1];
      const bodyStart = (open.index ?? 0) + open[0].length;
      const close = rest.indexOf(tag, bodyStart);
      const header = rest.slice(0, open.index);
      const afterBody = close === -1 ? "" : rest.slice(close + tag.length);
      const end = afterBody.indexOf(";");
      options = header + (end === -1 ? afterBody : afterBody.slice(0, end));
    }
    out.push({
      file,
      name: m[1],
      definer: /SECURITY\s+DEFINER/i.test(options),
      pinned: /SET\s+search_path/i.test(options),
    });
  }
  return out;
}

/** The last definition of each function name, in migration order. */
function latestDefinitions(): Map<string, Definition> {
  const latest = new Map<string, Definition>();
  for (const file of FILES) {
    for (const d of definitionsIn(file, sql(file))) latest.set(d.name, d);
  }
  return latest;
}

describe("no SECURITY DEFINER function leaves search_path open", () => {
  it("every one of them pins it, in its latest definition", () => {
    const open = [...latestDefinitions().values()]
      .filter((d) => d.definer && !d.pinned)
      .map((d) => `${d.name} (${d.file})`);
    expect(
      open,
      "A SECURITY DEFINER function runs with its owner's privileges, and an\n"
        + "unqualified name in its body resolves against the CALLER's search_path.\n"
        + "Add `SET search_path = public, pg_temp` to the function header in a new\n"
        + "numbered migration. Supabase's linter reports the same thing as\n"
        + "`function_search_path_mutable`.",
    ).toEqual([]);
  });

  it("the guard is not vacuous — it finds the functions at all", () => {
    const definers = [...latestDefinitions().values()].filter((d) => d.definer);
    // Fifty-plus today; the floor only guards against the parser silently
    // matching nothing after a syntax change in the migrations.
    expect(definers.length).toBeGreaterThan(30);
    expect(definers.some((d) => d.name === "public.handle_new_user")).toBe(true);
  });

  it("the guard would catch an unpinned definition, and does not count a per-call SET inside a body", () => {
    const unpinned = definitionsIn(
      "synthetic.sql",
      "CREATE OR REPLACE FUNCTION public.x() RETURNS TRIGGER AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql SECURITY DEFINER;",
    );
    expect(unpinned).toHaveLength(1);
    expect(unpinned[0]).toMatchObject({ definer: true, pinned: false });

    // A `SET search_path` executed inside the body lasts for the call and is
    // not the function's own setting, so it must not satisfy the guard.
    const inBody = definitionsIn(
      "synthetic.sql",
      "CREATE FUNCTION public.y() RETURNS void AS $$ BEGIN SET search_path = public; END; $$ LANGUAGE plpgsql SECURITY DEFINER;",
    );
    expect(inBody[0]).toMatchObject({ definer: true, pinned: false });

    const pinned = definitionsIn(
      "synthetic.sql",
      "CREATE OR REPLACE FUNCTION public.z() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN RETURN NEW; END; $$;",
    );
    expect(pinned[0]).toMatchObject({ definer: true, pinned: true });
  });

  it("reads 021's trailing options — the parser bug that would have hidden this defect", () => {
    // 021 writes `$$ LANGUAGE plpgsql SECURITY DEFINER;` AFTER the body. A
    // guard that looked only at the header would not see it as SECURITY
    // DEFINER at all, would have nothing to flag, and would have passed green
    // over the exact function it exists to catch. Pin that it is seen.
    const d = definitionsIn("021_signup_cert_numbers.sql", M021).find(
      (x) => x.name === "public.handle_new_user",
    );
    expect(d).toMatchObject({ definer: true, pinned: false });
  });

  it("takes the LATEST definition, so 021's unpinned handle_new_user is superseded", () => {
    const latest = latestDefinitions().get("public.handle_new_user");
    expect(latest?.file).toBe("078_handle_new_user_search_path.sql");
    expect(latest?.pinned).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE BEHAVIOUR THAT MUST NOT MOVE
// ═══════════════════════════════════════════════════════════════════════════

describe("078 changes the header and nothing else", () => {
  /** The function body between the $$ delimiters, whitespace-normalised. */
  function body(text: string): string {
    const m = /AS\s*\$\$([\s\S]*?)\$\$/i.exec(text);
    expect(m, "no $$-delimited body found").not.toBeNull();
    return (m?.[1] ?? "").replace(/\s+/g, " ").trim();
  }

  it("carries 021's body byte-for-byte once whitespace is normalised", () => {
    expect(body(M078)).toBe(body(M021));
  });

  it("still refuses to overwrite an existing profiles row", () => {
    // The 283 pre-created legacy accounts hold account_status 'approved'. If
    // signing up overwrote that row, every one of them would land back behind
    // the approval gate at 'pending'.
    expect(M078).toMatch(/ON CONFLICT \(id\) DO NOTHING/i);
    expect(M078).not.toMatch(/ON CONFLICT[^;]*DO UPDATE/i);
  });

  it("still creates the notification preferences row, idempotently", () => {
    expect(M078).toMatch(/INSERT INTO public\.notification_preferences \(member_id\)/i);
    expect(M078).toMatch(/ON CONFLICT \(member_id\) DO NOTHING/i);
  });

  it("still starts a self-registered account at 'pending', not 'approved'", () => {
    expect(M078).toMatch(/'pending'/);
    expect(M078).not.toMatch(/'approved'/);
  });

  it("still defaults cert_status to 'applying' when the metadata omits it", () => {
    expect(M078).toMatch(/COALESCE\(NEW\.raw_user_meta_data->>'cert_status',\s*'applying'\)/i);
  });

  it("copies the same seven metadata-derived columns, and no new one", () => {
    const columns = /INSERT INTO public\.profiles \(([\s\S]*?)\)/i.exec(M078)?.[1] ?? "";
    const names = columns.split(",").map((c) => c.trim()).filter(Boolean).sort();
    expect(names).toEqual([
      "account_status",
      "cert_status",
      "email",
      "first_name",
      "id",
      "last_name",
      "phone",
      "submitted_cert_numbers",
    ]);
  });

  it("writes no table other than profiles and notification_preferences", () => {
    const targets = [...M078.matchAll(/INSERT INTO\s+([\w.]+)/gi)].map((m) => m[1]).sort();
    expect(targets).toEqual(["public.notification_preferences", "public.profiles"]);
    expect(M078).not.toMatch(/\bUPDATE\s+public\./i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. WHAT THE OWNER ACTUALLY PASTES
// ═══════════════════════════════════════════════════════════════════════════
//
// The owner runs migrations by pasting APPLY-PENDING-MIGRATIONS.sql into the
// Supabase SQL editor. tests/migration-076-contract.test.ts requires the
// `BEGIN <name>` marker for every migration from 058 onward — presence only.
// Presence is not the whole contract: the block is what is actually run on
// production, so a block that has drifted from the file is SQL nobody
// reviewed. Same shape as the verbatim check in tests/testing-draft-truth.

describe("the owner's paste-in script carries 078 verbatim", () => {
  const CATALOGUE = readFileSync(path.join(ROOT, "APPLY-PENDING-MIGRATIONS.sql"), "utf8");
  const BEGIN = "-- BEGIN 078_handle_new_user_search_path.sql\n";
  const END = "-- --- END 078_handle_new_user_search_path.sql ---";

  it("is delimited by its own markers", () => {
    expect(CATALOGUE).toContain(BEGIN);
    expect(CATALOGUE).toContain(END);
    expect(CATALOGUE.indexOf(BEGIN)).toBeLessThan(CATALOGUE.indexOf(END));
  });

  it("carries every statement of the file, in order, byte for byte", () => {
    const block = CATALOGUE.slice(CATALOGUE.indexOf(BEGIN), CATALOGUE.indexOf(END));
    const raw = readFileSync(path.join(MIGRATIONS, "078_handle_new_user_search_path.sql"), "utf8");
    for (const line of raw.split("\n")) {
      if (/^\s*(--)?\s*$/.test(line)) continue;
      expect(block, `the catalogue block is missing: ${line.trim().slice(0, 70)}`).toContain(line);
    }
  });

  it("says in the catalogue that it is hardening and blocks nothing", () => {
    const block = CATALOGUE.slice(CATALOGUE.indexOf(BEGIN), CATALOGUE.indexOf(END));
    expect(block).toMatch(/hardening/i);
    expect(block).toMatch(/safe to re-run/i);
  });

  it("comes last, after the four migrations the member-facing flow needs", () => {
    for (const earlier of [
      "-- BEGIN 074_guard_duplicate_testing_payments.sql",
      "-- BEGIN 075_checkout_reservations.sql",
      "-- BEGIN 076_application_threads.sql",
      "-- BEGIN 077_testing_registration_drafts.sql",
    ]) {
      expect(CATALOGUE.indexOf(earlier), earlier).toBeGreaterThan(-1);
      expect(CATALOGUE.indexOf(earlier), earlier).toBeLessThan(CATALOGUE.indexOf(BEGIN));
    }
  });

  it("does not claim 078 has been applied to production", () => {
    // Nothing here has run it. The only honest statement is that it has not.
    const block = CATALOGUE.slice(CATALOGUE.indexOf(BEGIN), CATALOGUE.indexOf(END));
    expect(block).not.toMatch(/ALREADY APPLIED/i);
  });
});
