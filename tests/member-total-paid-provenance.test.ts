// ABCAC — "Total paid" counts money we can show arrived, and nothing else.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// `memberTotalPaidCents` (src/lib/figures.ts) is the ONE definition of a
// member's "Total paid", printed on /account/invoices and on the admin mirror
// of the same member. It adds two things:
//
//   • `payments`, net of refunds, real rows only (via `computeRevenue`);
//   • `invoices` marked paid that `invoiceSettledThroughStripe` says are NOT
//     portal-settled — the office cheque staff recorded by hand, which has no
//     `payments` row to double-count.
//
// `invoiceSettledThroughStripe` tests the GRAMMAR of a real Stripe id. A paid
// invoice carrying a reference Stripe could not have issued therefore failed
// that test, fell into the SECOND branch, and was added as though it were that
// cheque: money nothing shows arrived, counted as cash in the door, under a
// tile reading "money received, net of refunds". It also contradicted the same
// page's own row, which already refuses a receipt for exactly that invoice
// (#226, src/lib/member-invoice-receipt.ts) — one page, two answers about one
// payment.
//
// REACHABILITY, stated plainly: this is a GUARD, not a live correction. The 63
// fabricated `cs_demo_…` rows the owner keeps are in `payments`, not
// `invoices`, and no write path stamps a non-Stripe reference onto an invoice
// (/api/stripe/invoice-checkout writes `session.id`, src/lib/checkout-settle.ts
// writes the session id and payment intent, and the automation engine's
// `mark_invoice_paid` copies a session id only off a row that passed
// `isRealPayment`). Nothing in production reaches the state refused here.
//
// ── BOTH DIRECTIONS, because only one of them is ever tested ─────────────────
// Refusing real money is as bad as counting fake money, and worse in that
// nobody notices a total that merely got smaller. So this file asserts, with
// real values:
//
//   1. every one of the prefixes in `REAL_STRIPE_ID_PREFIXES` still counts —
//      enumerated FROM that array, in every id column, on both a `payments`
//      row and an `invoices` row, with the length pinned so growing the list
//      without growing these cases fails here;
//   2. a hand-marked invoice with NO reference at all still counts. That is the
//      office cheque the second branch exists for, and it is the case a
//      narrowed guard would silently eat;
//   3. a fabricated reference counts for nothing, on either invoice column;
//   4. refunds still net out exactly as before.
//
// No real member data: synthetic ids, invented amounts, and `cs_demo_` /
// `evt_demo_` values made up to BE the fabricated case rather than copied out
// of the table.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

import {
  computeRevenue,
  invoiceSettledThroughStripe,
  memberInvoicesHeldBack,
  memberTotalPaidCents,
  REAL_STRIPE_ID_PREFIXES,
  STRIPE_ID_FIELDS,
  type InvoiceFigureRow,
  type PaymentFigureRow,
} from "@/lib/figures";
import { memberInvoiceReceiptRefused } from "@/lib/member-invoice-receipt";

// The panel is a plain sync function component. Nothing is RENDERED (no jsdom,
// no react-testing-library): it is invoked as the function it is and the
// element tree it returns is walked for the strings it would print.
(globalThis as unknown as { React: typeof React }).React = React;
import { MemberInvoicesPanel } from "@/components/admin/member-invoices-panel";

const ROOT = path.join(__dirname, "..");

// ── Fixtures ────────────────────────────────────────────────────────────────

/**
 * One real id per entry in `REAL_STRIPE_ID_PREFIXES`, keyed BY that prefix so
 * the enumeration below can prove it covered every one. "synth" is used as
 * filler on purpose: it is not one of the seeder-marker tokens, so these read
 * as real ids to the rule rather than passing by accident.
 */
