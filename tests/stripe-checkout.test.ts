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

/**
 * Admin (service-role) client fake.
 *
 * `paidLinkedRecordIds` lists linked_record_ids that already have a settled
 * (status "paid") payment_submissions row, which is what the route's duplicate
 * guard looks for. The fake keys off the recorded .eq() filters so one test can
 * have app-old paid while app-new is not.
 */
function fakeAdminClient(opts: {
  paidLinkedRecordIds?: string[];
  heldCertifications?: boolean;
  /**
   * The reservation row already holding this record (migration 075), or null
   * for "nobody holds it". Only consulted after `reservationInsertError`
   * rejects the insert, which is what Postgres does.
   */
  reservationHolder?: {
    id?: string;
    member_id?: string | null;
    checkout_url?: string | null;
    expires_at?: string | null;
  } | null;
  /** The error the reservation INSERT answers: a unique violation, or 075 absent. */
  reservationInsertError?: { code?: string; message?: string };
  /** Rows the lapsed-reservation takeover compare-and-set changes. Default 1. */
  reservationTakeoverRows?: number;
} = {}) {
  const paid = new Set(opts.paidLinkedRecordIds ?? []);
  // Does this member hold an ABCAC certification? Defaults to yes, because the
  // overwhelming majority of checkout paths are for members who do, and only
  // the credential-dependent catalog items (the printed certificate copy) ask.
  const heldCertifications = opts.heldCertifications ?? true;
  const calls: { table: string; op: string; payload: unknown; filters: Array<{ col: string; val: unknown }> }[] = [];
  return {
    calls,
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const filters: Array<{ col: string; val: unknown }> = [];
      let op = "select";
      let payload: unknown;
      let recorded = false;
      const record = (nextOp: string, nextPayload?: unknown) => {
        if (!recorded) { op = nextOp; payload = nextPayload; recorded = true; calls.push({ table, op, payload, filters }); }
        return builder;
      };
      builder.insert = (p: unknown) => record("insert", p);
      builder.update = (p: unknown) => record("update", p);
      builder.delete = () => record("delete");
      builder.select = (p?: unknown) => record("select", p);
      builder.eq = (col: string, val: unknown) => { filters.push({ col, val }); return builder; };
      builder.lt = (col: string, val: unknown) => { filters.push({ col: `${col}<`, val }); return builder; };
      builder.single = async () => {
        if (table === "checkout_reservations") {
          // Postgres answers the UNIQUE index, or 075 is not there yet.
          if (opts.reservationInsertError) return { data: null, error: opts.reservationInsertError };
          return { data: { id: "resv-1" }, error: null };
        }
        return { data: { id: "ps-1" }, error: null };
      };
      builder.maybeSingle = async () => {
        if (table === "checkout_reservations") {
          return { data: opts.reservationHolder ?? null, error: null };
        }
        return { data: null, error: null };
      };
      // An awaited chain (the takeover compare-and-set, the attach, the
      // release) resolves to the rows it changed.
      builder.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
        const rows = table === "checkout_reservations"
          ? Array.from({ length: opts.reservationTakeoverRows ?? 1 }, () => ({ id: "resv-1" }))
          : [{ id: `${table}-1` }];
        return Promise.resolve({ data: rows, error: null }).then(onF, onR);
      };
      // Duplicate-payment lookup: .select("id").eq(...).limit(1) -> rows array.
      builder.limit = async () => {
        // Held-certification lookup for a credential-dependent catalog item.
        if (table === "certifications") {
          return { data: heldCertifications ? [{ id: "cert-1" }] : [], error: null };
        }
        if (table !== "payment_submissions") return { data: [], error: null };
        const linked = filters.find((f) => f.col === "linked_record_id")?.val;
        const wantsPaid = filters.some((f) => f.col === "status" && f.val === "paid");
        return { data: wantsPaid && paid.has(String(linked)) ? [{ id: "ps-settled" }] : [], error: null };
      };
      // Fail by NAME on a query method this fake does not stub, instead of
      // handing back undefined for the route's try/catch to swallow — the same
      // guard tests/stripe-webhook.test.ts carries, and for the same reason:
      // a missing `.lt()` on the reservation takeover would otherwise read as
      // "nothing to reserve" and the test would assert nothing.
      return new Proxy(builder, {
        get(target, property) {
          if (property in target || typeof property !== "string" || property === "then") {
            return (target as Record<string | symbol, unknown>)[property as string];
          }
          throw new TypeError(
            `fake supabase builder: .${property}() is not stubbed (table "${table}"). Add it to fakeAdminClient in tests/stripe-checkout.test.ts.`,
          );
        },
      });
    },
  };
}

