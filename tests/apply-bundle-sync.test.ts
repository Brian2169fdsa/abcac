import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// docs/ship/apply-046-068.sql is what the owner pastes into the SQL Editor. It
// must carry every migration from 046 on, byte for byte and in order, inside
// one transaction. These are file checks only: nothing is executed.

const ROOT = join(__dirname, "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");
const BUNDLE = join(ROOT, "docs", "ship", "apply-046-068.sql");

const bundle = readFileSync(BUNDLE, "utf8");
const migrationFiles = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) >= 46)
  .sort();

describe("apply bundle", () => {
  it("is named for the newest migration, and the previous bundle is gone", () => {
    expect(migrationFiles.at(-1)?.slice(0, 3)).toBe("068");
    expect(migrationFiles).toHaveLength(23); // 046 … 068
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-064.sql"))).toBe(false);
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-065.sql"))).toBe(false);
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-066.sql"))).toBe(false);
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-067.sql"))).toBe(false);
  });

  it("embeds every migration from 046 on verbatim, in order, before COMMIT", () => {
    const commit = bundle.indexOf("\nCOMMIT;\n");
    expect(bundle.indexOf("\nBEGIN;\n")).toBeGreaterThan(0);
    expect(commit).toBeGreaterThan(0);
    let cursor = bundle.indexOf("\nBEGIN;\n");
    for (const file of migrationFiles) {
      const body = readFileSync(join(MIGRATIONS, file), "utf8").replace(/\n+$/, "");
      const at = bundle.indexOf(body, cursor);
      expect(at, `${file} is not in the bundle verbatim (or is out of order)`).toBeGreaterThan(-1);
      expect(at + body.length, `${file} is outside the transaction`).toBeLessThanOrEqual(commit);
      cursor = at + body.length;
    }
  });

  it("has a VERIFY query and a summary row for 065, 066, 067 and 068, with 31 OK rows expected", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    expect(verify).toContain("-- V10i. Reciprocity payment pin (065).");
    expect(verify).toMatch(/SELECT 27, '065: /);
    expect(verify).toContain("-- V10j. Delete guards let account clean-up through (066).");
    expect(verify).toMatch(/SELECT 28, '066: /);
    expect(verify).toContain("-- V10k. Durable rate limiting (067).");
    expect(verify).toMatch(/SELECT 30, '067: /);
    expect(verify).toContain("-- V10l. Application packets are locked in the database (068).");
    expect(verify).toMatch(/SELECT 31, '068: /);
    expect(verify).toContain("EXPECT: 31 rows with result = OK, then 7 rows with result = info.");
    expect(verify).toMatch(/SELECT 32, 'Launch population: approved accounts'/);
    expect(verify).toMatch(/SELECT 38, 'Rules from the original database/);
    expect(verify).not.toMatch(/SELECT 39, /);
    // Every summary row number from 1 to 38 appears exactly once.
    const numbers = Array.from(verify.matchAll(/^\s+SELECT (\d+), '/gm)).map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: 38 }, (_, i) => i + 1));
    // The header tells the owner which row is the last one.
    expect(bundle).toContain("row, 38, is not 0");
    expect(bundle).not.toContain("046–066");
    expect(bundle).not.toContain("apply-046-066");
    expect(bundle).not.toContain("046–067");
    expect(bundle).not.toContain("apply-046-067");
  });

  it("makes a skipped 064 unique index visible in the summary (row 29)", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    const row = verify.slice(verify.indexOf("  SELECT 29, '064: "), verify.indexOf("  SELECT 30, "));
    // OK only when the index exists …
    expect(row).toContain("uq_automation_runs_workflow_entity)', 'present',");
    expect(row).toContain("WHEN to_regclass('public.uq_automation_runs_workflow_entity') IS NOT NULL THEN 'present'");
    // … otherwise PROBLEM, with the number of duplicate pairs counted the way 064 counts them.
    expect(row).toContain("ELSE 'not created: ' ||");
    expect(row).toContain(
      "FROM public.automation_runs WHERE entity_id IS NOT NULL AND workflow <> ''invoice_generation'' GROUP BY workflow, entity_id HAVING count(*) > 1",
    );
    expect(row).toContain("duplicate (workflow, record) pair(s)");
    // The table is only named inside a string, so VERIFY cannot stop with
    // "relation does not exist" after COMMIT on a database without it.
    expect(row.replace(/'(?:[^']|'')*'/g, "''")).not.toContain("automation_runs");
    expect(verify).toContain("-- V10h. Automation run uniqueness (064).");
    expect(verify).not.toContain("(064) — information only");
  });

  it("the rate-limit summary row checks the table and both functions are server-only", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    const row = verify.slice(verify.indexOf("  SELECT 30, '067: "), verify.indexOf("  SELECT 31, "));
    expect(row).toContain("c.relrowsecurity");
    expect(row).toContain("NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')");
    expect(row).toContain("NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')");
    expect(row).toContain("NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rate_limit_hits')");
    expect(row).toContain("to_regprocedure('public.rate_limit_hit(text,text,integer)')");
    expect(row).toContain("to_regprocedure('public.rate_limit_purge()')");
    expect(row).toContain("has_function_privilege('service_role', p.oid, 'EXECUTE')");
    expect(row).toContain("NOT has_function_privilege('anon', p.oid, 'EXECUTE')");
    expect(row).toContain("NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')");
  });

  it("the packet-lock summary row (31) checks both document guards for the 068 rules", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    const row = verify.slice(verify.indexOf("  SELECT 31, '068: "), verify.indexOf("  SELECT 32, "));
    expect(row).toContain("'2',");
    expect(row).toContain("p.prosecdef");
    expect(row).toContain("a.status IS DISTINCT FROM ''draft''");
    expect(row).toContain("position(v_path IN a.member_notes) > 0");
    expect(row).toContain("NEW.file_path    := OLD.file_path;");
    expect(row).toContain("paper packet for one of your draft applications");
    expect(row).toContain("pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)");
  });
});

describe("pre-merge database check (13) follows the bundle", () => {
  const check = readFileSync(join(ROOT, "docs", "ship", "13-pre-merge-database-check.sql"), "utf8");

  it("names the current apply script and checks the 067 and 068 objects", () => {
    expect(check).toContain("NOT READY: run apply-046-068.sql");
    expect(check).not.toContain("apply-046-066.sql");
    expect(check).not.toContain("apply-046-067.sql");
    expect(check).toContain("SELECT 215, 'guard', 'a member cannot change or delete the packet of an application they have submitted");
    expect(check).toContain("p.prosrc LIKE '%position(v_path IN a.member_notes) > 0%'");
    expect(check).toContain("to_regclass('public.rate_limit_hits')");
    expect(check).toContain("to_regprocedure('public.rate_limit_hit(text,text,integer)')");
    expect(check).toContain("to_regprocedure('public.rate_limit_purge()')");
  });

  it("is still one read-only statement", () => {
    const code = check
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n")
      .replace(/'(?:[^']|'')*'/g, "''");
    expect(code.trim().startsWith("WITH")).toBe(true);
    expect(code.match(/;/g)).toHaveLength(1);
    expect(code.trim().endsWith(";")).toBe(true);
    expect(code).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/);
  });
});

describe("065 guard_reciprocity_write", () => {
  const sql = readFileSync(join(MIGRATIONS, "065_reciprocity_insert_payment_pin.sql"), "utf8");
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.guard_reciprocity_write()"));
  const insertBranch = fn.slice(fn.indexOf("IF TG_OP = 'INSERT' THEN"), fn.indexOf("-- On member UPDATE"));

  it("keeps the 063 definition's security settings and bypass", () => {
    expect(fn).toContain("RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$");
    expect(fn).toContain("IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN\n    RETURN NEW;");
    expect(fn).toContain("NEW.member_id := auth.uid();");
    expect(insertBranch).toContain("NEW.status        := 'pending';");
  });

  it("sets the payment columns of a member INSERT itself instead of trusting the caller", () => {
    expect(insertBranch).toMatch(
      /IF NEW\.direction = 'out_of_az' THEN\s+NEW\.payment_status := 'unpaid';\s+NEW\.fee_cents\s+:= 15000;\s+ELSE\s+NEW\.payment_status := 'none';\s+NEW\.fee_cents\s+:= 0;\s+END IF;\s+NEW\.stripe_session_id := NULL;/,
    );
    // The old rule only acted when the caller claimed 'paid'.
    expect(insertBranch).not.toContain("IF NEW.payment_status = 'paid' THEN");
  });

  it("pins the same fee the portal's own insert sends", () => {
    const products = JSON.parse(readFileSync(join(ROOT, "src", "data", "products.json"), "utf8"));
    const list: { slug: string; price: number }[] = Array.isArray(products) ? products : products.products;
    const product = list.find((p) => p.slug === "icrc-reciprocity-transfer");
    expect(Math.round((product?.price ?? 0) * 100)).toBe(15000);
  });
});

describe("066 delete guards", () => {
  const sql053 = readFileSync(join(MIGRATIONS, "053_ceu_document_edit_delete_guard.sql"), "utf8");
  const sql066 = readFileSync(join(MIGRATIONS, "066_delete_guards_allow_cascade.sql"), "utf8");
  const fnBody = (sql: string, name: string) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}()`);
    expect(start, `${name} is not defined`).toBeGreaterThan(-1);
    return sql.slice(start, sql.indexOf("END; $$;", start) + "END; $$;".length);
  };
  const CASCADE_RULE =
    "  -- Clean-up after the owning profile / auth user was deleted (see header).\n" +
    "  IF pg_trigger_depth() > 1\n" +
    "     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN\n" +
    "    RETURN OLD;\n" +
    "  END IF;\n";

  for (const name of ["guard_ceu_delete", "guard_document_delete"]) {
    it(`${name} is the 053 body plus the cascade rule and nothing else`, () => {
      const now = fnBody(sql066, name);
      expect(now).toContain(CASCADE_RULE);
      expect(now.replace(CASCADE_RULE, "")).toBe(fnBody(sql053, name));
    });

    it(`${name} checks the cascade rule after the staff bypass and before refusing a reviewed row`, () => {
      const now = fnBody(sql066, name);
      const bypass = now.indexOf("IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN");
      const rule = now.indexOf("IF pg_trigger_depth() > 1");
      const refuse = now.indexOf("IF OLD.status <> 'pending' THEN");
      expect(bypass).toBeGreaterThan(-1);
      expect(rule).toBeGreaterThan(bypass);
      expect(refuse).toBeGreaterThan(rule);
      expect(now).toContain("RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$");
    });
  }

  it("only replaces the two delete guards (no trigger, policy or data change)", () => {
    const code = sql066
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n");
    expect(code.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    expect(code).not.toMatch(/\b(DROP|ALTER|CREATE TRIGGER|CREATE POLICY|GRANT|INSERT INTO|UPDATE public|DELETE FROM)\b/);
  });
});

describe("068 document packet lock", () => {
  const sql053 = readFileSync(join(MIGRATIONS, "053_ceu_document_edit_delete_guard.sql"), "utf8");
  const sql066 = readFileSync(join(MIGRATIONS, "066_delete_guards_allow_cascade.sql"), "utf8");
  const sql068 = readFileSync(join(MIGRATIONS, "068_document_packet_lock.sql"), "utf8");
  const fnBody = (sql: string, name: string) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}()`);
    expect(start, `${name} is not defined`).toBeGreaterThan(-1);
    return sql.slice(start, sql.indexOf("END; $$;", start) + "END; $$;".length);
  };
  // Alignment spaces aside, line for line.
  const lines = (body: string) => body.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
  const write = fnBody(sql068, "guard_document_write");
  const del = fnBody(sql068, "guard_document_delete");

  it("is the newest definition of both guards", () => {
    const later = readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) > 68);
    for (const file of later) {
      const sql = readFileSync(join(MIGRATIONS, file), "utf8");
      expect(sql, `${file} redefines a document guard: move these tests`).not.toMatch(/FUNCTION public\.guard_document_(write|delete)\(\)/);
    }
  });

  it("keeps every line of the previous bodies, in order (053 write, 066 delete)", () => {
    for (const [now, before] of [[write, fnBody(sql053, "guard_document_write")], [del, fnBody(sql066, "guard_document_delete")]]) {
      const have = lines(now);
      let at = -1;
      for (const line of lines(before)) {
        const next = have.indexOf(line, at + 1);
        expect(next, `line dropped or reordered: ${line}`).toBeGreaterThan(at);
        at = next;
      }
      expect(now).toContain("RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$");
    }
  });

  it("locks the packet of an application that has left draft, matching packet-lock.ts (same member, plain-text path match)", () => {
    for (const body of [write, del]) {
      expect(body).toContain("v_path := btrim(COALESCE(OLD.file_path, ''), E' \\t\\n\\r\\f\\v');");
      expect(body).toContain("a.member_id = OLD.member_id");
      expect(body).toContain("a.status IS DISTINCT FROM 'draft'");
      expect(body).toContain("position(v_path IN a.member_notes) > 0");
      expect(body).not.toMatch(/\bLIKE\b/);
    }
    // The app rule this mirrors.
    const lock = readFileSync(join(ROOT, "src", "app", "(portal)", "account", "documents", "packet-lock.ts"), "utf8");
    expect(lock).toContain('return status !== "draft";');
    expect(lock).toContain("!application.member_notes.includes(path)");
    expect(lock).toContain('filePath.trim() : ""');
  });

  it("runs the packet rule after the staff bypass, the reviewed check and (on delete) the 066 clean-up rule", () => {
    for (const body of [write, del]) {
      const bypass = body.indexOf("IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN");
      const reviewed = body.indexOf("IF OLD.status <> 'pending' THEN");
      const packet = body.indexOf("FROM public.applications a");
      expect(bypass).toBeGreaterThan(-1);
      expect(reviewed).toBeGreaterThan(bypass);
      expect(packet).toBeGreaterThan(reviewed);
    }
    expect(del.indexOf("IF pg_trigger_depth() > 1")).toBeGreaterThan(-1);
    expect(del.indexOf("IF pg_trigger_depth() > 1")).toBeLessThan(del.indexOf("FROM public.applications a"));
    expect(write.indexOf("IF TG_OP = 'INSERT' THEN")).toBeLessThan(write.indexOf("FROM public.applications a"));
  });

  it("refuses a draft packet's delete but not its relabel, as deleteOwnDocument / updateOwnDocumentType do", () => {
    expect(del).toContain("SELECT bool_or(a.status IS DISTINCT FROM 'draft') INTO v_locked");
    expect(del).toMatch(/IF v_locked THEN\s+RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be deleted\.';\s+ELSIF v_locked IS NOT NULL THEN\s+RAISE EXCEPTION 'This document is the paper packet for one of your draft applications/);
    expect(write).toContain("RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be changed.';");
    expect(write).not.toContain("draft applications");
  });

  it("lets a member UPDATE change document_type only (the one column the portal sends)", () => {
    const columns = readFileSync(join(MIGRATIONS, "001_initial_schema.sql"), "utf8");
    const table = columns.slice(columns.indexOf("CREATE TABLE public.documents ("), columns.indexOf(");", columns.indexOf("CREATE TABLE public.documents (")));
    const names = Array.from(table.matchAll(/^\s{2}([a-z_0-9]+)\s+[A-Z]/gm)).map((m) => m[1]);
    expect(names).toContain("file_path");
    for (const column of names.filter((c) => c !== "document_type")) {
      expect(write, `${column} is not pinned`).toMatch(new RegExp(`NEW\\.${column}\\s+:= OLD\\.${column};`));
    }
    expect(write).not.toMatch(/NEW\.document_type\s+:=/);
    const actions = readFileSync(join(ROOT, "src", "app", "(portal)", "account", "documents", "actions.ts"), "utf8");
    expect(actions).toContain(".update({ document_type: type })");
    // No later migration adds a column to documents that would be left unpinned.
    for (const file of readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f) && f !== "001_initial_schema.sql")) {
      expect(readFileSync(join(MIGRATIONS, file), "utf8"), file).not.toMatch(/ALTER TABLE (public\.)?documents\s+ADD COLUMN/i);
    }
  });

  it("only replaces the two document guards (no trigger, policy or data change)", () => {
    const code = sql068
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n");
    expect(code.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    expect(code).not.toMatch(/\b(DROP|ALTER|CREATE TRIGGER|CREATE POLICY|GRANT|INSERT INTO|UPDATE public|DELETE FROM)\b/);
  });
});
