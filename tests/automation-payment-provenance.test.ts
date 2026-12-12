// ABCAC — the automation engine must not act on money nobody paid.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// `public.payments` is not a clean ledger. It holds 183 real Stripe charges
// (~$37,082) AND 63 fabricated seeded rows (~$8,825) whose ids look like
// `cs_demo_…`. The owner has decided the fabrications STAY in the table, so
// every consumer of `payments` has to filter them out itself.
//
// The reporting surfaces were taught to do that (src/lib/figures.ts, #200).
// The automation engine was not. It read paid `payments` rows with no
// provenance check at all, which means a fabricated demo row could cause a
// real-world action:
//
//   • payment_reconciliation would MARK A GENUINELY UNPAID INVOICE PAID,
//     wiping out a debt the member still owes;
//   • print_request / create_print_task would open a staff task to PRINT AND
//     MAIL a certificate for an order nobody paid for;
//   • certificate_issuance's M3 paid-guard would be satisfied, EXTENDING A
//     REAL CERTIFICATION BY TWO YEARS on the strength of fake money.
//
// All 16 workflows currently ship OFF, so this was latent, not live. Turning
// one on is a config flip, which is exactly why the guard belongs in code with
// a test behind it rather than in the knowledge that the flags are off.
//
// ── The regression that matters most ────────────────────────────────────────
// The fix must NOT be "reject anything that isn't cs_live_/cs_test_". Nothing
// writes a Checkout session id for the historical money:
//
//   • scripts/import-stripe-history.ts writes stripe_session_id = charge.id,
//     i.e. `ch_…` — that is ALL 183 historical charges;
//   • the webhook's `invoice.paid` handler (subscription renewals) writes
//     invoice.id, i.e. `in_…`.
//
// A narrowed filter would therefore disable these workflows for every real
// payment in the table while still looking like a security fix. The second
// describe block below is the guard against that: `ch_…` and `in_…` rows must
// keep triggering all three workflows.
//
// ── The third block: the 400-on-a-missing-column trap ───────────────────────
// A provenance check is only as good as the row handed to it. `paymentProvenance`
// reads four id columns; a column absent from the row object is indistinguishable
// from a column that is null, so a row from a `select()` that forgot them
// classifies as "unidentified" and gets dropped — the guard would silently
// refuse ALL payments, real ones included, and the workflow would just do
// nothing. Worse, naming a column that does not exist makes PostgREST answer
// 400 and that failure takes down the WHOLE select, not just the bad field,
// which TypeScript cannot see because a column name is a string literal.
//
// So the third block checks both directions against the real sources: every
// `payments` select in the automation engine names all four columns, and all
// four columns actually exist in supabase/migrations/.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { hasColumn, createdInMigration } from "./helpers/db-schema";
import { extractQueries, parseSelectList } from "./helpers/supabase-queries";

let active: FakeClient;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => active.client,
}));
const dispatchMock = vi.fn(async () => ({ status: "auto_executed" as const }));
vi.mock("@/lib/automation/dispatch", () => ({
  dispatch: (...a: unknown[]) => dispatchMock(...(a as [])),
}));

import { STRIPE_ID_FIELDS, isRealPayment, paymentProvenance } from "@/lib/figures";
import { paymentReconciliationRule } from "@/lib/automation/workflows/payment-reconciliation";
import { printRequestRule, PRINT_PRODUCT_SLUG } from "@/lib/automation/workflows/print-request";
import {
  applicationPaid,
  certificateIssuanceRule,
} from "@/lib/automation/workflows/certificate-issuance";
import { REGISTRY } from "@/lib/automation/registry";
import { sweepPaymentReconciliation, sweepPrintRequest } from "@/lib/automation/sweep";

const ROOT = path.join(__dirname, "..");

function client(map: (t: string, op: Op) => QueryResult): FakeClient {
  return makeClient({ id: "admin" }, map);
}

// ── Fixtures ────────────────────────────────────────────────────────────────
// All synthetic. No real member id, name, email or charge id appears here.

