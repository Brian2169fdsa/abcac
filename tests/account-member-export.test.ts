import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

let mockUser: { id: string } | null;
let tableData: Record<string, unknown>;
let tableErrors: Record<string, boolean>;
let queries: Array<{ table: string; select: string; filters: Array<[string, unknown]>; range?: [number, number]; order?: string }>;

function makeQuery(table: string) {
  const record: (typeof queries)[number] = { table, select: "", filters: [] };
  queries.push(record);
  // List reads are served through their .range() window, the way PostgREST would.
  const result = () => {
    if (tableErrors[table]) return { data: null, error: { message: "boom" } };
    const data = tableData[table] ?? null;
    return { data: Array.isArray(data) && record.range ? data.slice(record.range[0], record.range[1] + 1) : data, error: null };
  };
  const builder: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  };
  builder.select = vi.fn((columns: string) => { record.select = columns; return builder; });
  builder.eq = vi.fn((column: string, value: unknown) => { record.filters.push([column, value]); return builder; });
  builder.order = vi.fn((column: string) => { record.order = column; return builder; });
  builder.range = vi.fn((from: number, to: number) => { record.range = [from, to]; return builder; });
  builder.maybeSingle = vi.fn(() => {
    const r = result();
    return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data });
  });
  return builder;
}

const sb = {
  auth: { getUser: vi.fn(() => Promise.resolve({ data: { user: mockUser } })) },
  from: vi.fn((table: string) => makeQuery(table)),
};

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: () => sb }));

import { GET } from "@/app/(portal)/account/export/route";
import {
  EXPORT_MAX_ROWS_PER_SECTION,
  EXPORT_PAGE_SIZE,
  EXPORT_TABLES,
  buildMemberExport,
  pickExportRow,
} from "@/app/(portal)/account/export/member-export";
import { makeQueryFake, page } from "./helpers/query-fake";

const UID = "user-42";

beforeEach(() => {
  mockUser = { id: UID };
  tableData = {};
  tableErrors = {};
  queries = [];
  vi.clearAllMocks();
});

async function exported() {
  const res = await GET();
  return JSON.parse(await res.text());
}

describe("GET /account/export — access", () => {
  it("401 with no session, and reads nothing", async () => {
    mockUser = null;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(queries).toHaveLength(0);
  });

  it("returns a private, uncached JSON attachment", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename="abcac-my-data-\d{4}-\d{2}-\d{2}\.json"/);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("scopes every query to the signed-in member's id", async () => {
    await GET();
    expect(queries).toHaveLength(EXPORT_TABLES.length);
    for (const query of queries) {
      const spec = EXPORT_TABLES.filter((t) => t.table === query.table).find((t) => query.filters.some(([c]) => c === t.ownerColumn));
      expect(spec, `owner filter on ${query.table}`).toBeTruthy();
      expect(query.filters).toContainEqual([spec!.ownerColumn, UID]);
    }
    expect(queries.find((q) => q.table === "profiles")!.filters).toEqual([["id", UID]]);
  });

  it("only asks for tasks that staff shared with the member", async () => {
    await GET();
    expect(queries.find((q) => q.table === "member_tasks")!.filters).toEqual([["member_id", UID], ["visible_to_member", true]]);
  });
});

