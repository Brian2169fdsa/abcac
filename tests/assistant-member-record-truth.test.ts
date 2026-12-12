// ABCAC — the MEMBER-FACING assistant never states an unreadable table as an
// empty record.
//
// ── The defect ──────────────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query: `{ data: null, error }`, nothing thrown
// (postgrest-js only throws under `throwOnError`, which this repo never sets).
// Eight executors in src/lib/assistant/member-tools.ts wrote `?? []` or
// `?? null` over the discarded error, so every failure arrived in the exact
// shape of an empty record and the member-facing assistant spoke it as fact:
//
//   • get_my_overview   → "we have no profile on file for you" / "you hold no
//     ABCAC credentials", said to a member with a complete profile and two
//     active credentials.
//   • get_my_renewals   → `renewals: []`, i.e. "nothing is due", with the
//     renewal window possibly open and a lapse at the end of it.
//   • get_my_documents / get_my_invoices / get_my_messages → "you have no
//     documents", "you owe nothing", "you have no messages".
//   • get_my_requests   → a member who HAD filed a name change was told the
//     request did not exist, which is the one answer that makes them file it
//     twice.
//   • create_my_plan    → every statement in the plan is backed by one of
//     these reads; `document_requests` is the sharpest, because a count query
//     returns `count: null` WITH an error and `?? 0` printed "All required
//     documents are on file" about a member ABCAC is waiting on.
//   • submit_name_change → a failed profiles read fell through to
//     `|| "Member"`, filing the request with the member's current legal name
//     recorded as "Member"; approving it writes the new name onto the profile,
//     so staff reviewed the change against a false before-name.
//   • update_my_profile  → the approved-account gate read `account_status` and
//     a failed read left it null, the same shape as an unapproved account. The
//     gate did not fire, the write went ahead, the 036 trigger silently kept
//     the old name, and the member was told "Updated your profile (name)".
//
// ── What is pinned here, in BOTH directions ─────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every group has its twin: a member who genuinely has no documents must still
// be told `[]`, a profiles row that genuinely does not exist must still come
// back `profile: null` with NOTHING in `unreadable`, an unreadable
// `cert_schedules` must still produce #234's degraded plan rather than this
// change's refusal, and a healthy read must still produce the plan it always
// did. Each failure is also injected ONE TABLE AT A TIME, so a change that
// nulls every field whenever any read fails is caught.
//
// Sibling suites: tests/assistant-read-failure-truth.test.ts (#234/#236, the
// CEU tools and the staff planner), tests/member-plan-requirement-truth.test.ts.
//
// Every id, row and hour below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

import { blankComments } from "./helpers/supabase-queries";
import {
  getMemberExecutors,
  PLAN_RECORD_UNAVAILABLE_NOTE,
} from "@/lib/assistant/member-tools";

const MEMBER_ID = "00000000-0000-4000-8000-000000000abc";

/** The Postgres detail that must never reach a tool result. */
const DB_DETAIL = "relation \"public.invoices\" does not exist";
const dbError = () => ({
  message: DB_DETAIL,
  details: "schema cache",
  hint: null,
  code: "42P01",
});

/**
 * The house fake (tests/assistant-member-plan-tool.test.ts), extended so any
 * table can be made to resolve `{ data: null, error }` — what supabase-js does
 * on failure — rather than come back empty. A head/count query gets
 * `count: null` with the error, which is the real shape and the one `?? 0`
 * turned into "none outstanding".
 */
