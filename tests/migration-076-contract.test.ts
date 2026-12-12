// Contract for migration 076, in the style of tests/migration-065-contract.test.ts:
// the SQL *is* the feature, so the design decisions are pinned here rather than
// left to a header nobody re-reads.
//
// What 076 adds: a message thread attached to ONE application or ONE exam
// registration, so a member can ask about that specific piece of work and staff
// can answer beside the record they review. `public.messages` already carries
// two-way member<->staff correspondence, but every row is scoped to member_id
// and nothing else, so it has no notion of a subject and no way to express
// unread for both sides at once.
//
// Every assertion below runs against the SQL with `--` comments stripped. 076
// has a long header that states its own intentions in prose, and prose must
// never be what satisfies a test about the statements.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..");

function sql(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, "")) // prose must never parse as SQL
    .join("\n");
}

const M076 = sql("supabase/migrations/076_application_threads.sql");
const RAW076 = readFileSync(
  path.join(ROOT, "supabase/migrations/076_application_threads.sql"),
  "utf8",
);

describe("the comment stripper this file depends on", () => {
  it("removes the header, so no assertion below can be satisfied by prose", () => {
    // The header says these words. The stripped text must not.
    expect(RAW076).toMatch(/WHY A SEPARATE TABLE FROM/);
    expect(M076).not.toMatch(/WHY A SEPARATE TABLE FROM/);
  });

  it("leaves the statements intact", () => {
    expect(M076).toMatch(/CREATE TABLE IF NOT EXISTS public\.application_messages/i);
  });
});

describe("a message hangs off exactly one record", () => {
  it("declares both subject columns as real foreign keys, each cascading", () => {
    expect(M076).toMatch(
      /application_id\s+uuid REFERENCES public\.applications\(id\)\s+ON DELETE CASCADE/i,
    );
    expect(M076).toMatch(
      /testing_request_id uuid REFERENCES public\.testing_requests\(id\)\s+ON DELETE CASCADE/i,
    );
  });

  it("constrains exactly one of them to be set", () => {
    expect(M076).toMatch(/CONSTRAINT application_messages_one_subject CHECK/i);
    // The XOR, both arms.
    expect(M076).toMatch(/application_id IS NOT NULL AND testing_request_id IS NULL/i);
    expect(M076).toMatch(/application_id IS NULL AND testing_request_id IS NOT NULL/i);
  });

  it("does NOT use a polymorphic pair, which could not be a foreign key", () => {
    expect(M076).not.toMatch(/linked_record_type/i);
    expect(M076).not.toMatch(/linked_record_id/i);
  });
});

describe("member_id is derived, never trusted from the caller", () => {
  it("is set by a BEFORE trigger rather than supplied", () => {
    expect(M076).toMatch(/CREATE OR REPLACE FUNCTION public\.application_messages_set_member\(\)/i);
    expect(M076).toMatch(
      /CREATE TRIGGER application_messages_set_member\s+BEFORE INSERT OR UPDATE OF application_id, testing_request_id/i,
    );
    expect(M076).toMatch(/NEW\.member_id := v_member;/);
  });

  it("reads it from whichever parent record is set", () => {
    expect(M076).toMatch(/SELECT a\.member_id INTO v_member\s+FROM public\.applications a/i);
    expect(M076).toMatch(/SELECT t\.member_id INTO v_member\s+FROM public\.testing_requests t/i);
  });

  it("refuses rather than writing NULL when the parent record is absent", () => {
    // The failure mode that matters: a message filed against nothing, which a
    // NOT NULL column would reject with a far less useful error.
    expect(M076).toMatch(/IF v_member IS NULL THEN\s+RAISE EXCEPTION/i);
  });

  it("sets search_path on the SECURITY DEFINER function", () => {
    // The hardening item that migration 021's handle_new_user is missing.
    const fn = M076.slice(
      M076.indexOf("application_messages_set_member()"),
      M076.indexOf("DROP TRIGGER IF EXISTS application_messages_set_member"),
    );
    expect(fn).toMatch(/SECURITY DEFINER/i);
    expect(fn).toMatch(/SET search_path = public, pg_temp/i);
  });
});

