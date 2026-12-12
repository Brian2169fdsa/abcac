// In-memory stand-in for the content-engine tables.
//
// The shared tests/helpers/supabase-fake.ts returns one canned result per
// (table, op) and has no .not(), which is not enough for the planner: it issues
// two differently-filtered selects against content_items, and its idempotency
// story only means anything if inserts are really stored and the unique
// (platform, planned_slot) index really rejects a repeat.
//
// So this fake keeps actual rows, applies the filters the planner uses, and
// enforces that index — a second planner run fails loudly here if the
// idempotency logic regresses, instead of silently passing.

type Row = Record<string, unknown>;
type Predicate = (row: Row) => boolean;

export interface SeedTables {
  content_settings?: Row[];
  content_cadence?: Row[];
  content_topics?: Row[];
  content_items?: Row[];
}

const asComparable = (value: unknown): string | number => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return value;
  return String(value);
};

export interface ContentStore {
  client: { from: (table: string) => unknown };
  rows: (table: string) => Row[];
  /** Inserts rejected by the unique (platform, planned_slot) index. */
  conflicts: number;
}

export function makeContentStore(seed: SeedTables = {}): ContentStore {
  const tables: Record<string, Row[]> = {
    content_settings: [...(seed.content_settings ?? [])],
    content_cadence: [...(seed.content_cadence ?? [])],
    content_topics: [...(seed.content_topics ?? [])],
    content_items: [...(seed.content_items ?? [])],
    abcac_facts: [],
    social_connections: [],
    content_images: [],
  };

  let nextId = 1;
  const store: ContentStore = {
    client: { from: () => undefined },
    rows: (table) => [...(tables[table] ?? [])],
    conflicts: 0,
  };

  const from = (table: string) => {
    const predicates: Predicate[] = [];
    let pendingInsert: Row[] | null = null;
    let insertError: { message: string } | null = null;

    const matching = () => (tables[table] ?? []).filter((row) => predicates.every((p) => p(row)));

    const resolve = () => {
      if (pendingInsert) {
        return insertError
          ? { data: null, error: insertError }
          : { data: pendingInsert.map((row) => ({ ...row })), error: null };
      }
      return { data: matching().map((row) => ({ ...row })), error: null };
    };

    const builder: Record<string, unknown> = {};

    const chain = () => builder;

    builder.select = () => chain();
    builder.order = () => chain();
    builder.limit = () => chain();

    builder.eq = (col: string, val: unknown) => {
      predicates.push((row) => row[col] === val);
      return chain();
    };
    builder.neq = (col: string, val: unknown) => {
      predicates.push((row) => row[col] !== val);
      return chain();
    };
    builder.is = (col: string, val: unknown) => {
      if (val === null) predicates.push((row) => row[col] === null || row[col] === undefined);
      else predicates.push((row) => row[col] === val);
      return chain();
    };
    builder.not = (col: string, op: string, val: unknown) => {
      if (op === "is" && val === null) {
        predicates.push((row) => row[col] !== null && row[col] !== undefined);
      }
      return chain();
    };
    builder.gte = (col: string, val: unknown) => {
      predicates.push((row) => asComparable(row[col]) >= asComparable(val));
      return chain();
    };
    builder.lte = (col: string, val: unknown) => {
      predicates.push((row) => asComparable(row[col]) <= asComparable(val));
      return chain();
    };

    builder.insert = (payload: Row | Row[]) => {
      const incoming = (Array.isArray(payload) ? payload : [payload]).map((row) => ({ ...row }));
      const target = tables[table] ?? (tables[table] = []);

      for (const row of incoming) {
        // The partial unique index from migration 070: one row per
        // (platform, planned_slot) where planned_slot is not null.
        const clash =
          row.planned_slot != null &&
          target.some(
            (existing) =>
              existing.platform === row.platform &&
              existing.planned_slot != null &&
              asComparable(existing.planned_slot) === asComparable(row.planned_slot),
          );
        if (clash) {
          store.conflicts += 1;
          insertError = {
            message:
              'duplicate key value violates unique constraint "idx_content_items_slot"',
          };
          return chain();
        }
        row.id = row.id ?? `item-${nextId++}`;
        target.push(row);
      }
      pendingInsert = incoming;
      return chain();
    };

    builder.maybeSingle = () => {
      const result = resolve();
      const data = Array.isArray(result.data) ? (result.data[0] ?? null) : result.data;
      return Promise.resolve({ data, error: result.error });
    };
    builder.single = builder.maybeSingle;
    builder.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolve()).then(onF, onR);

    return builder;
  };

  store.client = { from: from as (table: string) => unknown };
  return store;
}

/** The default cadence as public.content_cadence rows (migration 071). */
export const SEEDED_CADENCE: Row[] = [
  { platform: "blog", enabled: true, frequency: "weekly", days_of_week: [2], nth_occurrences: [], weekday: null, time_of_day: "08:00:00" },
  { platform: "facebook", enabled: true, frequency: "weekly", days_of_week: [1, 3, 5], nth_occurrences: [], weekday: null, time_of_day: "11:30:00" },
  { platform: "linkedin_post", enabled: true, frequency: "weekly", days_of_week: [2, 4, 6], nth_occurrences: [], weekday: null, time_of_day: "09:00:00" },
  { platform: "linkedin_article", enabled: true, frequency: "monthly_nth_dow", days_of_week: [], nth_occurrences: [1, 3], weekday: 4, time_of_day: "09:00:00" },
];

/** The default content_settings row (migration 070). */
export const SEEDED_SETTINGS: Row[] = [
  {
    id: true,
    timezone: "America/Phoenix",
    paused: false,
    auto_publish: false,
    min_topic_gap_days: 30,
    planning_horizon_days: 90,
    alert_email: null,
    image_style_guide: null,
  },
];

/** `count` generated topic rows, enough to exercise the no-repeat rule. */
export function makeTopics(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `topic-${i + 1}`,
    topic: `Topic ${String(i + 1).padStart(2, "0")}`,
    category: i % 2 === 0 ? "Exams & Testing" : "Clinical & Treatment",
    priority: 50,
    active: true,
  }));
}
