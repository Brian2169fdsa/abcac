import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// docs/ship/apply-046-065.sql is what the owner pastes into the SQL Editor. It
// must carry every migration from 046 on, byte for byte and in order, inside
// one transaction. These are file checks only: nothing is executed.

const ROOT = join(__dirname, "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");
const BUNDLE = join(ROOT, "docs", "ship", "apply-046-065.sql");

const bundle = readFileSync(BUNDLE, "utf8");
const migrationFiles = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) >= 46)
  .sort();

describe("apply bundle", () => {
  it("is named for the newest migration, and the previous bundle is gone", () => {
    expect(migrationFiles.at(-1)?.slice(0, 3)).toBe("065");
    expect(existsSync(join(ROOT, "docs", "ship", "apply-046-064.sql"))).toBe(false);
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

  it("has a VERIFY query and a summary row for 065, with 27 OK rows expected", () => {
    const verify = bundle.slice(bundle.indexOf("\nCOMMIT;\n"));
    expect(verify).toContain("-- V10i. Reciprocity payment pin (065).");
    expect(verify).toMatch(/SELECT 27, '065: /);
    expect(verify).toContain("EXPECT: 27 rows with result = OK, then 7 rows with result = info.");
    expect(verify).toMatch(/SELECT 34, 'Rules from the original database/);
    expect(verify).not.toMatch(/SELECT 35, /);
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