describe("GET /account/export — contents", () => {
  it("includes every section that holds the member's own data", async () => {
    const body = await exported();
    for (const key of [
      "profile", "certifications", "ceu_records", "documents", "document_requests", "employment_records",
      "other_certifications", "supervision_records", "supervision_received", "supervision_authorizations",
      "applications", "application_signer_requests", "name_change_requests", "verification_requests",
      "reciprocity_requests", "testing_requests", "invoices", "payments", "payment_submissions", "messages",
      "notifications", "notification_preferences", "tasks",
    ]) {
      expect(body, key).toHaveProperty(key);
    }
    expect(body.exported_at).toBeTypeOf("string");
    expect(body.unavailable_sections).toEqual([]);
    expect(body.truncated).toBe(false);
    expect(body.truncated_sections).toEqual([]);
  });

  it("exports single-row sections as an object or null and lists as arrays", async () => {
    const empty = await exported();
    expect(empty.profile).toBeNull();
    expect(empty.notification_preferences).toBeNull();
    expect(empty.certifications).toEqual([]);
    expect(empty.messages).toEqual([]);

    tableData = {
      profiles: { id: UID, email: "me@example.com", first_name: "Sam" },
      notification_preferences: { member_id: UID, renewal_reminders: false },
      employment_records: [{ id: "e1", member_id: UID, employer_name: "Clinic", position_title: "Counselor" }],
      messages: [{ id: "m1", member_id: UID, subject: "Hello", body: "Hi", sender_role: "member" }],
    };
    const body = await exported();
    expect(body.profile).toEqual({ id: UID, email: "me@example.com", first_name: "Sam" });
    expect(body.notification_preferences).toEqual({ member_id: UID, renewal_reminders: false });
    expect(body.employment_records).toEqual([{ id: "e1", member_id: UID, employer_name: "Clinic", position_title: "Counselor" }]);
    expect(body.messages[0].subject).toBe("Hello");
  });

  it("never exports staff-only or secret columns", async () => {
    tableData = {
      profiles: { id: UID, email: "me@example.com", account_review_notes: "INTERNAL-1", stripe_customer_id: "cus_SECRET", portal_role: "member" },
      testing_requests: [
        { id: "t1", member_id: UID, exam_code: "ADC", status: "paid", smt_notes: "INTERNAL-2", admin_notes: "INTERNAL-3", stripe_session_id: "cs_SECRET" },
      ],
      supervision_authorizations: [{ id: "s1", member_id: UID, authorization_type: "CCS", admin_notes: "INTERNAL-4" }],
      reciprocity_requests: [{ id: "r1", member_id: UID, direction: "out", stripe_session_id: "cs_SECRET2", reviewed_by: "staff-9" }],
      invoices: [{ id: "i1", member_id: UID, invoice_number: "INV-1", amount_cents: 100, stripe_payment_intent: "pi_SECRET" }],
      payments: [{ id: "p1", member_id: UID, amount_cents: 100, stripe_session_id: "cs_SECRET3", stripe_event_id: "evt_SECRET" }],
      payment_submissions: [
        { id: "ps1", member_id: UID, product_slug: "x", stripe_session_id: "cs_SECRET4", form_payload: { recorded_by: "staff-9", note: "INTERNAL-5" } },
      ],
      application_signer_requests: [{ id: "sr1", member_id: UID, signer_name: "Dr. A", token_hash: "HASH_SECRET" }],
      member_tasks: [{ id: "k1", member_id: UID, title: "Send transcript", created_by: "staff-9", visible_to_member: true }],
      some_future_column_holder: [],
    };
    const text = await (await GET()).text();
    for (const leaked of [
      "INTERNAL-1", "INTERNAL-2", "INTERNAL-3", "INTERNAL-4", "INTERNAL-5", "SECRET", "staff-9",
      "account_review_notes", "smt_notes", "stripe_", "token_hash", "form_payload", "created_by", "reviewed_by", "portal_role",
    ]) {
      expect(text, leaked).not.toContain(leaked);
    }
    const body = JSON.parse(text);
    expect(body.testing_requests[0]).toMatchObject({ id: "t1", exam_code: "ADC", note_from_abcac: null });
    expect(body.tasks[0]).toEqual({ id: "k1", member_id: UID, title: "Send transcript" });
    expect(body.application_signer_requests[0]).toEqual({ id: "sr1", member_id: UID, signer_name: "Dr. A" });
  });

  it("drops a column added to a table later until it is allow-listed", async () => {
    tableData = { ceu_records: [{ id: "c1", member_id: UID, course_name: "Ethics", reviewer_private_score: 3 }] };
    const body = await exported();
    expect(body.ceu_records).toEqual([{ id: "c1", member_id: UID, course_name: "Ethics" }]);
  });

  it("keeps the reviewer notes the portal already shows the member", async () => {
    tableData = {
      ceu_records: [{ id: "c1", status: "rejected", admin_notes: "Certificate is illegible." }],
      documents: [{ id: "d1", status: "needs_revision", admin_notes: "Please upload both sides." }],
      applications: [{ id: "a1", status: "rejected", admin_notes: "Missing supervision hours." }],
      verification_requests: [{ id: "v1", status: "completed", admin_notes: "Verified by phone." }],
    };
    const body = await exported();
    expect(body.ceu_records[0].admin_notes).toBe("Certificate is illegible.");
    expect(body.documents[0].admin_notes).toBe("Please upload both sides.");
    expect(body.applications[0].admin_notes).toBe("Missing supervision hours.");
    expect(body.verification_requests[0].admin_notes).toBe("Verified by phone.");
  });

  it("exports the exam-request note only in the states where staff sent it to the member", async () => {
    tableData = {
      testing_requests: [
        { id: "t1", status: "on_hold", admin_notes: "Need a clearer ID." },
        { id: "t2", status: "cancelled", admin_notes: "Cancelled at your request." },
        { id: "t3", status: "processing", admin_notes: "call candidate re: SMT mismatch" },
      ],
    };
    const body = await exported();
    expect(body.testing_requests.map((r: { note_from_abcac: string | null }) => r.note_from_abcac)).toEqual([
      "Need a clearer ID.",
      "Cancelled at your request.",
      null,
    ]);
    expect(JSON.stringify(body)).not.toContain("SMT mismatch");
  });

  it("names a section it could not read instead of passing off a partial file as complete", async () => {
    tableData = { certifications: [{ id: "c1", member_id: UID }] };
    tableErrors = { invoices: true, profiles: true };
    const body = await exported();
    expect(body.unavailable_sections.sort()).toEqual(["invoices", "profile"]);
    expect(body.invoices).toEqual([]);
    expect(body.profile).toBeNull();
    expect(body.certifications).toEqual([{ id: "c1", member_id: UID }]);
  });

  it("survives a client that throws for one table", async () => {
    const throwing = {
      from: (table: string) => {
        if (table === "payments") throw new Error("network");
        return makeQuery(table);
      },
    };
    const body = await buildMemberExport(throwing, UID, new Date("2026-06-10T00:00:00Z"));
    expect(body.exported_at).toBe("2026-06-10T00:00:00.000Z");
    expect(body.unavailable_sections).toEqual(["payments"]);
    expect(body.payments).toEqual([]);
  });
});

