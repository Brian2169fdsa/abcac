import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import {
  ADMIN_AUDIT_ADMIN_FK,
  ADMIN_AUDIT_APPROVER_FK,
  AUDIT_ADMIN_PROFILE_COLUMNS,
  AUDIT_LOG_SELECT,
  auditActorLabel,
  auditProfileLabel,
  pickAuditProfile,
} from "@/lib/audit-log";
import { extractQueries } from "./helpers/supabase-queries";

// ---------------------------------------------------------------------------
// Workstream G — the audit log query names its foreign key.
//
// admin_audit_log has TWO foreign keys into profiles (admin_id, added in 002,
// and approved_by, added in 032). A PostgREST embed that does not say which one
// it means fails the whole query with "more than one relationship was found for
// 'admin_audit_log' and 'profiles'", which is why the audit screens rendered an
// error instead of rows.
//
// These tests pin three things:
//   1. the constraint name in AUDIT_LOG_SELECT is the one Postgres actually
//      generated for the declaration in the migrations (derived from the SQL,
//      not restated by hand);
//   2. no audit read anywhere in src/ still uses a bare `profiles(...)` embed;
//   3. a row whose admin_id is NULL still renders a sensible actor label.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/** Migration text with `-- ...` comments stripped, so prose never parses as SQL. */
function sql(relative: string): string {
  return source(relative)
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

const MIGRATION_002 = sql("supabase/migrations/002_admin_portal.sql");
const MIGRATION_032 = sql("supabase/migrations/032_audit_log_automation_columns.sql");

describe("the migrations really do create two profiles relationships", () => {
  it("002 declares admin_audit_log.admin_id as a nameless inline FK to profiles", () => {
    const create = /CREATE TABLE IF NOT EXISTS public\.admin_audit_log\s*\(([\s\S]*?)\n\);/.exec(
      MIGRATION_002,
    );
    expect(create).not.toBeNull();
    const body = create![1];
    expect(body).toMatch(/admin_id\s+UUID\s+REFERENCES\s+public\.profiles\(id\)/i);
    // No explicit CONSTRAINT name on that column, so Postgres generates the
    // default <table>_<column>_fkey — which is what the select must say.
    expect(body).not.toMatch(/CONSTRAINT\s+\w+\s+FOREIGN KEY\s*\(\s*admin_id/i);
  });

  it("admin_id is nullable — automation rows and purged rows carry no admin", () => {
    const create = /CREATE TABLE IF NOT EXISTS public\.admin_audit_log\s*\(([\s\S]*?)\n\);/.exec(
      MIGRATION_002,
    );
    const adminLine = create![1]
      .split("\n")
      .find((l) => /^\s*admin_id\b/.test(l)) as string;
    expect(adminLine).toBeTruthy();
    expect(adminLine).not.toMatch(/NOT NULL/i);
  });

  it("032 adds a SECOND nameless FK to profiles (approved_by), creating the ambiguity", () => {
    expect(MIGRATION_032).toMatch(
      /approved_by\s+UUID\s+REFERENCES\s+public\.profiles\(id\)/i,
    );
    expect(MIGRATION_032).not.toMatch(/CONSTRAINT\s+\w+\s+FOREIGN KEY\s*\(\s*approved_by/i);
  });

  it("the exported constraint names match Postgres's default naming for those declarations", () => {
    // Postgres names an unnamed column FK "<table>_<column>_fkey".
    expect(ADMIN_AUDIT_ADMIN_FK).toBe("admin_audit_log_admin_id_fkey");
    expect(ADMIN_AUDIT_APPROVER_FK).toBe("admin_audit_log_approved_by_fkey");
    expect(ADMIN_AUDIT_ADMIN_FK).not.toBe(ADMIN_AUDIT_APPROVER_FK);
  });
});

describe("AUDIT_LOG_SELECT", () => {
  it("names the admin_id foreign key in the embed", () => {
    expect(AUDIT_LOG_SELECT).toContain(`profiles!${ADMIN_AUDIT_ADMIN_FK}(`);
    expect(AUDIT_LOG_SELECT).toBe(
      `*, profiles!admin_audit_log_admin_id_fkey(${AUDIT_ADMIN_PROFILE_COLUMNS})`,
    );
  });

  it("contains no unqualified profiles embed", () => {
    // i.e. nothing matching `profiles(` without a `!<fk>` hint in front of it.
    expect(AUDIT_LOG_SELECT).not.toMatch(/(^|[\s,])profiles\(/);
  });

  it("does not embed through the approver FK, which is a different person", () => {
    expect(AUDIT_LOG_SELECT).not.toContain(ADMIN_AUDIT_APPROVER_FK);
  });

  it("still arrives under the `profiles` key — the hint is not an alias", () => {
    // `table!hint(cols)` disambiguates; `name:table!hint(cols)` would rename.
    expect(AUDIT_LOG_SELECT).not.toMatch(/\w+:profiles!/);
  });

  it("asks for the columns the audit screens render", () => {
    for (const column of ["first_name", "last_name", "email"]) {
      expect(AUDIT_ADMIN_PROFILE_COLUMNS.split(",")).toContain(column);
    }
  });
});

describe("every admin_audit_log read in src/ goes through AUDIT_LOG_SELECT", () => {
  const readers = [
    "src/app/(admin)/admin/audit/page.tsx",
    "src/app/(admin)/admin/automation/audit/page.tsx",
    "src/app/api/admin/automation/audit/export/route.ts",
    // Fourth reader: the staff applications list reads the status-change
    // history for the applications it is showing.
    "src/app/(admin)/admin/applications/page.tsx",
  ];

  /**
   * The text of every `.from("admin_audit_log")` chain in a file.
   *
   * SCOPED TO THE CHAIN, not to the file, and that is the whole point of this
   * helper. The file-level form these assertions used to take —
   * `expect(src).not.toMatch(/profiles\(first_name/)` over the whole source —
   * cannot survive a reader that also queries another table: /admin
   * /applications embeds `profiles(first_name,last_name,email)` off
   * `applications`, where `member_id` is the ONLY foreign key into profiles and
   * a bare embed is therefore correct and must stay. A file-level scan reads
   * that correct embed as the ambiguous one and fails, which is a false alarm
   * about the one shape this test exists to permit. `extractQueries` already
   * walks each chain from its `.from(` to the end of the statement, with
   * comments blanked, so the question is asked of the right chain.
   */
  function auditChains(file: string): string[] {
    return extractQueries(path.join(ROOT, file), source(file))
      .filter((query) => query.table === "admin_audit_log")
      .map((query) => query.text);
  }

  for (const file of readers) {
    it(`${file} selects with AUDIT_LOG_SELECT and never a bare profiles embed`, () => {
      const src = source(file);
      expect(src).toContain('from "@/lib/audit-log"');
      const chains = auditChains(file);
      // A reader with no admin_audit_log chain left would pass every assertion
      // below vacuously, so the count is pinned first.
      expect(chains.length).toBeGreaterThan(0);
      for (const chain of chains) {
        // `.select(AUDIT_LOG_SELECT)` and `.select(AUDIT_LOG_SELECT, { count:
        // "exact" })` are both the constant; a string literal is not.
        expect(chain).toMatch(/\.select\(\s*AUDIT_LOG_SELECT\s*[,)]/);
        expect(chain).not.toMatch(/(^|[\s,("])profiles\(/);
      }
    });
  }

  it("no other file in src/ embeds profiles off admin_audit_log without the hint", () => {
    // Guard against a FIFTH reader appearing with the old, ambiguous select.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(entry.name)) continue;
        const src = readFileSync(full, "utf8");
        if (!src.includes('from("admin_audit_log")')) continue;
        const chains = extractQueries(full, src)
          .filter((query) => query.table === "admin_audit_log")
          .map((query) => query.text);
        // Again per chain, so an unrelated single-FK embed elsewhere in the
        // same file is not mistaken for an ambiguous audit one.
        if (chains.some((chain) => /\.select\(\s*"[^"]*(^|[\s,])?profiles\(/.test(chain))) {
          offenders.push(path.relative(ROOT, full));
        }
      }
    };
    walk(path.join(ROOT, "src"));
    expect(offenders).toEqual([]);
  });
});

describe("auditActorLabel — a NULL admin_id must still render", () => {
  it("names a human admin from the embedded profile", () => {
    expect(
      auditActorLabel({
        admin_id: "u-1",
        actor_type: "human",
        profiles: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.test" },
      }),
    ).toBe("Ada Lovelace");
  });

  it("appends the email when the caller asks for it", () => {
    expect(
      auditActorLabel(
        {
          admin_id: "u-1",
          profiles: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.test" },
        },
        { withEmail: true },
      ),
    ).toBe("Ada Lovelace (ada@example.test)");
  });

  it("falls back to the email when the profile has no name", () => {
    expect(
      auditActorLabel({ admin_id: "u-1", profiles: { email: "ada@example.test" } }),
    ).toBe("ada@example.test");
  });

  it("labels a NULL admin_id automation row by its actor_type", () => {
    expect(auditActorLabel({ admin_id: null, actor_type: "system", profiles: null })).toBe(
      "System",
    );
    expect(auditActorLabel({ admin_id: null, actor_type: "agent", profiles: null })).toBe("Agent");
  });

  it("labels a NULL admin_id human row rather than rendering blank", () => {
    // The demo-data purge cleared admin_id on some historical rows.
    expect(auditActorLabel({ admin_id: null, actor_type: "human", profiles: null })).toBe(
      "Unattributed",
    );
    expect(auditActorLabel({})).toBe("Unattributed");
  });

  it("labels a row whose admin_id survives but whose profile did not", () => {
    expect(auditActorLabel({ admin_id: "u-gone", actor_type: "human", profiles: null })).toBe(
      "Admin (profile unavailable)",
    );
  });

  it("never returns an empty string, for any shape of row", () => {
    const rows = [
      {},
      { admin_id: null },
      { admin_id: null, actor_type: null, profiles: null },
      { admin_id: "u-1", profiles: [] },
      { admin_id: "u-1", profiles: [{}] },
      { admin_id: "u-1", profiles: { first_name: null, last_name: null, email: null } },
      { actor_type: "system", profiles: undefined },
    ];
    for (const row of rows) {
      expect(auditActorLabel(row).length).toBeGreaterThan(0);
    }
  });
});

describe("pickAuditProfile / auditProfileLabel", () => {
  it("accepts a to-one embed as an object or a one-element array", () => {
    expect(pickAuditProfile({ email: "a@b.test" })).toEqual({ email: "a@b.test" });
    expect(pickAuditProfile([{ email: "a@b.test" }])).toEqual({ email: "a@b.test" });
  });

  it("returns null for every empty shape", () => {
    expect(pickAuditProfile(null)).toBeNull();
    expect(pickAuditProfile(undefined)).toBeNull();
    expect(pickAuditProfile([])).toBeNull();
  });

  it("returns null rather than a stray space when every field is empty", () => {
    expect(auditProfileLabel({ first_name: null, last_name: null, email: null })).toBeNull();
    expect(auditProfileLabel(null)).toBeNull();
  });

  it("joins a partial name without a dangling space", () => {
    expect(auditProfileLabel({ first_name: "Ada", last_name: null })).toBe("Ada");
    expect(auditProfileLabel({ first_name: null, last_name: "Lovelace" })).toBe("Lovelace");
  });
});

// ---------------------------------------------------------------------------
// Runtime check: the export route passes the FK-named select to Supabase, and a
// NULL-admin row survives the whole pipeline into the CSV.
// ---------------------------------------------------------------------------

const selectSpy = vi.fn();
let mockRows: unknown[] | null = [];

function makeQuery(table: string) {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = vi.fn((arg: string) => {
    selectSpy(table, arg);
    return builder;
  });
  builder.or = vi.fn(chain);
  builder.eq = vi.fn(chain);
  builder.ilike = vi.fn(chain);
  builder.gte = vi.fn(chain);
  builder.lte = vi.fn(chain);
  builder.order = vi.fn(chain);
  builder.limit = vi.fn(() => Promise.resolve({ data: mockRows, error: null }));
  builder.maybeSingle = vi.fn(() =>
    Promise.resolve({
      data: table === "profiles" ? { portal_role: "admin" } : null,
      error: null,
    }),
  );
  builder.then = (onF: (v: unknown) => unknown) =>
    Promise.resolve({ data: mockRows, error: null }).then(onF);
  return builder;
}

const sb = {
  auth: { getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "admin-1" } } })) },
  from: vi.fn((table: string) => makeQuery(table)),
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => sb,
}));

