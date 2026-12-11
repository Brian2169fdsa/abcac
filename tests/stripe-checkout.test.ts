import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks ---------------------------------------------------------------

const sessionsCreate = vi.fn();
let stripeConfigured = true;

vi.mock("@/lib/stripe", () => ({
  get isStripeConfigured() {
    return stripeConfigured;
  },
  stripe: {
    checkout: { sessions: { create: (...a: unknown[]) => sessionsCreate(...a) } },
  },
}));

const getProductBySlug = vi.fn();
const getPriceId = vi.fn();
vi.mock("@/lib/catalog", () => ({
  getProductBySlug: (s: string) => getProductBySlug(s),
  getPriceId: (s: string) => getPriceId(s),
  // portal-routing builds payment-option labels with it; the labels are unused here.
  formatPrice: () => "$0.00",
}));

// Supabase server client — by default, a signed-in member (checkout requires auth).
let serverClient: unknown;
let adminClient: ReturnType<typeof fakeAdminClient>;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverClient,
  createSupabaseAdminClient: () => adminClient,
}));

import { POST } from "@/app/api/stripe/checkout/route";

function req(body: unknown): Request {
  const withPaymentForm = body && typeof body === "object" && !Array.isArray(body) && "slug" in body && !("paymentForm" in body)
    ? { ...body, paymentForm: PAYMENT_FORM }
    : body;
  return new Request("http://localhost/api/stripe/checkout", {
    method: "POST",
    body: typeof withPaymentForm === "string" ? withPaymentForm : JSON.stringify(withPaymentForm),
  });
}

const PAYMENT_FORM = { firstName: "Jamie", lastName: "Counselor", email: "jamie@example.com", phone: "480-555-1212" };

// `paid` configures the "is this application's fee already settled?" lookups
// (`.select("id")…eq("status","paid").limit(1)`), per table; `paidError` makes
// that lookup fail.
function fakeAdminClient(opts: { paid?: { payment_submissions?: unknown[]; payments?: unknown[] }; paidError?: boolean } = {}) {
  const calls: { table: string; op: string; payload: unknown }[] = [];
  return {
    calls,
    from(table: string) {
      const builder: Record<string, unknown> = {};
      builder.insert = (payload: unknown) => { calls.push({ table, op: "insert", payload }); return builder; };
      builder.update = (payload: unknown) => { calls.push({ table, op: "update", payload }); return builder; };
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.limit = async () =>
        opts.paidError
          ? { data: null, error: { message: "boom" } }
          : { data: (opts.paid as Record<string, unknown[] | undefined> | undefined)?.[table] ?? [], error: null };
      builder.single = async () => ({ data: { id: "ps-1" }, error: null });
      return builder;
    },
  };
}

// A chainable supabase builder whose terminal methods resolve to { data }.
function fakeProfileClient(opts: {
  user: { id: string; email?: string } | null;
  profile?: { stripe_customer_id?: string | null } | null;
  testingRequest?: Record<string, unknown> | null;
  reciprocityRequest?: Record<string, unknown> | null;
  syncApplication?: Record<string, unknown> | null;
}) {
  return {
    auth: { getUser: async () => ({ data: { user: opts.user } }) },
    from(table: string) {
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.maybeSingle = async () => ({ data: table === "testing_requests" ? opts.testingRequest ?? null : table === "reciprocity_requests" ? opts.reciprocityRequest ?? null : table === "applications" ? opts.syncApplication ?? null : opts.profile ?? null });
      return builder;
    },
  };
}

const PRODUCT = {
  slug: "initial-cert",
  name: "Initial Certification",
  mode: "payment" as const,
  category: "Certification",
};

beforeEach(() => {
  vi.clearAllMocks();
  stripeConfigured = true;
  serverClient = fakeProfileClient({ user: { id: "member-1", email: "jamie@example.com" }, profile: null });
  adminClient = fakeAdminClient();
  getProductBySlug.mockReturnValue(PRODUCT);
  getPriceId.mockReturnValue("price_123");
  sessionsCreate.mockResolvedValue({ id: "cs_test", url: "https://stripe.test/session" });
});

