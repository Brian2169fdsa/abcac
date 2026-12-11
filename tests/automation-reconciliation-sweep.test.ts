import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// The payment-reconciliation sweep must also reach a paid payment whose OWN
// linked record (invoice / exam request / reciprocity request) still reads
// unpaid — with batched reads, inside a bounded window, and with the run
// dedup (migration 064) unchanged.

const dispatchMock = vi.fn(async (_input: unknown): Promise<{ status: string }> => ({ status: "escalated" }));
vi.mock("@/lib/automation/dispatch", () => ({ dispatch: (input: unknown) => dispatchMock(input) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseAdminClient: () => null }));

import { sweepPaymentReconciliation, unsettledLinkedPaymentIds, UNSETTLED_LINK_LOOKBACK_DAYS } from "@/lib/automation/sweep";

type Row = Record<string, unknown>;
interface Query {
  table: string;
  columns: string;
  filters: { op: string; col: string; val: unknown }[];
  single: boolean;
}

/** In-memory tables with real `.eq` / `.in` / `.gte` filtering, recording every query. */
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const queries: Query[] = [];
  const from = (table: string) => {
    const query: Query = { table, columns: "", filters: [], single: false };
    queries.push(query);
    const run = () => {
      if (failing.includes(table)) return { data: null, error: { message: "boom" } };
      let rows = tables[table] ?? [];
      for (const f of query.filters) {
        if (f.op === "eq") rows = rows.filter((r) => r[f.col] === f.val);
        if (f.op === "in") rows = rows.filter((r) => (f.val as unknown[]).includes(r[f.col]));
        if (f.op === "gte") rows = rows.filter((r) => String(r[f.col] ?? "") >= String(f.val));
      }
      return { data: query.single ? (rows[0] ?? null) : rows, error: null };
    };
    const builder: Record<string, unknown> = {};
    const filter = (op: string) => (col: string, val: unknown) => {
      query.filters.push({ op, col, val });
      return builder;
    };
    builder.select = (columns: string) => {
      query.columns = columns;
      return builder;
    };
    builder.eq = filter("eq");
    builder.in = filter("in");
    builder.gte = filter("gte");
    builder.order = () => builder;
    builder.range = () => builder;
    builder.limit = () => builder;
    builder.maybeSingle = () => {
      query.single = true;
      return Promise.resolve(run());
    };
    builder.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(run()).then(onF, onR);
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient, queries, count: (table: string) => queries.filter((q) => q.table === table).length };
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const SINCE = daysAgo(UNSETTLED_LINK_LOOKBACK_DAYS);

const payment = (over: Row): Row => ({ member_id: "m1", status: "paid", amount_cents: 20000, mode: "payment", created_at: daysAgo(2), ...over });
const dispatched = () => dispatchMock.mock.calls.map((call) => (call[0] as { entityId: string }).entityId).sort();

beforeEach(() => {
  dispatchMock.mockReset();
  dispatchMock.mockImplementation(async () => ({ status: "escalated" }));
});