const REAL_ID_BY_PREFIX: Record<string, string> = {
  "cs_live_": "cs_live_a1b2c3d4e5f6g7",
  "cs_test_": "cs_test_a1b2c3d4e5f6g7",
  "in_": "in_1Qsynth0A1b2C3d",
  "pi_": "pi_3Qsynth0A1b2C3d",
  "ch_": "ch_3Qsynth0A1b2C3d",
  "py_": "py_1Qsynth0A1b2C3d",
  "evt_": "evt_1Qsynth0A1b2C3d",
  "stripe_history:": "stripe_history:ch_3Qsynth0A1b2C3d",
};

/** A made-up seeded reference. Chosen to BE the fabricated case. */
const DEMO_SESSION = "cs_demo_9f3a21";
/** A fabrication wearing a real prefix — the marker veto, not the grammar. */
const DEMO_EVENT = "evt_demo_9f3a21";
/** A reference that is simply not Stripe's grammar and carries no marker. */
const NOT_STRIPE_GRAMMAR = "office-ledger-00417";

const INVOICE_ID_COLUMNS = ["stripe_session_id", "stripe_payment_intent"] as const;

const paidInvoice = (over: Partial<InvoiceFigureRow> = {}): InvoiceFigureRow => ({
  amount_cents: 15000,
  status: "paid",
  ...over,
});

