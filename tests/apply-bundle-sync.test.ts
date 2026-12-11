import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// docs/ship/apply-046-066.sql is what the owner pastes into the SQL Editor. It
// must carry every migration from 046 on, byte for byte and in order, inside
// one transaction. These are file checks only: nothing is executed.

const ROOT = join(__dirname, "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");
const BUNDLE = join(ROOT, "docs", "ship", "apply-046-066.sql");

const bundle = readFileSync(BUNDLE, "utf8");
const migrationFiles = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) >= 46)
  .sort();

describe("apply bundle", () => {
  it("is named for the newest migration, and the previous bundle is gone", () => {
    expect(migrationFiles.at(-1)?.slice(0, 3)).toBe("066");
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-064.sql"))).toBe(false);
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-065.sql"))).toBe(false);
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

  it("has a VERIFY query and a summary row for 065 and 066, with 28 OK rows expected", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    expect(verify).toContain("-- V10i. Reciprocity payment pin (065).");
    expect(verify).toMatch(/SELECT 27, '065: /);
    expect(verify).toContain("-- V10j. Delete guards let account clean-up through (066).");
    expect(verify).toMatch(/SELECT 28, '066: /);
    expect(verify).toContain("EXPECT: 28 rows with result = OK, then 7 rows with result = info.");
    expect(verify).toMatch(/SELECT 35, 'Rules from the original database/);
    expect(verify).not.toMatch(/SELECT 36, /);
    // The header tells the owner which row is the last one.
    expect(bundle).toContain("row, 35, is not 0");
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
