// ---------------------------------------------------------------------------
// A payment that is recorded while the record it paid for is NOT settled is
// the one webhook outcome where ABCAC's money and ABCAC's paperwork disagree.
//
// #207 made that path answer 500 so Stripe redelivers, and the redelivery
// resumes the settlement — the retry is the repair. What it did not do is tell
// anyone. The failure went to console.error in a function log and nowhere
// else; Stripe gives up after about three days, and /api/stripe/reconcile (the
// sweep that would find the stranded pair afterwards) is not scheduled, because
// CRON_SECRET is unset and vercel.json holds at two cron entries. So a member
// who HAD PAID could sit unregistered with no one told.
//
// What is asserted here is the escalation's behaviour under REDELIVERY, which
// is the whole difficulty: it has to reach a human the first time and then stop
// shouting, without a unique constraint to dedupe against.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  escalateSettlementFailure,
  settlementFailureTaskTitle,
  type SettlementFailure,
  type StaffAlert,
} from "@/lib/settlement-escalation";

const ROOT = path.join(__dirname, "..");
const source = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

// ---- Fake database -------------------------------------------------------
//
// Records every call. Unstubbed query methods throw BY NAME rather than coming
// back undefined: a missing `.in()` or `.limit()` inside a try/catch is how a
// test comes to assert, cheerfully and forever, that nothing happened.

type Call = { table: string; op: string; payload?: unknown; filters: Array<[string, unknown]> };

function makeDb(opts: {
  rows?: unknown[];
  selectError?: { message: string };
  insertError?: { message: string };
  throwOn?: "select" | "insert";
} = {}) {
  const calls: Call[] = [];

  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = "select";
    let payload: unknown;
    const chain: Record<string, unknown> = {};

    const result = () => {
      calls.push({ table, op, payload, filters });
      if (opts.throwOn === op) throw new Error(`fake db: ${op} exploded`);
      // supabase-js RESOLVES a failed query, and a failed select comes back
      // with data NULL, not an empty array — the shape that makes a naive
      // length check read as "nothing open".
      if (op === "select") {
        return opts.selectError ? { data: null, error: opts.selectError } : { data: opts.rows ?? [], error: null };
      }
      return { data: null, error: opts.insertError ?? null };
    };

    for (const name of ["select", "eq", "in", "limit", "neq", "order", "is", "not", "gte", "lte"]) {
      chain[name] = (col?: unknown, val?: unknown) => {
        if (name !== "select" && name !== "limit") filters.push([String(col), val]);
        return chain;
      };
    }
    chain.insert = (body: unknown) => {
      op = "insert";
      payload = body;
      return chain;
    };
    chain.update = () => {
      throw new Error("fake db: update() is not stubbed — the escalation must not UPDATE");
    };
    chain.delete = () => {
      throw new Error("fake db: delete() is not stubbed — the escalation must not DELETE");
    };
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      try {
        return Promise.resolve(result()).then(resolve, reject);
      } catch (err) {
        return reject ? Promise.resolve(reject(err)) : Promise.reject(err);
      }
    };
    return chain;
  }

  return { admin: { from } as unknown as SupabaseClient, calls };
}

const SESSION = "cs_test_escalation_fixture";

// Invented throughout. No real member, no real session, no real charge.
function failure(over: Partial<SettlementFailure> = {}): SettlementFailure {
  return {
    memberId: "11111111-1111-1111-1111-111111111111",
    failure: "code=PGRST116 | application row did not move",
    productName: "IC&RC exam seat",
    amountCents: 22500,
    currency: "usd",
    sessionId: SESSION,
    recordType: "testing_requests",
    recordId: "22222222-2222-2222-2222-222222222222",
    ...over,
  };
}

function recorder() {
  const sent: StaffAlert[] = [];
  return { sent, notify: async (alert: StaffAlert) => void sent.push(alert) };
}

