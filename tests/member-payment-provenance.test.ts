// ABCAC — a member must never be shown a payment they did not make.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// `public.payments` holds 183 real Stripe charges AND 63 fabricated seeded rows
// with ids like `cs_demo_…` (~$8,825, about 60 of them orphaned with no
// `member_id`). The owner has decided the fabrications STAY in the table, so
// every consumer has to filter them itself.
//
// The member's TOTALS were taught that in #200 — /account/invoices runs "Total
// paid" through `memberTotalPaidCents`. The member's PER-ROW LISTS were not.
// Four surfaces read `payments` with no provenance check at all:
//
//   • /account/activity — `select("*")` straight into `assembleSources` /
//     `buildActivityFeed`, so every seeded row became a payment event in the
//     member's own timeline;
//   • /account — the same rows fed the "Recent activity" tiles, the unified
//     journey timeline AND the Payment History table;
//   • /account/invoices — the Payments table, the "N payments recorded" count
//     and the "manage your subscription" banner, each complete with a
//     downloadable RECEIPT for money nobody paid;
//   • /api/account/export — the member's own copy of their data.
//
// ── THE RULE, and why it is not `isRealPayment` ──────────────────────────────
// src/lib/member-payment-visibility.ts omits `"fabricated"` rows and KEEPS
// `"unidentified"` ones. Revenue's `isRealPayment` admits only `"stripe"`, so
// reusing it here would also drop a row carrying no id in any of the four
// columns — hiding money from the member who paid it, with nothing on screen
// to say anything is missing. Showing a stray row is confusing; silently
// deleting a member's own receipt is worse. The writers back this up: every
// insert path stamps `stripe_event_id` (`evt_…` from the webhook,
// `stripe_history:ch_…` from the import), the column is UNIQUE and is the
// webhook's idempotency key, and nothing else inserts — so an unidentified row
// cannot have come from ABCAC's code at all. The third block below asserts that
// decision explicitly rather than leaving it implied.
//
// ── The regression that matters most ────────────────────────────────────────
// The fix must NOT become "keep only cs_live_/cs_test_". Nothing writes a
// Checkout session id for the historical money: `scripts/import-stripe-history
// .ts` writes `stripe_session_id = charge.id` (`ch_…`) for all 183 charges, and
// the webhook's `invoice.paid` handler writes `invoice.id` (`in_…`). A narrowed
// filter would erase every member's real payment history while looking like a
// privacy fix. REAL_CASES below runs all six real shapes through all four
// surfaces for exactly that reason.
//
// ── The 400-on-a-missing-column trap ────────────────────────────────────────
// `paymentProvenance` reads four id columns, and a column absent from the row
// object is indistinguishable from one that is null — so a row from a select
// that forgot them reads as "unidentified". Naming a column that does NOT
// exist is worse: PostgREST answers 400 and that failure takes down the WHOLE
// select, which TypeScript cannot see because a column name is a string
// literal. The last block checks both directions against the real sources.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
// Nothing is RENDERED here (there is no jsdom and no react-testing-library):
// the async server component is invoked as the plain function it is and the
// element tree it RETURNS is walked for the strings it would print.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { hasColumn, createdInMigration, MIGRATIONS_DIR } from "./helpers/db-schema";
import { extractQueries } from "./helpers/supabase-queries";

const ROOT = path.join(__dirname, "..");

/** The signed-in member for every page test. Synthetic; no real member id. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000001";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

// The middleware forwards the validated member id as `x-user-id`; mocking the
// header rather than `@/lib/auth/current-user` keeps the real auth helper in
// the path under test.
vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import {
  isMemberVisiblePayment,
  memberVisiblePayments,
  countHiddenMemberPayments,
} from "@/lib/member-payment-visibility";
import { paymentProvenance } from "@/lib/figures";
import { assembleSources } from "@/lib/account-activity";
import { buildActivityFeed } from "@/lib/activity";

import AccountDashboardPage from "@/app/(portal)/account/page";
import AccountActivityPage from "@/app/(portal)/account/activity/page";
import AccountInvoicesPage from "@/app/(portal)/account/invoices/page";
import { GET as exportGET } from "@/app/api/account/export/route";

// ── Fixtures ────────────────────────────────────────────────────────────────
// All synthetic. No real member id, name, email, charge id or amount appears.

/** The marker on a seeded fabrication. ~60 of the 63 are orphans like this. */
const DEMO_SESSION = "cs_demo_9f3a21";
/** A historical charge, as scripts/import-stripe-history.ts writes it. */
const HISTORY_CHARGE = "ch_3Qa1b2C3d4E5f6";
/** A Certification Sync renewal, as the webhook's invoice.paid handler writes it. */
const RENEWAL_INVOICE = "in_1Qa1b2C3d4E5f6";