/** The id on a seeded fabrication. ~60 of the 63 are orphaned rows like this. */
const DEMO_SESSION = "cs_demo_9f3a21";
/** A historical charge, as scripts/import-stripe-history.ts writes it. */
const HISTORY_CHARGE = "ch_3Qa1b2C3d4E5f6";
/** A Certification Sync renewal, as the webhook's invoice.paid handler writes it. */
const RENEWAL_INVOICE = "in_1Qa1b2C3d4E5f6";

/** A `payments` row for the reconciliation rule, with the id columns swapped in. */
const reconciliationPayment = (ids: Record<string, string>) => ({
  id: "pay-1",
  member_id: "m1",
  status: "paid",
  amount_cents: 15000,
  stripe_session_id: null,
  stripe_payment_intent: null,
  stripe_charge_id: null,
  stripe_event_id: null,
  product_name: "Biennial renewal",
  ...ids,
});

/** A `payments` row for the $25 paper-certificate order. */
const printPayment = (ids: Record<string, string>) => ({
  id: "pay-1",
  member_id: "m1",
  slug: PRINT_PRODUCT_SLUG,
  product_name: "Printed Certificate Copy",
  status: "paid",
  amount_cents: 2500,
  stripe_session_id: null,
  stripe_payment_intent: null,
  stripe_charge_id: null,
  stripe_event_id: null,
  ...ids,
});

const MATCHING_INVOICE = { id: "inv-1", invoice_number: "INV-2026-0042", status: "unpaid", amount_cents: 15000 };
const PRINTABLE_CERTS = [
  { id: "c-1", cert_type: "CAC", cert_number: "AZ-0000", status: "active", expiration_date: "2027-01-31" },
];
const RENEWAL_APP = {
  id: "app-1",
  member_id: "m1",
  app_type: "renewal",
  status: "approved",
  cert_type: "CAC",
};
const ACTIVE_CERT = {
  id: "c-1",
  member_id: "m1",
  status: "active",
  cert_type: "CAC",
  expiration_date: "2027-06-30",
};

// Each seam, parameterised on the id columns of the one `payments` row behind
// it, so the demo case and the real cases run the SAME code with the SAME
// fixtures and differ only in provenance.

const reconciliationClient = (ids: Record<string, string>) =>
  client((t) => {
    if (t === "payments") return { data: reconciliationPayment(ids) };
    if (t === "invoices") return { data: [MATCHING_INVOICE] };
    return { data: null };
  });

const printRuleClient = (ids: Record<string, string>) =>
  client((t) => {
    if (t === "payments") return { data: printPayment(ids) };
    if (t === "certifications") return { data: PRINTABLE_CERTS };
    if (t === "member_tasks") return { data: null };
    return { data: null };
  });

const printExecClient = (ids: Record<string, string>) =>
  client((t, op) => {
    if (t === "payments") return { data: printPayment(ids) };
    if (t === "certifications") return { data: PRINTABLE_CERTS };
    if (t === "member_tasks") return op === "insert" ? { data: { id: "task-1" } } : { data: null };
    if (t === "profiles") return { data: { id: "m1", first_name: "Test", last_name: "Fixture" } };
    return { data: null };
  });

const issuanceClient = (ids: Record<string, string>) =>
  client((t) => {
    if (t === "applications") return { data: RENEWAL_APP };
    // No paid invoice: the payments half of the M3 paid-guard is the one
    // under test, so the invoice half must not satisfy it on its own.
    if (t === "invoices") return { data: [] };
    if (t === "payments") return { data: [{ id: "pay-9", ...ids }] };
    if (t === "certifications") return { data: ACTIVE_CERT };
    return { data: null };
  });

// ═══════════════════════════════════════════════════════════════════════════
// 1. A fabricated row cannot cause a real-world action.
// ═══════════════════════════════════════════════════════════════════════════