describe("escalateSettlementFailure — first failure", () => {
  it("opens one high-priority staff task that the member cannot see", async () => {
    const { admin, calls } = makeDb({ rows: [] });
    const { sent, notify } = recorder();

    await escalateSettlementFailure(admin, failure(), notify);

    const inserts = calls.filter((c) => c.op === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe("member_tasks");
    const row = inserts[0].payload as Record<string, unknown>;
    expect(row.status).toBe("open");
    expect(row.priority).toBe("high");
    // Staff-only. The detail carries a raw database string, which is exactly
    // what a member must never be shown (CLAUDE.md: logAndMask).
    expect(row.visible_to_member).toBe(false);
    expect(String(row.detail)).toContain("PGRST116");
    expect(sent).toHaveLength(1);
  });

  it("writes the task under the title the dedupe lookup filters on", async () => {
    const { admin, calls } = makeDb({ rows: [] });
    await escalateSettlementFailure(admin, failure(), recorder().notify);

    const select = calls.find((c) => c.op === "select");
    const insert = calls.find((c) => c.op === "insert");
    const filtered = select?.filters.find(([col]) => col === "title")?.[1];
    // If these two ever drift apart the dedupe silently stops working and the
    // mailbox gets one email per Stripe retry for three days.
    expect(filtered).toBe(settlementFailureTaskTitle(SESSION));
    expect((insert?.payload as Record<string, unknown>).title).toBe(settlementFailureTaskTitle(SESSION));
  });

  it("tells staff the amount, the record, the session and the failure", async () => {
    const { admin } = makeDb({ rows: [] });
    const { sent, notify } = recorder();
    await escalateSettlementFailure(admin, failure(), notify);

    const rows = new Map(sent[0].rows);
    expect(rows.get("Amount")).toBe("$225.00");
    expect(rows.get("Stripe session")).toBe(SESSION);
    expect(rows.get("Record")).toContain("testing_requests");
    expect(rows.get("Failure")).toContain("PGRST116");
    // Staff have to know the clock is running.
    expect(String(rows.get("Stripe retries"))).toMatch(/three days/);
    expect(sent[0].linkPath).toBe("/admin/finance");
  });
});

describe("escalateSettlementFailure — Stripe redelivery", () => {
  it("stays quiet while the staff task it opened is still open", async () => {
    const { admin, calls } = makeDb({ rows: [{ id: "task-1" }] });
    const { sent, notify } = recorder();

    await escalateSettlementFailure(admin, failure(), notify);

    expect(calls.filter((c) => c.op === "insert")).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("only counts a task that is open or in progress, so a closed one alerts again", async () => {
    const { admin, calls } = makeDb({ rows: [] });
    const { sent, notify } = recorder();

    await escalateSettlementFailure(admin, failure(), notify);

    const statuses = calls.find((c) => c.op === "select")?.filters.find(([col]) => col === "status")?.[1];
    expect(statuses).toEqual(["open", "in_progress"]);
    // Staff marking the task done and the failure recurring is a NEW failure.
    expect(sent).toHaveLength(1);
  });

  it("sends one email across a whole retry storm", async () => {
    const { sent, notify } = recorder();
    // Attempt 1 finds nothing; every later attempt finds the task it opened.
    const first = makeDb({ rows: [] });
    await escalateSettlementFailure(first.admin, failure(), notify);
    for (let i = 0; i < 7; i += 1) {
      const later = makeDb({ rows: [{ id: "task-1" }] });
      await escalateSettlementFailure(later.admin, failure(), notify);
    }
    expect(sent).toHaveLength(1);
  });
});

describe("escalateSettlementFailure — it fails loud, never quiet", () => {
  it("emails every attempt when the member could not be resolved", async () => {
    // member_tasks.member_id is NOT NULL (migration 027), so there is no task
    // to dedupe against. An unattributable stranded payment is the worst
    // version of this bug, not the one to go quiet about.
    const { sent, notify } = recorder();
    for (const memberId of [null, undefined, "", "   "]) {
      const { admin, calls } = makeDb({ rows: [{ id: "task-1" }] });
      await escalateSettlementFailure(admin, failure({ memberId }), notify);
      expect(calls).toHaveLength(0);
    }
    expect(sent).toHaveLength(4);
    expect(new Map(sent[0].rows).get("Member")).toBe("Unresolved");
  });

  it("still alerts when the dedupe lookup fails", async () => {
    const { admin, calls } = makeDb({ rows: [], selectError: { message: "permission denied" } });
    const { sent, notify } = recorder();

    await escalateSettlementFailure(admin, failure(), notify);

    // A failed read is not evidence that a human has been told. supabase-js
    // RESOLVES a failed query, so `data` would be null and a naive length
    // check would read as "nothing open" anyway — this asserts the explicit
    // error branch keeps the alert.
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("still alerts when the staff task cannot be written", async () => {
    const { admin } = makeDb({ rows: [], insertError: { message: "row-level security" } });
    const { sent, notify } = recorder();
    await escalateSettlementFailure(admin, failure(), notify);
    expect(sent).toHaveLength(1);
  });

  it("never throws, whatever the database does", async () => {
    for (const throwOn of ["select", "insert"] as const) {
      const { admin } = makeDb({ rows: [], throwOn });
      const { sent, notify } = recorder();
      await expect(escalateSettlementFailure(admin, failure(), notify)).resolves.toBeUndefined();
      // The throw must not cost the alert either.
      expect(sent).toHaveLength(1);
    }
  });

  it("never throws when the alert sender itself fails", async () => {
    const { admin } = makeDb({ rows: [] });
    const boom = vi.fn(async () => {
      throw new Error("smtp down");
    });
    // An escalation that failed must not be the thing that stops Stripe from
    // retrying — the retry is the repair.
    await expect(escalateSettlementFailure(admin, failure(), boom)).resolves.toBeUndefined();
    expect(boom).toHaveBeenCalledTimes(1);
  });

  it("only ever reads and inserts member_tasks — it never moves a record", async () => {
    const { admin, calls } = makeDb({ rows: [] });
    await escalateSettlementFailure(admin, failure(), recorder().notify);
    expect(new Set(calls.map((c) => c.table))).toEqual(new Set(["member_tasks"]));
    expect(new Set(calls.map((c) => c.op))).toEqual(new Set(["select", "insert"]));
  });
});

describe("the webhook escalates before it asks Stripe to retry", () => {
  const route = source("src/app/api/stripe/webhook/route.ts");

  it("calls the escalation on the settlement-failure path", () => {
    expect(route).toContain("escalateSettlementFailure");
    const call = route.indexOf("escalateSettlementFailure(");
    const thrown = route.indexOf("throw new RecordSettlementError");
    expect(call).toBeGreaterThan(-1);
    expect(thrown).toBeGreaterThan(-1);
    // Before the throw: the throw is what returns 500 and ends the run.
    expect(call).toBeLessThan(thrown);
  });

  it("still answers 500 so the delivery is retried", () => {
    expect(route).toContain('{ error: "record_settlement_failed" }, { status: 500 }');
  });

  it("keeps the helper out of the route module", () => {
    // A Next.js route module may not export anything but its route fields, so
    // a helper defined there cannot be unit-tested at all.
    expect(route).toContain('from "@/lib/settlement-escalation"');
    expect(route).not.toContain("async function escalateSettlementFailure");
  });
});