/** Sentinels that could not collide with any chrome on the page. */
const REAL_PRODUCT = "Renewal fee fixture";
const DEMO_PRODUCT = "Seeded fixture row";
const REAL_MONEY = "$175.00";
const DEMO_MONEY = "$99.00";

/** The four id columns, all null, so a fixture states what it is NOT carrying. */
const NO_IDS = {
  stripe_session_id: null,
  stripe_payment_intent: null,
  stripe_charge_id: null,
  stripe_event_id: null,
} as const;

const realRow = (ids: Record<string, string>) => ({
  id: "pay-real",
  member_id: MEMBER_ID,
  product_name: REAL_PRODUCT,
  amount_cents: 17500,
  amount_refunded_cents: 0,
  status: "paid",
  mode: "payment",
  created_at: "2026-02-10T17:00:00Z",
  ...NO_IDS,
  ...ids,
});

const demoRow = () => ({
  id: "pay-demo",
  member_id: MEMBER_ID,
  product_name: DEMO_PRODUCT,
  amount_cents: 9900,
  amount_refunded_cents: 0,
  status: "paid",
  mode: "payment",
  created_at: "2026-01-05T17:00:00Z",
  ...NO_IDS,
  stripe_session_id: DEMO_SESSION,
});

/** No id in ANY of the four columns — the "unidentified" case. */
const unidentifiedRow = () => ({
  ...realRow({}),
  id: "pay-unknown",
  product_name: REAL_PRODUCT,
});

/**
 * The six real shapes. Each is a row a `cs_live_`/`cs_test_`-only filter would
 * wrongly delete; the first four are the ones actually in production today.
 */
const REAL_CASES: { label: string; ids: Record<string, string> }[] = [
  { label: "ch_… historical charge in stripe_session_id", ids: { stripe_session_id: HISTORY_CHARGE } },
  { label: "in_… subscription renewal invoice in stripe_session_id", ids: { stripe_session_id: RENEWAL_INVOICE } },
  { label: "ch_… in stripe_charge_id only", ids: { stripe_charge_id: HISTORY_CHARGE } },
  { label: "stripe_history: synthetic event id", ids: { stripe_event_id: `stripe_history:${HISTORY_CHARGE}` } },
  { label: "cs_live_ Checkout session", ids: { stripe_session_id: "cs_live_a1b2c3d4" } },
  { label: "cs_test_ Checkout session (the portal's current mode)", ids: { stripe_session_id: "cs_test_a1b2c3d4" } },
];

/** The four id columns `paymentProvenance` reads. Pinned, not imported: the
 *  constant is module-private in src/lib/figures.ts on this branch, and the
 *  last block asserts this list still matches the one the rule uses. */
const PROVENANCE_COLUMNS = [
  "stripe_session_id",
  "stripe_payment_intent",
  "stripe_charge_id",
  "stripe_event_id",
] as const;

// ── Page harness ────────────────────────────────────────────────────────────

/**
 * Every string the returned element tree would print.
 *
 * React elements are walked through `props`; a plain object (an ActivityEvent
 * handed to a timeline component as a prop) is walked through its values, so
 * the feed built for a child component is visible too even though the child is
 * never invoked.
 */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

/** A fake whose `payments` read returns `rows` and whose other tables are empty. */
function clientWithPayments(rows: unknown[], extra: (t: string, op: Op) => QueryResult = () => ({})) {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    if (table === "payments") return { data: rows };
    if (table === "profiles") return { data: { id: MEMBER_ID, first_name: "Fixture", last_name: "Member" } };
    const override = extra(table, op);
    if (override.data !== undefined || override.error !== undefined) return override;
    return { data: [] };
  });
}