describe("POST /api/stripe/checkout", () => {
  it("returns 503 payments_not_configured when Stripe is unset", async () => {
    stripeConfigured = false;
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "payments_not_configured" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid JSON", async () => {
    const res = await POST(req("{not json"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_json" });
  });

  it("returns 400 when slug is missing", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "missing_slug" });
  });

  it("returns 404 when product not found", async () => {
    getProductBySlug.mockReturnValue(undefined);
    const res = await POST(req({ slug: "nope" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "product_not_found" });
  });

  it("returns 503 price_not_found when the price id is missing", async () => {
    getPriceId.mockReturnValue(undefined);
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "price_not_found" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("rejects guest checkout — payments require a member account", async () => {
    serverClient = fakeProfileClient({ user: null });
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "authentication_required" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("builds a member session with the right price and urls", async () => {
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/session" });

    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.mode).toBe("payment");
    expect(arg.line_items).toEqual([{ price: "price_123", quantity: 1 }]);
    expect(arg.success_url).toContain("/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    expect(arg.cancel_url).toContain("/account/payments");
    expect(arg.metadata.portal_return_path).toBe("/account/payments");
    expect(arg.customer_email).toBe("jamie@example.com");
    expect(arg.client_reference_id).toBe("member-1");
    expect(arg.metadata.slug).toBe("initial-cert");
    expect(arg.metadata.member_id).toBe("member-1");
    expect(arg.metadata.payment_submission_id).toBe("ps-1");
    expect(adminClient.calls.find((call) => call.table === "payment_submissions" && call.op === "insert")).toBeTruthy();
  });

  it("links an application-packet fee to the application and forwards webhook metadata", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "initial-certification-full-application-exam-fee",
    });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    const res = await POST(req({ slug: "initial-certification-full-application-exam-fee", applicationId: "app-9" }));
    expect(res.status).toBe(200);
    const insert = adminClient.calls.find((call) => call.table === "payment_submissions" && call.op === "insert");
    expect((insert?.payload as any).linked_record_type).toBe("applications");
    expect((insert?.payload as any).linked_record_id).toBe("app-9");
    expect((insert?.payload as any).form_type).toBe("application_fee");
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.metadata.payment_type).toBe("application_fee");
    expect(arg.metadata.application_id).toBe("app-9");
    expect(arg.cancel_url).toBe("http://localhost:3000/account/applications");
    expect(arg.metadata.portal_return_path).toBe("/account/applications");
  });

  it("falls back to the member profile when no payment form is posted", async () => {
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      profile: { stripe_customer_id: null, first_name: "Jamie", last_name: "Counselor", email: "jamie@example.com", phone: "480-555-1212" },
    });
    const res = await POST(req({ slug: "initial-cert", paymentForm: null }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalled();
  });

  it("rejects a checkout without a payment form when the profile is incomplete", async () => {
    const res = await POST(req({ slug: "initial-cert", paymentForm: null }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "payment_form_required" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("uses the requested month quantity for certification sync", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "certification-sync",
      name: "Certification Sync",
      category: "Service",
    });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: {
        id: "sync-1",
        member_id: "member-1",
        app_type: "cert_sync",
        cert_type: "Multiple credentials",
        status: "submitted",
        member_notes: "{}",
      },
    });
    const res = await POST(req({ slug: "certification-sync", syncApplicationId: "sync-1", quantity: 6 }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.mode).toBe("payment");
    expect(arg.line_items).toEqual([{ price: "price_123", quantity: 6 }]);
    expect(arg.metadata.sync_months).toBe("6");
    expect(arg.cancel_url).toBe("http://localhost:3000/account/certification-sync");
    expect(arg.metadata.portal_return_path).toBe("/account/certification-sync");
  });

  it("ignores a client-sent quantity and charges the server-computed plan's month count instead", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "certification-sync",
      name: "Certification Sync",
      category: "Service",
    });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: {
        id: "sync-1",
        member_id: "member-1",
        app_type: "cert_sync",
        cert_type: "Multiple credentials",
        status: "submitted",
        // Server-computed at submission time (save-certification-sync.ts) — the
        // authoritative month count, independent of whatever the client requests.
        member_notes: JSON.stringify({ plan: { totalMonths: 3, targetExpiration: "2027-01-01", items: [], totalFeeCents: 4500 } }),
      },
    });
    // A tampered/stale client asks for 60 months — must be ignored.
    const res = await POST(req({ slug: "certification-sync", syncApplicationId: "sync-1", quantity: 60 }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.line_items).toEqual([{ price: "price_123", quantity: 3 }]);
    expect(arg.metadata.sync_months).toBe("3");
  });

  it("rejects a dedicated workflow product without its member-owned request", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "certification-sync",
      name: "Certification Sync",
      category: "Service",
    });
    const res = await POST(req({ slug: "certification-sync", quantity: 6 }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "workflow_required",
      workflow: "/account/certification-sync",
    });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("rejects an application fee without the submitted application", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "certification-renewal-2-year-credential-renewal-fee",
      category: "Renewal",
    });
    const res = await POST(req({ slug: "certification-renewal-2-year-credential-renewal-fee" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "application_required" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("rejects an application fee linked to the wrong workflow type", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "certification-renewal-2-year-credential-renewal-fee",
      category: "Renewal",
    });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    const res = await POST(req({
      slug: "certification-renewal-2-year-credential-renewal-fee",
      applicationId: "app-9",
    }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "application_type_mismatch" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("rejects payment while the linked application is still a draft", async () => {
    getProductBySlug.mockReturnValue({
      ...PRODUCT,
      slug: "initial-certification-full-application-exam-fee",
    });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "draft" },
    });
    const res = await POST(req({
      slug: "initial-certification-full-application-exam-fee",
      applicationId: "app-9",
    }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "application_not_payable" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  // An application link gives the charge authority over the application (the
  // webhook marks its fee paid and advances it), so only a real fee for that
  // application may carry one.
  it("refuses an applicationId on a product that is not an application fee", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "printed-certificate-copy", name: "Printed certificate copy" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    const res = await POST(req({ slug: "printed-certificate-copy", applicationId: "app-9" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("application_not_applicable");
    expect(body.message).toMatch(/not an application fee/i);
    expect(sessionsCreate).not.toHaveBeenCalled();
    // Nothing was linked or even saved.
    expect(adminClient.calls).toHaveLength(0);
  });

  it("still sells that product on its own, with no application link", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "printed-certificate-copy", name: "Printed certificate copy" });
    const res = await POST(req({ slug: "printed-certificate-copy" }));
    expect(res.status).toBe(200);
    const insert = adminClient.calls.find((call) => call.table === "payment_submissions" && call.op === "insert");
    expect(insert?.payload).toMatchObject({ form_type: "general_payment", linked_record_type: null, linked_record_id: null });
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.metadata.payment_type).toBe("general");
    expect(arg.metadata.application_id).toBeUndefined();
  });

  it.each([
    ["a PR-A application paid with another credential's fee", "PRA", "certification-certification-only-fee-already-passed-icrc-exam"],
    ["a non-PR-A application paid with the PR-A fee", "CAC", "peer-recovery-associate-application-fee"],
  ])("refuses %s", async (_label, certType, slug) => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: certType, status: "submitted" },
    });
    const res = await POST(req({ slug, applicationId: "app-9" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("application_product_mismatch");
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls).toHaveLength(0);
  });

  it("accepts the PR-A fee for a PR-A application", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "peer-recovery-associate-application-fee" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "PRA", status: "under_review" },
    });
    const res = await POST(req({ slug: "peer-recovery-associate-application-fee", applicationId: "app-9" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate.mock.calls[0][0].metadata).toMatchObject({ form_type: "application_fee", application_id: "app-9" });
  });

  it("does not accept quantity overrides for other products", async () => {
    const res = await POST(req({ slug: "initial-cert", quantity: 6 }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.line_items).toEqual([{ price: "price_123", quantity: 1 }]);
    expect(arg.metadata.sync_months).toBe("");
  });

  it("attributes to a signed-in member and reuses an existing customer id", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: "cus_existing" },
    });
    const res = await POST(req({ slug: "initial-cert", credentialLevel: "CACI", examMode: "remote" }));
    expect(res.status).toBe(200);

    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.customer).toBe("cus_existing");
    expect(arg.customer_email).toBeUndefined();
    expect(arg.client_reference_id).toBe("user-1");
    expect(arg.metadata.member_id).toBe("user-1");
    expect(arg.metadata.credential_level).toBe("CACI");
    expect(arg.metadata.exam_mode).toBe("remote");
  });

  it("falls back to a fresh customer when the stored id does not exist for this Stripe key", async () => {
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      profile: { stripe_customer_id: "cus_test_mode" },
    });
    sessionsCreate
      .mockRejectedValueOnce(Object.assign(new Error("No such customer"), { code: "resource_missing", param: "customer" }))
      .mockResolvedValueOnce({ id: "cs_test", url: "https://stripe.test/session" });
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalledTimes(2);
    expect(sessionsCreate.mock.calls[0][0].customer).toBe("cus_test_mode");
    const retry = sessionsCreate.mock.calls[1][0];
    expect(retry.customer).toBeUndefined();
    expect(retry.customer_email).toBe("jamie@example.com");
    expect(retry.customer_creation).toBe("always");
  });

  it("does not retry a checkout that failed for any other reason", async () => {
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      profile: { stripe_customer_id: "cus_existing" },
    });
    sessionsCreate.mockRejectedValue(new Error("card network down"));
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(500);
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
  });

  it("falls back to customer_email for a member without a stored customer id", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-2", email: "m2@example.com" },
      profile: { stripe_customer_id: null },
    });
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.customer).toBeUndefined();
    expect(arg.customer_email).toBe("jamie@example.com");
    expect(arg.client_reference_id).toBe("user-2");
  });

  it("forwards reciprocity metadata markers", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: null, first_name: "Morgan", last_name: "Lee", email: "m@example.com", phone: "4805551212" } as any,
      reciprocityRequest: { id: "rr-9", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Nevada", status: "submitted", payment_status: "pending" },
    });
    const res = await POST(req({ slug: "initial-cert", reciprocityRequestId: "rr-9" }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.metadata.reciprocity_request_id).toBe("rr-9");
    expect(arg.metadata.payment_type).toBe("reciprocity");
    expect(arg.cancel_url).toBe("http://localhost:3000/account/requests");
    expect(arg.metadata.portal_return_path).toBe("/account/requests");
  });

  it("refuses to charge again for a reciprocity request that is already paid", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: null, first_name: "Morgan", last_name: "Lee", email: "m@example.com", phone: "4805551212" } as any,
      reciprocityRequest: { id: "rr-9", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Nevada", status: "in_progress", payment_status: "paid" },
    });
    const res = await POST(req({ slug: "icrc-reciprocity-transfer", reciprocityRequestId: "rr-9" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("already_paid");
    expect(body.message).toMatch(/already been paid/i);
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls).toHaveLength(0);
  });

  it.each(["none", "unpaid"])("still lets a reciprocity request with payment_status=%s be paid", async (paymentStatus) => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: null, first_name: "Morgan", last_name: "Lee", email: "m@example.com", phone: "4805551212" } as any,
      reciprocityRequest: { id: "rr-9", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Nevada", status: "pending", payment_status: paymentStatus },
    });
    const res = await POST(req({ slug: "icrc-reciprocity-transfer", reciprocityRequestId: "rr-9" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: "paid", payment_status: "paid" },
    { status: "processing", payment_status: "paid" },
    { status: "pre_registered", payment_status: "paid" },
    // Defensive: payment recorded but the status was moved back by hand.
    { status: "awaiting_payment", payment_status: "paid" },
  ])("refuses to charge again for a testing request that is already paid ($status / $payment_status)", async (state) => {
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-1", member_id: "user-test", exam_code: "ADC", testing_mode: "remote", seeks_abcac_credential: false, credential_level: "CAC", ...state, purchaser_first_name: "Jamie", purchaser_last_name: "Counselor", purchaser_email: "jamie@example.com", purchaser_phone: "4805551212", tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com" },
    });
    const res = await POST(req({ testingRequestId: "tr-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("already_paid");
    expect(body.message).toMatch(/already been paid/i);
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls).toHaveLength(0);
  });

  it("refuses a cancelled testing request as not payable (not as already paid)", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-1", member_id: "user-test", exam_code: "ADC", testing_mode: "remote", status: "cancelled", payment_status: "unpaid" },
    });
    const res = await POST(req({ testingRequestId: "tr-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("testing_request_not_payable");
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["a paid payment submission", { payment_submissions: [{ id: "ps-old" }] }],
    ["a paid payment row (offline payment)", { payments: [{ id: "pay-old" }] }],
  ])("refuses to charge an application fee again when the application already has %s", async (_label, paid) => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "initial-certification-full-application-exam-fee" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "under_review" },
    });
    adminClient = fakeAdminClient({ paid });
    const res = await POST(req({ slug: "initial-certification-full-application-exam-fee", applicationId: "app-9" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("already_paid");
    expect(body.message).toMatch(/already been paid/i);
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls).toHaveLength(0);
  });

  it("fails closed when the application's fee status cannot be read", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "initial-certification-full-application-exam-fee" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    adminClient = fakeAdminClient({ paidError: true });
    const res = await POST(req({ slug: "initial-certification-full-application-exam-fee", applicationId: "app-9" }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("payment_status_unavailable");
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("refuses to charge again for a certification sync request that is already paid", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "certification-sync", name: "Certification Sync" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      profile: { stripe_customer_id: null, first_name: "Jamie", last_name: "Counselor", email: "jamie@example.com", phone: "4805551212" } as any,
      syncApplication: { id: "sync-1", member_id: "member-1", app_type: "cert_sync", cert_type: "CAC", status: "under_review", member_notes: "{}" },
    });
    adminClient = fakeAdminClient({ paid: { payment_submissions: [{ id: "ps-old" }] } });
    const res = await POST(req({ slug: "certification-sync", syncApplicationId: "sync-1", quantity: 3 }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("already_paid");
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("tells CEU endorsement buyers their materials are attached in the Member Portal, not emailed", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "ceu-thing", category: "CEU Endorsement" });
    const res = await POST(req({ slug: "ceu-thing" }));
    expect(res.status).toBe(200);
    const note = sessionsCreate.mock.calls[0][0].metadata.ceu_note as string;
    expect(note).toMatch(/attached to your workshop application in the Member Portal/);
    expect(note).not.toMatch(/@/);
    expect(note).not.toMatch(/email/i);
  });

  it("sets no ceu_note for non-CEU products", async () => {
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate.mock.calls[0][0].metadata.ceu_note).toBe("");
  });

  it("builds an authenticated testing workflow checkout with certification add-on", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-1", member_id: "user-test", exam_code: "ADC", testing_mode: "remote", seeks_abcac_credential: true, credential_level: "CAC", status: "awaiting_payment", purchaser_first_name: "Jamie", purchaser_last_name: "Counselor", purchaser_email: "jamie@example.com", purchaser_phone: "4805551212", tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "testing-for-licensure-with-azbbhe-remote-proctored-exam", name: "Remote testing", category: "Testing" });
    getPriceId.mockImplementation((slug: string) => slug.includes("certification-only") ? "price_cert" : "price_test");
    const res = await POST(req({ testingRequestId: "tr-1" }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.line_items).toEqual([{ price: "price_test", quantity: 1 }, { price: "price_cert", quantity: 1 }]);
    expect(arg.cancel_url).toBe("http://localhost:3000/account/testing");
    expect(arg.metadata.portal_return_path).toBe("/account/testing");
    expect(arg.metadata).toMatchObject({ payment_type: "testing", testing_request_id: "tr-1", exam_code: "ADC", credential_level: "CAC", exam_mode: "remote", member_id: "user-test" });
  });

  it("coerces caller-supplied metadata to strings", async () => {
    const res = await POST(req({ slug: "initial-cert", metadata: { qty: 3, flag: true, skip: null } }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.metadata.qty).toBe("3");
    expect(arg.metadata.flag).toBe("true");
    expect("skip" in arg.metadata).toBe(false);
  });

  it("never forwards reserved (webhook-authority) metadata keys from the client", async () => {
    const res = await POST(req({
      slug: "initial-cert",
      metadata: {
        invoice_id: "someone-elses-invoice",
        payment_type: "testing",
        testing_request_id: "tr-9",
        reciprocity_request_id: "rr-9",
        application_id: "app-9",
        form_type: "invoice",
        member_id: "victim",
        note: "keep me",
      },
    }));
    expect(res.status).toBe(200);
    const arg = sessionsCreate.mock.calls[0][0];
    expect(arg.metadata.invoice_id).toBeUndefined();
    expect(arg.metadata.testing_request_id).toBeUndefined();
    expect(arg.metadata.reciprocity_request_id).toBeUndefined();
    expect(arg.metadata.application_id).toBeUndefined();
    expect(arg.metadata.payment_type).toBe("general");
    expect(arg.metadata.form_type).toBe("general_payment");
    expect(arg.metadata.member_id).toBe("member-1");
    expect(arg.metadata.note).toBe("keep me");
  });

  it("returns 500 checkout_failed when Stripe throws", async () => {
    sessionsCreate.mockRejectedValue(new Error("stripe down"));
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "checkout_failed" });
  });
});
