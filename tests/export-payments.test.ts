import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockUser: { id: string } | null;
let mockProfileRow: { portal_role: string | null } | null;
let mockPayments: unknown[] | null;

function makeQuery() {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = vi.fn(chain);
  builder.eq = vi.fn(chain);
  builder.order = vi.fn(() =>
    Promise.resolve({ data: mockPayments, error: null }),
  );
  builder.maybeSingle = vi.fn(() =>
    Promise.resolve({ data: mockProfileRow, error: null }),
  );
  return builder;
}

const sb = {
  auth: {
    getUser: vi.fn(() => Promise.resolve({ data: { user: mockUser } })),
  },
  from: vi.fn(() => makeQuery()),
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => sb,
}));

import { GET } from "@/app/api/admin/export/payments/route";

/** Next always hands a route handler a Request; these tests do too. */
const EXPORT_URL = "https://abcac.test/api/admin/export/payments";
const csvRequest = (query = "") => new Request(`${EXPORT_URL}${query}`);

beforeEach(() => {
  mockUser = { id: "admin-1" };
  mockProfileRow = { portal_role: "admin" };
  mockPayments = [];
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/admin/export/payments — admin gating", () => {
  it("403 when there is no session", async () => {
    mockUser = null;
    expect((await GET(csvRequest())).status).toBe(403);
  });

  it("403 for a non-admin member", async () => {
    mockProfileRow = { portal_role: "member" };
    expect((await GET(csvRequest())).status).toBe(403);
  });

  it("403 when the profile row is missing", async () => {
    mockProfileRow = null;
    expect((await GET(csvRequest())).status).toBe(403);
  });

  it("200 text/csv attachment for an admin caller", async () => {
    const res = await GET(csvRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    expect(res.headers.get("Content-Disposition")).toContain("payments");
  });
});

describe("GET /api/admin/export/payments — CSV shape & escaping", () => {
  it("emits the expected header row", async () => {
    const text = await (await GET(csvRequest())).text();
    expect(text.split("\n")[0]).toBe("Date,Product,Amount,Currency,Status,Slug,Source,Member");
  });

  it("renders one row per payment with cents converted to dollars", async () => {
    mockPayments = [
      {
        created_at: "2024-05-06T12:00:00Z",
        product_name: "Annual Dues",
        amount_cents: 12345,
        currency: "USD",
        status: "paid",
        slug: "annual-dues",
        member_id: "member-syn-1",
        stripe_session_id: "cs_live_syn1",
      },
    ];
    const lines = (await (await GET(csvRequest())).text()).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("2024-05-06,Annual Dues,123.45,USD,paid,annual-dues,stripe,linked");
  });

  it("leaves amount blank when amount_cents is null", async () => {
    mockPayments = [
      {
        created_at: "2024-05-06T12:00:00Z",
        product_name: "X",
        amount_cents: null,
        currency: "USD",
        status: "paid",
        slug: "x",
        member_id: "member-syn-1",
        stripe_session_id: "cs_live_syn1",
      },
    ];
    const row = (await (await GET(csvRequest())).text()).split("\n")[1];
    expect(row).toBe("2024-05-06,X,,USD,paid,x,stripe,linked");
  });

  it("neutralizes a formula-injection product name", async () => {
    mockPayments = [
      {
        created_at: "2024-05-06T12:00:00Z",
        product_name: "=HYPERLINK(\"http://evil\")",
        amount_cents: 100,
        currency: "USD",
        status: "paid",
        slug: "@cmd",
        member_id: "member-syn-1",
        stripe_session_id: "cs_live_syn1",
      },
    ];
    const row = (await (await GET(csvRequest())).text()).split("\n")[1];
    // product_name contains no comma but starts with "=" -> prefixed with "'".
    expect(row).toContain(`'=HYPERLINK`);
    expect(row).toContain("'@cmd");
    expect(row).not.toMatch(/(^|,)=/);
    expect(row).not.toMatch(/(^|,)@/);
  });

  it("quotes a product name containing a comma", async () => {
    mockPayments = [
      {
        created_at: "2024-05-06T12:00:00Z",
        product_name: "Dues, Annual",
        amount_cents: 100,
        currency: "USD",
        status: "paid",
        slug: "x",
        member_id: "member-syn-1",
        stripe_session_id: "cs_live_syn1",
      },
    ];
    const text = await (await GET(csvRequest())).text();
    expect(text).toContain(`"Dues, Annual"`);
  });
});

// ── The export is a finance document: its Amount column gets summed ──────────
//
// Every fixture below is synthetic — made-up ids, made-up amounts, no real
// member names, emails or charge ids.

describe("GET /api/admin/export/payments — fabricated rows", () => {
  /** Real money, the known seeded fake, a new flavour of fake, and a bare row. */
  const MIXED = [
    {
      created_at: "2026-06-01T12:00:00Z",
      product_name: "Real Fee",
      amount_cents: 15000,
      currency: "USD",
      status: "paid",
      slug: "real-fee",
      member_id: "member-syn-1",
      stripe_session_id: "cs_live_syn1",
    },
    {
      created_at: "2026-06-02T12:00:00Z",
      product_name: "Seeded Fee",
      amount_cents: 8825,
      currency: "USD",
      status: "paid",
      slug: "seeded-fee",
      member_id: null,
      stripe_session_id: "cs_demo_syn2",
    },
    {
      created_at: "2026-06-03T12:00:00Z",
      product_name: "Newly Invented Fake",
      amount_cents: 4444,
      currency: "USD",
      status: "paid",
      slug: "fake-fee",
      member_id: null,
      stripe_session_id: "cs_sample_syn3",
    },
    {
      created_at: "2026-06-04T12:00:00Z",
      product_name: "No Reference",
      amount_cents: 777,
      currency: "USD",
      status: "paid",
      slug: "mystery-fee",
      member_id: null,
      stripe_session_id: null,
    },
  ];

  it("exports only rows Stripe can account for", async () => {
    mockPayments = MIXED;
    const lines = (await (await GET(csvRequest())).text()).split("\n");
    expect(lines).toHaveLength(2); // header + the one real row
    expect(lines[1]).toContain("Real Fee");
    expect(lines.join("\n")).not.toContain("Seeded Fee");
    expect(lines.join("\n")).not.toContain("Newly Invented Fake");
    expect(lines.join("\n")).not.toContain("No Reference");
  });

  it("sums to real money only — the whole point of the filter", async () => {
    mockPayments = MIXED;
    const lines = (await (await GET(csvRequest())).text()).split("\n");
    const total = lines
      .slice(1)
      .map((line) => Number(line.split(",")[2]))
      .reduce((s, n) => s + n, 0);
    expect(total).toBe(150); // not 150 + 88.25 + 44.44 + 7.77
  });

  it("?include=all keeps every row, labelled, so the rows can be cleaned up", async () => {
    mockPayments = MIXED;
    const text = await (await GET(csvRequest("?include=all"))).text();
    const lines = text.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain(",stripe,linked");
    expect(lines[2]).toContain(",fabricated-demo,unlinked");
    expect(lines[3]).toContain(",fabricated-demo,unlinked");
    expect(lines[4]).toContain(",no-stripe-reference,unlinked");
  });

  it("names the full file differently so the two exports are never confused", async () => {
    mockPayments = MIXED;
    const real = await GET(csvRequest());
    const all = await GET(csvRequest("?include=all"));
    expect(real.headers.get("Content-Disposition")).not.toContain("-all-");
    expect(all.headers.get("Content-Disposition")).toContain("-all-");
  });
});