/** A member page: an async server component taking at most a props object. */
type MemberPage = (props: { searchParams?: Record<string, string> }) => Promise<unknown>;

/** Invoke one of the three member pages and return everything it would print. */
async function printedBy(
  page: MemberPage,
  rows: unknown[],
  extra?: (t: string, op: Op) => QueryResult,
): Promise<string> {
  active = clientWithPayments(rows, extra);
  return printedStrings(await page({ searchParams: {} })).join("\u0000");
}

const SURFACES: {
  label: string;
  print: (rows: unknown[]) => Promise<string>;
}[] = [
  {
    label: "/account/activity (the activity timeline)",
    print: (rows) => printedBy(AccountActivityPage as MemberPage, rows),
  },
  {
    label: "/account (the dashboard: history table + journey timeline)",
    print: (rows) => printedBy(AccountDashboardPage as MemberPage, rows),
  },
  {
    label: "/account/invoices (the payments table + receipts)",
    print: (rows) => printedBy(AccountInvoicesPage as MemberPage, rows),
  },
];

/** The member's data export, as JSON. */
async function exportPayload(rows: unknown[]): Promise<{
  payments: { id?: string; product_name?: string }[];
  payments_excluded_count: number;
  payments_excluded_note: string;
}> {
  active = clientWithPayments(rows);
  const res = await exportGET();
  expect(res.status).toBe(200);
  return JSON.parse(await res.text());
}

