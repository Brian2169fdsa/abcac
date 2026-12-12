// ABCAC — the ADMIN console must not show staff money that was never collected,
// and must not hide money that was.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// `public.payments` is not a clean ledger. It holds 183 real Stripe charges
// (~$37,082) AND 63 fabricated seeded rows (~$8,825) whose ids look like
// `cs_demo_…`, about 60 of them orphaned with no `member_id`. The owner has
// decided the fabrications STAY in the table, so every consumer must filter
// itself. The reporting arithmetic learned that in #200, the automation engine
// in #203 and the member's own screens in #205. The admin console was left
// half-taught, in two opposite directions at once:
//
//   TOO MUCH. A seeded row rendered as an ordinary line beside real charges on
//   the member-detail page and in the admin mirror of the member's own invoices,
//   and the payment detail page offered a refund on it — which would have
//   written an escalated "refund being issued" automation run and then surfaced
//   a raw Stripe API error, because there is no Stripe object behind it.
//
//   TOO LITTLE, which is the half nobody notices. Four of the six admin readers
//   of `payments` selected ONE id column, or two. `paymentProvenance` reads
//   FOUR, and a column absent from a PostgREST row object is indistinguishable
//   from a column that is null — so a genuine charge identified only by
//   `stripe_charge_id`, or a renewal whose `invoice.paid` handler wrote an empty
//   session id and an `evt_…` event id, classified "unidentified" and dropped
//   silently out of net revenue, the paid-transaction count, every Reports
//   chart, the AI Agent's KPIs and the renewals pipeline. A total that is merely
//   smaller raises no alarm.
//
// ── THE RULE ─────────────────────────────────────────────────────────────────
// Stated once in src/lib/admin-payment-provenance.ts: staff see EVERY row,
// labelled; no fabricated or unidentified row is inside a money total, a
// receipt or a refund; and every total says what it excluded. The member's rule
// (src/lib/member-payment-visibility.ts) is deliberately different — it HIDES
// fabricated rows and KEEPS unidentified ones — so an admin screen and a member
// screen can legitimately differ for one member. Block 4 pins that the admin
// side says so rather than leaving two numbers to be discovered.
//
// ── The regression that matters most ────────────────────────────────────────
// The fix must NOT become "keep only cs_live_/cs_test_". Nothing writes a
// Checkout session id for the historical money: scripts/import-stripe-history
// .ts writes `stripe_session_id` = `ch_…` for all 183 charges, and the
// webhook's `invoice.paid` handler writes `in_…`. REAL_CASES below runs all six
// real shapes through the rule and through the Finance page.
//
// ── The 400-on-a-missing-column trap ────────────────────────────────────────
// Naming a column that does not exist is worse than omitting one: PostgREST
// answers 400 and that failure takes down the WHOLE select, which TypeScript
// cannot see because a column name is a string literal. Block 2 checks both
// directions against the real sources — every admin `payments` select names all
// four, and all four exist in supabase/migrations/.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The admin pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
// Nothing is RENDERED here (there is no jsdom and no react-testing-library):
// the server component is invoked as the plain function it is and the element
// tree it RETURNS is walked for the strings it would print.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { hasColumn, createdInMigration } from "./helpers/db-schema";
import { extractQueries, parseSelectList } from "./helpers/supabase-queries";

const ROOT = path.join(__dirname, "..");

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// The refund action is the one path that moves money. Stripe is mocked and the
// assertions below check it is NEVER called for a fabricated row, so no test in
// this file can reach the Stripe API even if the guard regresses.
const refundsCreate = vi.fn(async () => ({ id: "re_fixture" }));
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: true,
  stripe: { refunds: { create: (...a: unknown[]) => refundsCreate(...(a as [])) } },
}));

