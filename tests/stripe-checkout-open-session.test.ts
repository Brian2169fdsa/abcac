import { describe, it, expect, vi, beforeEach } from "vitest";

// Both checkout routes ask lib/stripe-open-checkout.ts what is already open for
// the record before they create a Checkout Session. These tests pin what the
// routes do with each answer; the lookup itself is covered in
// stripe-open-checkout.test.ts.

const sessionsCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: true,
  stripe: { checkout: { sessions: { create: (...a: unknown[]) => sessionsCreate(...a) } } },
}));

const resolveOpenCheckout = vi.fn();
vi.mock("@/lib/stripe-open-checkout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stripe-open-checkout")>()),
  resolveOpenCheckout: (...a: unknown[]) => resolveOpenCheckout(...a),
}));

let serverClient: unknown;
let adminClient: ReturnType<typeof fakeAdmin>;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverClient,
  createSupabaseAdminClient: () => adminClient,
}));

import { POST as invoiceCheckout } from "@/app/api/stripe/invoice-checkout/route";
import { POST as checkout } from "@/app/api/stripe/checkout/route";

const INVOICE = { id: "inv-1", member_id: "user-1", status: "unpaid", amount_cents: 15000, description: "Records fee", invoice_number: "INV-0001" };
const RECIPROCITY = { id: "rr-1", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Texas", status: "pending", payment_status: "unpaid" };
const PROFILE = { stripe_customer_id: null, first_name: "Jamie", last_name: "Counselor", email: "jamie@example.com", phone: "480-555-1212" };

function fakeAdmin() {
  const calls: { table: string; op: string; payload: unknown }[] = [];
  return {
    calls,
    from(table: string) {
      const b: Record<string, unknown> = {};
      b.insert = (payload: unknown) => { calls.push({ table, op: "insert", payload }); return b; };
      b.update = (payload: unknown) => { calls.push({ table, op: "update", payload }); return b; };
      b.select = () => b;
      b.eq = () => b;
      b.single = async () => ({ data: table === "payment_submissions" ? { id: "ps-1" } : INVOICE, error: null });
      b.maybeSingle = async () => ({ data: null, error: null });
      return b;
    },
  };
}

function fakeServer() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user-1", email: "jamie@example.com", user_metadata: {} } } }) },
    from(table: string) {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: table === "profiles" ? PROFILE : table === "reciprocity_requests" ? RECIPROCITY : null });
      return b;
    },
  };
}

const json = (url: string, body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body) });
const payInvoice = () => invoiceCheckout(json("http://localhost/api/stripe/invoice-checkout", { invoice_id: "inv-1" }));
const payReciprocity = () => checkout(json("http://localhost/api/stripe/checkout", { slug: "icrc-reciprocity-transfer", reciprocityRequestId: "rr-1" }));

beforeEach(() => {
  vi.clearAllMocks();
  serverClient = fakeServer();
  adminClient = fakeAdmin();
  process.env.STRIPE_SECRET_KEY = "sk_test_unit";
  sessionsCreate.mockResolvedValue({ id: "cs_new", url: "https://stripe.test/new-session" });
  resolveOpenCheckout.mockResolvedValue({ kind: "none" });
});

describe.each([
  ["invoice checkout", payInvoice, { linkedRecordType: "invoices", linkedRecordId: "inv-1", productSlug: "invoice", amountCents: 15000 }],
  ["reciprocity fee checkout", payReciprocity, { linkedRecordType: "reciprocity_requests", linkedRecordId: "rr-1", productSlug: "icrc-reciprocity-transfer" }],
] as const)("%s — one open Checkout Session per record", (_name, pay, expectedQuery) => {
  it("asks what is already open for exactly this member and record", async () => {
    await pay();
    expect(resolveOpenCheckout).toHaveBeenCalledTimes(1);
    expect(resolveOpenCheckout.mock.calls[0][2]).toMatchObject({ memberId: "user-1", ...expectedQuery });
  });

  it("creates a session when nothing is open", async () => {
    const res = await pay();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/new-session" });
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
  });

  it("returns the session that is already open instead of creating a second one", async () => {
    resolveOpenCheckout.mockResolvedValue({ kind: "reuse", url: "https://stripe.test/open-session", sessionId: "cs_open", submissionId: "ps-0" });
    const res = await pay();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/open-session" });
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls.filter((c) => c.table === "payment_submissions" && c.op === "insert")).toHaveLength(0);
  });

  it("refuses with a plain sentence while an earlier payment is still being confirmed", async () => {
    resolveOpenCheckout.mockResolvedValue({ kind: "in_progress", sessionId: "cs_done" });
    const res = await pay();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("payment_in_progress");
    expect(body.message).toMatch(/still being confirmed/);
    expect(body.message).toMatch(/do not need to pay again/);
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls.filter((c) => c.table === "payment_submissions" && c.op === "insert")).toHaveLength(0);
  });
});

describe("checkout metadata stays inside Stripe's limits", () => {
  it("shortens a long invoice description in metadata and in the product name", async () => {
    const long = "Records fee ".repeat(60); // 720 characters
    const invoice = { ...INVOICE, description: long };
    adminClient = fakeAdmin();
    const original = adminClient.from.bind(adminClient);
    adminClient.from = (table: string) => {
      const b = original(table);
      if (table === "invoices") b.single = async () => ({ data: invoice, error: null });
      return b;
    };
    const res = await payInvoice();
    expect(res.status).toBe(200);
    const args = sessionsCreate.mock.calls[0][0] as { metadata: Record<string, string>; line_items: { price_data: { product_data: { name: string } } }[] };
    expect(args.metadata.product_name.length).toBe(500);
    expect(args.line_items[0].price_data.product_data.name.length).toBe(250);
    for (const value of Object.values(args.metadata)) expect(value.length).toBeLessThanOrEqual(500);
  });

  it("never lets browser-sent metadata push a checkout over 50 keys or replace a server key", async () => {
    const metadata: Record<string, string> = { member_id: "someone-else", slug: "cheap", note: "n".repeat(900) };
    for (let i = 0; i < 80; i++) metadata[`extra_${i}`] = "x";
    const res = await checkout(json("http://localhost/api/stripe/checkout", { slug: "icrc-reciprocity-transfer", reciprocityRequestId: "rr-1", metadata }));
    expect(res.status).toBe(200);
    const sent = (sessionsCreate.mock.calls[0][0] as { metadata: Record<string, string> }).metadata;
    expect(Object.keys(sent).length).toBeLessThanOrEqual(50);
    expect(sent.member_id).toBe("user-1");
    expect(sent.slug).toBe("icrc-reciprocity-transfer");
    expect(sent.reciprocity_request_id).toBe("rr-1");
    expect(sent.payment_submission_id).toBe("ps-1");
    expect(sent.note.length).toBe(500);
  });
});