/** The duplicate-guard lookups the route ran, for scoping assertions. */
function duplicateLookups(admin: ReturnType<typeof fakeAdminClient>) {
  return admin.calls.filter(
    (c) => c.table === "payment_submissions" && c.op === "select"
      && c.filters.some((f) => f.col === "status" && f.val === "paid"),
  );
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

  it("stamps the Checkout session id on the exam request so staff can match the payment", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-1", member_id: "user-test", exam_code: "ADC", testing_mode: "in_person", seeks_abcac_credential: false, credential_level: null, status: "awaiting_payment", purchaser_first_name: "Jamie", purchaser_last_name: "Counselor", purchaser_email: "jamie@example.com", purchaser_phone: "4805551212", tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "testing-for-licensure-with-azbbhe", name: "In-person testing", category: "Testing" });
    sessionsCreate.mockResolvedValue({ id: "cs_exam_1", url: "https://stripe.test/exam" });
    const res = await POST(req({ testingRequestId: "tr-1" }));
    expect(res.status).toBe(200);
    const stamp = adminClient.calls.find((c) => c.table === "testing_requests" && c.op === "update");
    expect(stamp?.payload).toEqual({ stripe_session_id: "cs_exam_1" });
    // Scoped to this member's own request, and only while it is unpaid.
    expect(stamp?.filters).toEqual([
      { col: "id", val: "tr-1" },
      { col: "member_id", val: "user-test" },
      { col: "status", val: "awaiting_payment" },
    ]);
  });

  it("refuses a SECOND session for an exam seat that is already paid for", async () => {
    // The status check alone was not enough: `testing_requests.status` is moved
    // to 'paid' by the Stripe webhook, so between the member paying and the
    // webhook landing the request still read 'awaiting_payment' and
    // /account/testing still offered "Complete payment". Paying twice cost the
    // member $225-$425 twice. The settled intake row is written with the money,
    // so it closes that window; migration 074 is the DB-level backstop.
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-paid", member_id: "user-test", exam_code: "ADC", testing_mode: "in_person", seeks_abcac_credential: false, credential_level: null, status: "awaiting_payment", purchaser_first_name: "Jamie", purchaser_last_name: "Counselor", purchaser_email: "jamie@example.com", purchaser_phone: "4805551212", tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com" },
    });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["tr-paid"] });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "testing-for-licensure-with-azbbhe", name: "In-person testing", category: "Testing" });

    const res = await POST(req({ testingRequestId: "tr-paid" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("already_paid");
    // No Stripe session, and no intake row for a charge that must not happen.
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls.find((c) => c.table === "payment_submissions" && c.op === "insert")).toBeUndefined();
  });

  it("scopes the exam duplicate check to this member and this request", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-test", email: "tester@example.com" },
      profile: { stripe_customer_id: null },
      testingRequest: { id: "tr-1", member_id: "user-test", exam_code: "ADC", testing_mode: "in_person", seeks_abcac_credential: false, credential_level: null, status: "awaiting_payment", purchaser_first_name: "Jamie", purchaser_last_name: "Counselor", purchaser_email: "jamie@example.com", purchaser_phone: "4805551212", tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com" },
    });
    // Another request of this member's is paid — this one is not, so checkout
    // must still open. A guard keyed on the product rather than the record
    // would have blocked a member's second, legitimate exam registration.
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["tr-other"] });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "testing-for-licensure-with-azbbhe", name: "In-person testing", category: "Testing" });
    sessionsCreate.mockResolvedValue({ id: "cs_exam_2", url: "https://stripe.test/exam" });

    const res = await POST(req({ testingRequestId: "tr-1" }));
    expect(res.status).toBe(200);
    const lookup = duplicateLookups(adminClient).find((c) =>
      c.filters.some((f) => f.col === "linked_record_type" && f.val === "testing_requests"),
    );
    expect(lookup).toBeTruthy();
    expect(lookup!.filters).toEqual([
      { col: "member_id", val: "user-test" },
      { col: "linked_record_type", val: "testing_requests" },
      { col: "linked_record_id", val: "tr-1" },
      { col: "status", val: "paid" },
    ]);
  });

  // ---- Every payment type stamps the record it pays for -------------------
  //
  // Matching a payment to its paperwork is the office's biggest manual task.
  // The exam request was stamped from chunk 12; these cover the rest, so no
  // admin detail page is left reading "Stripe session: —" while the member is
  // in Checkout.

  it("stamps the Checkout session id on a reciprocity request", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-r", email: "r@example.com" },
      profile: { stripe_customer_id: null, first_name: "Robin", last_name: "Member", email: "r@example.com", phone: "4805551212" } as never,
      reciprocityRequest: { id: "rr-5", member_id: "user-r", direction: "out", credential: "ADC", destination: "Nevada", status: "submitted", payment_status: "unpaid" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "icrc-reciprocity-transfer", name: "IC&RC transfer", category: "Reciprocity" });
    sessionsCreate.mockResolvedValue({ id: "cs_recip_1", url: "https://stripe.test/recip" });
    const res = await POST(req({ slug: "icrc-reciprocity-transfer", reciprocityRequestId: "rr-5" }));
    expect(res.status).toBe(200);
    const stamp = adminClient.calls.find((c) => c.table === "reciprocity_requests" && c.op === "update");
    expect(stamp?.payload).toEqual({ stripe_session_id: "cs_recip_1" });
    expect(stamp?.filters).toEqual([
      { col: "id", val: "rr-5" },
      { col: "member_id", val: "user-r" },
    ]);
  });

  it("stamps the Checkout session id on an application paying a packet fee", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-a", email: "a@example.com" },
      profile: { stripe_customer_id: null },
      syncApplication: { id: "app-77", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "initial-certification-full-application-exam-fee" });
    sessionsCreate.mockResolvedValue({ id: "cs_app_1", url: "https://stripe.test/app" });
    const res = await POST(req({ slug: "initial-certification-full-application-exam-fee", applicationId: "app-77" }));
    expect(res.status).toBe(200);
    const stamp = adminClient.calls.find((c) => c.table === "applications" && c.op === "update");
    expect(stamp?.payload).toEqual({ stripe_session_id: "cs_app_1" });
    // Scoped to the member; no status guard — the reference is how staff find
    // the payment whatever state the application has reached by then.
    expect(stamp?.filters).toEqual([
      { col: "id", val: "app-77" },
      { col: "member_id", val: "user-a" },
    ]);
  });

  it("stamps the Checkout session id on a renewal application's fee", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-rn", email: "rn@example.com" },
      profile: { stripe_customer_id: null },
      syncApplication: { id: "app-renew", app_type: "renewal", cert_type: "CAC", status: "submitted" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "certification-renewal-2-year-credential-renewal-fee", category: "Renewal" });
    sessionsCreate.mockResolvedValue({ id: "cs_renew_1", url: "https://stripe.test/renew" });
    const res = await POST(req({ slug: "certification-renewal-2-year-credential-renewal-fee", applicationId: "app-renew" }));
    expect(res.status).toBe(200);
    const stamp = adminClient.calls.find((c) => c.table === "applications" && c.op === "update");
    expect(stamp?.payload).toEqual({ stripe_session_id: "cs_renew_1" });
    expect(stamp?.filters).toContainEqual({ col: "id", val: "app-renew" });
  });

  it("stamps the Checkout session id on a certification sync request", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-s", email: "s@example.com" },
      profile: { stripe_customer_id: null },
      syncApplication: { id: "app-sync-3", member_id: "user-s", app_type: "cert_sync", cert_type: "CAC", status: "submitted", member_notes: "{}" },
    });
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "certification-sync", name: "Certification Sync", category: "Certification" });
    sessionsCreate.mockResolvedValue({ id: "cs_sync_1", url: "https://stripe.test/sync" });
    const res = await POST(req({ slug: "certification-sync", syncApplicationId: "app-sync-3", quantity: 6 }));
    expect(res.status).toBe(200);
    const stamp = adminClient.calls.find((c) => c.table === "applications" && c.op === "update");
    expect(stamp?.payload).toEqual({ stripe_session_id: "cs_sync_1" });
    expect(stamp?.filters).toContainEqual({ col: "id", val: "app-sync-3" });
  });

  it("stamps only the intake row for an ad-hoc catalog purchase", async () => {
    // A printed certificate copy settles no workflow record, so there is
    // nothing but the payment_submissions row to stamp — and nothing the
    // route could stamp by mistake.
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "printed-certificate-copy", name: "Printed certificate copy", category: "Service" });
    sessionsCreate.mockResolvedValue({ id: "cs_adhoc_1", url: "https://stripe.test/adhoc" });
    const res = await POST(req({ slug: "printed-certificate-copy" }));
    expect(res.status).toBe(200);
    const submissionUpdate = adminClient.calls.find((c) => c.table === "payment_submissions" && c.op === "update");
    expect(submissionUpdate?.payload).toMatchObject({ status: "checkout_created", stripe_session_id: "cs_adhoc_1" });
    for (const table of ["applications", "invoices", "testing_requests", "reciprocity_requests"]) {
      expect(adminClient.calls.find((c) => c.table === table && c.op === "update")).toBeUndefined();
    }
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

  // --- duplicate-payment guard -------------------------------------------
  // The three workflow flows that settle a single record exactly once must not
  // produce a second Checkout session once that record is paid.

  it("refuses a second reciprocity transfer fee when the request is already paid", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: null, first_name: "Morgan", last_name: "Lee", email: "m@example.com", phone: "4805551212" } as any,
      reciprocityRequest: { id: "rr-9", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Nevada", status: "submitted", payment_status: "paid" },
    });
    const res = await POST(req({ slug: "initial-cert", reciprocityRequestId: "rr-9" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_paid" });
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls.find((c) => c.table === "payment_submissions" && c.op === "insert")).toBeUndefined();
  });

  it("refuses a reciprocity transfer fee that already has a settled payment submission", async () => {
    serverClient = fakeProfileClient({
      user: { id: "user-1", email: "m@example.com" },
      profile: { stripe_customer_id: null, first_name: "Morgan", last_name: "Lee", email: "m@example.com", phone: "4805551212" } as any,
      reciprocityRequest: { id: "rr-9", member_id: "user-1", direction: "out_of_az", credential: "CADAC", destination: "Nevada", status: "submitted", payment_status: "pending" },
    });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["rr-9"] });
    const res = await POST(req({ slug: "initial-cert", reciprocityRequestId: "rr-9" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_paid" });
    expect(sessionsCreate).not.toHaveBeenCalled();
    const lookup = duplicateLookups(adminClient)[0];
    expect(lookup.filters).toContainEqual({ col: "linked_record_type", val: "reciprocity_requests" });
    expect(lookup.filters).toContainEqual({ col: "linked_record_id", val: "rr-9" });
    expect(lookup.filters).toContainEqual({ col: "member_id", val: "user-1" });
  });

  it("refuses a second certification-sync purchase for the same sync request", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "certification-sync", name: "Certification Sync", category: "Service" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "sync-1", member_id: "member-1", app_type: "cert_sync", cert_type: "Multiple credentials", status: "submitted", member_notes: "{}" },
    });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["sync-1"] });
    const res = await POST(req({ slug: "certification-sync", syncApplicationId: "sync-1", quantity: 6 }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_paid" });
    expect(sessionsCreate).not.toHaveBeenCalled();
    const lookup = duplicateLookups(adminClient)[0];
    expect(lookup.filters).toContainEqual({ col: "linked_record_type", val: "applications" });
    expect(lookup.filters).toContainEqual({ col: "linked_record_id", val: "sync-1" });
  });

  it("refuses a second application-packet fee for the same application", async () => {
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "initial-certification-full-application-exam-fee" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-9", app_type: "initial", cert_type: "CAC", status: "submitted" },
    });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["app-9"] });
    const res = await POST(req({ slug: "initial-certification-full-application-exam-fee", applicationId: "app-9" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_paid" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("still allows a packet fee for a NEW application when an older one was paid", async () => {
    // A renewal filed in a later cycle (or another CEU workshop) is a new
    // applications row, so the guard must not block it.
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "certification-renewal-2-year-credential-renewal-fee", category: "Renewal" });
    serverClient = fakeProfileClient({
      user: { id: "member-1", email: "jamie@example.com" },
      syncApplication: { id: "app-new", app_type: "renewal", cert_type: "CAC", status: "submitted" },
    });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["app-old"] });
    const res = await POST(req({ slug: "certification-renewal-2-year-credential-renewal-fee", applicationId: "app-new" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalled();
  });

  it("never duplicate-guards a repeatable catalog item with no linked record", async () => {
    // Printed certificate copies and other ad-hoc purchases must stay buyable
    // again and again — they carry no linked record, so the guard never runs.
    // The member here holds a certification (fakeAdminClient's default), which
    // is what the printed copy is a copy OF; the next test covers the member
    // who holds none.
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "printed-certificate-copy", name: "Printed certificate copy", category: "Service" });
    adminClient = fakeAdminClient({ paidLinkedRecordIds: ["anything"] });
    const res = await POST(req({ slug: "printed-certificate-copy" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalled();
    expect(duplicateLookups(adminClient)).toHaveLength(0);
  });

  it("refuses the printed certificate fee when the member holds no certification", async () => {
    // The portal page hides this item from an uncertified member, but the page
    // is not the only way in: a hand-crafted POST straight to this route could
    // pay the $25 printing fee with no certificate on file to print, leaving
    // staff a paid order they cannot fulfil and a refund to issue by hand.
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "printed-certificate-copy", name: "Printed certificate copy", category: "Service" });
    adminClient = fakeAdminClient({ heldCertifications: false });
    const res = await POST(req({ slug: "printed-certificate-copy" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "certification_required" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("still sells an unrelated catalog item to a member who holds no certification", async () => {
    // The guard is per-product, never a blanket block: only the items that are
    // a copy of a credential the member must already hold are gated.
    getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "ad-hoc-fee", name: "Ad-hoc fee", category: "Service" });
    adminClient = fakeAdminClient({ heldCertifications: false });
    const res = await POST(req({ slug: "ad-hoc-fee" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalled();
  });

  it("returns 500 checkout_failed when Stripe throws", async () => {
    sessionsCreate.mockRejectedValue(new Error("stripe down"));
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "checkout_failed" });
  });
});

// ---------------------------------------------------------------------------
// One payable Checkout session per workflow record (migration 075).
//
// The defect, in the author's own words in docs/MEMBER-PAYMENT-PATH.md §3.2.1:
// "Two sessions created in the same instant can still both be paid — for every
// flow, exam included. The route's check is read-then-create and the unique
// indexes only constrain `status = 'paid'`, so the second payment's `payments`
// row is still recorded while its intake row stays `checkout_created`. […]
// Closing it fully means reserving the record at session-creation time plus
// proactively expiring abandoned sessions."
//
// The reservation is taken BEFORE Stripe is called, so Postgres decides which
// of two simultaneous requests may open a session. The trap in any reservation
// is the opposite failure — a member who abandons Checkout becoming a member
// who cannot pay at all — so the two properties that matter most here are:
// a live reservation HANDS BACK the session it is holding, and a lapsed one is
// taken over by the next attempt with no sweep, cron or job involved.
// ---------------------------------------------------------------------------

const EXAM_REQUEST = {
  id: "tr-res", member_id: "user-test", exam_code: "ADC", testing_mode: "in_person",
  seeks_abcac_credential: false, credential_level: null, status: "awaiting_payment",
  purchaser_first_name: "Jamie", purchaser_last_name: "Counselor",
  purchaser_email: "jamie@example.com", purchaser_phone: "4805551212",
  tester_first_name: "Taylor", tester_last_name: "Tester", tester_email: "tester@example.com",
};

const UNIQUE_VIOLATION = { code: "23505", message: "duplicate key value violates unique constraint" };

function examCheckoutMember() {
  serverClient = fakeProfileClient({
    user: { id: "user-test", email: "tester@example.com" },
    profile: { stripe_customer_id: null },
    testingRequest: EXAM_REQUEST,
  });
  getProductBySlug.mockReturnValue({ ...PRODUCT, slug: "testing-for-licensure-with-azbbhe", name: "In-person testing", category: "Testing" });
}

function reservationCalls(op: string) {
  return adminClient.calls.filter((c) => c.table === "checkout_reservations" && c.op === op);
}

describe("one payable Checkout session per record", () => {
  it("harness is real: the fake answers the unique index and then names the holder", async () => {
    // If the insert came back clean, every "second request" test below would be
    // testing a first request.
    const fake = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: { id: "resv-1", member_id: "user-test", checkout_url: "https://stripe.test/held", expires_at: new Date(Date.now() + 60_000).toISOString() },
    });
    const insert = await fake.from("checkout_reservations").insert({}).select("id").single();
    expect(insert).toMatchObject({ error: UNIQUE_VIOLATION });
    const holder = await fake.from("checkout_reservations").select("id").eq("linked_record_id", "tr-res").maybeSingle();
    expect((holder as { data: { checkout_url: string } }).data.checkout_url).toBe("https://stripe.test/held");
  });

  it("reserves the record BEFORE Stripe is called", async () => {
    examCheckoutMember();
    sessionsCreate.mockResolvedValue({ id: "cs_res_1", url: "https://stripe.test/one", expires_at: 1800000000 });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(200);

    const reserve = reservationCalls("insert")[0];
    expect(reserve, "the record must be reserved").toBeTruthy();
    expect(reserve.payload).toMatchObject({
      member_id: "user-test",
      form_type: "testing_preregistration",
      linked_record_type: "testing_requests",
      linked_record_id: "tr-res",
    });
    // Reserved, then Stripe — not the other way round, or the race is still open.
    const reserveIndex = adminClient.calls.indexOf(reserve);
    const submissionIndex = adminClient.calls.findIndex((c) => c.table === "payment_submissions" && c.op === "insert");
    expect(reserveIndex).toBeLessThan(submissionIndex);
    // A short placeholder expiry until the session exists, so a process that
    // dies in that gap frees the record in minutes rather than in 30.
    const placeholder = Date.parse(String((reserve.payload as { expires_at: string }).expires_at));
    expect(placeholder - Date.now()).toBeLessThanOrEqual(2 * 60 * 1000 + 1000);
  });

  it("gives the session Stripe's minimum lifetime and copies it onto the reservation", async () => {
    examCheckoutMember();
    const stripeExpiry = Math.floor(Date.now() / 1000) + 30 * 60;
    sessionsCreate.mockResolvedValue({ id: "cs_res_2", url: "https://stripe.test/two", expires_at: stripeExpiry });
    await POST(req({ testingRequestId: "tr-res" }));

    const arg = sessionsCreate.mock.calls[0][0];
    // 30 minutes is Stripe's minimum. The reservation must never outlive the
    // session it protects, or an abandoned checkout blocks a member whose
    // session is already dead.
    expect(arg.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + 29 * 60);
    expect(arg.expires_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 60 + 5);

    const attach = reservationCalls("update")[0];
    expect(attach.payload).toMatchObject({
      stripe_session_id: "cs_res_2",
      checkout_url: "https://stripe.test/two",
      payment_submission_id: "ps-1",
      expires_at: new Date(stripeExpiry * 1000).toISOString(),
    });
  });

  it("hands back the live session instead of opening a second one", async () => {
    // THE property that keeps this from locking anyone out: a second click, a
    // second tab or a reload lands in the session the member already has.
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: {
        id: "resv-live",
        member_id: "user-test",
        checkout_url: "https://stripe.test/already-open",
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      },
    });
    const res = await POST(req({ testingRequestId: "tr-res" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/already-open" });
    // No second Stripe session, and no orphan intake row for one.
    expect(sessionsCreate).not.toHaveBeenCalled();
    expect(adminClient.calls.filter((c) => c.table === "payment_submissions" && c.op === "insert")).toEqual([]);
  });

  it("refuses only in the instant itself — when the holder has no URL yet", async () => {
    // The true same-instant race: the winner has the reservation but Stripe has
    // not answered it yet, so there is no session to send this request to.
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: {
        id: "resv-pending",
        member_id: "user-test",
        checkout_url: null,
        expires_at: new Date(Date.now() + 90 * 1000).toISOString(),
      },
    });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "checkout_in_progress" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("never hands one member's Checkout session to another", async () => {
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: {
        id: "resv-other",
        member_id: "someone-else",
        checkout_url: "https://stripe.test/not-yours",
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      },
    });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "checkout_in_progress" });
  });

  it("takes over a LAPSED reservation, so an abandoned checkout blocks nobody", async () => {
    // The expiry needs nothing to run it: it is evaluated here, by the next
    // attempt to pay. There is no sweep and no cron behind this (CRON_SECRET is
    // not even set in Vercel) — the record frees itself by being asked for.
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: {
        id: "resv-stale",
        member_id: "user-test",
        checkout_url: "https://stripe.test/abandoned",
        expires_at: new Date(Date.now() - 60 * 1000).toISOString(), // lapsed
      },
    });
    sessionsCreate.mockResolvedValue({ id: "cs_after_takeover", url: "https://stripe.test/fresh" });

    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/fresh" });

    // The takeover is itself a compare-and-set on `expires_at < now`, so of two
    // requests meeting one lapsed reservation exactly one wins.
    const takeover = reservationCalls("update")[0];
    expect(takeover.filters).toContainEqual({ col: "id", val: "resv-stale" });
    expect(takeover.filters.some((f) => f.col === "expires_at<")).toBe(true);
    expect(takeover.payload).toMatchObject({ member_id: "user-test", checkout_url: null, stripe_session_id: null });
  });

  it("refuses when another request wins the race for the same lapsed reservation", async () => {
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: UNIQUE_VIOLATION,
      reservationHolder: {
        id: "resv-stale",
        member_id: "user-test",
        checkout_url: null,
        expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
      },
      reservationTakeoverRows: 0, // the compare-and-set matched nothing
    });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "checkout_in_progress" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });

  it("lets the member pay when migration 075 has not been applied yet", async () => {
    // The owner runs migrations. Until 075 is applied the table is absent, and
    // a guard that refused checkout over its own missing table would be a far
    // worse bug than the race it closes.
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: { code: "PGRST205", message: 'Could not find the table "public.checkout_reservations" in the schema cache' },
    });
    sessionsCreate.mockResolvedValue({ id: "cs_unapplied", url: "https://stripe.test/unapplied" });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://stripe.test/unapplied" });
    // Nothing is attached to a reservation that does not exist.
    expect(reservationCalls("update")).toEqual([]);
  });

  it("fails OPEN on any other reservation error", async () => {
    // Same policy as hasPaidSubmissionForRecord: a Supabase hiccup must not
    // block a member who has genuinely not paid.
    examCheckoutMember();
    adminClient = fakeAdminClient({
      reservationInsertError: { code: "XX000", message: "connection refused" },
    });
    sessionsCreate.mockResolvedValue({ id: "cs_hiccup", url: "https://stripe.test/hiccup" });
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(200);
    expect(sessionsCreate).toHaveBeenCalled();
  });

  it("releases the reservation when Stripe throws, rather than holding the record", async () => {
    examCheckoutMember();
    sessionsCreate.mockRejectedValue(new Error("stripe down"));
    const res = await POST(req({ testingRequestId: "tr-res" }));
    expect(res.status).toBe(500);
    const release = reservationCalls("delete")[0];
    expect(release, "no session exists, so nothing should hold the record").toBeTruthy();
    expect(release.filters).toContainEqual({ col: "id", val: "resv-1" });
  });

  it("reserves nothing for a purchase that settles no record", async () => {
    // A printed certificate copy or the annual provider subscription has no
    // workflow record to hold, and buying two is legitimate.
    const res = await POST(req({ slug: "initial-cert" }));
    expect(res.status).toBe(200);
    expect(reservationCalls("insert")).toEqual([]);
    // …and such a session keeps Stripe's own 24h default lifetime.
    expect(sessionsCreate.mock.calls[0][0].expires_at).toBeUndefined();
  });
});
