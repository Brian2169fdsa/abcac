import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// GET /api/account/export is the OLD address of the member data export. It must
// return exactly what the allow-listed export at /account/export returns —
// never raw rows, which carried staff-only columns.

let mockUser: { id: string } | null;
let tableData: Record<string, unknown>;
let eqCalls: Array<{ table: string; column: string; value: unknown }>;

function makeQuery(table: string) {
  const result = () => ({ data: tableData[table] ?? null, error: null });
  const builder: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  };
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn((column: string, value: unknown) => {
    eqCalls.push({ table, column, value });
    return builder;
  });
  // The export pages list sections (.order + .range); one page is enough here.
  builder.order = vi.fn(() => builder);
  builder.range = vi.fn(() => builder);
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

import { GET } from "@/app/api/account/export/route";
import { GET as NEW_GET } from "@/app/(portal)/account/export/route";
import { EXPORT_TABLES } from "@/app/(portal)/account/export/member-export";

const UID = "user-42";

beforeEach(() => {
  mockUser = { id: UID };
  tableData = {
    profiles: {
      id: UID,
      email: "me@example.com",
      first_name: "Pat",
      account_review_notes: "STAFF ONLY: looks suspicious",
      stripe_customer_id: "cus_secret",
      portal_role: "member",
    },
    certifications: [{ id: "c1", member_id: UID, cert_type: "CADAC" }],
    invoices: [{ id: "i1", member_id: UID, invoice_number: "INV-1", stripe_payment_intent: "pi_secret" }],
    payments: [{ id: "p1", member_id: UID, stripe_session_id: "cs_secret", stripe_event_id: "evt_secret" }],
  };
  eqCalls = [];
  vi.clearAllMocks();
});

describe("GET /api/account/export — access", () => {
  it("401 with no session, and reads nothing", async () => {
    mockUser = null;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(sb.from).not.toHaveBeenCalled();
  });

  it("returns a private, uncached JSON attachment", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(res.headers.get("Content-Disposition")).toContain("attachment");
    expect(res.headers.get("Content-Disposition")).toContain("my-data");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("scopes every query to the signed-in member", async () => {
    await GET();
    expect(eqCalls.length).toBeGreaterThanOrEqual(EXPORT_TABLES.length);
    for (const spec of EXPORT_TABLES) {
      expect(eqCalls).toContainEqual({ table: spec.table, column: spec.ownerColumn, value: UID });
    }
  });
});

describe("GET /api/account/export — same allow-listed file as /account/export", () => {
  it("never returns staff-only columns", async () => {
    const text = await (await GET()).text();
    for (const secret of ["STAFF ONLY", "account_review_notes", "cus_secret", "stripe_customer_id", "portal_role", "pi_secret", "cs_secret", "evt_secret"]) {
      expect(text, secret).not.toContain(secret);
    }
    const body = JSON.parse(text);
    expect(body.profile).toEqual({ id: UID, email: "me@example.com", first_name: "Pat" });
    expect(body.certifications).toEqual([{ id: "c1", member_id: UID, cert_type: "CADAC" }]);
  });

  it("returns exactly the new export's document", async () => {
    const strip = (doc: Record<string, unknown>) => ({ ...doc, exported_at: null });
    const oldBody = JSON.parse(await (await GET()).text());
    const newBody = JSON.parse(await (await NEW_GET()).text());
    expect(strip(oldBody)).toEqual(strip(newBody));
    expect(Object.keys(oldBody)).toEqual(Object.keys(newBody));
    for (const spec of EXPORT_TABLES) expect(oldBody).toHaveProperty(spec.key);
  });

  it("has no query of its own (no select in the route file)", () => {
    const source = readFileSync(path.resolve(__dirname, "../src/app/api/account/export/route.ts"), "utf8");
    expect(source).not.toContain("select(");
    expect(source).not.toMatch(/\.from\(/);
    expect(source).toContain("buildMemberExport");
  });
});
