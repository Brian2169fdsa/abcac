// ABCAC — every content-engine action leaves an audit entry, and every column
// it names exists in the database.
//
// ── The defect this exists for ──────────────────────────────────────────────
// src/app/(admin)/admin/content/actions.ts held twelve admin-gated server
// actions and wrote nothing to admin_audit_log. The rest of the console audits
// every privileged write, so content was the one place where "who confirmed
// that ABCAC fee?", "who skipped that article?" and "who paused the engine?"
// had no answer.
//
// ── Why this is an ENUMERATION ──────────────────────────────────────────────
// A list of the twelve names would pass while the thirteenth action shipped
// without a trail. So the exported actions are DISCOVERED from the source and
// each one's body is required to call the audit helper.
//
// ── The second half: the PostgREST column trap ──────────────────────────────
// A Supabase insert names its columns in strings. TypeScript cannot tell
// `target_id` from `targetid`, and PostgREST answers a missing column with a
// 400 that fails the WHOLE insert — so an audit row with one wrong key writes
// nothing at all, silently, because the insert is deliberately best-effort and
// swallows its error. The second describe block therefore checks every column
// the audit insert names against the schema parsed out of supabase/migrations/.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import { hasColumn, hasTable, loadSchema } from "./helpers/db-schema";

const ROOT = path.join(__dirname, "..");
const ACTIONS_FILE = path.join(ROOT, "src/app/(admin)/admin/content/actions.ts");
const ACTIONS = readFileSync(ACTIONS_FILE, "utf8");