import { GET } from "@/app/api/admin/automation/audit/export/route";

beforeEach(() => {
  selectSpy.mockClear();
  mockRows = [];
});

describe("GET /api/admin/automation/audit/export", () => {
  it("asks Supabase for the FK-named embed, not a bare profiles(...)", async () => {
    await GET(new Request("http://x/api/admin/automation/audit/export"));
    const auditSelects = selectSpy.mock.calls.filter(([table]) => table === "admin_audit_log");
    expect(auditSelects).toHaveLength(1);
    const [, arg] = auditSelects[0];
    expect(arg).toBe(AUDIT_LOG_SELECT);
    expect(arg).toContain("profiles!admin_audit_log_admin_id_fkey(");
    expect(arg).not.toMatch(/(^|[\s,])profiles\(/);
  });

  it("keeps a NULL admin_id row in the export instead of dropping or crashing on it", async () => {
    mockRows = [
      {
        id: "1",
        created_at: "2026-06-01T10:00:00Z",
        actor_type: "system",
        admin_id: null,
        profiles: null,
        action: "auto:mark_invoice_paid",
        details: { workflow: "dunning", ok: true },
      },
      {
        id: "2",
        created_at: "2026-06-02T10:00:00Z",
        actor_type: "agent",
        admin_id: null,
        profiles: [],
        action: "agent:propose",
        details: { workflow: "ceu_review", ok: true },
      },
    ];
    const res = await GET(new Request("http://x/api/admin/automation/audit/export"));
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n");
    expect(lines).toHaveLength(3); // header + both NULL-admin rows
    expect(lines[1]).toContain("auto:mark_invoice_paid");
    expect(lines[2]).toContain("agent:propose");
  });
});

// ---------------------------------------------------------------------------
// Members and staff never see the raw Postgres text.
// ---------------------------------------------------------------------------

describe("audit screens mask database errors", () => {
  for (const file of [
    "src/app/(admin)/admin/audit/page.tsx",
    "src/app/(admin)/admin/automation/audit/page.tsx",
  ]) {
    it(`${file} runs the error through logAndMask and never prints error.message`, () => {
      const src = source(file);
      expect(src).toContain('from "@/lib/member-safe-error"');
      expect(src).toContain("logAndMask(");
      expect(src).not.toContain("{error.message}");
    });
  }
});