function fakeClient(
  rows: Record<string, unknown>,
  fail: readonly string[] = [],
  failWrites: readonly string[] = [],
) {
  function builder(table: string) {
    let head = false;
    let write = false;
    const resolve = () => {
      // `fail` fails the READ only. A write succeeds unless it is named in
      // `failWrites`, so the write paths below are tested against a database
      // that would have accepted the row — the refusal has to come from the
      // unreadable read, not from a convenient write failure.
      if (write) {
        return failWrites.includes(table)
          ? { data: null, error: dbError(), count: null }
          : { data: null, error: null, count: null };
      }
      if (fail.includes(table)) return { data: null, error: dbError(), count: null };
      if (head) return { data: null, count: 0, error: null };
      // `in`, not `?? []`: a fixture that deliberately sets a table to null is
      // a row that genuinely does not exist, which is not the same as a table
      // the fixture never mentions.
      return { data: table in rows ? rows[table] : [], error: null };
    };
    const api: Record<string, unknown> = {
      select(_cols?: string, opts?: { head?: boolean }) {
        if (opts?.head) head = true;
        return api;
      },
      eq: () => api,
      order: () => api,
      limit: () => api,
      // The two write paths below are awaited directly (`insert`) or after one
      // `.eq()` (`update`); both land on `then` and therefore on `resolve()`,
      // so a table named in `fail` fails its write as well as its read.
      insert: () => {
        write = true;
        return api;
      },
      update: () => {
        write = true;
        return api;
      },
      maybeSingle: () => Promise.resolve(resolve()),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve(resolve()).then(ok, bad),
    };
    return api;
  }
  return {
    from: (table: string) => builder(table),
  } as unknown as SupabaseClient;
}

/** The part of the Postgres message that survives JSON escaping in a log. */
const DB_DETAIL_LOGGED = "does not exist";

const PROFILE_ROW = {
  first_name: "Fixture",
  last_name: "Member",
  email: "fixture@example.test",
  phone: "555-0100",
  city: "Phoenix",
  state: "AZ",
  zip_code: "85001",
  cert_status: "active",
  account_status: "approved",
};

const ACTIVE_CAC = {
  cert_type: "CAC",
  cert_number: "C-0001",
  status: "active",
  expiration_date: "2027-07-01",
  ic_rc_level: null,
};

const CAC_SCHEDULE = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  grace_period_days: 30,
  notes: null,
};

/** Every table these executors read, all answering truthfully. */
const HEALTHY: Record<string, unknown> = {
  profiles: PROFILE_ROW,
  certifications: [ACTIVE_CAC],
  ceu_records: [{ hours: 10, category: "General", status: "approved" }],
  applications: [{ status: "approved", submitted_at: "2025-01-01" }],
  documents: [{ document_type: "transcript", file_name: "t.pdf", status: "approved", uploaded_at: "2025-02-02" }],
  invoices: [{ invoice_number: "INV-1", description: "Dues", amount_cents: 5000, status: "open", created_at: "2025-03-03", paid_at: null }],
  messages: [{ subject: "Welcome", body: "Hello", from_name: "ABCAC", is_read: false, created_at: "2025-03-04" }],
  name_change_requests: [{ new_name: "New Name", reason: "Marriage", status: "pending", submitted_at: "2025-04-04" }],
  verification_requests: [{ purpose: "Employment", recipient_name: "Clinic", status: "pending", submitted_at: "2025-04-05" }],
  reciprocity_requests: [{ direction: "in", credential: "CAC", destination: "NM", status: "pending", submitted_at: "2025-04-06" }],
  cert_schedules: [CAC_SCHEDULE],
  document_requests: [],
};

let errorLog: string[];

