// ---------------------------------------------------------------------------
// Money recorded, paperwork finished — the parts that live outside the two
// Stripe routes.
//
// Covered here:
//   1. The reconciliation pass: what it acts on, what it refuses to act on,
//      and that its `payments` read can actually run.
//   2. Provenance. `public.payments` holds 183 real Stripe charges AND 63
//      seeded `cs_demo_*` fabrications the owner has decided to keep. A sweep
//      that acted on those would advance applications and mark invoices paid on
//      money nobody paid. The rule is `isRealPayment` from src/lib/figures.ts,
//      used as it stands: a `cs_live_`/`cs_test_`-only filter would zero every
//      historical charge, because the importer writes `ch_…` and the
//      `invoice.paid` handler writes `in_…`.
//   3. The settlement guards that stop a REFUNDED record being marked paid
//      again — the failure mode a resumable webhook and a repeating sweep
//      introduce if the guards are only "not already paid".
//   4. Migration 075, the reservation table, read out of the SQL.
//   5. /checkout/cancel, which was dead code and is now gone.
//   6. The reconciliation endpoint's fail-closed auth.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { hasColumn, hasTable, createdInMigration, stripSql } from "./helpers/db-schema";
import { extractQueries, parseSelectList } from "./helpers/supabase-queries";
import { STRIPE_ID_FIELDS, isRealPayment, paymentProvenance } from "@/lib/figures";

const ROOT = path.join(__dirname, "..");
const source = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

// The ClickUp push and the email sender are real outbound calls; nothing may
// leave the test process.
const pushTaskToClickUp = vi.fn(async () => {});
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: (...a: unknown[]) => pushTaskToClickUp(...a) }));
const sendEmail = vi.fn(async () => {});
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

import { reconcileSettledPayments, RECONCILE_PAYMENT_COLUMNS } from "@/lib/checkout-reconcile";
import { settleWorkflowRecord } from "@/lib/checkout-settle";

// ---- Fake database -------------------------------------------------------
//
// Per-table canned rows, every call recorded, and `then` resolving so an
// awaited chain yields { data, error }. Unstubbed query methods THROW BY NAME
// rather than coming back undefined: a missing `.gte()` or `.limit()` inside a
// try/catch is how a test comes to assert that nothing happened, cheerfully,
// forever. (tests/stripe-webhook.test.ts carries the same guard and says why.)

type Call = { table: string; op: string; payload?: unknown; filters: Array<{ col: string; val: unknown }> };