/** The exported server actions in the file, in source order. */
function exportedActions(): string[] {
  return [...ACTIONS.matchAll(/^export async function ([A-Za-z0-9_]+)\s*\(/gm)].map((m) => m[1]);
}

/** One action's body: from its own declaration to the next top-level one. */
function actionBody(name: string): string {
  const start = ACTIONS.indexOf(`export async function ${name}(`);
  expect(start, `${name} is declared`).toBeGreaterThan(-1);
  const after = ACTIONS.slice(start + 1);
  const next = after.indexOf("\nexport ");
  return next === -1 ? after : after.slice(0, next);
}

const NAMES = exportedActions();

/** The insert call inside the `audit()` helper, as text. */
function auditInsertBlock(): string {
  const at = ACTIONS.indexOf('.from("admin_audit_log").insert({');
  expect(at, "the helper inserts into admin_audit_log").toBeGreaterThan(-1);
  const rest = ACTIONS.slice(at);
  const end = rest.indexOf("});");
  expect(end).toBeGreaterThan(-1);
  return rest.slice(0, end + 3);
}

/**
 * Column names the audit insert writes. Three shapes appear in the object, and
 * all three are columns the database has to have:
 *   `admin_id: adminId,`                                   — a named key
 *   `action,`                                              — ES shorthand
 *   `...(x ? { payload_before: x } : {}),`                  — a spread-in key
 */
function auditColumns(): string[] {
  const block = auditInsertBlock();
  const keys: string[] = [];
  for (const line of block.split("\n")) {
    const text = line.trim();
    const named = /^([a-z_][a-z0-9_]*)\s*:/.exec(text);
    if (named) {
      keys.push(named[1]);
      continue;
    }
    const shorthand = /^([a-z_][a-z0-9_]*),$/.exec(text);
    if (shorthand) {
      keys.push(shorthand[1]);
      continue;
    }
    for (const m of text.matchAll(/\{\s*([a-z_][a-z0-9_]*)\s*:/g)) keys.push(m[1]);
  }
  return [...new Set(keys)];
}

describe("the scan finds the actions it is supposed to be checking", () => {
  it("discovers all twelve content actions", () => {
    // Not an exhaustive list to maintain — a floor, so a parser that matched
    // nothing (and therefore asserted nothing below) fails here instead.
    expect(NAMES.length).toBeGreaterThanOrEqual(12);
    expect(NAMES).toContain("rescheduleContentItem");
    expect(NAMES).toContain("verifyFact");
    expect(NAMES).toContain("runPlannerNow");
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });

  it("slices a real body for each of them", () => {
    for (const name of NAMES) {
      expect(actionBody(name).length, name).toBeGreaterThan(120);
    }
  });
});

describe("every content action writes an audit entry", () => {
  it("calls the audit helper in each action body", () => {
    const silent = NAMES.filter((name) => !actionBody(name).includes("await audit("));
    expect(silent).toEqual([]);
  });

  it("audits AFTER the write has landed, not before", () => {
    // An entry written before the update would claim a change that the DB may
    // then refuse. In every action the audit call follows the error check.
    for (const name of NAMES) {
      const body = actionBody(name);
      const audited = body.indexOf("await audit(");
      const guard = Math.max(
        body.lastIndexOf("if (error)", audited),
        body.lastIndexOf("runContentPlanner(", audited),
      );
      expect(guard, name).toBeGreaterThan(-1);
      expect(guard, name).toBeLessThan(audited);
    }
  });

  it("names an action string and a target table on every entry", () => {
    for (const name of NAMES) {
      const body = actionBody(name);
      const call = body.slice(body.indexOf("await audit("));
      // audit(sb, callerId, "<action>", "<table>", <targetId>, {...})
      const args = /await audit\(\s*\n?\s*sb,\s*\n?\s*caller\.userId,\s*\n?\s*"([a-z_]+)",\s*\n?\s*"([a-z_]+)",/.exec(
        call.replace(/\s+/g, " ").replace(/await audit\( /, "await audit("),
      );
      expect(args, `${name} passes an action name and target table`).not.toBeNull();
      expect(hasTable(args![2]), `${name} targets a real table: ${args![2]}`).toBe(true);
    }
  });

  it("is best-effort, so a failed log cannot undo a write", () => {
    const helper = ACTIONS.slice(ACTIONS.indexOf("async function audit("));
    expect(helper).toContain("try {");
    expect(helper).toContain("} catch {");
  });

  it("writes through the caller's own RLS-bound client", () => {
    // admin_audit_log's policy is `FOR ALL USING (public.is_admin())`, which the
    // admin-gated caller satisfies — no service-role client is needed here, and
    // using one would log the row as nobody in particular.
    const helper = ACTIONS.slice(ACTIONS.indexOf("async function audit("));
    expect(helper).toContain("sb: ReturnType<typeof createSupabaseServerClient>");
    expect(helper).toContain("admin_id: adminId");
    expect(helper).not.toContain("createSupabaseAdminClient");
  });
});

describe("every column the audit insert names exists in the migrations", () => {
  const COLUMNS = auditColumns();

  it("reads the columns out of the insert", () => {
    expect(COLUMNS).toEqual(
      expect.arrayContaining([
        "admin_id",
        "action",
        "target_table",
        "target_id",
        "details",
        "payload_before",
        "payload_after",
      ]),
    );
  });

  it("finds each of them on admin_audit_log", () => {
    expect(hasTable("admin_audit_log")).toBe(true);
    const missing = COLUMNS.filter((c) => !hasColumn("admin_audit_log", c));
    expect(missing).toEqual([]);
  });

  it("needed no new migration: the newest audit column predates this change", () => {
    // Nothing here is a future column. admin_audit_log is created in
    // 002_admin_portal.sql and widened once, in 032, and both are long applied.
    const columns = loadSchema().tables.get("admin_audit_log")!;
    for (const c of ["admin_id", "action", "target_table", "target_id", "details"]) {
      expect(columns.has(c), c).toBe(true);
    }
    for (const c of ["payload_before", "payload_after"]) {
      expect(columns.has(c), c).toBe(true);
    }
  });

  it("puts a UUID in target_id, or nothing at all", () => {
    // target_id is UUID. content_items.id and content_topics.id are UUIDs and
    // may be passed; abcac_facts.key is TEXT, content_cadence.platform is TEXT
    // and content_settings.id is BOOLEAN, so those entries must pass null and
    // identify the row inside `details` — a TEXT key in a UUID column is a 400
    // that loses the WHOLE row.
    const TEXT_KEYED = ["abcac_facts", "content_cadence", "content_settings"];
    expect((ACTIONS.match(/await audit\(/g) ?? []).length).toBeGreaterThanOrEqual(12);
    for (const table of TEXT_KEYED) {
      // The only `"<table>",` in this file is the target-table argument of an
      // audit call; `.from("<table>")` has no trailing comma.
      const passed = [...ACTIONS.matchAll(new RegExp(`"${table}",\\s*([A-Za-z0-9_.]+)`, "g"))].map(
        (m) => m[1],
      );
      expect(passed.length, `${table} is audited at all`).toBeGreaterThan(0);
      expect(new Set(passed), `${table} target_id must be null, got ${passed.join()}`).toEqual(
        new Set(["null"]),
      );
    }
  });
});
