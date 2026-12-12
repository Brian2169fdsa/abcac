import { vi } from "vitest";

// ---------------------------------------------------------------------------
// Chainable fake Supabase client for server-action unit tests.
//
// Every query method (.select/.update/.insert/.delete/.eq/.maybeSingle/...) is
// a vi.fn() that returns the same thenable builder, so arbitrary chains resolve
// to a configured { data, error } result. Per-table results are supplied via a
// resolver keyed on the table name AND the leading operation (select/insert/
// update/delete), allowing e.g. a "profiles" select to differ from a
// "profiles" update on the same client.
// ---------------------------------------------------------------------------

export type QueryResult = { data?: unknown; error?: unknown; count?: number | null };
export type Op = "select" | "insert" | "update" | "delete";

export type ResultFor = (table: string, op: Op) => QueryResult;

export type RecordedCall = {
  table: string;
  op: Op;
  /** Argument passed to the op method (insert payload / update patch / etc.). */
  payload: unknown;
  /** Recorded .eq(col, val) filters applied in this chain, in order. */
  filters: Array<{ col: string; val: unknown }>;
};

/**
 * One filter call, keeping WHICH method applied it.
 *
 * `RecordedCall.filters` deliberately flattens every filter method to
 * `{ col, val }`, and dozens of tests assert on that exact shape. But `.eq` and
 * `.is` are not interchangeable: PostgREST cannot compare a null with `eq`, so
 * `.eq("status", null)` matches NOTHING where `.is("status", null)` matches the
 * rows whose status is unset. A test that only sees `{ col: "status", val: null }`
 * cannot tell a working compare-and-set from a broken one, so the method is
 * recorded separately rather than folded into that shape.
 */
export type RecordedFilter = {
  table: string;
  /** `eq` | `is` | `in` | `neq` | … — the method that applied it. */
  method: string;
  col: string;
  val: unknown;
};

/**
 * One `.order(...)` / `.limit(...)` / `.range(...)` call on a chain.
 *
 * These are not filters — they do not change WHICH rows match, they change
 * which of the matching rows come back and in what sequence. That distinction
 * matters wherever a decision is made in JavaScript over rows the database has
 * already truncated: an unordered `.limit(n)` hands the caller an arbitrary n,
 * and PostgREST promises nothing about which. Recorded separately from
 * `filterCalls` so a test can prove a bounded read is also an ordered one,
 * which no test could do while `.order` and `.limit` were silent no-ops.
 */
export type RecordedModifier = {
  table: string;
  /** `order` | `limit` | `range` — the method that was called. */
  method: string;
  /** `.order`: the column. `.limit`: the count. `.range`: the from index. */
  arg: unknown;
  /** `.order`: its options object. `.range`: the to index. Otherwise undefined. */
  options?: unknown;
};

export type FakeClient = {
  client: {
    auth: { getUser: ReturnType<typeof vi.fn> };
    from: ReturnType<typeof vi.fn>;
  };
  /** All terminal ops recorded across every chain on this client. */
  calls: RecordedCall[];
  /** Every filter call, with the method that applied it. */
  filterCalls: RecordedFilter[];
  /** Every .order/.limit/.range call, with the method that applied it. */
  modifierCalls: RecordedModifier[];
  /** Convenience: find recorded calls for a table/op. */
  callsFor: (table: string, op?: Op) => RecordedCall[];
  /** Convenience: find filter calls for a table, optionally by method. */
  filtersFor: (table: string, method?: string) => RecordedFilter[];
  /** Convenience: find .order/.limit/.range calls for a table, optionally by method. */
  modifiersFor: (table: string, method?: string) => RecordedModifier[];
};

const DEFAULT: QueryResult = { data: null, error: null };

/**
 * Build a chainable fake.
 * @param user      the auth user returned by auth.getUser() (or null)
 * @param resultFor resolves the { data, error } for a given (table, op)
 */