describe("row-level security", () => {
  it("is enabled on the table", () => {
    expect(M076).toMatch(/ALTER TABLE public\.application_messages ENABLE ROW LEVEL SECURITY/i);
  });

  it("tests ownership through the PARENT record, not through member_id", () => {
    // So the policy holds even if member_id were ever wrong. member_id must not
    // appear as the ownership test in any policy.
    const policies = M076.slice(M076.indexOf("CREATE POLICY application_messages_select"));
    expect(policies).toMatch(/FROM public\.applications a\s+WHERE a\.id = application_messages\.application_id\s+AND a\.member_id = auth\.uid\(\)/i);
    expect(policies).not.toMatch(/USING \(\s*member_id = auth\.uid\(\)/i);
  });

  it("stops a member posting a turn that reads as ABCAC's answer", () => {
    const insert = M076.slice(
      M076.indexOf("CREATE POLICY application_messages_insert"),
      M076.indexOf("CREATE POLICY application_messages_update_member"),
    );
    expect(insert).toMatch(/public\.is_admin\(\)/i);
    expect(insert).toMatch(/author_role = 'member'/);
    expect(insert).toMatch(/author_id = auth\.uid\(\)/);
  });

  it("lets staff read every thread", () => {
    const select = M076.slice(
      M076.indexOf("CREATE POLICY application_messages_select"),
      M076.indexOf("CREATE POLICY application_messages_insert"),
    );
    expect(select).toMatch(/public\.is_staff\(\)/i);
  });

  it("restricts deletion to admins", () => {
    expect(M076).toMatch(/CREATE POLICY application_messages_delete ON public\.application_messages\s+FOR DELETE USING \(public\.is_admin\(\)\)/i);
  });
});

describe("unread is answerable for both sides", () => {
  it("records two timestamps rather than one boolean", () => {
    expect(M076).toMatch(/read_by_member_at\s+timestamptz/i);
    expect(M076).toMatch(/read_by_admin_at\s+timestamptz/i);
    // A single is_read cannot answer both questions, so it must not be here.
    expect(M076).not.toMatch(/\bis_read\b/i);
  });

  it("indexes each unread question separately so neither scans the table", () => {
    expect(M076).toMatch(
      /application_messages_member_unread_idx[\s\S]*?WHERE read_by_member_at IS NULL AND author_role <> 'member'/i,
    );
    expect(M076).toMatch(
      /application_messages_admin_unread_idx[\s\S]*?WHERE read_by_admin_at IS NULL AND author_role = 'member'/i,
    );
  });
});

describe("a posted message cannot be rewritten", () => {
  it("guards every field except the two read stamps", () => {
    const fn = M076.slice(M076.indexOf("application_messages_immutable()"));
    for (const col of [
      "body",
      "author_role",
      "author_id",
      "author_name",
      "application_id",
      "testing_request_id",
      "created_at",
    ]) {
      expect(fn, `${col} must be immutable once posted`).toMatch(
        new RegExp(`NEW\\.${col}\\s+IS DISTINCT FROM OLD\\.${col}`, "i"),
      );
    }
  });

  it("does NOT freeze the read stamps, which are the one thing an update changes", () => {
    const fn = M076.slice(M076.indexOf("application_messages_immutable()"));
    expect(fn).not.toMatch(/NEW\.read_by_member_at IS DISTINCT FROM OLD\.read_by_member_at/i);
    expect(fn).not.toMatch(/NEW\.read_by_admin_at IS DISTINCT FROM OLD\.read_by_admin_at/i);
  });

  it("applies to the service role too, by being a trigger rather than a policy", () => {
    expect(M076).toMatch(
      /CREATE TRIGGER application_messages_immutable\s+BEFORE UPDATE ON public\.application_messages/i,
    );
  });
});

describe("the migration only adds, and is safe to re-run", () => {
  it("creates nothing without IF NOT EXISTS or OR REPLACE", () => {
    const creates = M076.match(/CREATE (TABLE|INDEX|FUNCTION|TRIGGER|POLICY)[^;]*/gi) ?? [];
    expect(creates.length).toBeGreaterThan(0);
    for (const stmt of creates) {
      const guarded =
        /IF NOT EXISTS/i.test(stmt)
        || /^CREATE OR REPLACE/i.test(stmt)
        // A trigger or policy is guarded by a DROP ... IF EXISTS above it.
        || /^CREATE (TRIGGER|POLICY)/i.test(stmt);
      expect(guarded, `not re-runnable: ${stmt.slice(0, 70)}`).toBe(true);
    }
  });

  it("drops each trigger and policy before creating it", () => {
    for (const name of [
      "application_messages_set_member",
      "application_messages_immutable",
    ]) {
      expect(M076).toMatch(new RegExp(`DROP TRIGGER IF EXISTS ${name} ON public\\.application_messages`, "i"));
    }
    for (const name of [
      "application_messages_select",
      "application_messages_insert",
      "application_messages_update_member",
      "application_messages_update_admin",
      "application_messages_delete",
    ]) {
      expect(M076).toMatch(new RegExp(`DROP POLICY IF EXISTS ${name}\\s+ON public\\.application_messages`, "i"));
    }
  });

  it("writes no data and alters no existing table", () => {
    // 076 must not touch a live row. The only ALTER it issues is the RLS enable
    // on its own new table.
    expect(M076).not.toMatch(/\bINSERT INTO\b/i);
    expect(M076).not.toMatch(/\bDELETE FROM\b/i);
    const alters = M076.match(/ALTER TABLE [^;]*/gi) ?? [];
    expect(alters).toHaveLength(1);
    expect(alters[0]).toMatch(/public\.application_messages ENABLE ROW LEVEL SECURITY/i);
    // The one UPDATE token present is the trigger's `UPDATE OF` clause and the
    // FOR UPDATE policies - never an UPDATE statement against a table.
    expect(M076).not.toMatch(/^\s*UPDATE public\./im);
  });
});

describe("the migration catalogue stays complete", () => {
  // The bug this prevents: APPLY-PENDING-MIGRATIONS.sql was generated once and
  // then three migrations landed without it, so the file the owner pastes into
  // the SQL editor was short of what production needed and nothing said so.
  it("APPLY-PENDING-MIGRATIONS.sql carries every migration from 058 onward", () => {
    const catalogue = readFileSync(path.join(ROOT, "APPLY-PENDING-MIGRATIONS.sql"), "utf8");
    const expected = readdirSync(path.join(ROOT, "supabase", "migrations"))
      .filter((name) => name.endsWith(".sql"))
      .filter((name) => Number(name.slice(0, 3)) >= 58)
      .sort();
    expect(expected.length).toBeGreaterThan(10);
    const missing = expected.filter((name) => !catalogue.includes(`BEGIN ${name}`));
    expect(
      missing,
      "a migration exists that the owner's paste-in script does not carry",
    ).toEqual([]);
  });
});