import { STRIPE_ID_FIELDS, computeRevenue, paymentProvenance } from "@/lib/figures";
import {
  adminExclusionNote,
  adminPaymentFlag,
  adminPaymentFlagLabel,
  adminPaymentProvenance,
  adminReceiptRefusal,
  adminRefundRefusal,
  REFUND_REFUSED_FABRICATED,
  REFUND_REFUSED_FABRICATED_TEXT,
} from "@/lib/admin-payment-provenance";
import {
  PaymentProvenanceBadge,
  PaymentProvenanceNotice,
} from "@/components/admin/payment-provenance-badge";
import { MemberInvoicesPanel } from "@/components/admin/member-invoices-panel";
import { buildReportsData } from "@/lib/admin-reports";
import { computeKpis, type NeedsAttention } from "@/lib/admin-analytics";
import { selfServeRenewalInvoices } from "@/app/(admin)/admin/renewals/helpers";

import AdminFinancePage from "@/app/(admin)/admin/finance/page";
import AdminPaymentDetailPage from "@/app/(admin)/admin/finance/payments/[id]/page";
import { issueRefund } from "@/app/(admin)/admin/finance/payments/[id]/refund-actions";

// ── Fixtures ────────────────────────────────────────────────────────────────
// All invented. No real member id, name, email, charge id or amount appears,
// and the one fabricated id below is a made-up `cs_demo_` value chosen to BE
// the fabricated case on purpose, not copied from the table.

/** The marker a seeder stamps. ~60 of the 63 real ones are orphans like this. */
const DEMO_SESSION = "cs_demo_4b7e01";
/** A historical charge, as scripts/import-stripe-history.ts writes it. */
const HISTORY_CHARGE = "ch_3Zz9y8X7w6V5u4";
/** A Certification Sync renewal, as the webhook's invoice.paid handler writes it. */
const RENEWAL_INVOICE = "in_1Zz9y8X7w6V5u4";

/** Sentinels that could not collide with any chrome on an admin page. */
const REAL_PRODUCT = "Charge fixture product";
const DEMO_PRODUCT = "Seeded fixture product";
const REAL_MONEY = "$321.00";
const DEMO_MONEY = "$99.00";
/** The same amount as `formatCents` renders it in the exclusion sentence. */
const DEMO_MONEY_NOTE = "$99";

/** The four id columns, all null, so a fixture states what it is NOT carrying. */
const NO_IDS = {
  stripe_session_id: null,
  stripe_payment_intent: null,
  stripe_charge_id: null,
  stripe_event_id: null,
} as const;

const realRow = (ids: Record<string, string>, over: Record<string, unknown> = {}) => ({
  id: "pay-real",
  member_id: "mem-1",
  payment_submission_id: null,
  product_name: REAL_PRODUCT,
  slug: "exam",
  mode: "payment",
  amount_cents: 32100,
  amount_refunded_cents: 0,
  currency: "usd",
  status: "paid",
  created_at: "2026-11-10T17:00:00Z",
  ...NO_IDS,
  ...ids,
  ...over,
});

const demoRow = (over: Record<string, unknown> = {}) => ({
  ...realRow({ stripe_session_id: DEMO_SESSION }),
  id: "pay-demo",
  product_name: DEMO_PRODUCT,
  slug: "exam",
  amount_cents: 9900,
  ...over,
});

/** No id in ANY of the four columns — the "unidentified" case. */
const unidentifiedRow = (over: Record<string, unknown> = {}) => ({
  ...realRow({}),
  id: "pay-unknown",
  amount_cents: 4200,
  ...over,
});

/**
 * The six real shapes. Each is a row a `cs_live_`/`cs_test_`-only filter would
 * wrongly delete; the first four are the ones actually in production today.
 */
const REAL_CASES: { label: string; ids: Record<string, string> }[] = [
  { label: "ch_… historical charge in stripe_session_id", ids: { stripe_session_id: HISTORY_CHARGE } },
  { label: "in_… subscription renewal invoice in stripe_session_id", ids: { stripe_session_id: RENEWAL_INVOICE } },
  { label: "ch_… in stripe_charge_id ONLY", ids: { stripe_charge_id: HISTORY_CHARGE } },
  { label: "stripe_history: synthetic event id ONLY", ids: { stripe_event_id: `stripe_history:${HISTORY_CHARGE}` } },
  { label: "cs_live_ Checkout session", ids: { stripe_session_id: "cs_live_z9y8x7w6" } },
  { label: "cs_test_ Checkout session (the portal's current mode)", ids: { stripe_session_id: "cs_test_z9y8x7w6" } },
];

