import { vi } from "vitest";

// ---------------------------------------------------------------------------
// A recording Supabase fake for tests that need to see the whole query: every
// filter method (including .not), the .range() window and the write payload.
// The resolver gets the finished query and returns { data, error }.
//
// (tests/helpers/supabase-fake.ts resolves on table + operation only; use this
// one when a test must page, or tell two reads of the same table apart.)
// ---------------------------------------------------------------------------

export type RecordedQuery = {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  /** Every chained call after from(): [method, ...args]. */
  calls: [string, ...unknown[]][];
  /** The .range(from, to) window, when one was requested. */
  range?: [number, number];
};

export type QueryResolver = (q: RecordedQuery) => { data?: unknown; error?: unknown; /** Exact row count, when the test wants select(..., { count }) answered. */ count?: number };

const FILTERS = ["eq", "neq", "lt", "lte", "gt", "gte", "in", "is", "not", "ilike", "or", "order", "limit"];

export function makeQueryFake(resolve: QueryResolver) {
  const queries: RecordedQuery[] = [];

  const from = vi.fn((table: string) => {
    const q: RecordedQuery = { table, op: "select", calls: [] };
    let started = false;
    const start = (op: RecordedQuery["op"], payload?: unknown) => {
      if (!started) {
        started = true;
        q.op = op;
        q.payload = payload;
        queries.push(q);
      }
      return builder;
    };
    const settle = () => {
      const r = resolve(q);
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null, ...(r.count === undefined ? {} : { count: r.count }) });
    };
    const builder: Record<string, unknown> = {
      select: (...a: unknown[]) => {
        q.calls.push(["select", ...a]);
        return start("select");
      },
      insert: (payload: unknown) => start("insert", payload),
      update: (payload: unknown) => start("update", payload),
      delete: () => start("delete"),
      range: (a: number, b: number) => {
        q.range = [a, b];
        return builder;
      },
      maybeSingle: () => settle(),
      single: () => settle(),
      then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => settle().then(onF, onR),
    };
    for (const m of FILTERS) {
      builder[m] = (...a: unknown[]) => {
        q.calls.push([m, ...a]);
        return builder;
      };
    }
    return builder;
  });

  return {
    client: { from } as never,
    queries,
    /** Queries against one table (optionally one operation). */
    on: (table: string, op?: RecordedQuery["op"]) =>
      queries.filter((q) => q.table === table && (op ? q.op === op : true)),
  };
}

/** The argument list of the first `method` call on a query, if any. */
export function callArgs(q: RecordedQuery, method: string, firstArg?: unknown): unknown[] | undefined {
  const hit = q.calls.find((c) => c[0] === method && (firstArg === undefined || c[1] === firstArg));
  return hit?.slice(1);
}

/** Serve `rows` through .range() windows the way PostgREST would. */
export function page<T>(rows: T[], q: RecordedQuery): T[] {
  return q.range ? rows.slice(q.range[0], q.range[1] + 1) : rows;
}