describe("sweepPaymentReconciliation — unsettled linked payments", () => {
  it("dispatches a paid payment whose exam request is still unpaid, with no unpaid invoice anywhere", async () => {
    const db = fakeDb({
      payments: [payment({ id: "p1", payment_submission_id: "s1" })],
      payment_submissions: [{ id: "s1", linked_record_type: "testing_requests", linked_record_id: "t1" }],
      testing_requests: [{ id: "t1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 1, dispatched: 1 });
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "payment_reconciliation", entityType: "payment", entityId: "p1", memberId: "m1" }),
    );
  });

  it("covers reciprocity requests and the payment's own invoice of a different amount", async () => {
    const db = fakeDb({
      payments: [
        payment({ id: "p1", payment_submission_id: "s1" }),
        payment({ id: "p2", payment_submission_id: "s2", amount_cents: 5000 }),
      ],
      payment_submissions: [
        { id: "s1", linked_record_type: "reciprocity_requests", linked_record_id: "r1" },
        { id: "s2", linked_record_type: "invoices", linked_record_id: "i1" },
      ],
      reciprocity_requests: [{ id: "r1", member_id: "m1", status: "pending", payment_status: "unpaid" }],
      // Unpaid, but 75.00 — the same-amount pre-filter alone would never reach p2.
      invoices: [{ id: "i1", member_id: "m1", status: "unpaid", invoice_number: "INV-7", amount_cents: 7500 }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 2, dispatched: 2 });
    expect(dispatched()).toEqual(["p1", "p2"]);
  });

  it("leaves settled, staff-progressed, fee-free and foreign records alone", async () => {
    const db = fakeDb({
      payments: [
        payment({ id: "settled", payment_submission_id: "s1" }),
        payment({ id: "progressed", payment_submission_id: "s2" }),
        payment({ id: "nofee", payment_submission_id: "s3" }),
        payment({ id: "foreign", payment_submission_id: "s4" }),
        payment({ id: "application", payment_submission_id: "s5" }),
        payment({ id: "missing", payment_submission_id: "s6" }),
        payment({ id: "noform", payment_submission_id: "s-gone" }),
      ],
      payment_submissions: [
        { id: "s1", linked_record_type: "testing_requests", linked_record_id: "t1" },
        { id: "s2", linked_record_type: "testing_requests", linked_record_id: "t2" },
        { id: "s3", linked_record_type: "reciprocity_requests", linked_record_id: "r1" },
        { id: "s4", linked_record_type: "testing_requests", linked_record_id: "t3" },
        // Applications carry no paid flag of their own: never treated as unsettled.
        { id: "s5", linked_record_type: "applications", linked_record_id: "a1" },
        { id: "s6", linked_record_type: "testing_requests", linked_record_id: "t-gone" },
      ],
      testing_requests: [
        { id: "t1", member_id: "m1", status: "paid", payment_status: "paid" },
        { id: "t2", member_id: "m1", status: "processing", payment_status: "unpaid" },
        { id: "t3", member_id: "someone-else", status: "awaiting_payment", payment_status: "unpaid" },
      ],
      reciprocity_requests: [{ id: "r1", member_id: "m1", status: "pending", payment_status: "none" }],
      applications: [{ id: "a1", member_id: "m1", status: "submitted" }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 7, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(db.count("applications")).toBe(0);
  });

  it("never treats offline or application-fee payments as unsettled", async () => {
    const db = fakeDb({
      payments: [
        payment({ id: "p1", payment_submission_id: "s1", mode: "offline" }),
        payment({ id: "p2", payment_submission_id: "s1", stripe_event_id: "offline:testing_request:t1" }),
        payment({ id: "p3", payment_submission_id: "s1", application_id: "a1" }),
        payment({ id: "p4", payment_submission_id: "s1", member_id: null }),
        payment({ id: "p5", payment_submission_id: "s1", amount_cents: 0 }),
      ],
      payment_submissions: [{ id: "s1", linked_record_type: "testing_requests", linked_record_id: "t1" }],
      testing_requests: [{ id: "t1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 5, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it(`only looks at payments from the last ${UNSETTLED_LINK_LOOKBACK_DAYS} days`, async () => {
    const db = fakeDb({
      payments: [
        payment({ id: "old", payment_submission_id: "s-old", created_at: daysAgo(UNSETTLED_LINK_LOOKBACK_DAYS + 5) }),
        payment({ id: "undated", payment_submission_id: "s-undated", created_at: null }),
        payment({ id: "new", payment_submission_id: "s-new", created_at: daysAgo(UNSETTLED_LINK_LOOKBACK_DAYS - 1) }),
      ],
      payment_submissions: [
        { id: "s-old", linked_record_type: "testing_requests", linked_record_id: "t1" },
        { id: "s-undated", linked_record_type: "testing_requests", linked_record_id: "t1" },
        { id: "s-new", linked_record_type: "testing_requests", linked_record_id: "t1" },
      ],
      testing_requests: [{ id: "t1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 3, dispatched: 1 });
    expect(dispatched()).toEqual(["new"]);
    // The old and undated payments' forms were never even asked for.
    const asked = db.queries.filter((q) => q.table === "payment_submissions").flatMap((q) => q.filters.flatMap((f) => f.val as string[]));
    expect(asked).toEqual(["s-new"]);
  });

  it("reads forms and linked records in batches, not once per payment", async () => {
    const total = 450;
    const ids = Array.from({ length: total }, (_, i) => String(i).padStart(4, "0"));
    const db = fakeDb({
      payments: ids.map((n) => payment({ id: `p${n}`, payment_submission_id: `s${n}` })),
      payment_submissions: ids.map((n) => ({ id: `s${n}`, linked_record_type: "testing_requests", linked_record_id: `t${n}` })),
      testing_requests: ids.map((n) => ({ id: `t${n}`, member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" })),
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: total, dispatched: total });
    // 450 ids in chunks of 200 → 3 reads of each table, however many payments there are.
    expect(db.count("payment_submissions")).toBe(3);
    expect(db.count("testing_requests")).toBe(3);
    expect(db.count("reciprocity_requests")).toBe(0);
    for (const q of db.queries.filter((x) => x.table === "payment_submissions" || x.table === "testing_requests")) {
      expect(q.single).toBe(false);
      expect(q.filters).toHaveLength(1);
      expect(q.filters[0]).toMatchObject({ op: "in", col: "id" });
      expect((q.filters[0].val as unknown[]).length).toBeLessThanOrEqual(200);
    }
    // One scan of payments and one of unpaid invoices; dedup is batched too.
    expect(db.count("payments")).toBe(1);
    expect(db.count("invoices")).toBe(1);
    expect(db.count("automation_runs")).toBe(3);
  });

  it("skips a payment that already has a run (dedup), and does not count a duplicate outcome", async () => {
    const tables = {
      payments: [payment({ id: "p1", payment_submission_id: "s1" }), payment({ id: "p2", payment_submission_id: "s2" })],
      payment_submissions: [
        { id: "s1", linked_record_type: "testing_requests", linked_record_id: "t1" },
        { id: "s2", linked_record_type: "testing_requests", linked_record_id: "t2" },
      ],
      testing_requests: [
        { id: "t1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" },
        { id: "t2", member_id: "m1", status: "cancelled", payment_status: "unpaid" },
      ],
    };
    // p1 was handled by an earlier sweep.
    const db = fakeDb({ ...tables, automation_runs: [{ workflow: "payment_reconciliation", entity_id: "p1" }] });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 2, dispatched: 1 });
    expect(dispatched()).toEqual(["p2"]);

    // A concurrent evaluation wins the unique index (064): dispatch reports
    // "duplicate" — skipped, not counted, and not an error.
    dispatchMock.mockReset();
    dispatchMock.mockImplementation(async () => ({ status: "duplicate" }));
    const racing = fakeDb(tables);
    await expect(sweepPaymentReconciliation(racing.client)).resolves.toEqual({ scanned: 2, dispatched: 0 });
    expect(dispatchMock).toHaveBeenCalledTimes(2);
  });

  it("still dispatches an untied payment that matches a same-amount unpaid invoice", async () => {
    const db = fakeDb({
      payments: [payment({ id: "p1", amount_cents: 15000, created_at: daysAgo(400) })],
      invoices: [{ id: "i1", member_id: "m1", status: "unpaid", amount_cents: 15000 }],
    });
    expect(await sweepPaymentReconciliation(db.client)).toEqual({ scanned: 1, dispatched: 1 });
    expect(db.count("payment_submissions")).toBe(0);
  });
});

describe("unsettledLinkedPaymentIds", () => {
  it("returns nothing, and reads nothing, when no payment is in the window", async () => {
    const db = fakeDb({});
    expect((await unsettledLinkedPaymentIds(db.client, [], SINCE)).size).toBe(0);
    expect((await unsettledLinkedPaymentIds(db.client, [{ id: "p1", member_id: "m1", amount_cents: 100, created_at: daysAgo(1) }], SINCE)).size).toBe(0);
    expect(db.queries).toHaveLength(0);
  });

  it("leaves a payment out when its form or its record cannot be read", async () => {
    const pay = { id: "p1", member_id: "m1", amount_cents: 20000, payment_submission_id: "s1", created_at: daysAgo(1) };
    const tables = {
      payment_submissions: [{ id: "s1", linked_record_type: "testing_requests", linked_record_id: "t1" }],
      testing_requests: [{ id: "t1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" }],
    };
    expect(Array.from(await unsettledLinkedPaymentIds(fakeDb(tables).client, [pay], SINCE))).toEqual(["p1"]);
    expect((await unsettledLinkedPaymentIds(fakeDb(tables, ["payment_submissions"]).client, [pay], SINCE)).size).toBe(0);
    expect((await unsettledLinkedPaymentIds(fakeDb(tables, ["testing_requests"]).client, [pay], SINCE)).size).toBe(0);
  });
});