// ── Page harness ────────────────────────────────────────────────────────────

/**
 * Every string the returned element tree would print.
 *
 * React elements are walked through `props`; a plain object handed to a child
 * component as a prop is walked through its values. `expand` names the
 * component functions that may be INVOKED rather than merely walked — only
 * server-safe presentational ones are ever passed, because invoking a client
 * component would call a hook outside a renderer and throw. Without it, a badge
 * nested in a page's table would be an un-rendered element and every label
 * assertion below would pass for the wrong reason.
 */
function printedStrings(
  node: unknown,
  expand: readonly unknown[] = [],
  out: string[] = [],
  depth = 0,
): string[] {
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
    for (const child of node) printedStrings(child, expand, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { type?: unknown; props?: Record<string, unknown> };
    if (element.props) {
      if (typeof element.type === "function" && expand.includes(element.type)) {
        printedStrings(
          (element.type as (p: unknown) => unknown)(element.props),
          expand,
          out,
          depth + 1,
        );
        return out;
      }
      for (const value of Object.values(element.props)) {
        printedStrings(value, expand, out, depth + 1);
      }
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, expand, out, depth + 1);
    }
  }
  return out;
}

const printed = (node: unknown, expand: readonly unknown[] = []): string =>
  printedStrings(node, expand).join("\u0000");

/**
 * The same strings as continuous prose. JSX splits a sentence containing an
 * interpolation into several text nodes ("1", " of these ", "2", " row", "s"),
 * so a sentence assertion has to be made against the joined-up text. The NUL
 * separator `printed` uses is dropped and runs of whitespace collapse.
 */
const prose = (node: unknown, expand: readonly unknown[] = []): string =>
  printedStrings(node, expand).join("").replace(/\s+/g, " ").trim();

/** A fake whose `payments` read returns `rows` and whose other tables are empty. */
function clientWithPayments(rows: unknown[], extra: (t: string, op: Op) => QueryResult = () => ({})) {
  return makeClient({ id: "admin-1" }, (table, op) => {
    if (table === "payments" && op === "select") return { data: rows };
    const override = extra(table, op);
    if (override.data !== undefined || override.error !== undefined) return override;
    return { data: [] };
  });
}

/** Invoke the Finance page over `rows` and return everything it would print. */
async function financePrinted(rows: unknown[]): Promise<string> {
  active = clientWithPayments(rows);
  return printed(await (AdminFinancePage as () => Promise<unknown>)(), [PaymentProvenanceBadge]);
}

/** The Finance page's text as continuous prose (see `prose`). */
async function financeProse(rows: unknown[]): Promise<string> {
  active = clientWithPayments(rows);
  return prose(await (AdminFinancePage as () => Promise<unknown>)(), [PaymentProvenanceBadge]);
}

/** Invoke the payment detail page over ONE row. */
async function detailPrinted(row: Record<string, unknown>): Promise<string> {
  active = makeClient({ id: "admin-1" }, (table, op) => {
    if (table === "payments" && op === "select") return { data: row };
    return { data: null };
  });
  const page = AdminPaymentDetailPage as (p: { params: { id: string } }) => Promise<unknown>;
  return printed(await page({ params: { id: String(row.id) } }), [PaymentProvenanceNotice]);
}

const NA: NeedsAttention = {
  pendingApprovals: 0, pendingCeus: 0, openDocRequests: 0, pendingApplications: 0,
  openRequests: 0, escalations: 0, expiringSoon: 0, total: 0,
};