function makeDb(opts: {
  rows?: Record<string, unknown[]>;
  single?: Record<string, unknown>;
  changedRows?: Record<string, number>;
  errors?: Record<string, { code?: string; message?: string }>;
} = {}) {
  const calls: Call[] = [];
  const rows = opts.rows ?? {};
  const changedRows = opts.changedRows ?? {};
  const errors = opts.errors ?? {};

  function from(table: string) {
    const b: Record<string, unknown> = {};
    const filters: Array<{ col: string; val: unknown }> = [];
    let op = "select";
    let recorded = false;
    const record = (nextOp: string, payload?: unknown) => {
      if (!recorded) {
        op = nextOp;
        recorded = true;
        calls.push({ table, op, payload, filters });
      }
      return b;
    };
    const filter = (col: string, val: unknown) => {
      filters.push({ col, val });
      return b;
    };

    b.select = (cols?: unknown) => record("select", cols);
    b.insert = (payload: unknown) => record("insert", payload);
    b.update = (payload: unknown) => record("update", payload);
    b.delete = () => record("delete");
    b.eq = filter;
    b.neq = (col: string, val: unknown) => filter(`${col}!=`, val);
    b.is = (col: string, val: unknown) => filter(`${col} is`, val);
    b.lt = (col: string, val: unknown) => filter(`${col}<`, val);
    b.gte = (col: string, val: unknown) => filter(`${col}>=`, val);
    b.in = (col: string, val: unknown) => filter(`${col} in`, val);
    b.order = () => b;
    b.limit = () => b;
    b.maybeSingle = async () => ({ data: opts.single?.[table] ?? null, error: errors[table] ?? null });
    b.single = async () => ({ data: opts.single?.[table] ?? null, error: errors[table] ?? null });
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
      const error = errors[table] ?? null;
      const data = op === "select"
        ? rows[table] ?? []
        : Array.from({ length: changedRows[table] ?? 1 }, (_u, i) => ({ id: `${table}-${i + 1}` }));
      return Promise.resolve({ data: error ? null : data, error }).then(onF, onR);
    };

    return new Proxy(b, {
      get(target, property) {
        if (property in target || typeof property !== "string" || property === "then") {
          return (target as Record<string | symbol, unknown>)[property as string];
        }
        throw new TypeError(
          `fake supabase builder: .${property}() is not stubbed (table "${table}"). Add it to makeDb in tests/payment-durability.test.ts.`,
        );
      },
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: { from } as any, calls, callsFor: (table: string, op?: string) => calls.filter((c) => c.table === table && (!op || c.op === op)) };
}

/** A real exam-seat payment, with the four id columns a provenance check reads. */
function seatPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    member_id: "member-1",
    payment_submission_id: "ps-1",
    product_name: "IC&RC ADC exam pre-registration",
    status: "paid",
    created_at: "2026-12-01T00:00:00.000Z",
    stripe_session_id: "cs_test_abc123",
    stripe_payment_intent: "pi_abc123",
    stripe_charge_id: null,
    stripe_event_id: "evt_abc123",
    ...overrides,
  };
}

