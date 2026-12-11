import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";

let mockUser: { id: string } | null;
let tableData: Record<string, unknown>;
let eqCalls: Array<{ table: string; column: string; value: unknown }>;

function makeQuery(table: string) {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn((column: string, value: unknown) => {
    eqCalls.push({ table, column, value });
    return builder;
  });
  builder.maybeSingle = vi.fn(() => Promise.resolve({ data: tableData[table] ?? null, error: null }));
  return builder;
}

const sb = {
  auth: { getUser: vi.fn(() => Promise.resolve({ data: { user: mockUser } })) },
  from: vi.fn((table: string) => makeQuery(table)),
};

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: () => sb }));

import { GET } from "@/app/api/account/certificate/[id]/route";

const CERT_ID = "0b0e6a52-7c1f-4c58-9a44-3f2a5b1c9d10";
const cert = (over: Record<string, unknown> = {}) => ({
  id: CERT_ID,
  member_id: "user-42",
  cert_type: "CADAC",
  cert_number: "AZ-CADAC-50403",
  ic_rc_level: "ADC",
  issued_date: "2024-05-19",
  expiration_date: "2999-05-19",
  status: "active",
  ...over,
});

const call = (id = CERT_ID, query = "") =>
  GET(new Request(`https://portal.example.org/api/account/certificate/${id}${query}`), { params: { id } });

beforeEach(() => {
  mockUser = { id: "user-42" };
  eqCalls = [];
  tableData = {
    profiles: { first_name: "Linda", last_name: "Tran", account_status: "approved" },
    certifications: cert(),
  };
  sb.from.mockClear();
});

describe("GET /api/account/certificate/[id]", () => {
  it("401s when signed out, without touching the database", async () => {
    mockUser = null;
    const res = await call();
    expect(res.status).toBe(401);
    expect(sb.from).not.toHaveBeenCalled();
  });

  it("404s for a malformed id", async () => {
    expect((await call("../../etc/passwd")).status).toBe(404);
    expect(sb.from).not.toHaveBeenCalled();
  });

  it("returns the certificate PDF for the member's own active credential", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="ABCAC-Certificate-CADAC.pdf"');
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const doc = await PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
    expect(doc.getPageCount()).toBe(1);
    // The row is looked up by id AND by the signed-in member.
    expect(eqCalls).toContainEqual({ table: "certifications", column: "id", value: CERT_ID });
    expect(eqCalls).toContainEqual({ table: "certifications", column: "member_id", value: "user-42" });
    expect(eqCalls).toContainEqual({ table: "profiles", column: "id", value: "user-42" });
  });

  it("returns the wallet card for ?kind=wallet", async () => {
    const res = await call(CERT_ID, "?kind=wallet");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain("ABCAC-Wallet-Card-CADAC.pdf");
    const doc = await PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
    expect(doc.getPage(0).getSize().width).toBe(243);
  });

  it("404s when the credential is not the member's", async () => {
    tableData.certifications = null;
    expect((await call()).status).toBe(404);
    // Even if a row somehow came back for another member, it is not served.
    tableData.certifications = cert({ member_id: "someone-else" });
    expect((await call()).status).toBe(404);
  });

  it.each(["pending", "expired", "revoked", "suspended", null])("403s for a %s credential", async (status) => {
    tableData.certifications = cert({ status });
    const res = await call();
    expect(res.status).toBe(403);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
  });

  it("403s for an active row whose expiration date has passed", async () => {
    tableData.certifications = cert({ expiration_date: "2020-01-01" });
    expect((await call()).status).toBe(403);
  });

  it.each(["pending", "rejected", "deactivated"])("403s when the account is %s", async (account_status) => {
    tableData.profiles = { first_name: "Linda", last_name: "Tran", account_status };
    expect((await call()).status).toBe(403);
  });

  it("sanitizes the download filename for historical credential names", async () => {
    tableData.certifications = cert({ cert_type: 'CAC/ADC"x' });
    const res = await call();
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="ABCAC-Certificate-CAC-ADC-x.pdf"');
  });
});
