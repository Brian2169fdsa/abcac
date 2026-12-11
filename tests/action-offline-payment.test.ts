import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult, type Op } from "./helpers/supabase-fake";

// ---- Mocks ---------------------------------------------------------------

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();
const sendEmail = vi.fn(async (..._args: unknown[]) => true);
const pushTaskToClickUp = vi.fn(async (..._args: unknown[]) => false);

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: (...a: unknown[]) => pushTaskToClickUp(...a) }));

import { recordOfflinePaymentAction } from "@/app/(admin)/admin/finance/offline-payment-actions";
import {
  businessToday,
  isOfflinePayment,
  offlineDetailsFromSubmission,
  offlineEventKey,
  offlinePaymentSummary,
  recordOfflinePayment,
  validateOfflinePaymentInput,
} from "@/lib/offline-payments";

// ---- Fixtures ------------------------------------------------------------

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER = "11111111-1111-4111-8111-111111111111";
const OTHER_MEMBER = "22222222-2222-4222-8222-222222222222";
const TARGET = "33333333-3333-4333-8333-333333333333";
const PAYMENT = "44444444-4444-4444-8444-444444444444";
const SUBMISSION = "55555555-5555-4555-8555-555555555555";
const TODAY = businessToday();

const PROFILE = { first_name: "Dana", last_name: "Reyes", email: "dana@example.com", phone: "480-555-0100" };

const testingRequest = (over: Record<string, unknown> = {}) => ({
  id: TARGET,
  member_id: MEMBER,
  exam_code: "ADC",
  testing_mode: "in_person",
  credential_level: null,
  seeks_abcac_credential: false,
  status: "awaiting_payment",
  payment_status: "unpaid",
  purchaser_first_name: "Dana",
  purchaser_last_name: "Reyes",
  purchaser_email: "dana@example.com",
  purchaser_phone: "480-555-0100",
  tester_first_name: "Dana",
  tester_last_name: "Reyes",
  tester_email: "dana@example.com",
  ...over,
});

const invoice = (over: Record<string, unknown> = {}) => ({
  id: TARGET,
  member_id: MEMBER,
  invoice_number: "INV-0042",
  description: "Late renewal fee",
  amount_cents: 5000,
  status: "unpaid",
  ...over,
});

const application = (over: Record<string, unknown> = {}) => ({
  id: TARGET,
  member_id: MEMBER,
  app_type: "renewal",
  cert_type: "CAC",
  status: "submitted",
  ...over,
});

const reciprocity = (over: Record<string, unknown> = {}) => ({
  id: TARGET,
  member_id: MEMBER,
  direction: "out_of_az",
  credential: "CADAC",
  destination: "Florida Certification Board",
  status: "pending",
  payment_status: "unpaid",
  fee_cents: 15000,
  ...over,
});

type Overrides = Partial<Record<string, QueryResult>>; // keyed "table:op"

/** Admin-client resolver: the target row, a profile, and successful writes. */
function adminResults(targetTable: string, targetRow: unknown, overrides: Overrides = {}): ResultFor {
  return (table: string, op: Op): QueryResult => {
    const override = overrides[`${table}:${op}`];
    if (override) return override;
    if (table === targetTable && op === "select") return { data: targetRow };
    if (table === "profiles" && op === "select") return { data: PROFILE };
    if (table === "payments" && op === "insert") return { data: { id: PAYMENT } };
    if (table === "payment_submissions" && op === "insert") return { data: { id: SUBMISSION } };
    return { data: null };
  };
}

function setup(opts: { user?: { id: string } | null; role?: string | null; admin?: ResultFor } = {}) {
  const user = opts.user === undefined ? { id: ADMIN } : opts.user;
  const role = opts.role === undefined ? "admin" : opts.role;
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: { portal_role: role } } : { data: null }));
  adminRef.current = makeClient(user, opts.admin ?? (() => ({ data: null })));
}

function input(over: Record<string, unknown> = {}) {
  return {
    targetType: "testing_request",
    targetId: TARGET,
    memberId: MEMBER,
    amountCents: 22500,
    method: "check",
    reference: "1042",
    receivedOn: TODAY,
    note: "Envelope postmarked Monday",
    ...over,
  };
}

const payload = (table: string, op: Op, index = 0) =>
  adminRef.current!.callsFor(table, op)[index]?.payload as Record<string, unknown>;

beforeEach(() => {
  revalidatePath.mockClear();
  sendEmail.mockClear();
  pushTaskToClickUp.mockClear();
});