describe("a fabricated cs_demo_ payment triggers no automation action", () => {
  beforeEach(() => dispatchMock.mockClear());

  const DEMO = { stripe_session_id: DEMO_SESSION };

  it("is classified as fabricated, not merely unidentified", () => {
    // Sanity on the fixture itself: if this ever read "stripe" the rest of
    // this block would pass for the wrong reason.
    expect(paymentProvenance(reconciliationPayment(DEMO))).toBe("fabricated");
    expect(isRealPayment(reconciliationPayment(DEMO))).toBe(false);
  });

  it("payment_reconciliation stages nothing — the unpaid invoice stays unpaid", async () => {
    const c = reconciliationClient(DEMO);
    const r = await paymentReconciliationRule(c.client, {
      workflow: "payment_reconciliation",
      entityType: "payment",
      entityId: "pay-1",
    });
    // Not an escalation either: there is nothing for an admin to decide about
    // a seeded row. The matching unpaid invoice must survive untouched.
    expect(r).toBeNull();
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("payment_reconciliation refuses BEFORE it ever looks for an invoice to close", async () => {
    const c = reconciliationClient(DEMO);
    await paymentReconciliationRule(c.client, {
      workflow: "payment_reconciliation",
      entityType: "payment",
      entityId: "pay-1",
    });
    // The guard sits above the invoice query, so a fabricated row cannot even
    // learn which invoice it would have closed.
    expect(c.callsFor("invoices")).toHaveLength(0);
  });

  it("print_request stages no task, and never reaches the certifications read", async () => {
    const c = printRuleClient(DEMO);
    const r = await printRequestRule(c.client, {
      workflow: "print_request",
      entityType: "payment",
      entityId: "pay-1",
    });
    expect(r).toBeNull();
    expect(c.callsFor("certifications")).toHaveLength(0);
    expect(c.callsFor("member_tasks", "insert")).toHaveLength(0);
  });

  it("create_print_task refuses with unverified_payment and writes nothing", async () => {
    const c = printExecClient(DEMO);
    const res = await REGISTRY.create_print_task(c.client, { paymentId: "pay-1", memberId: "m1" });
    // The executor is the last gate before a certificate goes in an envelope,
    // so it refuses on its own reading of the row rather than trusting the
    // rule that staged the args.
    expect(res.ok).toBe(false);
    expect(res.error).toBe("unverified_payment");
    expect(c.callsFor("member_tasks", "insert")).toHaveLength(0);
  });

  it("the M3 paid-guard is NOT satisfied by a fabricated payment", async () => {
    const c = issuanceClient(DEMO);
    expect(await applicationPaid(c.client, "m1", "app-1")).toBe(false);
  });

  it("certificate_issuance escalates approved_unpaid instead of extending the cert", async () => {
    const c = issuanceClient(DEMO);
    const r = await certificateIssuanceRule(c.client, {
      workflow: "certificate_issuance",
      entityType: "application",
      entityId: "app-1",
    });
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("approved_unpaid");
    // The whole point: no staged action means no two-year extension.
    expect(r?.action).toBeUndefined();
  });

  it("the sweeps dispatch nothing for a fabricated row", async () => {
    active = client((t) => {
      if (t === "payments") return { data: [reconciliationPayment(DEMO)] };
      if (t === "invoices") return { data: { id: "inv-1" } }; // a match, were it asked
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 0, dispatched: 0 });

    active = client((t) => {
      if (t === "payments") return { data: [printPayment(DEMO)] };
      return { data: null };
    });
    expect(await sweepPrintRequest(active.client)).toEqual({ scanned: 0, dispatched: 0 });

    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("a fabrication marker in ANY id column condemns the row, not just the session id", async () => {
    // A seeder that wrote `evt_demo_…` would pass a naive prefix check on
    // `evt_`. Each id column is a separate route into the same engine.
    for (const field of STRIPE_ID_FIELDS) {
      const ids = { stripe_session_id: HISTORY_CHARGE, [field]: "evt_demo_1234" };
      const r = await paymentReconciliationRule(reconciliationClient(ids).client, {
        workflow: "payment_reconciliation",
        entityType: "payment",
        entityId: "pay-1",
      });
      expect(r, `${field} carrying a demo marker must condemn the row`).toBeNull();
    }
  });

  it("a row with no Stripe reference at all also triggers nothing", async () => {
    // "unidentified" — no evidence either way, so it gets no credential or
    // money effect. ~60 of the seeded rows are orphans of this shape.
    const c = reconciliationClient({});
    expect(
      await paymentReconciliationRule(c.client, {
        workflow: "payment_reconciliation",
        entityType: "payment",
        entityId: "pay-1",
      }),
    ).toBeNull();
    expect(await applicationPaid(issuanceClient({}).client, "m1", "app-1")).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE REGRESSION GUARD: the real historical money must keep working.
// ═══════════════════════════════════════════════════════════════════════════

describe("real payments still trigger every workflow", () => {
  beforeEach(() => dispatchMock.mockClear());

  // `ch_…` is all 183 historical charges (the history import writes the charge
  // id into stripe_session_id). `in_…` is every subscription renewal. Neither
  // is a Checkout session, so both are the cases a narrowed filter would kill.
  const REAL_CASES: { label: string; ids: Record<string, string> }[] = [
    { label: "ch_… historical charge in stripe_session_id", ids: { stripe_session_id: HISTORY_CHARGE } },
    { label: "in_… subscription renewal invoice in stripe_session_id", ids: { stripe_session_id: RENEWAL_INVOICE } },
    { label: "ch_… in stripe_charge_id only", ids: { stripe_charge_id: HISTORY_CHARGE } },
    { label: "stripe_history: synthetic event id", ids: { stripe_event_id: `stripe_history:${HISTORY_CHARGE}` } },
    { label: "cs_live_ Checkout session", ids: { stripe_session_id: "cs_live_a1b2c3d4" } },
    { label: "cs_test_ Checkout session (the portal's current mode)", ids: { stripe_session_id: "cs_test_a1b2c3d4" } },
  ];

  for (const { label, ids } of REAL_CASES) {
    describe(label, () => {
      it("classifies as stripe", () => {
        expect(paymentProvenance(reconciliationPayment(ids))).toBe("stripe");
      });

      it("payment_reconciliation still auto-marks the matching invoice paid", async () => {
        const r = await paymentReconciliationRule(reconciliationClient(ids).client, {
          workflow: "payment_reconciliation",
          entityType: "payment",
          entityId: "pay-1",
        });
        expect(r?.tier).toBe("auto");
        expect(r?.action?.handler).toBe("mark_invoice_paid");
        expect(r?.action?.args).toMatchObject({ invoiceId: "inv-1", memberId: "m1" });
      });

      it("print_request still stages the fulfillment task", async () => {
        const r = await printRequestRule(printRuleClient(ids).client, {
          workflow: "print_request",
          entityType: "payment",
          entityId: "pay-1",
        });
        expect(r?.tier).toBe("auto");
        expect(r?.action?.handler).toBe("create_print_task");
      });

      it("create_print_task still opens the task", async () => {
        const c = printExecClient(ids);
        const res = await REGISTRY.create_print_task(c.client, { paymentId: "pay-1", memberId: "m1" });
        expect(res.ok).toBe(true);
        expect(c.callsFor("member_tasks", "insert")).toHaveLength(1);
      });

      it("certificate_issuance's paid-guard still passes and the renewal extends", async () => {
        const c = issuanceClient(ids);
        expect(await applicationPaid(c.client, "m1", "app-1")).toBe(true);
        const r = await certificateIssuanceRule(c.client, {
          workflow: "certificate_issuance",
          entityType: "application",
          entityId: "app-1",
        });
        expect(r?.tier).toBe("auto");
        expect(r?.action?.handler).toBe("extend_certification");
      });

      it("both sweeps still scan and dispatch it", async () => {
        active = client((t) => {
          if (t === "payments") return { data: [reconciliationPayment(ids)] };
          if (t === "invoices") return { data: { id: "inv-1" } };
          return { data: null };
        });
        expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 1, dispatched: 1 });

        active = client((t) => {
          if (t === "payments") return { data: [printPayment(ids)] };
          return { data: null };
        });
        expect(await sweepPrintRequest(active.client)).toEqual({ scanned: 1, dispatched: 1 });
      });
    });
  }

  it("a fabricated row cannot crowd a real one out of the paid-guard", async () => {
    // applicationPaid filters in TypeScript, so the query must return more
    // than one row: with .limit(1) a seeded row could come back instead of the
    // genuine charge and report a member who DID pay as unpaid — the guard
    // failing in the direction that escalates real renewals.
    const c = client((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [] };
      if (t === "payments")
        return {
          data: [
            { id: "pay-demo", stripe_session_id: DEMO_SESSION },
            { id: "pay-real", stripe_session_id: HISTORY_CHARGE },
          ],
        };
      if (t === "certifications") return { data: ACTIVE_CERT };
      return { data: null };
    });
    expect(await applicationPaid(c.client, "m1", "app-1")).toBe(true);
  });

  it("the sweeps keep the real rows and drop only the fabricated ones", async () => {
    active = client((t) => {
      if (t === "payments")
        return {
          data: [
            { ...reconciliationPayment({ stripe_session_id: HISTORY_CHARGE }), id: "p-real-1" },
            { ...reconciliationPayment({ stripe_session_id: RENEWAL_INVOICE }), id: "p-real-2" },
            { ...reconciliationPayment({ stripe_session_id: DEMO_SESSION }), id: "p-demo" },
            { ...reconciliationPayment({}), id: "p-orphan" },
          ],
        };
      if (t === "invoices") return { data: { id: "inv-1" } };
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 2, dispatched: 2 });
    const dispatched = dispatchMock.mock.calls.map((c) => (c[0] as { entityId: string }).entityId);
    expect(dispatched.sort()).toEqual(["p-real-1", "p-real-2"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Every guarded select names every column the provenance rule reads —
//    and every one of those columns exists in the database.
// ═══════════════════════════════════════════════════════════════════════════

describe("the guarded payments selects carry the provenance columns", () => {
  const AUTOMATION_DIR = path.join(ROOT, "src", "lib", "automation");

  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.tsx?$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  const FILES = statSync(AUTOMATION_DIR).isDirectory() ? walk(AUTOMATION_DIR).sort() : [];
  const PAYMENT_SELECTS = FILES.flatMap((file) =>
    extractQueries(file)
      .filter((q) => q.table === "payments")
      .map((q) => ({
        where: `${file.replace(`${ROOT}/`, "")}:${q.line}`,
        query: q,
      })),
  );

  it("found the automation engine's payments queries", () => {
    // A refactor that moves these queries must move this test with them,
    // rather than silently reducing it to checking nothing.
    expect(FILES.length).toBeGreaterThan(20);
    expect(PAYMENT_SELECTS.length).toBeGreaterThanOrEqual(6);
  });

  it("names all four id columns in every payments select in src/lib/automation/", () => {
    // ANY read of `payments` in the automation engine is a read that can end in
    // a real-world action, so the invariant is engine-wide rather than a list
    // of the six call sites fixed today: a new query fails here until it
    // carries the columns its provenance check needs.
    const missing: string[] = [];
    for (const { where, query } of PAYMENT_SELECTS) {
      const selected = new Set(
        query.columns
          .filter((c) => c.via === "select" && c.table === "payments")
          .map((c) => c.column),
      );
      // `select("*")` returns every column, so it satisfies the rule too.
      if (selected.has("*")) continue;
      for (const field of STRIPE_ID_FIELDS) {
        if (!selected.has(field)) missing.push(`${where} — select() omits ${field}`);
      }
    }
    expect(missing.sort()).toEqual([]);
  });

  it("leaves no payments select computed, where no one can check it", () => {
    // A template literal or a variable would hide the column list from this
    // test AND from tests/admin-query-schema.test.ts.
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
    // column that does not exist would turn the guard into an outage. These
    // are read out of the migrations the owner actually applies — 004 created
    // the table with session/event, 057 added payment_intent/charge, and the
    // pending-migration bundle starts at 058, so production has all four.
    expect(createdInMigration("payments")).toBe("004_website_integration.sql");
    const absent = STRIPE_ID_FIELDS.filter((field) => !hasColumn("payments", field));
    expect(absent).toEqual([]);
  });

  it("the provenance rule reads exactly the four columns this test checks", () => {
    // If a fifth id column is ever added to the rule, every select above has
    // to learn about it — this pins the list so that lands as a failure here
    // instead of as a quietly weaker guard.
    expect([...STRIPE_ID_FIELDS]).toEqual([
      "stripe_session_id",
      "stripe_payment_intent",
      "stripe_charge_id",
      "stripe_event_id",
    ]);
  });
});