beforeEach(() => {
  refundsCreate.mockClear();
  active = clientWithPayments([]);
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE RULE itself, stated once in src/lib/admin-payment-provenance.ts.
// ═══════════════════════════════════════════════════════════════════════════

describe("the admin provenance rule", () => {
  it("flags nothing on a real charge, in all six real shapes", () => {
    for (const { label, ids } of REAL_CASES) {
      expect(adminPaymentProvenance(realRow(ids)), label).toBe("stripe");
      expect(adminPaymentFlag(realRow(ids)), label).toBeNull();
      expect(adminPaymentFlagLabel(realRow(ids)), label).toBe("Stripe");
    }
  });

  it("labels a fabricated row as not real money, unmistakably", () => {
    // Sanity on the fixture first: if this read "stripe" the block would pass
    // for the wrong reason.
    expect(paymentProvenance(demoRow())).toBe("fabricated");
    const flag = adminPaymentFlag(demoRow());
    expect(flag?.provenance).toBe("fabricated");
    expect(flag?.label).toContain("NOT REAL MONEY");
    expect(flag?.detail).toContain("no receipt");
  });

  it("labels an unidentified row separately, and does NOT call it fabricated", () => {
    expect(paymentProvenance(unidentifiedRow())).toBe("unidentified");
    const flag = adminPaymentFlag(unidentifiedRow());
    expect(flag?.provenance).toBe("unidentified");
    expect(flag?.label).toContain("NO STRIPE REFERENCE");
    expect(flag?.label).not.toContain("NOT REAL MONEY");
  });

  it("refuses a receipt for a fabricated row and allows one for every real shape", () => {
    expect(adminReceiptRefusal(demoRow())).toContain("No receipt can be issued");
    for (const { label, ids } of REAL_CASES) {
      expect(adminReceiptRefusal(realRow(ids)), label).toBeNull();
    }
    // An unidentified row is NOT refused: there is no evidence either way, the
    // member is shown it, and a receipt for money someone really did pay is
    // theirs to have. It is labelled instead.
    expect(adminReceiptRefusal(unidentifiedRow())).toBeNull();
  });

  it("refuses a refund for a fabricated row and allows one for every real shape", () => {
    expect(adminRefundRefusal(demoRow())).toBe(REFUND_REFUSED_FABRICATED);
    for (const { label, ids } of REAL_CASES) {
      expect(adminRefundRefusal(realRow(ids)), label).toBeNull();
    }
    expect(adminRefundRefusal(unidentifiedRow())).toBeNull();
  });

  it("the exclusion note is null when nothing was excluded, and names both buckets", () => {
    expect(adminExclusionNote(computeRevenue([realRow({ stripe_session_id: HISTORY_CHARGE })]))).toBeNull();
    const note = adminExclusionNote(
      computeRevenue([realRow({ stripe_session_id: HISTORY_CHARGE }), demoRow(), unidentifiedRow()]),
    );
    expect(note).toContain(DEMO_MONEY_NOTE);
    expect(note).toContain("seeded row");
    expect(note).toContain("$42");
    expect(note).toContain("no Stripe reference");
    // The money that WAS collected is never named as excluded.
    expect(note).not.toContain(REAL_MONEY);
  });

  it("the badge and the notice print the label they are given", () => {
    // Without this, every label assertion made through a page below could pass
    // because the walker rendered nothing.
    expect(printed(PaymentProvenanceBadge({ row: demoRow() }))).toContain("NOT REAL MONEY");
    expect(printed(PaymentProvenanceNotice({ row: demoRow() }))).toContain("NOT REAL MONEY");
    // A real row gets no badge at all — a badge on every charge would make the
    // exceptional rows invisible again.
    expect(PaymentProvenanceBadge({ row: realRow({ stripe_session_id: HISTORY_CHARGE }) })).toBeNull();
    expect(PaymentProvenanceNotice({ row: realRow({ stripe_session_id: HISTORY_CHARGE }) })).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. Every admin `payments` select names every column the rule reads —
//    and every one of those columns exists in the database.
// ═══════════════════════════════════════════════════════════════════════════

describe("the admin payments selects carry the provenance columns", () => {
  const ADMIN_DIR = path.join(ROOT, "src", "app", "(admin)");

  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.tsx?$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  const FILES = [
    ...(statSync(ADMIN_DIR).isDirectory() ? walk(ADMIN_DIR) : []),
    path.join(ROOT, "src", "lib", "admin-analytics.ts"),
  ].sort();

  const PAYMENT_SELECTS = FILES.flatMap((file) =>
    extractQueries(file)
      .filter((q) => q.table === "payments")
      .map((q) => ({ where: `${file.replace(`${ROOT}/`, "")}:${q.line}`, query: q })),
  );

  it("found the admin console's payments queries", () => {
    // A refactor that moves these queries must move this test with them,
    // rather than silently reducing it to checking nothing. Five of the six
    // enumerated readers query `payments` directly (admin-reports.ts is handed
    // its rows by the Reports page), and refund-actions.ts reads once and
    // updates once.
    expect(FILES.length).toBeGreaterThan(40);
    expect(PAYMENT_SELECTS.length).toBeGreaterThanOrEqual(6);
  });

  it("names all four id columns in every admin payments select", () => {
    // Every file under src/app/(admin)/ plus src/lib/admin-analytics.ts. ANY
    // admin read of `payments` is a read whose rows can reach a money total or
    // a provenance check, so the invariant is console-wide rather than a list
    // of the readers fixed today: a new query fails here until it carries the
    // columns its classification needs.
    const missing: string[] = [];
    for (const { where, query } of PAYMENT_SELECTS) {
      const selected = new Set(
        query.columns.filter((c) => c.via === "select" && c.table === "payments").map((c) => c.column),
      );
      // An `update`/`insert` chain names no select list, and `select("*")`
      // returns every column, so both satisfy the rule.
      if (selected.size === 0 || selected.has("*")) continue;
      for (const field of STRIPE_ID_FIELDS) {
        if (!selected.has(field)) missing.push(`${where} — select() omits ${field}`);
      }
    }
    expect(missing.sort()).toEqual([]);
  });

  it("leaves no admin payments select computed, where no one can check it", () => {
    // A template literal or a shared constant would hide the column list from
    // this test AND from tests/admin-query-schema.test.ts.
    const computed = PAYMENT_SELECTS.filter(({ query }) => query.dynamic.includes("select")).map(
      ({ where }) => where,
    );
    expect(computed).toEqual([]);
  });

  it("the parse is real: it sees the four columns in the files it read", () => {
    // Guards against a parser that reads nothing and makes the check above
    // pass vacuously.
    const all = PAYMENT_SELECTS.flatMap(({ query }) =>
      query.columns.filter((c) => c.via === "select").map((c) => c.column),
    );
    for (const field of STRIPE_ID_FIELDS) expect(all).toContain(field);
    expect(parseSelectList("id,stripe_charge_id", "payments")).toEqual([
      { table: "payments", column: "id" },
      { table: "payments", column: "stripe_charge_id" },
    ]);
  });

  it("all four columns exist on public.payments in supabase/migrations/", () => {
    // THE 400 trap: PostgREST answers 400 for an unknown column and that
    // failure takes down the whole select, not just the bad field. Naming a
    // column that does not exist would turn the guard into an outage. 004
    // created the table with session/event, 057 added payment_intent/charge,
    // and the pending-migration bundle starts at 058, so production has all
    // four.
    expect(createdInMigration("payments")).toBe("004_website_integration.sql");
    expect(STRIPE_ID_FIELDS.filter((field) => !hasColumn("payments", field))).toEqual([]);
  });

  it("the rule reads exactly the four columns this test checks", () => {
    expect([...STRIPE_ID_FIELDS]).toEqual([
      "stripe_session_id",
      "stripe_payment_intent",
      "stripe_charge_id",
      "stripe_event_id",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. The Finance surfaces: labelled, excluded from totals, said out loud.
// ═══════════════════════════════════════════════════════════════════════════

describe("Admin → Finance shows a fabricated row and keeps it out of the money", () => {
  it("prints a real charge's product and amount (the harness is real)", async () => {
    // Without this, every `not.toContain` below could pass because the walk
    // reads nothing at all.
    const out = await financePrinted([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain(REAL_PRODUCT);
    expect(out).toContain(REAL_MONEY);
  });

  for (const { label, ids } of REAL_CASES) {
    it(`counts a real charge into net revenue — ${label}`, async () => {
      // THE narrowing regression: a `cs_live_`/`cs_test_`-only filter, or a
      // select that forgot a column, would take these out of the figures while
      // looking like a correctness fix.
      const out = await financePrinted([realRow(ids)]);
      expect(out).toContain(REAL_PRODUCT);
      expect(out).toContain(REAL_MONEY);
      expect(out).toContain("Paid transactions");
      expect(out).not.toContain("Needs review");
      expect(out).not.toContain("Excluded from this total");
    });
  }

  it("SHOWS the fabricated row rather than filtering it away", async () => {
    // The steer this implements: staff are the people who get a seeded row
    // deleted, and they cannot clear what they cannot see. The row is listed.
    const out = await financePrinted([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain(DEMO_PRODUCT);
    expect(out).toContain(DEMO_MONEY);
  });

  it("LABELS it unmistakably, right beside its amount", async () => {
    const out = await financePrinted([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain("NOT REAL MONEY");
    expect(await financeProse([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })])).toContain(
      "1 of these 2 rows carries such a label.",
    );
  });

  it("keeps it out of net revenue and says what it excluded", async () => {
    const out = await financeProse([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    // Net revenue is the real row alone — the tile's label and value, adjacent.
    expect(out).toContain(`Net revenue (after $0.00 refunded)${REAL_MONEY}`);
    expect(out).toContain("Excluded from this total:");
    expect(out).toContain(`${DEMO_MONEY_NOTE} across 1 seeded row`);
  });

  it("reports an unidentified row under its own wording, not as a fabrication", async () => {
    const out = await financePrinted([unidentifiedRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain("NO STRIPE REFERENCE");
    expect(out).toContain("$42 across 1 row with no Stripe reference");
    expect(out).not.toContain("seeded row");
  });

  it("the revenue tile still reads the real amount with a fabrication beside it", async () => {
    // The arithmetic and the prose come from one `computeRevenue` call, so this
    // is the assertion that they cannot drift apart.
    const out = await financeProse([
      demoRow(),
      demoRow({ id: "pay-demo-2" }),
      realRow({ stripe_session_id: HISTORY_CHARGE }),
    ]);
    expect(out).toContain(REAL_MONEY);
    expect(out).toContain("$198 across 2 seeded rows");
  });
});

describe("Admin → Finance → payment detail refuses to assert money moved", () => {
  it("prints the record for a real charge, with no refusal (the harness is real)", async () => {
    const out = await detailPrinted(realRow({ stripe_charge_id: HISTORY_CHARGE }));
    expect(out).toContain(REAL_PRODUCT);
    expect(out).not.toContain("No receipt can be issued");
    expect(out).not.toContain("NOT REAL MONEY");
    // The refund panel is offered: no blocked reason is passed to it.
    expect(out).not.toContain("nothing at Stripe to refund");
  });

  it("refuses a receipt for a fabricated row, with staff-facing copy saying why", async () => {
    const out = await detailPrinted(demoRow());
    expect(out).toContain("No receipt can be issued for this row");
    expect(out).toContain("no money was collected");
  });

  it("blocks the refund control on a fabricated row", async () => {
    const out = await detailPrinted(demoRow());
    expect(out).toContain("nothing at Stripe to refund");
  });

  it("names the row for what it is, above the amount", async () => {
    const out = await detailPrinted(demoRow());
    expect(out).toContain("NOT REAL MONEY");
  });

  it("does not refuse a receipt for a row that merely has no reference", async () => {
    const out = await detailPrinted(unidentifiedRow());
    expect(out).toContain("NO STRIPE REFERENCE");
    expect(out).not.toContain("No receipt can be issued");
  });
});

describe("issueRefund refuses a fabricated row early, before Stripe", () => {
  /** The caller re-read and the row read both come off the same fake. */
  function setup(payment: Record<string, unknown> | null, role = "admin") {
    active = makeClient({ id: "admin-1" }, (table, op) => {
      if (table === "profiles") return { data: { portal_role: role } };
      if (table === "payments" && op === "select") return { data: payment };
      if (table === "automation_runs" && op === "insert") return { data: { id: "run-1" } };
      return { data: null };
    });
  }

  it("returns the fabricated_payment code and never calls Stripe", async () => {
    setup(demoRow({ stripe_payment_intent: "pi_demo_4b7e01" }));
    expect(await issueRefund("pay-demo", { amount: 10 })).toEqual({
      ok: false,
      error: REFUND_REFUSED_FABRICATED,
    });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("refuses BEFORE recording an escalated refund run", async () => {
    // The order matters: `recordRefundVoidIntent` writes an automation run that
    // says a refund is being issued. Refusing after it would leave a run
    // claiming money moved for a row that has no money behind it.
    setup(demoRow({ stripe_payment_intent: "pi_demo_4b7e01" }));
    await issueRefund("pay-demo", { amount: 10 });
    expect(active.callsFor("automation_runs", "insert")).toEqual([]);
    expect(active.callsFor("payments", "update")).toEqual([]);
    expect(active.callsFor("admin_audit_log", "insert")).toEqual([]);
  });

  it("catches a fake id in ANY of the four columns", async () => {
    for (const field of STRIPE_ID_FIELDS) {
      setup({
        ...realRow({ stripe_charge_id: HISTORY_CHARGE }),
        [field]: "cs_demo_000001",
      });
      expect(await issueRefund("pay-demo", { amount: 1 }), field).toEqual({
        ok: false,
        error: REFUND_REFUSED_FABRICATED,
      });
    }
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("changes NOTHING for a real charge — it still refunds", async () => {
    setup(realRow({ stripe_payment_intent: "pi_3Zz9y8X7w6V5u4", stripe_charge_id: HISTORY_CHARGE }));
    const res = await issueRefund("pay-real", { amount: 321 });
    expect(res).toEqual({
      ok: true,
      refundId: "re_fixture",
      amountCents: 32100,
      full: true,
      // A real charge refunds AND our own payments row takes the update.
      recorded: true,
    });
    expect(refundsCreate).toHaveBeenCalledTimes(1);
  });

  it("leaves the existing no_stripe_reference branch alone for an old row", async () => {
    // An unidentified row is not a fabrication: it keeps the pre-existing
    // refusal, which tells staff to refund it from the Stripe dashboard.
    setup(unidentifiedRow());
    expect(await issueRefund("pay-unknown", { amount: 1 })).toEqual({
      ok: false,
      error: "no_stripe_reference",
    });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("the panel has staff-facing copy for the code the action returns", () => {
    // The code and its copy live together in the rule module, so a rename
    // cannot leave the panel printing a bare error code at a staff member.
    const panel = readFileSync(
      path.join(ROOT, "src/app/(admin)/admin/finance/payments/[id]/refund-panel.tsx"),
      "utf8",
    );
    expect(panel).toContain("REFUND_REFUSED_FABRICATED");
    expect(REFUND_REFUSED_FABRICATED_TEXT).toContain("seeded row");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. Admin and member figures may differ — but never silently.
// ═══════════════════════════════════════════════════════════════════════════

describe("the admin mirror of a member's invoices states the asymmetry", () => {
  const invoices = [
    { id: "inv-1", invoice_number: "INV-1", description: "Renewal", amount_cents: 32100, status: "paid", paid_at: "2026-11-10T17:00:00Z", created_at: "2026-11-01T17:00:00Z", stripe_session_id: "cs_test_z9y8x7w6", stripe_payment_intent: null },
  ];

  const panelPrinted = (payments: unknown[]) =>
    printed(
      MemberInvoicesPanel({ invoices: invoices as never, payments: payments as never }),
      [PaymentProvenanceBadge],
    );

  const panelProse = (payments: unknown[]) =>
    prose(
      MemberInvoicesPanel({ invoices: invoices as never, payments: payments as never }),
      [PaymentProvenanceBadge],
    );

  it("prints a real payment row (the harness is real)", () => {
    const out = panelPrinted([realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain(REAL_PRODUCT);
    expect(out).toContain("Total paid");
    expect(out).not.toContain("Excluded from this total");
  });

  it("keeps the seeded row visible to staff and labels it", () => {
    const out = panelPrinted([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain(DEMO_PRODUCT);
    expect(out).toContain("NOT REAL MONEY");
  });

  it("says the member is not shown it, so two screens may disagree", () => {
    // THE requirement: an admin screen and a member screen showing different
    // numbers for the same member, with nothing on either saying why, is the
    // unacceptable state. This is the admin side saying why.
    const out = panelProse([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain("Excluded from this total:");
    expect(out).toContain(
      "1 of them is seeded and the member does not see it on their own Invoices page",
    );
  });

  it("keeps the seeded money out of Total paid", () => {
    const out = panelProse([demoRow(), realRow({ stripe_session_id: HISTORY_CHARGE })]);
    expect(out).toContain(REAL_MONEY);
    expect(out).toContain(`${DEMO_MONEY_NOTE} across 1 seeded row`);
  });

  it("wires the same note and badge into the member-detail page's own table", () => {
    // The page is a server component with ~18 queries; the contract asserted
    // here is that it renders the shared badge and the shared note rather than
    // writing its own test, which is what the one-rule-one-place design buys.
    const page = readFileSync(path.join(ROOT, "src/app/(admin)/admin/members/[id]/page.tsx"), "utf8");
    expect(page).toContain("adminExclusionNote(");
    expect(page).toContain("<PaymentProvenanceBadge");
    expect(page).toContain('head={["Product", "Amount", "Provenance", "Mode", "Status", "Date"]}');
    // `select("*")` is what makes the badge correct here: all four id columns
    // are on the row.
    expect(page).toContain('sb.from("payments").select("*").eq("member_id", memberId)');
  });
});

describe("Reports, the AI Agent and the renewals pipeline agree and declare", () => {
  const products = [{ slug: "exam", category: "Examinations" } as never];

  it("Reports excludes the seeded money and carries the sentence that says so", () => {
    const data = buildReportsData({
      certs: [],
      payments: [realRow({ stripe_session_id: HISTORY_CHARGE }), demoRow()] as never,
      products,
      counts: { totalProfiles: 1, activeMembers: 1, pendingApprovals: 0, pendingCeus: 0 },
      now: new Date("2026-11-20T00:00:00Z"),
    });
    expect(data.exclusionNote).toContain("$99 across 1 seeded row");
    // The real money is in the stream, the seeded money is not.
    expect(data.revenueByStream).toEqual([{ label: "Examinations", value: 321 }]);
  });

  it("Reports says nothing when there is nothing to declare", () => {
    const data = buildReportsData({
      certs: [],
      payments: [realRow({ stripe_charge_id: HISTORY_CHARGE })] as never,
      products,
      counts: { totalProfiles: 1, activeMembers: 1, pendingApprovals: 0, pendingCeus: 0 },
      now: new Date("2026-11-20T00:00:00Z"),
    });
    expect(data.exclusionNote).toBeNull();
    expect(data.revenueByStream).toEqual([{ label: "Examinations", value: 321 }]);
  });

  it("the AI Agent's KPIs report both excluded buckets, not just the fabrications", () => {
    const kpis = computeKpis({
      certs: [],
      invoices: [],
      payments: [realRow({ stripe_event_id: `stripe_history:${HISTORY_CHARGE}` }), demoRow(), unidentifiedRow()],
      profiles: [],
      needsAttention: NA,
      now: new Date("2026-11-20T00:00:00Z"),
    });
    expect(kpis.revenueYtdCents).toBe(32100);
    expect(kpis.excludedFabricatedCents).toBe(9900);
    expect(kpis.excludedFabricatedCount).toBe(1);
    expect(kpis.excludedUnidentifiedCents).toBe(4200);
    expect(kpis.excludedUnidentifiedCount).toBe(1);
  });

  it("the renewals pipeline credits a real renewal fee identified only by charge id", () => {
    // The row shape the renewals select now returns. Before the select carried
    // all four columns this row read "unidentified" and the member who HAD paid
    // dropped out of paid-processing and out of collected renewal revenue.
    const rows = [
      realRow({ stripe_charge_id: HISTORY_CHARGE }, { product_name: "Credential renewal fee" }),
      demoRow({ product_name: "Credential renewal fee" }),
    ];
    const invoices = selfServeRenewalInvoices(rows as never);
    expect(invoices).toHaveLength(1);
    expect(invoices[0].amount_cents).toBe(32100);
  });
});