// PostgREST caps an un-ranged read at its max-rows setting (1000 by default)
// and reports no error, so a busy section used to be cut off silently.
describe("buildMemberExport — paging", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${String(i).padStart(6, "0")}`, member_id: UID, title: `Notice ${i}` }));

  it("reads a section past the 1000-row cap, a window at a time, in a stable order", async () => {
    const all = rows(2 * EXPORT_PAGE_SIZE + 345);
    const fake = makeQueryFake((q) => (q.table === "notifications" ? { data: page(all, q) } : { data: null }));
    const body = await buildMemberExport(fake.client, UID);

    expect((body.notifications as unknown[]).length).toBe(all.length);
    expect((body.notifications as { id: string }[])[all.length - 1].id).toBe(all[all.length - 1].id);
    expect(new Set((body.notifications as { id: string }[]).map((r) => r.id)).size).toBe(all.length);
    expect(fake.on("notifications").map((q) => q.range)).toEqual([
      [0, EXPORT_PAGE_SIZE - 1],
      [EXPORT_PAGE_SIZE, 2 * EXPORT_PAGE_SIZE - 1],
      [2 * EXPORT_PAGE_SIZE, 3 * EXPORT_PAGE_SIZE - 1],
    ]);
    // Every window is owner-scoped and ordered, so windows cannot overlap or skip.
    for (const q of fake.on("notifications")) {
      expect(q.calls).toContainEqual(["eq", "member_id", UID]);
      expect(q.calls.find((c) => c[0] === "order")?.[1]).toBe("id");
    }
    expect(body.truncated).toBe(false);
    expect(body.truncated_sections).toEqual([]);
    expect(body.unavailable_sections).toEqual([]);
  });

  it("asks once more when a section is exactly one full window", async () => {
    const all = rows(EXPORT_PAGE_SIZE);
    const fake = makeQueryFake((q) => (q.table === "messages" ? { data: page(all, q) } : { data: null }));
    const body = await buildMemberExport(fake.client, UID);
    expect((body.messages as unknown[]).length).toBe(EXPORT_PAGE_SIZE);
    expect(fake.on("messages")).toHaveLength(2);
    expect(body.truncated).toBe(false);
  });

  it("keeps going when the server's cap is lower than the window asked for (uses the exact count)", async () => {
    const all = rows(250);
    const CAP = 100; // a project with max-rows = 100
    const fake = makeQueryFake((q) =>
      q.table === "notifications" ? { data: page(all, q).slice(0, CAP), count: all.length } : { data: null },
    );
    const body = await buildMemberExport(fake.client, UID);
    expect((body.notifications as unknown[]).length).toBe(250);
    expect(fake.on("notifications").map((q) => q.range?.[0])).toEqual([0, 100, 200]);
  });

  it("stops at the per-section ceiling and says the section is truncated", async () => {
    const all = rows(EXPORT_MAX_ROWS_PER_SECTION + 10);
    const fake = makeQueryFake((q) => (q.table === "notifications" ? { data: page(all, q) } : { data: null }));
    const body = await buildMemberExport(fake.client, UID);
    expect((body.notifications as unknown[]).length).toBe(EXPORT_MAX_ROWS_PER_SECTION);
    expect(body.truncated).toBe(true);
    expect(body.truncated_sections).toEqual(["notifications"]);
    // It never asks for a row past the ceiling.
    const last = fake.on("notifications").at(-1)!;
    expect(last.range![1]).toBe(EXPORT_MAX_ROWS_PER_SECTION - 1);
    expect(fake.on("notifications")).toHaveLength(EXPORT_MAX_ROWS_PER_SECTION / EXPORT_PAGE_SIZE);
  });

  it("a section of exactly the ceiling is complete, not truncated", async () => {
    const all = rows(EXPORT_MAX_ROWS_PER_SECTION);
    const fake = makeQueryFake((q) => (q.table === "notifications" ? { data: page(all, q), count: all.length } : { data: null }));
    const body = await buildMemberExport(fake.client, UID);
    expect((body.notifications as unknown[]).length).toBe(EXPORT_MAX_ROWS_PER_SECTION);
    expect(body.truncated).toBe(false);
  });

  it("a window that fails part-way makes the whole section unavailable, never a silent partial", async () => {
    const all = rows(EXPORT_PAGE_SIZE + 5);
    const fake = makeQueryFake((q) => {
      if (q.table !== "notifications") return { data: null };
      return q.range && q.range[0] > 0 ? { error: { message: "timeout" } } : { data: page(all, q) };
    });
    const body = await buildMemberExport(fake.client, UID);
    expect(body.unavailable_sections).toEqual(["notifications"]);
    expect(body.notifications).toEqual([]);
  });

  it("single-row sections are not paged", async () => {
    const fake = makeQueryFake((q) => (q.table === "profiles" ? { data: { id: UID, email: "me@example.com" } } : { data: null }));
    const body = await buildMemberExport(fake.client, UID);
    expect(body.profile).toEqual({ id: UID, email: "me@example.com" });
    expect(fake.on("profiles")[0].range).toBeUndefined();
  });
});

describe("pickExportRow", () => {
  const spec = EXPORT_TABLES.find((t) => t.key === "profile")!;
  it("returns null for non-rows", () => {
    expect(pickExportRow(spec, null)).toBeNull();
    expect(pickExportRow(spec, "x")).toBeNull();
    expect(pickExportRow(spec, [])).toBeNull();
  });
});

// Every allow-listed column must be a real column, so a typo cannot silently
// drop a field from the export. Checked against the migrations themselves.
describe("EXPORT_TABLES matches the schema in supabase/migrations", () => {
  const dir = path.resolve(__dirname, "../supabase/migrations");
  const sql = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(path.join(dir, f), "utf8")).join("\n")
    // Line comments can contain ";" and would cut a statement short.
    .replace(/--.*$/gm, "");

  function columnsOf(table: string): Set<string> {
    const columns = new Set<string>();
    const create = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\);`, "i").exec(sql);
    if (create) {
      for (const line of create[1].split("\n")) {
        const match = /^\s*([a-z_0-9]+)\s+[A-Za-z]/.exec(line);
        if (match && !["constraint", "primary", "unique", "check", "foreign"].includes(match[1].toLowerCase())) columns.add(match[1]);
      }
    }
    const alter = new RegExp(`ALTER TABLE (?:IF EXISTS )?(?:ONLY )?public\\.${table}\\b([\\s\\S]*?);`, "gi");
    for (let found = alter.exec(sql); found; found = alter.exec(sql)) {
      for (const add of found[1].matchAll(/ADD COLUMN (?:IF NOT EXISTS )?([a-z_0-9]+)/gi)) columns.add(add[1]);
    }
    return columns;
  }

  for (const spec of EXPORT_TABLES) {
    it(`${spec.key} → ${spec.table}`, () => {
      const real = columnsOf(spec.table);
      expect(real.size, `no columns parsed for ${spec.table}`).toBeGreaterThan(0);
      expect(real.has(spec.ownerColumn), `${spec.table}.${spec.ownerColumn}`).toBe(true);
      for (const column of [...spec.columns, ...Object.keys(spec.filters ?? {})]) {
        expect(real.has(column), `${spec.table}.${column}`).toBe(true);
      }
    });
  }

  it("leaves out exactly the columns documented as staff-only or secret", () => {
    const excluded: Record<string, string[]> = {};
    const seen = new Set<string>();
    for (const spec of EXPORT_TABLES) {
      if (seen.has(spec.table)) continue;
      seen.add(spec.table);
      const allowed = new Set(EXPORT_TABLES.filter((t) => t.table === spec.table).flatMap((t) => [...t.columns]));
      const left = [...columnsOf(spec.table)].filter((c) => !allowed.has(c)).sort();
      if (left.length) excluded[spec.table] = left;
    }
    expect(excluded).toEqual({
      application_signer_requests: ["token_hash"],
      invoices: ["stripe_payment_intent"],
      member_tasks: ["created_by", "visible_to_member"],
      payment_submissions: ["form_payload", "stripe_session_id"],
      payments: ["stripe_event_id", "stripe_session_id"],
      profiles: ["account_review_notes", "portal_role", "stripe_customer_id"],
      reciprocity_requests: ["reviewed_by", "stripe_session_id"],
      supervision_authorizations: ["admin_notes"],
      testing_requests: ["admin_notes", "smt_notes", "stripe_session_id"],
    });
  });
});
