import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockUser: { id: string } | null;
let mockProfileRow: { portal_role: string | null } | null;
let mockPayments: unknown[] | null;
let mockSubmissions: unknown[] | null;
let submissionIdsAsked: unknown;

function makeQuery() {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = vi.fn(chain);
  builder.eq = vi.fn(chain);
  builder.order = vi.fn(() =>
    Promise.resolve({ data: mockPayments, error: null }),
  );
  // payment_submissions lookup for offline rows: .select(...).in("id", ids)
  builder.in = vi.fn((_col: string, ids: unknown) => {
    submissionIdsAsked = ids;
    return Promise.resolve({ data: mockSubmissions, error: null });
  });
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

beforeEach(() => {
  mockUser = { id: "admin-1" };
  mockProfileRow = { portal_role: "admin" };
  mockPayments = [];
  mockSubmissions = [];
  submissionIdsAsked = undefined;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/admin/export/payments — admin gating", () => {
  it("403 when there is no session", async () => {
    mockUser = null;
    expect((await GET()).status).toBe(403);
  });

  it("403 for a non-admin member", async () => {
    mockProfileRow = { portal_role: "member" };
    expect((await GET()).status).toBe(403);
  });

  it("403 when the profile row is missing", async () => {
    mockProfileRow = null;
    expect((await GET()).status).toBe(403);
  });

  it("200 text/csv attachment for an admin caller", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    expect(res.headers.get("Content-Disposition")).toContain("payments");
  });
});

describe("GET /api/admin/export/payments — CSV shape & escaping", () => {
  it("emits the expected header row", async () => {
    const text = await (await GET()).text();
    expect(text.split("\n")[0]).toBe("Date,Product,Amount,Currency,Status,Slug,Refunded,Net,Paid by");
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
      },
    ];
    const lines = (await (await GET()).text()).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("2024-05-06,Annual Dues,123.45,USD,paid,annual-dues,0.00,123.45,Stripe");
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
      },
    ];
    const row = (await (await GET()).text()).split("\n")[1];
    expect(row).toBe("2024-05-06,X,,USD,paid,x,0.00,0.00,Stripe");
  });

  it("adds refunded and net columns that follow the shared revenue rule", async () => {
    const base = { created_at: "2024-05-06T12:00:00Z", product_name: "Fee", currency: "usd", slug: "fee" };
    mockPayments = [
      { ...base, amount_cents: 15000, status: "partially_refunded", refunded_cents: 5000 },
      { ...base, amount_cents: 15000, status: "refunded", refunded_cents: 15000 },
      { ...base, amount_cents: 15000, status: "disputed", refunded_cents: 0 },
      { ...base, amount_cents: 15000, status: "dispute_lost", refunded_cents: 0 },
      { ...base, amount_cents: 15000, status: "failed" },
      { ...base, amount_cents: 0, status: "subscription_cancelled" },
      // refunded_cents larger than the charge never produces a negative net.
      { ...base, amount_cents: 15000, status: "partially_refunded", refunded_cents: 99999 },
    ];
    const lines = (await (await GET()).text()).split("\n").slice(1);
    expect(lines).toEqual([
      "2024-05-06,Fee,150.00,usd,partially_refunded,fee,50.00,100.00,Stripe",
      "2024-05-06,Fee,150.00,usd,refunded,fee,150.00,0.00,Stripe",
      "2024-05-06,Fee,150.00,usd,disputed,fee,0.00,0.00,Stripe",
      "2024-05-06,Fee,150.00,usd,dispute_lost,fee,0.00,0.00,Stripe",
      "2024-05-06,Fee,150.00,usd,failed,fee,0.00,0.00,Stripe",
      "2024-05-06,Fee,0.00,usd,subscription_cancelled,fee,0.00,0.00,Stripe",
      "2024-05-06,Fee,150.00,usd,partially_refunded,fee,150.00,0.00,Stripe",
    ]);
  });

  it("says how each payment was paid, with method and reference for offline payments", async () => {
    const base = { created_at: "2024-05-06T12:00:00Z", product_name: "Fee", currency: "usd", slug: "fee", amount_cents: 15000, status: "paid" };
    mockPayments = [
      { ...base, mode: "payment", stripe_event_id: "evt_1", payment_submission_id: "sub-stripe" },
      { ...base, mode: "subscription", stripe_event_id: "evt_2" },
      { ...base, mode: "offline", stripe_event_id: "offline:invoice:i1", payment_submission_id: "sub-1" },
      { ...base, mode: "offline", stripe_event_id: "offline:application:a1", payment_submission_id: "sub-2" },
      // Recognised by the event key alone; its attached form was never saved.
      { ...base, mode: "payment", stripe_event_id: "offline:testing_request:t1" },
      // A reference that looks like a formula is neutralised like any other cell.
      { ...base, mode: "offline", stripe_event_id: "offline:invoice:i2", payment_submission_id: "sub-3" },
    ];
    mockSubmissions = [
      { id: "sub-1", form_payload: { offline_payment: { method: "check", reference: "1042", received_on: "2024-05-05", recorded_by: "staff-1" } } },
      { id: "sub-2", form_payload: { offline_payment: { method: "cash", reference: null } } },
      { id: "sub-3", form_payload: { offline_payment: { method: "other", reference: "=1+1" } } },
    ];
    const lines = (await (await GET()).text()).split("\n").slice(1);
    expect(lines.map((l) => l.split(",").slice(8).join(","))).toEqual([
      "Stripe",
      "Stripe",
      "Offline (Check #1042)",
      "Offline (Cash)",
      "Offline",
      "Offline (Other #=1+1)",
    ]);
    // Only the offline rows' forms are looked up.
    expect(submissionIdsAsked).toEqual(["sub-1", "sub-2", "sub-3"]);
    // Existing columns keep their position.
    expect(lines[2].split(",").slice(0, 8).join(",")).toBe("2024-05-06,Fee,150.00,usd,paid,fee,0.00,150.00");
  });

  it("does not query attached forms when there are no offline payments", async () => {
    mockPayments = [{ created_at: "2024-05-06T12:00:00Z", product_name: "Fee", amount_cents: 100, currency: "usd", status: "paid", slug: "fee", mode: "payment" }];
    await GET();
    expect(submissionIdsAsked).toBeUndefined();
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
      },
    ];
    const row = (await (await GET()).text()).split("\n")[1];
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
      },
    ];
    const text = await (await GET()).text();
    expect(text).toContain(`"Dues, Annual"`);
  });
});