const paidPayment = (over: Partial<PaymentFigureRow> = {}): PaymentFigureRow => ({
  amount_cents: 15000,
  status: "paid",
  ...over,
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. REAL MONEY STILL COUNTS. The direction a narrowed rule breaks silently.
// ═══════════════════════════════════════════════════════════════════════════

describe("every real Stripe prefix still counts as money received", () => {
  it("has a fixture for EVERY entry in REAL_STRIPE_ID_PREFIXES, and nothing else", () => {
    // Both directions on purpose. Reading the source of truth means a NINTH
    // prefix with no case here fails HERE rather than shipping untested; and
    // because every behavioural loop below iterates the FIXTURE table instead
    // of the source array, narrowing the source array cannot quietly shrink
    // those loops into passing vacuously — it fails as a refusal of real money.
    for (const prefix of REAL_STRIPE_ID_PREFIXES) {
      const id = REAL_ID_BY_PREFIX[prefix];
      expect(id, `no fixture exercises the real prefix ${prefix} — add one`).toBeTruthy();
      expect(id.startsWith(prefix), `fixture for ${prefix} does not start with it`).toBe(true);
    }
    for (const prefix of Object.keys(REAL_ID_BY_PREFIX)) {
      expect(
        [...REAL_STRIPE_ID_PREFIXES] as string[],
        `${prefix} is no longer a real prefix — removing one REFUSES real money`,
      ).toContain(prefix);
    }
    expect(Object.keys(REAL_ID_BY_PREFIX).length).toBe(REAL_STRIPE_ID_PREFIXES.length);
    // Non-vacuous: the list has eight entries and every one is load-bearing.
    // A rule built on five would refuse real money — the 183-charge history
    // import is `ch_…` / `stripe_history:…` and renewals are `in_…`.
    expect(REAL_STRIPE_ID_PREFIXES.length).toBe(8);
    expect([...REAL_STRIPE_ID_PREFIXES]).toEqual([
      "cs_live_",
      "cs_test_",
      "in_",
      "pi_",
      "ch_",
      "py_",
      "evt_",
      "stripe_history:",
    ]);
  });

  it("counts a `payments` row carrying any real prefix, in any of the four id columns", () => {
    for (const [prefix, id] of Object.entries(REAL_ID_BY_PREFIX)) {
      for (const field of STRIPE_ID_FIELDS) {
        const total = memberTotalPaidCents({
          payments: [paidPayment({ [field]: id })],
          invoices: [],
        });
        expect(total, `${prefix} in ${field} dropped out of Total paid`).toBe(15000);
      }
    }
  });

  it("counts a portal-settled invoice EXACTLY ONCE for every real prefix", () => {
    // The pair the Stripe webhook writes: one `payments` row and one `invoices`
    // row for the same $150. Counting it twice was the original bug; counting
    // it zero times is what a narrowed rule would now do instead.
    for (const [prefix, id] of Object.entries(REAL_ID_BY_PREFIX)) {
      for (const column of INVOICE_ID_COLUMNS) {
        const invoice = paidInvoice({ [column]: id });
        expect(
          memberInvoicesHeldBack([invoice]).count,
          `${prefix} in invoices.${column} was treated as fabricated`,
        ).toBe(0);
        expect(
          memberTotalPaidCents({ payments: [paidPayment({ stripe_session_id: id })], invoices: [invoice] }),
          `${prefix} in invoices.${column} did not total once`,
        ).toBe(15000);
      }
    }
  });

  it("counts a hand-marked invoice with NO reference at all — the office cheque", () => {
    // THE case the second branch exists for: real money, recorded by hand, no
    // `payments` row behind it. A guard that refused this would take real money
    // out of every member's total and say nothing.
    expect(memberTotalPaidCents({ payments: [], invoices: [paidInvoice({ amount_cents: 5000 })] })).toBe(5000);
    expect(memberInvoicesHeldBack([paidInvoice({ amount_cents: 5000 })]).count).toBe(0);

    // Explicit nulls, and the empty string the webhook writes for a Checkout
    // session with no payment intent (see `invoiceSettledThroughStripe`).
    for (const over of [
      { stripe_session_id: null, stripe_payment_intent: null },
      { stripe_payment_intent: "" },
      { stripe_session_id: "", stripe_payment_intent: "" },
    ]) {
      const invoice = paidInvoice({ amount_cents: 5000, ...over });
      expect(memberTotalPaidCents({ payments: [], invoices: [invoice] }), JSON.stringify(over)).toBe(5000);
      expect(memberInvoicesHeldBack([invoice]).count, JSON.stringify(over)).toBe(0);
    }

    // And a row that does not carry the columns at all: before migration 068
    // `select("*")` does not return `stripe_session_id` in production.
    expect(memberTotalPaidCents({ payments: [], invoices: [{ amount_cents: 5000, status: "paid" }] })).toBe(5000);
  });

  it("still adds the office cheque on TOP of real payments", () => {
    const total = memberTotalPaidCents({
      payments: [paidPayment({ stripe_session_id: REAL_ID_BY_PREFIX["ch_"] })],
      invoices: [paidInvoice({ amount_cents: 5000 })],
    });
    expect(total).toBe(20000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. FABRICATED MONEY COUNTS FOR NOTHING.
// ═══════════════════════════════════════════════════════════════════════════

describe("a paid invoice whose reference Stripe could not have issued", () => {
  const FABRICATED = [
    ["a seeded checkout session", DEMO_SESSION],
    ["a marker wearing a real prefix", DEMO_EVENT],
    ["a reference that is not Stripe's grammar", NOT_STRIPE_GRAMMAR],
  ] as const;

  it("is counted as neither Stripe-settled nor a hand-marked cheque", () => {
    for (const [label, id] of FABRICATED) {
      for (const column of INVOICE_ID_COLUMNS) {
        const invoice = paidInvoice({ [column]: id });
        // Not Stripe-settled: that is what let it reach the cheque branch.
        expect(invoiceSettledThroughStripe(invoice), `${label} in ${column}`).toBe(false);
        // And now not a cheque either.
        expect(
          memberTotalPaidCents({ payments: [], invoices: [invoice] }),
          `${label} in invoices.${column} was counted as cash in the door`,
        ).toBe(0);
        expect(memberInvoicesHeldBack([invoice]), `${label} in ${column}`).toEqual({
          count: 1,
          cents: 15000,
        });
      }
    }
  });

  it("does not drag down the real money beside it", () => {
    const total = memberTotalPaidCents({
      payments: [paidPayment({ stripe_session_id: REAL_ID_BY_PREFIX["cs_test_"] })],
      invoices: [
        paidInvoice({ amount_cents: 5000 }), // office cheque
        paidInvoice({ amount_cents: 8825, stripe_session_id: DEMO_SESSION }),
      ],
    });
    expect(total).toBe(20000);
  });

  it("is ignored entirely unless the invoice is marked paid", () => {
    // The refusal is about money that was CLAIMED, not money that is owed: an
    // unpaid or voided invoice contributes nothing either way, so it must not
    // show up in the held-back count the admin note prints.
    for (const status of ["unpaid", "void", "refunded", null]) {
      const invoice = paidInvoice({ status, stripe_session_id: DEMO_SESSION });
      expect(memberTotalPaidCents({ payments: [], invoices: [invoice] }), String(status)).toBe(0);
      expect(memberInvoicesHeldBack([invoice]), String(status)).toEqual({ count: 0, cents: 0 });
    }
  });

  it("agrees with the receipt rule on the SAME invoice, case for case", () => {
    // THE consistency requirement. /account/invoices prints the total and the
    // row side by side; counting money whose receipt the same page refuses is
    // one page giving two answers about one payment. Both read
    // `isFabricatedPayment`, so this holds by construction — asserted so it
    // keeps holding if either side is touched.
    const cases: InvoiceFigureRow[] = [
      paidInvoice(),
      paidInvoice({ stripe_payment_intent: "" }),
      ...Object.values(REAL_ID_BY_PREFIX).map((id) => paidInvoice({ stripe_session_id: id })),
      ...Object.values(REAL_ID_BY_PREFIX).map((id) => paidInvoice({ stripe_payment_intent: id })),
      ...FABRICATED.map(([, id]) => paidInvoice({ stripe_session_id: id })),
      ...FABRICATED.map(([, id]) => paidInvoice({ stripe_payment_intent: id })),
    ];
    for (const invoice of cases) {
      const refusedAReceipt = memberInvoiceReceiptRefused(invoice);
      const heldOutOfTheTotal = memberInvoicesHeldBack([invoice]).count === 1;
      expect(heldOutOfTheTotal, JSON.stringify(invoice)).toBe(refusedAReceipt);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. REFUNDS STILL NET OUT, unchanged.
// ═══════════════════════════════════════════════════════════════════════════

describe("refunds", () => {
  it("nets a partial refund off the total, cheque included", () => {
    const total = memberTotalPaidCents({
      payments: [
        paidPayment({ amount_refunded_cents: 2500, stripe_session_id: REAL_ID_BY_PREFIX["cs_live_"] }),
      ],
      invoices: [paidInvoice({ amount_cents: 5000 })],
    });
    expect(total).toBe(17500);
  });

  it("drops a fully refunded payment, whose status is no longer paid", () => {
    const total = memberTotalPaidCents({
      payments: [
        paidPayment({
          status: "refunded",
          amount_refunded_cents: 15000,
          stripe_session_id: REAL_ID_BY_PREFIX["pi_"],
        }),
      ],
      invoices: [],
    });
    expect(total).toBe(0);
  });

  it("matches computeRevenue's net exactly when there is no invoice to add", () => {
    const payments = [
      paidPayment({ amount_refunded_cents: 2500, stripe_session_id: REAL_ID_BY_PREFIX["ch_"] }),
      paidPayment({ amount_cents: 8825, stripe_session_id: DEMO_SESSION }),
      paidPayment({ amount_cents: 777 }), // no reference at all: unidentified
    ];
    expect(memberTotalPaidCents({ payments, invoices: [] })).toBe(computeRevenue(payments).netCents);
    expect(computeRevenue(payments).netCents).toBe(12500);
  });

  it("is zero for a member with no money on record", () => {
    expect(memberTotalPaidCents({ payments: [], invoices: [] })).toBe(0);
    expect(memberInvoicesHeldBack([])).toEqual({ count: 0, cents: 0 });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The rule is the SHARED one, and the admin surface says what it held back.
// ═══════════════════════════════════════════════════════════════════════════

function strings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) strings(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;
  const element = node as { props?: Record<string, unknown> };
  if (element.props) {
    for (const value of Object.values(element.props)) strings(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") strings(value, out, depth + 1);
  }
  return out;
}

const prose = (node: unknown): string => strings(node).join(" ").replace(/\s+/g, " ").trim();

const panelProse = (invoices: unknown[], payments: unknown[] = []): string =>
  prose(MemberInvoicesPanel({ invoices: invoices as never, payments: payments as never }));

describe("the rule is the shared one, not a fourth copy of the prefix list", () => {
  const figures = readFileSync(path.join(ROOT, "src/lib/figures.ts"), "utf8");

  it("decides the invoice case with isFabricatedPayment", () => {
    const fn = figures.slice(
      figures.indexOf("function invoiceReferenceCannotBeReal"),
      figures.indexOf("export function memberInvoicesHeldBack"),
    );
    expect(fn).toContain("isFabricatedPayment(invoice)");
  });

  it("writes no prefix literal into the total's own arithmetic", () => {
    // A hand-rolled list here is exactly how a rule ends up built on five of
    // the eight prefixes. The literals belong in REAL_STRIPE_ID_PREFIXES only.
    const start = figures.indexOf("function invoiceReferenceCannotBeReal(");
    const body = figures.slice(start, figures.indexOf("// ── Period helpers"));
    expect(start).toBeGreaterThan(0);
    for (const literal of ['"cs_live_"', '"cs_test_"', '"cs_demo_"', '"pi_"', '"ch_"']) {
      expect(body, `${literal} is hand-rolled into the total`).not.toContain(literal);
    }
  });
});

describe("the admin mirror says what Total paid held back", () => {
  const realPayment = {
    id: "pay-synth-1",
    member_id: "mem-synth-1",
    product_name: "Fixture product",
    amount_cents: 15000,
    amount_refunded_cents: null,
    status: "paid",
    created_at: "2026-11-01T17:00:00Z",
    stripe_session_id: REAL_ID_BY_PREFIX["ch_"],
    stripe_payment_intent: null,
    stripe_charge_id: null,
    stripe_event_id: null,
  };
  const invoice = (over: Record<string, unknown>) => ({
    id: "inv-synth-1",
    invoice_number: "INV-SYNTH-1",
    description: "Fixture invoice",
    amount_cents: 15000,
    status: "paid",
    paid_at: "2026-11-10T17:00:00Z",
    created_at: "2026-11-01T17:00:00Z",
    stripe_session_id: null,
    stripe_payment_intent: null,
    ...over,
  });

  it("says nothing when every row is accounted for (the harness is real)", () => {
    const out = panelProse([invoice({ stripe_session_id: REAL_ID_BY_PREFIX["cs_test_"] })], [realPayment]);
    expect(out).toContain("Total paid");
    expect(out).not.toContain("held out of this total");
  });

  it("names the amount and the count, rather than letting the total shrink in silence", () => {
    const out = panelProse([invoice({ stripe_session_id: DEMO_SESSION })], [realPayment]);
    expect(out).toContain("Also held out of this total: $150.00 across 1 invoice marked paid");
    expect(out).toContain("one Stripe could not have issued");
    expect(out).toContain("neither a payment taken through the portal nor an office cheque");
    // $150 of invoice is out; the $150 payment is still in.
    expect(out).toContain("$150.00");
  });

  it("pluralises, and totals the held-back amount", () => {
    const out = panelProse(
      [
        invoice({ id: "inv-synth-1", stripe_session_id: DEMO_SESSION }),
        invoice({ id: "inv-synth-2", amount_cents: 5000, stripe_payment_intent: DEMO_EVENT }),
      ],
      [realPayment],
    );
    expect(out).toContain("Also held out of this total: $200.00 across 2 invoices marked paid");
  });

  it("never says it held back the office cheque", () => {
    const out = panelProse([invoice({})], [realPayment]);
    expect(out).not.toContain("held out of this total");
  });
});