// ---- Authorization -------------------------------------------------------

describe("recordOfflinePaymentAction — authorization", () => {
  it("returns unauthorized with no session and touches nothing", async () => {
    setup({ user: null, role: null });
    expect(await recordOfflinePaymentAction(input())).toEqual({ ok: false, error: "unauthorized" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("forbids a signed-in member (role re-checked on the server)", async () => {
    setup({ user: { id: MEMBER }, role: "member", admin: adminResults("testing_requests", testingRequest()) });
    expect(await recordOfflinePaymentAction(input())).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("forbids a caller whose profile has no role", async () => {
    setup({ role: null });
    expect(await recordOfflinePaymentAction(input())).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("allows a superadmin", async () => {
    setup({ role: "superadmin", admin: adminResults("testing_requests", testingRequest()) });
    expect(await recordOfflinePaymentAction(input())).toMatchObject({ ok: true });
  });
});

// ---- Validation ----------------------------------------------------------

describe("recordOfflinePaymentAction — validation", () => {
  const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const cases: [string, Record<string, unknown>][] = [
    ["zero amount", { amountCents: 0 }],
    ["negative amount", { amountCents: -500 }],
    ["fractional cents", { amountCents: 1050.5 }],
    ["non-numeric amount", { amountCents: "22500" }],
    ["NaN amount", { amountCents: Number.NaN }],
    ["absurd amount", { amountCents: 999_999_999 }],
    ["unknown method", { method: "bitcoin" }],
    ["card is not an offline method", { method: "card" }],
    ["future date", { receivedOn: tomorrow }],
    ["malformed date", { receivedOn: "12/01/2026" }],
    ["impossible date", { receivedOn: "2026-02-31" }],
    ["missing date", { receivedOn: "" }],
    ["unknown target type", { targetType: "payments" }],
    ["non-uuid target id", { targetId: "1 or 1=1" }],
    ["non-uuid member id", { memberId: "" }],
    ["over-long reference", { reference: "x".repeat(121) }],
  ];
  for (const [name, over] of cases) {
    it(`rejects ${name} before any write`, async () => {
      setup({ admin: adminResults("testing_requests", testingRequest()) });
      const result = await recordOfflinePaymentAction(input(over) as never);
      expect(result.ok).toBe(false);
      expect(adminRef.current!.calls).toHaveLength(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it("accepts today and a past date; trims the reference and note", () => {
    const ok = validateOfflinePaymentInput(input({ receivedOn: "2026-01-15", reference: "  77  ", note: "  " }), new Date("2026-03-01T18:00:00Z"));
    expect(ok).toMatchObject({ ok: true, value: { receivedOn: "2026-01-15", reference: "77", note: null } });
  });

  it("judges 'the future' in Arizona time, not UTC", () => {
    // 2026-03-02 02:00 UTC is still 2026-03-01 in Phoenix.
    const now = new Date("2026-03-02T02:00:00Z");
    expect(businessToday(now)).toBe("2026-03-01");
    expect(validateOfflinePaymentInput(input({ receivedOn: "2026-03-02" }), now).ok).toBe(false);
    expect(validateOfflinePaymentInput(input({ receivedOn: "2026-03-01" }), now).ok).toBe(true);
  });
});

// ---- Target checks -------------------------------------------------------

describe("recordOfflinePaymentAction — target checks", () => {
  it("rejects a target that does not exist", async () => {
    setup({ admin: adminResults("testing_requests", null) });
    const result = await recordOfflinePaymentAction(input());
    expect(result).toMatchObject({ ok: false });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });

  it("rejects a target that belongs to another member", async () => {
    setup({ admin: adminResults("testing_requests", testingRequest({ member_id: OTHER_MEMBER })) });
    const result = await recordOfflinePaymentAction(input());
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("does not belong") });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });

  const alreadyPaid: [string, string, unknown, Record<string, unknown>, Overrides?][] = [
    ["testing request", "testing_requests", testingRequest({ status: "paid", payment_status: "paid" }), {}],
    ["testing request past the payment step", "testing_requests", testingRequest({ status: "processing" }), {}],
    ["cancelled testing request", "testing_requests", testingRequest({ status: "cancelled" }), {}],
    ["invoice", "invoices", invoice({ status: "paid" }), { targetType: "invoice", amountCents: 5000 }],
    ["void invoice", "invoices", invoice({ status: "void" }), { targetType: "invoice", amountCents: 5000 }],
    ["refunded invoice", "invoices", invoice({ status: "refunded" }), { targetType: "invoice", amountCents: 5000 }],
    ["reciprocity fee", "reciprocity_requests", reciprocity({ payment_status: "paid" }), { targetType: "reciprocity_request", amountCents: 15000 }],
    ["inbound reciprocity (no fee)", "reciprocity_requests", reciprocity({ direction: "into_az", payment_status: "none" }), { targetType: "reciprocity_request", amountCents: 15000 }],
    ["application with a paid fee form", "applications", application(), { targetType: "application", amountCents: 15000 }, { "payment_submissions:select": { data: [{ id: SUBMISSION }] } }],
    ["application with a paid payment row", "applications", application(), { targetType: "application", amountCents: 15000 }, { "payments:select": { data: [{ id: PAYMENT }] } }],
    ["approved application", "applications", application({ status: "approved" }), { targetType: "application", amountCents: 15000 }],
    ["application type with no fee", "applications", application({ app_type: "cert_sync" }), { targetType: "application", amountCents: 15000 }],
  ];
  for (const [name, table, row, over, overrides] of alreadyPaid) {
    it(`rejects an already-paid / not-payable ${name} without writing`, async () => {
      setup({ admin: adminResults(table, row, overrides) });
      const result = await recordOfflinePaymentAction(input(over));
      expect(result.ok).toBe(false);
      const writes = adminRef.current!.calls.filter((c) => c.op !== "select");
      expect(writes).toHaveLength(0);
      expect(sendEmail).not.toHaveBeenCalled();
    });
  }

  it("rejects an invoice payment whose amount differs from the invoice total", async () => {
    setup({ admin: adminResults("invoices", invoice()) });
    const result = await recordOfflinePaymentAction(input({ targetType: "invoice", amountCents: 4999 }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("$50.00") });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });
});

// ---- Happy paths ---------------------------------------------------------

describe("recordOfflinePaymentAction — testing request", () => {
  it("records the payment, moves the request to paid, opens the SMT task, notifies and audits", async () => {
    setup({ admin: adminResults("testing_requests", testingRequest()) });
    expect(await recordOfflinePaymentAction(input())).toEqual({ ok: true, paymentId: PAYMENT, duplicate: false });

    // payments row: unmistakably not Stripe, keyed for idempotency.
    const pay = payload("payments", "insert");
    expect(pay).toMatchObject({
      member_id: MEMBER,
      mode: "offline",
      status: "paid",
      amount_cents: 22500,
      currency: "usd",
      stripe_session_id: null,
      stripe_event_id: `offline:testing_request:${TARGET}`,
      slug: "testing-for-licensure-with-azbbhe",
      product_name: "IC&RC ADC exam pre-registration",
    });
    expect(isOfflinePayment(pay)).toBe(true);
    expect(String(pay.stripe_event_id).startsWith("evt_")).toBe(false);

    // attached form, same linkage checkout writes; staff note NOT stored on it.
    const sub = payload("payment_submissions", "insert");
    expect(sub).toMatchObject({
      member_id: MEMBER,
      form_type: "testing_preregistration",
      linked_record_type: "testing_requests",
      linked_record_id: TARGET,
      status: "paid",
      amount_cents: 22500,
      reference_number: "1042",
      notes: null,
      payer_email: "dana@example.com",
    });
    expect((sub.form_payload as Record<string, unknown>).offline_payment).toEqual({
      method: "check",
      reference: "1042",
      received_on: TODAY,
      recorded_by: ADMIN,
    });
    expect(offlineDetailsFromSubmission(sub)).toMatchObject({ method: "check", reference: "1042", receivedOn: TODAY, recordedBy: ADMIN });
    const link = adminRef.current!.callsFor("payments", "update")[0];
    expect(link.payload).toEqual({ payment_submission_id: SUBMISSION });
    expect(link.filters).toContainEqual({ col: "id", val: PAYMENT });

    // same transition as the webhook, guarded on awaiting_payment + owner.
    const upd = adminRef.current!.callsFor("testing_requests", "update")[0];
    expect(upd.payload).toMatchObject({ payment_status: "paid", status: "paid" });
    expect((upd.payload as Record<string, unknown>).paid_at).toBeTruthy();
    expect((upd.payload as Record<string, unknown>).stripe_session_id).toBeUndefined();
    expect(upd.filters).toEqual(expect.arrayContaining([
      { col: "id", val: TARGET },
      { col: "member_id", val: MEMBER },
      { col: "status", val: "awaiting_payment" },
    ]));

    // same staff task + member notification as the webhook.
    expect(payload("member_tasks", "insert")).toMatchObject({
      member_id: MEMBER,
      title: "Pre-register ADC exam candidate with SMT",
      status: "open",
      priority: "high",
      visible_to_member: false,
    });
    expect(pushTaskToClickUp).toHaveBeenCalledTimes(1);
    // The staff link is absolute (siteUrl), never a bare "/admin/…" path.
    expect((pushTaskToClickUp.mock.calls[0][0] as { adminUrl: string }).adminUrl).toMatch(/^https?:\/\/[^/]+\/admin\/testing\/.+/);
    expect(payload("notifications", "insert")).toMatchObject({
      member_id: MEMBER,
      category: "application",
      title: "Exam registration payment received",
      link: "/account/testing",
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "dana@example.com", subject: "Your ABCAC payment receipt" });
    // The receipt says what was paid, how and how much — in HTML and in the text part.
    const receipt = sendEmail.mock.calls[0][0] as { html: string; text: string };
    expect(receipt.text).toContain("Amount paid: $225.00");
    expect(receipt.text).toMatch(/Paid by: .*1042/);
    expect(receipt.text).toContain(`Date received: ${TODAY}`);
    expect(receipt.text).toContain("/account/testing");
    expect(receipt.html).toContain("$225.00");
    expect(`${receipt.html}${receipt.text}`).not.toMatch(/stripe/i);

    // audit log in the house format.
    expect(payload("admin_audit_log", "insert")).toEqual({
      admin_id: ADMIN,
      action: "offline_payment_recorded",
      target_table: "testing_requests",
      target_id: TARGET,
      details: {
        member_id: MEMBER,
        payment_id: PAYMENT,
        amount_cents: 22500,
        method: "check",
        reference: "1042",
        received_on: TODAY,
        note: "Envelope postmarked Monday",
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/testing/${TARGET}`);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/finance");
  });

  it("uses the remote-exam product and stamps a past received date at noon UTC", async () => {
    setup({ admin: adminResults("testing_requests", testingRequest({ testing_mode: "remote", exam_code: "AADC" })) });
    await recordOfflinePaymentAction(input({ receivedOn: "2026-01-15", method: "money_order", reference: "" }));
    expect(payload("payments", "insert")).toMatchObject({ slug: "testing-for-licensure-with-azbbhe-remote-proctored-exam", exam_mode: "remote" });
    expect(payload("testing_requests", "update").paid_at).toBe("2026-01-15T12:00:00.000Z");
    expect(payload("payment_submissions", "insert")).toMatchObject({ paid_at: "2026-01-15T12:00:00.000Z", reference_number: null });
  });
});

describe("recordOfflinePaymentAction — invoice", () => {
  it("marks the invoice paid with paid_at and links it to the payment row", async () => {
    setup({ admin: adminResults("invoices", invoice()) });
    expect(await recordOfflinePaymentAction(input({ targetType: "invoice", amountCents: 5000, method: "cash", reference: null })))
      .toEqual({ ok: true, paymentId: PAYMENT, duplicate: false });

    expect(payload("payments", "insert")).toMatchObject({
      mode: "offline",
      stripe_event_id: `offline:invoice:${TARGET}`,
      slug: "invoice",
      product_name: "Late renewal fee",
      amount_cents: 5000,
      status: "paid",
    });
    expect(payload("payment_submissions", "insert")).toMatchObject({
      form_type: "invoice",
      linked_record_type: "invoices",
      linked_record_id: TARGET,
      status: "paid",
    });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect(upd.payload).toMatchObject({ status: "paid", stripe_payment_intent: `offline:invoice:${TARGET}` });
    expect((upd.payload as Record<string, unknown>).paid_at).toBeTruthy();
    expect(upd.filters).toEqual(expect.arrayContaining([
      { col: "id", val: TARGET },
      { col: "member_id", val: MEMBER },
      { col: "status", val: "unpaid" },
    ]));
    expect(payload("notifications", "insert")).toMatchObject({ member_id: MEMBER, category: "billing", link: "/account/invoices" });
    expect(adminRef.current!.callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(payload("admin_audit_log", "insert")).toMatchObject({ action: "offline_payment_recorded", target_table: "invoices", target_id: TARGET });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/invoices");
  });
});

describe("recordOfflinePaymentAction — application fee", () => {
  it("links the payment to the application and advances submitted → under_review", async () => {
    setup({ admin: adminResults("applications", application(), { "payment_submissions:select": { data: [] }, "payments:select": { data: [] } }) });
    expect(await recordOfflinePaymentAction(input({ targetType: "application", amountCents: 15000 })))
      .toEqual({ ok: true, paymentId: PAYMENT, duplicate: false });

    expect(payload("payments", "insert")).toMatchObject({
      mode: "offline",
      stripe_event_id: `offline:application:${TARGET}`,
      application_id: TARGET,
      // the renewals pipeline keys on this slug
      slug: "certification-renewal-2-year-credential-renewal-fee",
      status: "paid",
    });
    // Application Status + admin application pages read fee-paid from here.
    expect(payload("payment_submissions", "insert")).toMatchObject({
      form_type: "application_fee",
      linked_record_type: "applications",
      linked_record_id: TARGET,
      status: "paid",
    });
    const upd = adminRef.current!.callsFor("applications", "update")[0];
    expect(upd.payload).toEqual({ status: "under_review" });
    expect(upd.filters).toEqual(expect.arrayContaining([
      { col: "id", val: TARGET },
      { col: "member_id", val: MEMBER },
      { col: "status", val: "submitted" },
    ]));
    expect(payload("notifications", "insert")).toMatchObject({
      category: "application",
      title: "Application fee received",
      link: "/account/applications",
    });
    expect(payload("admin_audit_log", "insert")).toMatchObject({ target_table: "applications", target_id: TARGET });
  });
});

describe("recordOfflinePaymentAction — reciprocity fee", () => {
  it("marks the outbound transfer fee paid", async () => {
    setup({ admin: adminResults("reciprocity_requests", reciprocity()) });
    expect(await recordOfflinePaymentAction(input({ targetType: "reciprocity_request", amountCents: 15000 })))
      .toEqual({ ok: true, paymentId: PAYMENT, duplicate: false });

    expect(payload("payments", "insert")).toMatchObject({
      mode: "offline",
      stripe_event_id: `offline:reciprocity_request:${TARGET}`,
      slug: "icrc-reciprocity-transfer",
      amount_cents: 15000,
    });
    expect(payload("payment_submissions", "insert")).toMatchObject({ form_type: "reciprocity_request", linked_record_type: "reciprocity_requests" });
    const upd = adminRef.current!.callsFor("reciprocity_requests", "update")[0];
    expect(upd.payload).toEqual({ payment_status: "paid" });
    expect(upd.filters).toEqual(expect.arrayContaining([{ col: "id", val: TARGET }, { col: "member_id", val: MEMBER }]));
    expect(payload("notifications", "insert")).toMatchObject({ category: "billing", link: "/account/requests" });
    expect(payload("admin_audit_log", "insert")).toMatchObject({ target_table: "reciprocity_requests" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/requests");
  });
});

// ---- Idempotency ---------------------------------------------------------

describe("recordOfflinePaymentAction — double submit", () => {
  it("a second submit hits UNIQUE(stripe_event_id): no second payment, no second notice, no second audit entry", async () => {
    setup({
      admin: adminResults("testing_requests", testingRequest(), {
        "payments:insert": { error: { code: "23505", message: 'duplicate key value violates unique constraint "payments_stripe_event_id_key"' } },
        "payments:select": { data: { id: PAYMENT, payment_submission_id: SUBMISSION } },
      }),
    });
    expect(await recordOfflinePaymentAction(input())).toEqual({ ok: true, paymentId: PAYMENT, duplicate: true });

    // The only payments insert is the one the database rejected.
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(1);
    expect(adminRef.current!.callsFor("payment_submissions", "insert")).toHaveLength(0);
    expect(adminRef.current!.callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(pushTaskToClickUp).not.toHaveBeenCalled();
    // The guarded status update is re-applied so a half-finished first attempt heals.
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(1);
  });

  it("a repeat submit after the first one finished is refused as already paid", async () => {
    setup({ admin: adminResults("testing_requests", testingRequest({ status: "paid", payment_status: "paid" })) });
    const result = await recordOfflinePaymentAction(input());
    expect(result).toEqual({ ok: false, error: "This exam request is already paid." });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });

  it("a retry attaches the form the first attempt failed to save", async () => {
    setup({
      admin: adminResults("testing_requests", testingRequest(), {
        "payments:insert": { error: { code: "23505", message: "duplicate key" } },
        "payments:select": { data: { id: PAYMENT, payment_submission_id: null } },
      }),
    });
    expect(await recordOfflinePaymentAction(input())).toMatchObject({ ok: true, duplicate: true });
    expect(adminRef.current!.callsFor("payment_submissions", "insert")).toHaveLength(1);
    expect(adminRef.current!.callsFor("payments", "update")[0].payload).toEqual({ payment_submission_id: SUBMISSION });
  });
});

// ---- Retry after a half-finished first attempt ----------------------------
//
// The first attempt inserted the payments row (keyed offline:<type>:<id>) and
// then failed further on. The retry must reach the idempotent insert + heal
// path: what the first attempt itself wrote is not "already paid".

describe("recordOfflinePayment — retry after a half-finished attempt", () => {
  const DUPLICATE = { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
  const APP_KEY = `offline:application:${TARGET}`;
  const OTHER_PAYMENT = "66666666-6666-4666-8666-666666666666";
  const OTHER_SUBMISSION = "77777777-7777-4777-8777-777777777777";

  /**
   * The fake resolves on table + op only, and the retry reads `payments` twice:
   * first the target's own offline row (maybeSingle), then — for an application —
   * the list of paid payments. `own` answers the first read, `paidList` the rest.
   */
  function retryResults(
    table: string,
    row: unknown,
    own: unknown,
    opts: { paidList?: unknown[]; overrides?: Overrides } = {},
  ): ResultFor {
    const base = adminResults(table, row, { "payments:insert": DUPLICATE, ...(opts.overrides ?? {}) });
    let paymentReads = 0;
    return (t: string, op: Op): QueryResult => {
      if (t === "payments" && op === "select") return paymentReads++ === 0 ? { data: own } : { data: opts.paidList ?? [] };
      return base(t, op);
    };
  }

  const run = (over: Record<string, unknown>) => recordOfflinePayment(adminRef.current!.client as never, input(over) as never, ADMIN);
  const appInput = { targetType: "application", amountCents: 15000 };

  it("application: the payment row the first attempt wrote does not block the retry, which advances the application", async () => {
    // First attempt: payment + form saved, then the status update failed.
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: SUBMISSION }, {
        paidList: [{ id: PAYMENT, stripe_event_id: APP_KEY }],
        overrides: { "payment_submissions:select": { data: [{ id: SUBMISSION, form_payload: { offline_payment: { method: "check" } } }] } },
      }),
    });
    const result = await run(appInput);
    expect(result).toMatchObject({ ok: true, duplicate: true, paymentId: PAYMENT });
    expect((result as { warning?: string }).warning).toBeUndefined();

    // The own row is looked up by this target's offline key.
    expect(adminRef.current!.callsFor("payments", "select")[0].filters).toContainEqual({ col: "stripe_event_id", val: APP_KEY });
    // No second form, no notice, and the guarded transition is re-applied.
    expect(adminRef.current!.callsFor("payment_submissions", "insert")).toHaveLength(0);
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
    const upd = adminRef.current!.callsFor("applications", "update")[0];
    expect(upd.payload).toEqual({ status: "under_review" });
    expect(upd.filters).toContainEqual({ col: "status", val: "submitted" });
  });

  it("application: goes through the action too (was: \"This application's fee is already paid\")", async () => {
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: null }, {
        paidList: [{ id: PAYMENT, stripe_event_id: APP_KEY }],
      }),
    });
    expect(await recordOfflinePaymentAction(input(appInput))).toEqual({ ok: true, paymentId: PAYMENT, duplicate: true });
    // The form the first attempt never saved is attached now.
    expect(payload("payment_submissions", "insert")).toMatchObject({ form_type: "application_fee", linked_record_id: TARGET, status: "paid" });
    expect(adminRef.current!.callsFor("payments", "update")[0].payload).toEqual({ payment_submission_id: SUBMISSION });
    expect(adminRef.current!.callsFor("applications", "update")).toHaveLength(1);
    // A retry is not a second audit entry.
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("application: a form saved but never linked is reused, not duplicated", async () => {
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: null }, {
        paidList: [{ id: PAYMENT, stripe_event_id: APP_KEY }],
        overrides: { "payment_submissions:select": { data: [{ id: SUBMISSION, form_payload: { offline_payment: { method: "check" } } }] } },
      }),
    });
    expect(await run(appInput)).toMatchObject({ ok: true, duplicate: true });
    expect(adminRef.current!.callsFor("payment_submissions", "insert")).toHaveLength(0);
    const link = adminRef.current!.callsFor("payments", "update")[0];
    expect(link.payload).toEqual({ payment_submission_id: SUBMISSION });
    expect(link.filters).toContainEqual({ col: "id", val: PAYMENT });
  });

  it("application: a fee paid by a DIFFERENT payment still refuses, even on a retry", async () => {
    // Stripe payment alongside the own offline row.
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: null }, {
        paidList: [{ id: PAYMENT, stripe_event_id: APP_KEY }, { id: OTHER_PAYMENT, stripe_event_id: "evt_1Abc" }],
      }),
    });
    expect(await run(appInput)).toEqual({ ok: false, error: "This application's fee is already paid." });
    expect(adminRef.current!.calls.filter((c) => c.op !== "select")).toHaveLength(0);

    // A paid row with no event id at all (legacy / reconciled) also counts as someone else's.
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: null }, {
        paidList: [{ id: OTHER_PAYMENT, stripe_event_id: null }],
      }),
    });
    expect(await run(appInput)).toMatchObject({ ok: false, error: "This application's fee is already paid." });

    // A paid Checkout form (not an offline one) for the application.
    setup({
      admin: retryResults("applications", application(), { id: PAYMENT, payment_submission_id: SUBMISSION }, {
        paidList: [{ id: PAYMENT, stripe_event_id: APP_KEY }],
        overrides: { "payment_submissions:select": { data: [{ id: OTHER_SUBMISSION, form_payload: { applicationId: TARGET } }] } },
      }),
    });
    expect(await run(appInput)).toMatchObject({ ok: false, error: "This application's fee is already paid." });
  });

  it("application: with no own payment on file, a paid offline-looking form still refuses", async () => {
    setup({
      admin: adminResults("applications", application(), {
        "payments:select": { data: [] },
        "payment_submissions:select": { data: [{ id: SUBMISSION, form_payload: { offline_payment: { method: "check" } } }] },
      }),
    });
    expect(await run(appInput)).toMatchObject({ ok: false, error: "This application's fee is already paid." });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });

  it("testing request: already marked paid by the first attempt, the retry attaches the missing form", async () => {
    setup({
      admin: retryResults("testing_requests", testingRequest({ status: "paid", payment_status: "paid" }), { id: PAYMENT, payment_submission_id: null }),
    });
    expect(await run({})).toMatchObject({ ok: true, duplicate: true, paymentId: PAYMENT });
    expect(adminRef.current!.callsFor("payment_submissions", "insert")).toHaveLength(1);
    expect(adminRef.current!.callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("testing request: a cancelled request is still refused on a retry", async () => {
    setup({ admin: retryResults("testing_requests", testingRequest({ status: "cancelled" }), { id: PAYMENT, payment_submission_id: null }) });
    expect(await run({})).toMatchObject({ ok: false, error: "This exam request is not awaiting payment." });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);
  });

  it("invoice: paid by this same offline payment heals; paid any other way refuses", async () => {
    const invInput = { targetType: "invoice", amountCents: 5000 };
    setup({
      admin: retryResults("invoices", invoice({ status: "paid", stripe_payment_intent: `offline:invoice:${TARGET}` }), { id: PAYMENT, payment_submission_id: null }),
    });
    expect(await run(invInput)).toMatchObject({ ok: true, duplicate: true });
    expect(payload("payment_submissions", "insert")).toMatchObject({ form_type: "invoice", linked_record_id: TARGET });

    setup({
      admin: retryResults("invoices", invoice({ status: "paid", stripe_payment_intent: "pi_3Abc" }), { id: PAYMENT, payment_submission_id: null }),
    });
    expect(await run(invInput)).toEqual({ ok: false, error: "This invoice is already paid." });
    expect(adminRef.current!.callsFor("payments", "insert")).toHaveLength(0);

    setup({ admin: retryResults("invoices", invoice({ status: "void" }), { id: PAYMENT, payment_submission_id: null }) });
    expect(await run(invInput)).toMatchObject({ ok: false, error: expect.stringContaining("void") });
  });

  it("reciprocity: already marked paid by the first attempt, the retry attaches the missing form", async () => {
    setup({
      admin: retryResults("reciprocity_requests", reciprocity({ payment_status: "paid" }), { id: PAYMENT, payment_submission_id: null }),
    });
    expect(await run({ targetType: "reciprocity_request", amountCents: 15000 })).toMatchObject({ ok: true, duplicate: true });
    expect(payload("payment_submissions", "insert")).toMatchObject({ form_type: "reciprocity_request" });
  });
});

// ---- Attached-form failures are surfaced, not swallowed --------------------

describe("recordOfflinePayment — attached form failure", () => {
  const run = (over: Record<string, unknown>, admin: ResultFor) => {
    setup({ admin });
    return recordOfflinePayment(adminRef.current!.client as never, input(over) as never, ADMIN);
  };

  it("returns a warning when the form cannot be saved; the payment and the status still go through", async () => {
    const result = await run({}, adminResults("testing_requests", testingRequest(), {
      "payment_submissions:insert": { error: { message: "payer_email violates check constraint" } },
    }));
    expect(result).toMatchObject({ ok: true, duplicate: false, paymentId: PAYMENT });
    expect((result as { warning?: string }).warning).toMatch(/attached form could not be saved/);
    expect((result as { warning?: string }).warning).toMatch(/Submit the same payment again/);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(1);
    expect(adminRef.current!.callsFor("payments", "update")).toHaveLength(0);
    // The member is still told the money arrived.
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(1);
  });

  it("returns a warning when the form is saved but cannot be linked to the payment", async () => {
    const result = await run({}, adminResults("testing_requests", testingRequest(), { "payments:update": { error: { message: "timeout" } } }));
    expect(result).toMatchObject({ ok: true, duplicate: false });
    expect((result as { warning?: string }).warning).toMatch(/could not be linked/);
  });

  it("carries the warning on the retry path as well", async () => {
    const result = await run({}, adminResults("testing_requests", testingRequest(), {
      "payments:insert": { error: { code: "23505", message: "duplicate key" } },
      "payments:select": { data: { id: PAYMENT, payment_submission_id: null } },
      "payment_submissions:insert": { error: { message: "boom" } },
    }));
    expect(result).toMatchObject({ ok: true, duplicate: true });
    expect((result as { warning?: string }).warning).toMatch(/attached form could not be saved/);
  });

  it("has no warning on a clean run", async () => {
    const result = await run({}, adminResults("testing_requests", testingRequest()));
    expect(result).toMatchObject({ ok: true, duplicate: false });
    expect(result).not.toHaveProperty("warning");
  });
});

// ---- Failure handling ----------------------------------------------------

describe("recordOfflinePaymentAction — failures", () => {
  it("surfaces a payments insert error and changes nothing else", async () => {
    setup({ admin: adminResults("testing_requests", testingRequest(), { "payments:insert": { error: { message: "connection reset" } } }) });
    const result = await recordOfflinePaymentAction(input());
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("connection reset") });
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("reports a failed status update and does not notify the member", async () => {
    setup({ admin: adminResults("invoices", invoice(), { "invoices:update": { error: { message: "timeout" } } }) });
    const result = await recordOfflinePaymentAction(input({ targetType: "invoice", amountCents: 5000 }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Submit again") });
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

// ---- Pure helpers --------------------------------------------------------

describe("offline payment helpers", () => {
  it("never mistakes a Stripe row for an offline one", () => {
    expect(isOfflinePayment({ mode: "payment", stripe_event_id: "evt_1Abc" })).toBe(false);
    expect(isOfflinePayment({ mode: "subscription", stripe_event_id: "evt_1Abc" })).toBe(false);
    expect(isOfflinePayment({ mode: null, stripe_event_id: null })).toBe(false);
    expect(isOfflinePayment(null)).toBe(false);
    expect(isOfflinePayment({ mode: "offline" })).toBe(true);
    expect(isOfflinePayment({ stripe_event_id: offlineEventKey("invoice", TARGET) })).toBe(true);
  });

  it("labels the method and reference", () => {
    expect(offlinePaymentSummary("check", "1042")).toBe("Check #1042");
    expect(offlinePaymentSummary("money_order", null)).toBe("Money order");
    expect(offlinePaymentSummary(null, null)).toBe("Offline");
  });

  it("reads details from a null or foreign submission without throwing", () => {
    expect(offlineDetailsFromSubmission(null)).toEqual({ method: null, reference: null, receivedOn: null, recordedBy: null });
    expect(offlineDetailsFromSubmission({ form_payload: { invoiceNumber: "INV-1" }, reference_number: "INV-1" }))
      .toMatchObject({ method: null, reference: "INV-1" });
  });
});