beforeEach(() => {
  active = clientWithPayments([]);
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. The harness is real — it can see a payment at all.
// ═══════════════════════════════════════════════════════════════════════════

describe("the page harness prints what the surface would print", () => {
  // Without this, every `not.toContain` below could pass because the walk
  // reads nothing at all.
  for (const { label, print } of SURFACES) {
    it(`${label} prints a real payment's product name and amount`, async () => {
      const printed = await print([realRow({ stripe_session_id: HISTORY_CHARGE })]);
      expect(printed).toContain(REAL_PRODUCT);
    });
  }

  it("the dashboard prints the real row in BOTH the history table and the journey feed", async () => {
    const printed = await SURFACES[1].print([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    // The table renders the formatted amount; the feed renders an event id.
    expect(printed).toContain(REAL_MONEY);
    expect(printed).toContain("payment:pay-real");
  });

  it("/account/invoices prints the real row's Stripe reference on its receipt", async () => {
    // The receipt carries stripe_session_id as its invoice number, which is
    // what makes the demo assertion below meaningful.
    const printed = await SURFACES[2].print([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(printed).toContain(HISTORY_CHARGE);
  });

  it("the export returns the real row", async () => {
    const body = await exportPayload([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(body.payments.map((p) => p.id)).toEqual(["pay-real"]);
    expect(body.payments_excluded_count).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. A fabricated cs_demo_ row reaches no member surface.
// ═══════════════════════════════════════════════════════════════════════════

describe("a fabricated cs_demo_ payment is shown nowhere", () => {
  it("is classified fabricated, not merely unidentified", () => {
    // Sanity on the fixture: if this read "stripe" the whole block would pass
    // for the wrong reason.
    expect(paymentProvenance(demoRow())).toBe("fabricated");
    expect(isMemberVisiblePayment(demoRow())).toBe(false);
  });

  for (const { label, print } of SURFACES) {
    it(`${label} omits it while keeping the real row beside it`, async () => {
      const printed = await print([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
      expect(printed).not.toContain(DEMO_PRODUCT);
      expect(printed).not.toContain(DEMO_MONEY);
      expect(printed).not.toContain(DEMO_SESSION);
      expect(printed).not.toContain("payment:pay-demo");
      // Not an empty page: the genuine row is still there.
      expect(printed).toContain(REAL_PRODUCT);
    });
  }

  it("the activity feed built from the member's sources carries no payment event for it", () => {
    const feed = buildActivityFeed(assembleSources({ payments: [demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })] }));
    expect(feed.map((e) => e.id)).toEqual(["payment:pay-real"]);
  });

  it("the export omits it, counts it, and says so", async () => {
    const body = await exportPayload([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(body.payments.map((p) => p.id)).toEqual(["pay-real"]);
    // Omitting rows from the member's own copy of their data is accounted for
    // rather than silent — but without the phrase "test data" in front of a
    // member.
    expect(body.payments_excluded_count).toBe(1);
    expect(body.payments_excluded_note).toContain("payments_excluded_count");
    expect(body.payments_excluded_note.toLowerCase()).not.toContain("test data");
    expect(body.payments_excluded_note.toLowerCase()).not.toContain("demo");
    expect(body.payments_excluded_note.toLowerCase()).not.toContain("fabricat");
  });

  it("the export's accounting keys are present even when nothing was held back", async () => {
    // A stable schema: a consumer never has to tell "no rows omitted" from
    // "this export predates the accounting".
    const body = await exportPayload([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(body.payments_excluded_count).toBe(0);
    expect(typeof body.payments_excluded_note).toBe("string");
  });

  it("a fabrication marker in ANY of the four id columns condemns the row", () => {
    // A seeder that wrote `evt_demo_…` would pass a naive `evt_` prefix check.
    for (const column of PROVENANCE_COLUMNS) {
      const row = { ...realRow({ stripe_session_id: HISTORY_CHARGE }), [column]: "evt_demo_1234" };
      expect(isMemberVisiblePayment(row), `${column} carrying a demo marker must condemn the row`).toBe(false);
    }
  });

  it("every seeded flavour is caught, not just the cs_demo_ prefix on file", () => {
    for (const id of ["cs_sample_1", "cs_seed_1", "ch_fake_1", "evt_dummy_1", "pi_example_1"]) {
      expect(isMemberVisiblePayment({ stripe_session_id: id }), id).toBe(false);
    }
  });

  it("counts what it holds back", () => {
    expect(countHiddenMemberPayments([demoRow(), demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })])).toBe(2);
    expect(countHiddenMemberPayments(null)).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE REGRESSION GUARD: all six real shapes still appear, everywhere.
// ═══════════════════════════════════════════════════════════════════════════

describe("every real payment shape still appears on every member surface", () => {
  for (const { label: shape, ids } of REAL_CASES) {
    describe(shape, () => {
      it("classifies as stripe and is member-visible", () => {
        expect(paymentProvenance(realRow(ids))).toBe("stripe");
        expect(isMemberVisiblePayment(realRow(ids))).toBe(true);
      });

      it("survives the shared filter", () => {
        expect(memberVisiblePayments([realRow(ids)]).map((r) => r.id)).toEqual(["pay-real"]);
      });

      it("survives the activity feed's source assembly", () => {
        const feed = buildActivityFeed(assembleSources({ payments: [realRow(ids)] }));
        expect(feed.map((e) => e.id)).toEqual(["payment:pay-real"]);
      });

      for (const { label, print } of SURFACES) {
        it(`still renders on ${label}`, async () => {
          const printed = await print([demoRow(), realRow(ids)]);
          expect(printed).toContain(REAL_PRODUCT);
          expect(printed).not.toContain(DEMO_PRODUCT);
        });
      }

      it("is still in the data export", async () => {
        const body = await exportPayload([demoRow(), realRow(ids)]);
        expect(body.payments.map((p) => p.id)).toEqual(["pay-real"]);
      });
    });
  }

  it("all six shapes survive together, and only the fabrication is dropped", () => {
    const rows = [
      ...REAL_CASES.map(({ ids }, i) => ({ ...realRow(ids), id: `real-${i}` })),
      demoRow(),
    ];
    expect(memberVisiblePayments(rows).map((r) => r.id)).toEqual([
      "real-0",
      "real-1",
      "real-2",
      "real-3",
      "real-4",
      "real-5",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE DECISION, asserted: an "unidentified" row is KEPT.
// ═══════════════════════════════════════════════════════════════════════════

describe("a row with no Stripe reference at all is KEPT, on purpose", () => {
  // This is the half of the rule that differs from revenue's `isRealPayment`,
  // so it is pinned rather than left to be re-derived. Reasoning, in one line:
  // no writer can produce this shape (every insert stamps stripe_event_id,
  // which is UNIQUE and is the webhook's idempotency key), so a row of this
  // shape was put there by hand — far more likely a record of real money than
  // a fake, since the known seeder stamped `cs_demo_` on everything it wrote.
  // Hiding it would take a member's own receipt away with nothing on screen to
  // say so; showing it is merely confusing, and it stays chaseable.

  it("is classified unidentified, and the two predicates disagree deliberately", async () => {
    const row = unidentifiedRow();
    expect(paymentProvenance(row)).toBe("unidentified");
    // Member-visible…
    expect(isMemberVisiblePayment(row)).toBe(true);
    // …while revenue still refuses it. Flipping this test to `false` would be
    // the change that starts hiding real money from members.
    const { isRealPayment } = await import("@/lib/figures");
    expect(isRealPayment(row)).toBe(false);
  });

  it("keeps it in the activity feed", () => {
    const feed = buildActivityFeed(assembleSources({ payments: [unidentifiedRow()] }));
    expect(feed.map((e) => e.id)).toEqual(["payment:pay-unknown"]);
  });

  for (const { label, print } of SURFACES) {
    it(`keeps it on ${label}`, async () => {
      const printed = await print([unidentifiedRow()]);
      expect(printed).toContain(REAL_PRODUCT);
    });
  }

  it("keeps it in the data export, and does not count it as held back", async () => {
    const body = await exportPayload([unidentifiedRow()]);
    expect(body.payments.map((p) => p.id)).toEqual(["pay-unknown"]);
    expect(body.payments_excluded_count).toBe(0);
  });

  it("a row missing the id columns entirely reads the same way", () => {
    // A select that forgot the columns is indistinguishable from null columns,
    // so the failure direction is "shows everything", never "hides history".
    expect(isMemberVisiblePayment({ id: "p", amount_cents: 100, status: "paid" })).toBe(true);
    expect(memberVisiblePayments([{ id: "p" }]).map((r) => r.id)).toEqual(["p"]);
  });

  it("an empty-string id is not an id", () => {
    // The webhook's invoice.paid handler writes `invoice.id ?? ""`.
    expect(paymentProvenance({ ...NO_IDS, stripe_session_id: "" })).toBe("unidentified");
    expect(isMemberVisiblePayment({ ...NO_IDS, stripe_session_id: "" })).toBe(true);
  });

  it("normalizes a null/undefined read to an empty list rather than throwing", () => {
    expect(memberVisiblePayments(null)).toEqual([]);
    expect(memberVisiblePayments(undefined)).toEqual([]);
    expect(assembleSources({ payments: null }).payments).toEqual([]);
    expect(assembleSources({}).payments).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. Every member-facing `payments` select names every provenance column —
//    and every one of those columns exists in the database.
// ═══════════════════════════════════════════════════════════════════════════

describe("the member-facing payments selects carry the provenance columns", () => {
  const SURFACE_FILES = [
    "src/app/(portal)/account/activity/page.tsx",
    "src/app/(portal)/account/page.tsx",
    "src/app/(portal)/account/invoices/page.tsx",
    "src/app/api/account/export/route.ts",
  ];

  const PAYMENT_SELECTS = SURFACE_FILES.flatMap((rel) =>
    extractQueries(path.join(ROOT, rel))
      .filter((q) => q.table === "payments")
      .map((q) => ({ where: `${rel}:${q.line}`, query: q })),
  );

  it("found a payments query on each of the four surfaces", () => {
    // A refactor that moves these queries must move this test with them,
    // rather than silently reducing it to checking nothing.
    expect([...new Set(PAYMENT_SELECTS.map((s) => s.where.split(":")[0]))].sort()).toEqual(
      [...SURFACE_FILES].sort(),
    );
  });

  /** The literal string the chain passed to `.select()`, or null if computed. */
  const selectArgOf = (text: string): string | null =>
    text.match(/\.select\(\s*"([^"]*)"/)?.[1] ?? null;

  it("names all four id columns, or selects *", () => {
    const missing: string[] = [];
    for (const { where, query } of PAYMENT_SELECTS) {
      // `select("*")` returns every column, so it satisfies the rule — and
      // parseSelectList deliberately drops `*`, so it is read off the chain.
      if (selectArgOf(query.text)?.includes("*")) continue;
      const selected = new Set(
        query.columns.filter((c) => c.via === "select" && c.table === "payments").map((c) => c.column),
      );
      for (const column of PROVENANCE_COLUMNS) {
        if (!selected.has(column)) missing.push(`${where} — select() omits ${column}`);
      }
    }
    expect(missing.sort()).toEqual([]);
  });

  it("the three select(\"*\") surfaces really do select *", () => {
    // So the `*` escape above is read from the source rather than assumed.
    const stars = PAYMENT_SELECTS.filter(({ query }) => selectArgOf(query.text) === "*").map(
      ({ where }) => where.split(":")[0],
    );
    expect(stars.sort()).toEqual([
      "src/app/(portal)/account/activity/page.tsx",
      "src/app/(portal)/account/page.tsx",
      "src/app/api/account/export/route.ts",
    ]);
  });

  it("the column-by-column check is not vacuous: one surface names them explicitly", () => {
    // /account/invoices narrows its select, so the branch above that walks the
    // four column names is genuinely exercised rather than skipped by `*` on
    // every surface. It used to name stripe_session_id ONLY, which made a row
    // identified solely by its charge or event id read as unidentified and
    // drop out of "Total paid".
    const explicit = PAYMENT_SELECTS.filter(({ query }) =>
      query.columns.some((c) => c.via === "select" && c.column === "stripe_charge_id"),
    );
    expect(explicit.map((e) => e.where.split(":")[0])).toEqual([
      "src/app/(portal)/account/invoices/page.tsx",
    ]);
  });

  it("leaves no payments select computed, where no one can check it", () => {
    // A template literal or a shared variable would hide the column list from
    // this test AND from tests/admin-query-schema.test.ts.
    const computed = PAYMENT_SELECTS.filter(({ query }) => query.dynamic.includes("select")).map(
      ({ where }) => where,
    );
    expect(computed).toEqual([]);
  });

  it("all four columns exist on public.payments in supabase/migrations/", () => {
    // THE 400 trap: PostgREST answers 400 for an unknown column and that
    // failure takes down the whole select, not just the bad field. 004 created
    // the table with session/event; 057 added payment_intent/charge and is
    // applied in production (the pending bundle starts at 058).
    expect(createdInMigration("payments")).toBe("004_website_integration.sql");
    const absent = PROVENANCE_COLUMNS.filter((column) => !hasColumn("payments", column));
    expect(absent).toEqual([]);
    // …and the parser is not simply answering yes: a column `payments` has
    // never had must read as absent.
    expect(hasColumn("payments", "stripe_demo_id")).toBe(false);
  });

  it("the four columns named here are the four the provenance rule reads", () => {
    // `STRIPE_ID_FIELDS` is module-private in src/lib/figures.ts on this
    // branch (PR #203 exports it), so the list is checked against the source
    // of the rule rather than imported. A fifth id column added to the rule
    // lands as a failure here instead of as a quietly weaker guard.
    const figures = readFileSync(path.join(ROOT, "src/lib/figures.ts"), "utf8");
    const block = figures.match(/const STRIPE_ID_FIELDS = \[([\s\S]*?)\] as const;/);
    expect(block, "STRIPE_ID_FIELDS not found in src/lib/figures.ts").toBeTruthy();
    const fields = [...(block as RegExpMatchArray)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(fields).toEqual([...PROVENANCE_COLUMNS]);
  });

  it("reads the migrations it claims to read", () => {
    // Guards against a schema helper pointed at an empty directory.
    expect(readFileSync(path.join(MIGRATIONS_DIR, "004_website_integration.sql"), "utf8")).toContain(
      "stripe_event_id",
    );
    expect(
      readFileSync(path.join(MIGRATIONS_DIR, "057_payment_refunds_disputes.sql"), "utf8"),
    ).toContain("stripe_charge_id");
  });
});