export function makeClient(
  user: { id: string } | null,
  resultFor: ResultFor = () => DEFAULT,
): FakeClient {
  const calls: RecordedCall[] = [];
  const filterCalls: RecordedFilter[] = [];
  const modifierCalls: RecordedModifier[] = [];

  const from = vi.fn((table: string) => {
    // One record per chain; op + payload are filled by the first op method.
    const record: RecordedCall = { table, op: "select", payload: undefined, filters: [] };
    let started = false;

    const resolve = (): QueryResult => {
      const r = resultFor(table, record.op);
      const base = { data: r.data ?? null, error: r.error ?? null };
      // `count` is passed through only when the resolver supplies one, so a
      // head:true count query can be given a number without changing the shape
      // every other caller already asserts on.
      return r.count === undefined ? base : { ...base, count: r.count };
    };

    const builder: Record<string, unknown> = {};

    const startOp = (op: Op, payload?: unknown) => {
      if (!started) {
        record.op = op;
        record.payload = payload;
        started = true;
        calls.push(record);
      }
      return builder;
    };

    builder.select = vi.fn((..._args: unknown[]) => startOp("select", _args[0]));
    builder.insert = vi.fn((payload: unknown) => startOp("insert", payload));
    builder.update = vi.fn((payload: unknown) => startOp("update", payload));
    builder.delete = vi.fn(() => startOp("delete"));
    const addFilter = (method: string) => (col: string, val: unknown) => {
      record.filters.push({ col, val });
      filterCalls.push({ table, method, col, val });
      return builder;
    };
    builder.eq = vi.fn(addFilter("eq"));
    builder.neq = vi.fn(addFilter("neq"));
    builder.lt = vi.fn(addFilter("lt"));
    builder.lte = vi.fn(addFilter("lte"));
    builder.gt = vi.fn(addFilter("gt"));
    builder.gte = vi.fn(addFilter("gte"));
    builder.in = vi.fn(addFilter("in"));
    builder.is = vi.fn(addFilter("is"));
    builder.ilike = vi.fn(addFilter("ilike"));
    // PostgREST .not(column, operator, value) — THREE arguments, not two.
    // Recorded under the column, with the operator it negates folded into the
    // method name, so a test can assert both the column excluded on and how.
    // Without it a chain containing `.not(...)` threw "not is not a function"
    // halfway through, which is NOT how supabase-js behaves and made the page
    // under test fail for a reason that had nothing to do with the page.
    builder.not = vi.fn((col: string, operator: string, val: unknown) =>
      addFilter(`not.${operator}`)(col, val),
    );
    // PostgREST .or("a.is.null,b.gte.x") — recorded as a single { col: "or" }
    // filter so a test can assert on the clause the caller built.
    builder.or = vi.fn((clause: string) => addFilter("or")("or", clause));
    builder.maybeSingle = vi.fn(() => Promise.resolve(resolve()));
    builder.single = vi.fn(() => Promise.resolve(resolve()));
    const addModifier = (method: string) => (arg: unknown, options?: unknown) => {
      modifierCalls.push({ table, method, arg, options });
      return builder;
    };
    builder.order = vi.fn(addModifier("order"));
    builder.limit = vi.fn(addModifier("limit"));
    builder.range = vi.fn(addModifier("range"));
    // Make the builder awaitable for chains that end without maybeSingle().
    builder.then = (onF: (v: QueryResult) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onF, onR);

    return builder;
  });

  return {
    client: {
      auth: {
        getUser: vi.fn(() => Promise.resolve({ data: { user }, error: null })),
      },
      from,
    },
    calls,
    filterCalls,
    modifierCalls,
    callsFor: (table: string, op?: Op) =>
      calls.filter((c) => c.table === table && (op ? c.op === op : true)),
    filtersFor: (table: string, method?: string) =>
      filterCalls.filter((f) => f.table === table && (method ? f.method === method : true)),
    modifiersFor: (table: string, method?: string) =>
      modifierCalls.filter((m) => m.table === table && (method ? m.method === method : true)),
  };
}

// ── Writes that actually matched a row ──────────────────────────────────────
//
// A PostgREST UPDATE/DELETE that matched nothing resolves to `{ data: [], … }`
// with NO error, and the callers in src/lib/scoped-write.ts now read that row
// count rather than reporting success from `!error` alone. The resolver default
// above is `{ data: null }`, which is the "matched nothing" shape — correct as a
// default for a SELECT, and the wrong thing for the many tests whose subject is
// a write that went through. `writesLand` says that explicitly: a test that
// means "the row was there" wraps its resolver, and a test about the zero-row
// branch answers `{ data: [] }` for that table itself and is left alone.

/** One affected row, as `.select("id")` on a write returns it. */
export const ONE_ROW: QueryResult = { data: [{ id: "row-1" }] };

/** No row matched — the defect shape. A write, not an error. */
export const NO_ROWS: QueryResult = { data: [] };

/**
 * Wrap a resolver so any UPDATE/DELETE it does not answer for itself reports
 * one affected row. Anything the inner resolver supplies — including an
 * explicit `{ data: [] }` for the zero-row branch — is passed through untouched.
 */
export function writesLand(inner: ResultFor = () => ({})): ResultFor {
  return (table, op) => {
    const r = inner(table, op);
    const unanswered = r.data === undefined || r.data === null;
    if ((op === "update" || op === "delete") && unanswered && r.error == null) return ONE_ROW;
    return r;
  };
}