function seatSubmission(overrides: Record<string, unknown> = {}) {
  return {
    id: "ps-1",
    member_id: "member-1",
    form_type: "testing_preregistration",
    linked_record_type: "testing_requests",
    linked_record_id: "11112222-1111-4222-8333-444455556666",
    status: "paid",
    form_payload: { examCode: "ADC" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------

describe("harness is real", () => {
  it("the fake throws by name on a query method it does not stub", async () => {
    const db = makeDb();
    expect(() => (db.client.from("payments") as { contains: () => void }).contains()).toThrow(
      /\.contains\(\) is not stubbed/,
    );
  });

  it("the fake serves rows and records filters", async () => {
    const db = makeDb({ rows: { payments: [seatPayment()] } });
    const result = await db.client
      .from("payments")
      .select("id")
      .eq("status", "paid")
      .gte("created_at", "2026-01-01")
      .limit(5);
    expect((result as { data: unknown[] }).data).toHaveLength(1);
    expect(db.callsFor("payments", "select")[0].filters).toEqual([
      { col: "status", val: "paid" },
      { col: "created_at>=", val: "2026-01-01" },
    ]);
  });

  it("the provenance rule under test really does separate these ids", () => {
    // If isRealPayment answered the same for both, every inclusion and
    // exclusion assertion below would pass for the wrong reason.
    expect(isRealPayment({ stripe_session_id: "cs_test_abc123" })).toBe(true);
    expect(isRealPayment({ stripe_session_id: "cs_demo_abc123" })).toBe(false);
    expect(paymentProvenance({})).toBe("unidentified");
  });

  it("the migration parser can see the table this change adds", () => {
    expect(hasTable("checkout_reservations")).toBe(true);
    expect(hasColumn("checkout_reservations", "expires_at")).toBe(true);
    expect(hasColumn("checkout_reservations", "nonexistent_column")).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe("the reconciliation pass finishes records a dead run left behind", () => {
  it("marks an unsettled exam seat paid from its recorded payment", async () => {
    const db = makeDb({
      rows: { payments: [seatPayment()], payment_submissions: [seatSubmission()] },
    });
    const report = await reconcileSettledPayments(db.client);

    expect(report.scanned).toBe(1);
    expect(report.real).toBe(1);
    expect(report.repaired).toEqual([
      {
        paymentId: "pay-1",
        record: "testing_requests:11112222-1111-4222-8333-444455556666",
        transitions: ["testing_paid"],
      },
    ]);
    const settle = db.callsFor("testing_requests", "update")[0];
    expect(settle.payload).toMatchObject({ payment_status: "paid", status: "paid" });
    // Still a compare-and-set, so a pass over an already-settled seat is a
    // no-op rather than a re-stamp.
    expect(settle.filters).toContainEqual({ col: "status", val: "awaiting_payment" });
    expect(settle.filters).toContainEqual({ col: "member_id", val: "member-1" });
  });

  it("performs no transition, and tells the member nothing, when there is nothing to finish", async () => {
    // The guard matches no row: the seat was already settled. The pass sees the
    // same payments again tomorrow, so a notice here would be a daily repeat.
    const db = makeDb({
      rows: { payments: [seatPayment()], payment_submissions: [seatSubmission()] },
      changedRows: { testing_requests: 0 },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.repaired).toEqual([]);
    expect(db.callsFor("notifications", "insert")).toEqual([]);
    expect(db.callsFor("member_tasks", "insert")).toEqual([]);
    expect(pushTaskToClickUp).not.toHaveBeenCalled();
  });

  it("acts on every id shape real money actually carries", async () => {
    // Each of these is a real write path (src/lib/figures.ts names which):
    // Checkout live/test, subscription invoices, and the history importer's
    // charge id plus its synthetic event id.
    const shapes: Array<[string, Record<string, unknown>]> = [
      ["cs_live_", { stripe_session_id: "cs_live_1", stripe_event_id: null }],
      ["cs_test_", { stripe_session_id: "cs_test_1", stripe_event_id: null }],
      ["in_", { stripe_session_id: "in_1", stripe_event_id: null }],
      ["ch_", { stripe_session_id: "ch_1", stripe_event_id: null, stripe_charge_id: "ch_1" }],
      ["stripe_history:", { stripe_session_id: null, stripe_event_id: "stripe_history:ch_1" }],
    ];
    for (const [label, ids] of shapes) {
      const db = makeDb({
        rows: {
          payments: [seatPayment({ stripe_payment_intent: null, ...ids })],
          payment_submissions: [seatSubmission()],
        },
      });
      const report = await reconcileSettledPayments(db.client);
      expect(report.real, label).toBe(1);
      expect(report.repaired.length, label).toBe(1);
    }
  });

  it("will not touch a fabricated cs_demo_ row", async () => {
    // The 63 seeded rows are not money. Acting on one would mark a record paid
    // for a charge that never happened.
    const db = makeDb({
      rows: {
        payments: [seatPayment({ stripe_session_id: "cs_demo_7", stripe_payment_intent: null, stripe_event_id: null })],
        payment_submissions: [seatSubmission()],
      },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.fabricated).toBe(1);
    expect(report.real).toBe(0);
    expect(report.repaired).toEqual([]);
    expect(db.callsFor("testing_requests")).toEqual([]);
    // It never even reads the paperwork for one.
    expect(db.callsFor("payment_submissions")).toEqual([]);
  });

  it("will not touch a row a seeder marked anywhere, or one with no id at all", async () => {
    const db = makeDb({
      rows: {
        payments: [
          // Passes the `evt_` grammar on its prefix alone; the marker condemns it.
          seatPayment({ id: "pay-marked", stripe_session_id: null, stripe_payment_intent: null, stripe_event_id: "evt_demo_1" }),
          seatPayment({ id: "pay-blank", stripe_session_id: null, stripe_payment_intent: null, stripe_charge_id: null, stripe_event_id: null }),
        ],
        payment_submissions: [seatSubmission()],
      },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.fabricated).toBe(1);
    expect(report.unidentified).toBe(1);
    expect(report.real).toBe(0);
    expect(db.callsFor("testing_requests")).toEqual([]);
  });

  it("reports an unsettled intake row as a refund candidate and writes nothing to it", async () => {
    // The residue of two sessions for one record both being paid: 056 / 074
    // reject the second 'paid' intake row, so the money sits here with an
    // intake row stuck at 'checkout_created'. Settling it would erase the only
    // signal staff refund against.
    const db = makeDb({
      rows: {
        payments: [seatPayment()],
        payment_submissions: [seatSubmission({ status: "checkout_created" })],
      },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.refundCandidates).toEqual([
      { paymentId: "pay-1", submissionStatus: "checkout_created" },
    ]);
    expect(db.callsFor("payment_submissions", "update")).toEqual([]);
    expect(db.callsFor("payments", "update")).toEqual([]);
  });

  it("settles nothing for a purchase with no workflow record", async () => {
    const db = makeDb({
      rows: {
        payments: [seatPayment()],
        payment_submissions: [seatSubmission({ form_type: "general_payment", linked_record_type: null, linked_record_id: null })],
      },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.noRecord).toBe(1);
    expect(report.repaired).toEqual([]);
  });

  it("settles nothing when the form type and the record type disagree", async () => {
    // The same rule the webhook applies: a mismatched pair is the shape a
    // tampered or half-written session has, and it settles nothing anywhere.
    const db = makeDb({
      rows: {
        payments: [seatPayment()],
        payment_submissions: [seatSubmission({ form_type: "invoice", linked_record_type: "applications" })],
      },
    });
    const report = await reconcileSettledPayments(db.client);
    expect(report.noRecord).toBe(1);
    expect(db.callsFor("applications")).toEqual([]);
    expect(db.callsFor("invoices")).toEqual([]);
  });

  it("reads only recent PAID payments, and bounds the pass", async () => {
    const db = makeDb({ rows: { payments: [] } });
    await reconcileSettledPayments(db.client, { windowDays: 14, now: new Date("2026-12-12T00:00:00.000Z") });
    const read = db.callsFor("payments", "select")[0];
    expect(read.filters).toContainEqual({ col: "status", val: "paid" });
    expect(read.filters).toContainEqual({ col: "created_at>=", val: "2026-11-28T00:00:00.000Z" });
  });

  it("reports a failed read instead of claiming a clean pass", async () => {
    const db = makeDb({ errors: { payments: { code: "XX000", message: "connection refused" } } });
    const report = await reconcileSettledPayments(db.client);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toContain("payments read failed");
    expect(report.repaired).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("every payments read on this path can actually run", () => {
  // THE 400 trap, as tests/automation-payment-provenance.test.ts describes it:
  // PostgREST answers 400 for an unknown column and that failure takes down the
  // WHOLE select; and a column missing from the row object is indistinguishable
  // from a null, so the row classifies "unidentified" and is dropped.
  const FILES = [
    "src/lib/checkout-reconcile.ts",
    "src/lib/checkout-settle.ts",
    "src/app/api/stripe/webhook/route.ts",
  ];
  const PAYMENT_SELECTS = FILES.flatMap((relative) =>
    extractQueries(path.join(ROOT, relative))
      .filter((q) => q.table === "payments")
      .map((q) => ({ where: `${relative}:${q.line}`, query: q })),
  );

  it("found the payments queries to check", () => {
    // A refactor that moves them must move this test, not quietly reduce it to
    // checking nothing.
    expect(PAYMENT_SELECTS.length).toBeGreaterThanOrEqual(1);
  });

  it("names all four id columns in the reconciliation read", () => {
    const selected = parseSelectList(RECONCILE_PAYMENT_COLUMNS, "payments").map((c) => c.column);
    for (const field of STRIPE_ID_FIELDS) expect(selected, field).toContain(field);
  });

  it("all four columns exist on public.payments in supabase/migrations/", () => {
    expect(createdInMigration("payments")).toBe("004_website_integration.sql");
    expect(STRIPE_ID_FIELDS.filter((field) => !hasColumn("payments", field))).toEqual([]);
  });

  it("every other column the reconciliation read names exists too", () => {
    const missing = parseSelectList(RECONCILE_PAYMENT_COLUMNS, "payments")
      .map((c) => c.column)
      .filter((column) => !hasColumn("payments", column));
    expect(missing).toEqual([]);
  });

  it("names every intake column it reads, and they all exist", () => {
    const module = source("src/lib/checkout-reconcile.ts");
    const match = /RECONCILE_SUBMISSION_COLUMNS =\s*\n?\s*"([^"]+)"/.exec(module);
    expect(match, "the intake column list must stay a literal").toBeTruthy();
    const missing = parseSelectList(match![1], "payment_submissions")
      .map((c) => c.column)
      .filter((column) => !hasColumn("payment_submissions", column));
    expect(missing).toEqual([]);
  });

  it("leaves no payments select computed, where no one can check it", () => {
    const computed = PAYMENT_SELECTS.filter(({ query }) => query.dynamic.includes("select")).map(
      ({ where }) => where,
    );
    expect(computed).toEqual([]);
  });

  it("goes through isRealPayment rather than its own cs_demo_ blocklist", () => {
    const module = source("src/lib/checkout-reconcile.ts");
    expect(module).toContain("isRealPayment(");
    // Comments stripped: the module header NAMES `cs_demo_` to explain why the
    // rule is positive, and prose must not be read as a filter.
    const code = module
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*"))
      .join("\n");
    // A narrowed filter would zero all 183 historical charges, because the
    // importer writes `ch_…` and the invoice.paid handler writes `in_…`.
    expect(code).not.toMatch(/not\.like|cs_demo/);
    expect(code).not.toMatch(/startsWith\("cs_/);
  });
});

// ---------------------------------------------------------------------------

describe("a refunded record is never marked paid again", () => {
  // This is the risk a resumable webhook and a repeating sweep create: a guard
  // of "not already paid" also matches "refunded", and both callers revisit a
  // payment after a refund may have landed.
  it("leaves a refunded invoice closed", async () => {
    const db = makeDb({ single: { invoices: { id: "inv-1", status: "refunded" } } });
    const result = await settleWorkflowRecord(db.client, {
      formType: "invoice",
      linkedRecordType: "invoices",
      linkedRecordId: "inv-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
      paymentIntent: "pi_1",
    });
    expect(result.transitions).toEqual([]);
    expect(db.callsFor("invoices", "update")).toEqual([]);
  });

  it("leaves a voided invoice closed", async () => {
    const db = makeDb({ single: { invoices: { id: "inv-1", status: "void" } } });
    const result = await settleWorkflowRecord(db.client, {
      formType: "invoice",
      linkedRecordType: "invoices",
      linkedRecordId: "inv-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
    });
    expect(result.transitions).toEqual([]);
    expect(db.callsFor("invoices", "update")).toEqual([]);
  });

  it("marks an ordinary unpaid invoice paid, with a compare-and-set on what it read", async () => {
    const db = makeDb({ single: { invoices: { id: "inv-1", status: "overdue" } } });
    const result = await settleWorkflowRecord(db.client, {
      formType: "invoice",
      linkedRecordType: "invoices",
      linkedRecordId: "inv-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
      paymentIntent: "pi_1",
    });
    expect(result.transitions).toEqual(["invoice_paid"]);
    const update = db.callsFor("invoices", "update")[0];
    expect(update.payload).toMatchObject({ status: "paid", stripe_payment_intent: "pi_1" });
    // A status word nobody has met stays payable (invoice-payability's rule),
    // and the write is guarded on the exact value just read.
    expect(update.filters).toContainEqual({ col: "status", val: "overdue" });
  });

  it("settles an invoice whose status is null", async () => {
    // `invoices.status` is nullable (001_initial_schema). A `neq` guard would
    // silently never match a null, leaving a paid bill unmarked forever.
    const db = makeDb({ single: { invoices: { id: "inv-1", status: null } } });
    const result = await settleWorkflowRecord(db.client, {
      formType: "invoice",
      linkedRecordType: "invoices",
      linkedRecordId: "inv-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
    });
    expect(result.transitions).toEqual(["invoice_paid"]);
    expect(db.callsFor("invoices", "update")[0].filters).toContainEqual({ col: "status is", val: null });
  });

  it("guards the reciprocity fee against both paid and refunded", async () => {
    const db = makeDb();
    await settleWorkflowRecord(db.client, {
      formType: "reciprocity_request",
      linkedRecordType: "reciprocity_requests",
      linkedRecordId: "rr-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
    });
    const update = db.callsFor("reciprocity_requests", "update")[0];
    expect(update.filters).toContainEqual({ col: "payment_status!=", val: "paid" });
    expect(update.filters).toContainEqual({ col: "payment_status!=", val: "refunded" });
  });

  it("settles nothing at all without a member to scope the write to", async () => {
    const db = makeDb();
    const result = await settleWorkflowRecord(db.client, {
      formType: "testing_preregistration",
      linkedRecordType: "testing_requests",
      linkedRecordId: "tr-1",
      memberId: null,
      sessionId: "cs_test_1",
    });
    expect(result.transitions).toEqual([]);
    expect(db.calls).toEqual([]);
  });

  it("asks for a retry on a real database failure, and not on a unique violation", async () => {
    const failing = makeDb({ errors: { reciprocity_requests: { code: "XX000", message: "connection refused" } } });
    const retry = await settleWorkflowRecord(failing.client, {
      formType: "reciprocity_request",
      linkedRecordType: "reciprocity_requests",
      linkedRecordId: "rr-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
    });
    expect(retry.failure).toContain("connection refused");

    const duplicate = makeDb({ errors: { reciprocity_requests: { code: "23505", message: "duplicate key value violates unique constraint" } } });
    const noRetry = await settleWorkflowRecord(duplicate.client, {
      formType: "reciprocity_request",
      linkedRecordType: "reciprocity_requests",
      linkedRecordId: "rr-1",
      memberId: "member-1",
      sessionId: "cs_test_1",
    });
    // Retrying a unique violation can only produce the same violation.
    expect(noRetry.failure).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("migration 075 — the reservation table", () => {
  const SQL = source("supabase/migrations/075_checkout_reservations.sql");
  /** The migration with comment text stripped, so prose never parses as SQL. */
  const STATEMENTS = stripSql(SQL);

  it("creates the table, and only adds", () => {
    expect(STATEMENTS).toMatch(/CREATE TABLE IF NOT EXISTS public\.checkout_reservations/);
    expect(STATEMENTS).not.toMatch(/DROP TABLE|ALTER TABLE public\.payment_submissions|DELETE FROM/i);
    // 056's and 074's indexes are not touched: a rewrite of either could fail
    // to apply and take the guard already live on four flows down with it.
    expect(STATEMENTS).not.toContain("uniq_paid_submission_per_workflow_record");
    expect(STATEMENTS).not.toContain("uniq_paid_submission_per_testing_request");
  });

  it("puts a UNIQUE index on the record being reserved", () => {
    expect(STATEMENTS).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS\s+uniq_checkout_reservation_per_record\s+ON public\.checkout_reservations \(linked_record_type, linked_record_id\)/,
    );
  });

  it("is created over an EMPTY table, which is why it can be created at all", () => {
    // The reason this is a new table rather than `status = 'checkout_created'`
    // added to 056 / 074: abandoned-then-retried checkouts are normal, so
    // production already holds several in-flight intake rows per record and a
    // unique index over them could not be built.
    const existing = STATEMENTS.match(/INSERT INTO/gi) ?? [];
    expect(existing).toEqual([]);
  });

  it("carries the expiry that stops a reservation stranding a member", () => {
    expect(hasColumn("checkout_reservations", "expires_at")).toBe(true);
    expect(STATEMENTS).toMatch(/expires_at\s+timestamptz NOT NULL/);
    // The URL is what a second attempt is handed instead of being refused.
    expect(hasColumn("checkout_reservations", "checkout_url")).toBe(true);
  });

  it("is service-role only", () => {
    expect(STATEMENTS).toMatch(/ALTER TABLE public\.checkout_reservations ENABLE ROW LEVEL SECURITY/);
    expect(STATEMENTS).not.toMatch(/CREATE POLICY[\s\S]*checkout_reservations/);
  });

  it("every column the code reads or writes exists in it", () => {
    const written = [
      "member_id", "form_type", "linked_record_type", "linked_record_id",
      "payment_submission_id", "stripe_session_id", "checkout_url", "expires_at",
    ];
    expect(written.filter((column) => !hasColumn("checkout_reservations", column))).toEqual([]);
  });

  it("is numbered above every applied migration", () => {
    // 058-074 are taken; the owner applies these by hand, in order.
    expect(existsSync(path.join(ROOT, "supabase/migrations/075_checkout_reservations.sql"))).toBe(true);
    expect(existsSync(path.join(ROOT, "supabase/migrations/074_guard_duplicate_testing_payments.sql"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe("/checkout/cancel was dead code and is gone", () => {
  it("no Stripe cancel_url ever pointed at it", () => {
    // Every cancel_url goes back to the portal page the member started from,
    // which is the better behaviour and is what made the page unreachable:
    // Stripe only sends a member to a cancel_url we set.
    const routes = [
      source("src/app/api/stripe/checkout/route.ts"),
      source("src/app/api/stripe/invoice-checkout/route.ts"),
    ];
    for (const route of routes) {
      expect(route).toMatch(/cancel_url:/);
      expect(route).not.toContain("/checkout/cancel");
    }
  });

  it("the page is deleted and the generated page map was regenerated", () => {
    expect(existsSync(path.join(ROOT, "src/app/(site)/checkout/cancel/page.tsx"))).toBe(false);
    expect(source("src/lib/page-map.generated.ts")).not.toContain("/checkout/cancel");
  });

  it("the success page it sat beside is still there", () => {
    // Deleting the dead half of /checkout must not disturb the live half.
    expect(existsSync(path.join(ROOT, "src/app/(site)/checkout/success/page.tsx"))).toBe(true);
    expect(source("src/lib/page-map.generated.ts")).toContain("/checkout/success");
  });
});

// ---------------------------------------------------------------------------

describe("the reconciliation endpoint fails closed", () => {
  const route = source("src/app/api/stripe/reconcile/route.ts");

  it("answers 503 until CRON_SECRET is set, and 401 without it", () => {
    // The same contract /api/cron/reminders and /api/cron/automation-sweep use.
    // CRON_SECRET is NOT set in Vercel today, which is the owner's action and
    // the reason this is the backstop rather than the fix.
    expect(route).toContain("process.env.CRON_SECRET");
    expect(route).toContain("cron_not_configured");
    expect(route).toContain("unauthorized");
    expect(route).toMatch(/authorization"\) !== `Bearer \$\{secret\}`/);
  });

  it("says in writing that nothing schedules it yet", () => {
    expect(route.replace(/\s*\n\s*\/\/\s*/g, " ")).toMatch(/CRON_SECRET is not set[\s\S]{0,20}in Vercel/i);
    // And it really is unscheduled: vercel.json deliberately holds its cron
    // count at two, so wiring this up is the owner's call, not a silent third
    // entry added here.
    expect(source("vercel.json")).not.toContain("/api/stripe/reconcile");
  });
});