beforeEach(() => {
  errorLog = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errorLog.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function executors(fail: readonly string[] = [], rows: Record<string, unknown> = HEALTHY) {
  return getMemberExecutors({ sb: fakeClient(rows, fail), uid: MEMBER_ID });
}

async function call(
  name: string,
  fail: readonly string[] = [],
  rows: Record<string, unknown> = HEALTHY,
): Promise<Record<string, unknown>> {
  const exec = executors(fail, rows);
  const fn = exec[name];
  expect(typeof fn).toBe("function");
  return JSON.parse(String(await fn({}))) as Record<string, unknown>;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. EVERY TOOL CARRIES `unreadable`, AND IT IS EMPTY WHEN NOTHING FAILED
// ═══════════════════════════════════════════════════════════════════════════

const LIST_TOOLS = [
  "get_my_overview",
  "get_my_renewals",
  "get_my_documents",
  "get_my_invoices",
  "get_my_messages",
  "get_my_requests",
] as const;

describe("the signal is always present, so it cannot be overlooked", () => {
  it("every read tool returns an `unreadable` array even when all reads answered", async () => {
    for (const tool of LIST_TOOLS) {
      const out = await call(tool);
      expect(Array.isArray(out.unreadable), tool).toBe(true);
      expect(out.unreadable, tool).toEqual([]);
    }
  });

  it("and names exactly the table that failed, one at a time", async () => {
    const cases: Array<[tool: string, table: string]> = [
      ["get_my_overview", "profiles"],
      ["get_my_overview", "certifications"],
      ["get_my_documents", "documents"],
      ["get_my_invoices", "invoices"],
      ["get_my_messages", "messages"],
      ["get_my_requests", "name_change_requests"],
      ["get_my_requests", "verification_requests"],
      ["get_my_requests", "reciprocity_requests"],
      ["get_my_renewals", "certifications"],
    ];
    for (const [tool, table] of cases) {
      const out = await call(tool, [table]);
      expect(out.unreadable, `${tool}/${table}`).toEqual([table]);
    }
  });

  it("leaks no Postgres text into any tool result, which the model would read out", async () => {
    for (const tool of LIST_TOOLS) {
      const out = await call(tool, ["profiles", "certifications", "documents", "invoices", "messages", "name_change_requests", "verification_requests", "reciprocity_requests"]);
      expect(JSON.stringify(out), tool).not.toContain(DB_DETAIL);
      expect(JSON.stringify(out), tool).not.toContain("42P01");
    }
  });

  it("but does log the real error server-side, once per failed table", async () => {
    await call("get_my_requests", ["name_change_requests", "reciprocity_requests"]);
    const joined = errorLog.join("\n");
    expect(joined).toContain("name_change_requests read failed");
    expect(joined).toContain("reciprocity_requests read failed");
    expect(joined).not.toContain("verification_requests read failed");
    expect(joined).toContain(DB_DETAIL_LOGGED);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. get_my_overview
// ═══════════════════════════════════════════════════════════════════════════

describe("get_my_overview tells a failed read from an empty record", () => {
  it("a failed profiles read is null AND named — not silently 'no profile on file'", async () => {
    const out = await call("get_my_overview", ["profiles"]);
    expect(out.profile).toBeNull();
    expect(out.unreadable).toEqual(["profiles"]);
  });

  it("a failed certifications read is null, never the empty list of a non-holder", async () => {
    const out = await call("get_my_overview", ["certifications"]);
    expect(out.certifications).toBeNull();
    expect(out.certifications).not.toEqual([]);
  });

  it("one failed read does not null the other, which answered", async () => {
    const profileFailed = await call("get_my_overview", ["profiles"]);
    expect(profileFailed.certifications).toEqual([ACTIVE_CAC]);
    const certsFailed = await call("get_my_overview", ["certifications"]);
    expect(certsFailed.profile).toEqual(PROFILE_ROW);
  });

  it("TRUE DIRECTION: a member with genuinely no profile row still reads null, with nothing unreadable", async () => {
    const out = await call("get_my_overview", [], { ...HEALTHY, profiles: null });
    expect(out.profile).toBeNull();
    expect(out.unreadable).toEqual([]);
  });

  it("TRUE DIRECTION: a member who genuinely holds nothing still reads as an empty list", async () => {
    const out = await call("get_my_overview", [], { ...HEALTHY, certifications: [] });
    expect(out.certifications).toEqual([]);
    expect(out.unreadable).toEqual([]);
  });

  it("TRUE DIRECTION: a healthy read is unchanged", async () => {
    const out = await call("get_my_overview");
    expect(out.profile).toEqual(PROFILE_ROW);
    expect(out.certifications).toEqual([ACTIVE_CAC]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE THREE LIST TOOLS
// ═══════════════════════════════════════════════════════════════════════════

describe("documents, invoices and messages", () => {
  const cases: Array<[tool: string, table: string, key: string]> = [
    ["get_my_documents", "documents", "documents"],
    ["get_my_invoices", "invoices", "invoices"],
    ["get_my_messages", "messages", "messages"],
  ];

  it("a failed read is null, not the empty list that means 'you have none'", async () => {
    for (const [tool, table, key] of cases) {
      const out = await call(tool, [table]);
      expect(out[key], tool).toBeNull();
      expect(out[key], tool).not.toEqual([]);
    }
  });

  it("TRUE DIRECTION: a table that answered and holds nothing is still an empty list", async () => {
    for (const [tool, table, key] of cases) {
      const out = await call(tool, [], { ...HEALTHY, [table]: [] });
      expect(out[key], tool).toEqual([]);
      expect(out.unreadable, tool).toEqual([]);
    }
  });

  it("TRUE DIRECTION: rows that answered come back as themselves", async () => {
    for (const [tool, table, key] of cases) {
      const out = await call(tool);
      expect(out[key], tool).toEqual(HEALTHY[table]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. get_my_requests — three independent lists
// ═══════════════════════════════════════════════════════════════════════════

describe("get_my_requests", () => {
  it("nulls only the list whose table failed, and keeps the two that answered", async () => {
    const out = await call("get_my_requests", ["name_change_requests"]);
    expect(out.name_change_requests).toBeNull();
    expect(out.verification_requests).toEqual(HEALTHY.verification_requests);
    expect(out.reciprocity_requests).toEqual(HEALTHY.reciprocity_requests);
  });

  it("and does NOT null a list whose own table answered — every direction, one failure at a time", async () => {
    const lists = [
      "name_change_requests",
      "verification_requests",
      "reciprocity_requests",
    ] as const;
    for (const failed of lists) {
      const out = await call("get_my_requests", [failed]);
      for (const key of lists) {
        if (key === failed) {
          expect(out[key], `${failed} failed → ${key}`).toBeNull();
        } else {
          expect(out[key], `${failed} failed → ${key}`).toEqual(HEALTHY[key]);
        }
      }
    }
  });

  it("a pending name change is never reported as absent, which would make the member file it twice", async () => {
    const out = await call("get_my_requests", ["name_change_requests"]);
    expect(out.name_change_requests).not.toEqual([]);
  });

  it("TRUE DIRECTION: a member who has filed nothing still gets three empty lists", async () => {
    const out = await call("get_my_requests", [], {
      ...HEALTHY,
      name_change_requests: [],
      verification_requests: [],
      reciprocity_requests: [],
    });
    expect(out.name_change_requests).toEqual([]);
    expect(out.verification_requests).toEqual([]);
    expect(out.reciprocity_requests).toEqual([]);
    expect(out.unreadable).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. get_my_renewals
// ═══════════════════════════════════════════════════════════════════════════

describe("get_my_renewals", () => {
  it("an unreadable credential list is null, never 'nothing is due'", async () => {
    const out = await call("get_my_renewals", ["certifications"]);
    expect(out.renewals).toBeNull();
    expect(out.unreadable).toEqual(["certifications"]);
  });

  it("an unreadable cert_schedules still returns the credentials, and says the figure is not the scheduled one", async () => {
    const out = await call("get_my_renewals", ["cert_schedules"]);
    expect(Array.isArray(out.renewals)).toBe(true);
    expect(out.renewals).toHaveLength(1);
    expect(out.unreadable).toEqual(["cert_schedules"]);
  });

  it("TRUE DIRECTION: a healthy read still computes the scheduled due date", async () => {
    const out = await call("get_my_renewals");
    expect(out.unreadable).toEqual([]);
    const rows = out.renewals as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].credential).toBe("CAC");
    expect(rows[0].next_due_date).toBeTruthy();
  });

  it("TRUE DIRECTION: a member with no active credential still gets an empty list", async () => {
    const out = await call("get_my_renewals", [], {
      ...HEALTHY,
      certifications: [{ ...ACTIVE_CAC, status: "expired" }],
    });
    expect(out.renewals).toEqual([]);
    expect(out.unreadable).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. create_my_plan — refuses rather than narrating guesses
// ═══════════════════════════════════════════════════════════════════════════

/** The plan's own sentences. None may appear on a refusal. */
const PLAN_SENTENCES = [
  "% complete",
  "approved CEU hours",
  "required documents",
  "certification plan",
];

describe("create_my_plan on a record that did not answer", () => {
  const RECORD_TABLES = [
    "profiles",
    "certifications",
    "ceu_records",
    "applications",
    "document_requests",
  ] as const;

  it("refuses for each of the five reads behind it, one at a time", async () => {
    for (const table of RECORD_TABLES) {
      const out = await call("create_my_plan", [table]);
      expect(out.plan_unavailable, table).toBe(true);
      expect(out.unreadable, table).toEqual([table]);
      expect(out.note, table).toBe(PLAN_RECORD_UNAVAILABLE_NOTE);
    }
  });

  it("and states none of the plan's sentences, which would each be a guess", async () => {
    for (const table of RECORD_TABLES) {
      const text = JSON.stringify(await call("create_my_plan", [table]));
      for (const sentence of PLAN_SENTENCES) {
        expect(text, `${table}/${sentence}`).not.toContain(sentence);
      }
    }
  });

  it("an unreadable document_requests COUNT is caught, though its count is null rather than an error-free zero", async () => {
    const out = await call("create_my_plan", ["document_requests"]);
    expect(out.plan_unavailable).toBe(true);
    expect(JSON.stringify(out)).not.toContain("All required documents are on file");
  });

  it("names every failed table when more than one failed", async () => {
    const out = await call("create_my_plan", ["profiles", "ceu_records"]);
    expect(out.unreadable).toEqual(["profiles", "ceu_records"]);
  });

  it("leaks no Postgres text and tells the member nothing changed", async () => {
    const out = await call("create_my_plan", ["ceu_records"]);
    expect(JSON.stringify(out)).not.toContain(DB_DETAIL);
    expect(String(out.note)).toContain("Nothing on your account has changed");
  });
});

describe("create_my_plan keeps the answer it gave where the reads ANSWERED", () => {
  it("TRUE DIRECTION: a healthy record still produces the plan, not a refusal", async () => {
    const exec = executors();
    const text = String(await exec.create_my_plan({}));
    expect(text).toContain("Your personalized certification plan");
    expect(text).not.toContain(PLAN_RECORD_UNAVAILABLE_NOTE);
  });

  it("TRUE DIRECTION: an unreadable cert_schedules is #234's degraded plan, NOT this refusal", async () => {
    const exec = executors(["cert_schedules"]);
    const text = String(await exec.create_my_plan({}));
    expect(text).toContain("Your personalized certification plan");
    expect(text).not.toContain("plan_unavailable");
    expect(text).not.toContain(PLAN_RECORD_UNAVAILABLE_NOTE);
    // #234's sentence: it must not blame ABCAC for a requirement it published.
    expect(text).not.toContain("has not published the renewal requirement");
  });

  it("TRUE DIRECTION: a member with genuinely empty tables still gets a plan", async () => {
    const exec = executors([], {
      ...HEALTHY,
      certifications: [],
      ceu_records: [],
      applications: [],
    });
    const text = String(await exec.create_my_plan({}));
    expect(text).toContain("Your personalized certification plan");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. THE TWO WRITE PATHS
// ═══════════════════════════════════════════════════════════════════════════

describe("submit_name_change never files a request against a name it could not read", () => {
  it("refuses when the profiles read failed, rather than recording 'Member' as the legal name", async () => {
    const exec = executors(["profiles"]);
    await expect(
      exec.submit_name_change({ new_name: "Maria de la Cruz" }),
    ).rejects.toThrow(/could not read the name currently on your record/i);
  });

  it("the refusal carries no Postgres text and says nothing has changed", async () => {
    const exec = executors(["profiles"]);
    const err = await exec.submit_name_change({ new_name: "Maria de la Cruz" }).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain(DB_DETAIL);
    expect(String((err as Error).message)).toContain("Nothing has changed");
  });

  it("TRUE DIRECTION: a readable profile still files the request", async () => {
    const exec = executors();
    const out = String(await exec.submit_name_change({ new_name: "Maria de la Cruz" }));
    expect(out).toContain("Submitted name change request");
  });

  it("TRUE DIRECTION: a readable profile with no row still files it, under the old fallback", async () => {
    const exec = executors([], { ...HEALTHY, profiles: null });
    const out = String(await exec.submit_name_change({ new_name: "Maria de la Cruz" }));
    expect(out).toContain("Submitted name change request");
  });
});

describe("update_my_profile's locked-name gate fails closed", () => {
  it("refuses the name change when account_status could not be read", async () => {
    const exec = executors(["profiles"]);
    await expect(exec.update_my_profile({ name: "New Name" })).rejects.toThrow(
      /could not check whether your legal name is locked/i,
    );
  });

  it("and routes the member to the reviewed request instead", async () => {
    const exec = executors(["profiles"]);
    const err = await exec.update_my_profile({ name: "New Name" }).catch((e: Error) => e);
    expect(String((err as Error).message)).toContain("Name Change Request");
    expect(String((err as Error).message)).not.toContain(DB_DETAIL);
  });

  it("TRUE DIRECTION: an approved account still gets today's locked-name message", async () => {
    const exec = executors();
    await expect(exec.update_my_profile({ name: "New Name" })).rejects.toThrow(
      /locked on an approved account/i,
    );
  });

  it("TRUE DIRECTION: an unapproved account can still change its name", async () => {
    const exec = executors([], {
      ...HEALTHY,
      profiles: { ...PROFILE_ROW, account_status: "pending" },
    });
    const out = String(await exec.update_my_profile({ name: "New Name" }));
    expect(out).toContain("Updated your profile");
  });

  it("TRUE DIRECTION: a field that is not the name never reads account_status at all", async () => {
    const exec = executors(["profiles"]);
    const out = String(await exec.update_my_profile({ phone: "555-0199" }));
    expect(out).toContain("Updated your profile");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. THE SOURCE ITSELF — asserted against comment-blanked text
// ═══════════════════════════════════════════════════════════════════════════

const SOURCE = blankComments(
  readFileSync(path.join(process.cwd(), "src/lib/assistant/member-tools.ts"), "utf8"),
);

describe("the source keeps no read whose error is discarded", () => {
  it("no executor destructures `data` out of an awaited query without its error", () => {
    // `const { data } = await sb` and `const { data: x } = await sb` are the
    // two spellings that drop the error. Reads that bind the error, and the
    // destructuring of an already-awaited result object, do not match.
    const dropped = SOURCE.match(/const \{ data(: \w+)? \} = await sb/g) ?? [];
    expect(dropped).toEqual([]);
  });

  it("the refusal sentence exists exactly once, so there is one wording to review", () => {
    expect(SOURCE.split("PLAN_RECORD_UNAVAILABLE_NOTE =")).toHaveLength(2);
  });

  it("the shared reporter is what logs, so no failed read is silent", () => {
    expect(SOURCE).toContain("function reportUnreadable(");
    expect(SOURCE.match(/reportUnreadable\(\[/g) ?? []).not.toEqual([]);
  });
});
