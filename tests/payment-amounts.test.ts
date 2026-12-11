import { describe, expect, it } from "vitest";
import {
  invoiceSettledByPayment,
  invoicesNotOnPayments,
  isFailedLaterPaid,
  isReversedStatus,
  normalizePaymentStatus,
  paymentAmounts,
  settledReferences,
  sumPaymentAmounts,
} from "@/lib/payment-amounts";
import { FAILED_LATER_PAID, paymentStatusDisplay, paymentStatusLabel } from "@/lib/payment-status";

const GREY = "bg-line text-muted";

describe("paymentAmounts — one rule per status", () => {
  it("paid: the whole amount is revenue", () => {
    expect(paymentAmounts({ amount_cents: 15000, status: "paid", refunded_cents: 0 })).toEqual({
      bucket: "collected",
      grossCents: 15000,
      refundedCents: 0,
      netCents: 15000,
      collectedCents: 15000,
      inDisputeCents: 0,
      disputeLostCents: 0,
      countsAsRevenue: true,
    });
  });

  it("paid with no refunded_cents column (null / undefined / missing) is still the whole amount", () => {
    for (const refunded_cents of [null, undefined]) {
      const a = paymentAmounts({ amount_cents: 15000, status: "paid", refunded_cents });
      expect(a.refundedCents).toBe(0);
      expect(a.collectedCents).toBe(15000);
    }
    expect(paymentAmounts({ amount_cents: 15000, status: "paid" }).collectedCents).toBe(15000);
  });

  it("an offline payment is an ordinary paid row and counts in full", () => {
    // No Stripe reference, extra columns the helper has never heard of.
    const row = { amount_cents: 7500, status: "paid", stripe_session_id: null, method: "check", check_number: "1042" };
    expect(paymentAmounts(row)).toMatchObject({ collectedCents: 7500, countsAsRevenue: true });
  });

  it("legacy spellings succeeded / completed count like paid", () => {
    expect(paymentAmounts({ amount_cents: 100, status: "succeeded" }).collectedCents).toBe(100);
    expect(paymentAmounts({ amount_cents: 100, status: "completed" }).collectedCents).toBe(100);
  });

  it("partially_refunded: revenue is the amount minus what went back", () => {
    expect(paymentAmounts({ amount_cents: 15000, status: "partially_refunded", refunded_cents: 5000 })).toEqual({
      bucket: "collected",
      grossCents: 15000,
      refundedCents: 5000,
      netCents: 10000,
      collectedCents: 10000,
      inDisputeCents: 0,
      disputeLostCents: 0,
      countsAsRevenue: true,
    });
  });

  it("a refund larger than the amount clamps: net 0, never negative", () => {
    const a = paymentAmounts({ amount_cents: 15000, status: "partially_refunded", refunded_cents: 20000 });
    expect(a.refundedCents).toBe(15000);
    expect(a.netCents).toBe(0);
    expect(a.collectedCents).toBe(0);
  });

  it("a negative or non-numeric refunded_cents is treated as no refund", () => {
    expect(paymentAmounts({ amount_cents: 15000, status: "partially_refunded", refunded_cents: -500 }).collectedCents).toBe(15000);
    expect(paymentAmounts({ amount_cents: 15000, status: "partially_refunded", refunded_cents: "5000" }).collectedCents).toBe(15000);
    expect(paymentAmounts({ amount_cents: 15000, status: "partially_refunded", refunded_cents: NaN }).collectedCents).toBe(15000);
  });

  it("refunded: no revenue, the whole amount is refunded — even when refunded_cents is missing or short", () => {
    for (const refunded_cents of [15000, 0, null, undefined, 4000]) {
      expect(paymentAmounts({ amount_cents: 15000, status: "refunded", refunded_cents })).toEqual({
        bucket: "refunded",
        grossCents: 15000,
        refundedCents: 15000,
        netCents: 0,
        collectedCents: 0,
        inDisputeCents: 0,
        disputeLostCents: 0,
        countsAsRevenue: false,
      });
    }
  });

  it("disputed: not revenue; the unrefunded part is shown as in dispute", () => {
    expect(paymentAmounts({ amount_cents: 15000, status: "disputed", refunded_cents: 0 })).toMatchObject({
      bucket: "disputed",
      collectedCents: 0,
      inDisputeCents: 15000,
      disputeLostCents: 0,
      countsAsRevenue: false,
    });
    // Partly refunded before the chargeback: only the rest is in dispute.
    expect(paymentAmounts({ amount_cents: 15000, status: "disputed", refunded_cents: 5000 })).toMatchObject({
      refundedCents: 5000,
      inDisputeCents: 10000,
      collectedCents: 0,
    });
  });

  it("dispute_lost: not revenue; the unrefunded part is lost", () => {
    expect(paymentAmounts({ amount_cents: 15000, status: "dispute_lost", refunded_cents: 5000 })).toMatchObject({
      bucket: "dispute_lost",
      refundedCents: 5000,
      collectedCents: 0,
      inDisputeCents: 0,
      disputeLostCents: 10000,
      countsAsRevenue: false,
    });
  });

  it.each(["failed", "subscription_cancelled", "unpaid", "void", "cancelled", "pending", "something_new", "", null, undefined])(
    "%s: no money arrived, everything is 0",
    (status) => {
      expect(paymentAmounts({ amount_cents: 15000, status, refunded_cents: 0 })).toEqual({
        bucket: "none",
        grossCents: 0,
        refundedCents: 0,
        netCents: 0,
        collectedCents: 0,
        inDisputeCents: 0,
        disputeLostCents: 0,
        countsAsRevenue: false,
      });
    },
  );

  it("tolerates a missing row, a null / negative / non-numeric amount", () => {
    expect(paymentAmounts(null).collectedCents).toBe(0);
    expect(paymentAmounts(undefined).countsAsRevenue).toBe(false);
    expect(paymentAmounts({ amount_cents: null, status: "paid" }).collectedCents).toBe(0);
    expect(paymentAmounts({ amount_cents: -100, status: "paid" }).collectedCents).toBe(0);
    expect(paymentAmounts({ amount_cents: "15000", status: "paid" }).collectedCents).toBe(0);
  });

  it("reads statuses case- and space-insensitively", () => {
    expect(normalizePaymentStatus(" Partially Refunded ")).toBe("partially_refunded");
    expect(paymentAmounts({ amount_cents: 1000, status: "Partially refunded", refunded_cents: 400 }).collectedCents).toBe(600);
  });
});

describe("sumPaymentAmounts", () => {
  it("adds a mixed ledger: net revenue, refunds, disputes — failed rows add nothing", () => {
    const totals = sumPaymentAmounts([
      { amount_cents: 15000, status: "paid", refunded_cents: 0 },
      { amount_cents: 15000, status: "partially_refunded", refunded_cents: 5000 },
      { amount_cents: 20000, status: "refunded", refunded_cents: 20000 },
      { amount_cents: 7000, status: "disputed", refunded_cents: 0 },
      { amount_cents: 3000, status: "dispute_lost", refunded_cents: 0 },
      { amount_cents: 12500, status: "failed" },
      { amount_cents: 0, status: "subscription_cancelled" },
    ]);
    expect(totals).toEqual({
      count: 2,
      grossCents: 60000,
      refundedCents: 25000,
      collectedCents: 25000,
      inDisputeCents: 7000,
      disputeLostCents: 3000,
    });
  });

  it("a failed renewal followed by a paid retry counts once", () => {
    const totals = sumPaymentAmounts([
      { amount_cents: 12500, status: "failed", stripe_session_id: "in_1" },
      { amount_cents: 12500, status: "paid", stripe_session_id: "in_1" },
    ]);
    expect(totals.collectedCents).toBe(12500);
    expect(totals.count).toBe(1);
  });

  it("is all zeros for an empty list", () => {
    expect(sumPaymentAmounts([])).toEqual({ count: 0, grossCents: 0, refundedCents: 0, collectedCents: 0, inDisputeCents: 0, disputeLostCents: 0 });
  });
});

describe("isReversedStatus / invoiceSettledByPayment", () => {
  it("is true only for the statuses the webhook writes after a refund or dispute", () => {
    for (const s of ["refunded", "partially_refunded", "disputed", "dispute_lost"]) expect(isReversedStatus(s)).toBe(true);
    for (const s of ["paid", "unpaid", "void", "failed", "subscription_cancelled", "", null, undefined]) expect(isReversedStatus(s)).toBe(false);
  });

  it("an invoice with a Stripe reference is already counted on its payments row", () => {
    expect(invoiceSettledByPayment({ stripe_payment_intent: "pi_123" })).toBe(true);
    expect(invoiceSettledByPayment({ stripe_payment_intent: "cs_test_abc" })).toBe(true);
    expect(invoiceSettledByPayment({ stripe_payment_intent: "" })).toBe(false);
    expect(invoiceSettledByPayment({ stripe_payment_intent: "  " })).toBe(false);
    expect(invoiceSettledByPayment({ stripe_payment_intent: null })).toBe(false);
    expect(invoiceSettledByPayment({})).toBe(false);
    expect(invoiceSettledByPayment(null)).toBe(false);
  });
});

describe("invoicesNotOnPayments — no money counted twice", () => {
  const invoices = [
    { id: "inv-stripe", status: "paid", amount_cents: 15000, stripe_payment_intent: "pi_1" },
    { id: "inv-offline", status: "paid", amount_cents: 9000, stripe_payment_intent: null },
    { id: "inv-manual", status: "paid", amount_cents: 4000, stripe_payment_intent: null },
    { id: "inv-open", status: "unpaid", amount_cents: 2000 },
  ];
  const payments = [
    { status: "paid", amount_cents: 15000, stripe_event_id: "evt_1" },
    { status: "paid", amount_cents: 9000, stripe_event_id: "offline:invoice:inv-offline" },
    // An offline payment for something that is not an invoice must not hide one.
    { status: "paid", amount_cents: 500, stripe_event_id: "offline:application:inv-manual" },
    { status: "paid", amount_cents: 100, stripe_event_id: null },
  ];

  it("keeps only invoices with no payments row behind them", () => {
    expect(invoicesNotOnPayments(invoices, payments).map((i) => i.id)).toEqual(["inv-manual", "inv-open"]);
  });

  it("payments + the remaining invoices add up to the money actually received", () => {
    const totals = sumPaymentAmounts([...payments, ...invoicesNotOnPayments(invoices, payments)]);
    expect(totals.collectedCents).toBe(15000 + 9000 + 500 + 100 + 4000);
  });

  it("with no payments at all every unreferenced invoice is kept", () => {
    expect(invoicesNotOnPayments(invoices, []).map((i) => i.id)).toEqual(["inv-offline", "inv-manual", "inv-open"]);
  });
});

describe("failed renewal that Stripe later collected", () => {
  const rows = [
    { status: "failed", stripe_session_id: "in_retry_ok" },
    { status: "paid", stripe_session_id: "in_retry_ok" },
    { status: "failed", stripe_session_id: "in_never_paid" },
    { status: "failed", stripe_session_id: "in_paid_then_refunded" },
    { status: "refunded", stripe_session_id: "in_paid_then_refunded" },
    { status: "subscription_cancelled", stripe_session_id: "sub_1" },
    { status: "failed", stripe_session_id: null },
  ];
  const settled = settledReferences(rows);

  it("collects the Stripe references that were paid at some point", () => {
    expect(Array.from(settled).sort()).toEqual(["in_paid_then_refunded", "in_retry_ok"]);
  });

  it("flags only the failed row whose reference was paid", () => {
    expect(rows.map((r) => isFailedLaterPaid(r, settled))).toEqual([true, false, false, true, false, false, false]);
  });
});

describe("paymentStatusDisplay — shared labels and colours", () => {
  it.each([
    ["paid", "Paid", "bg-green-100 text-green-800"],
    ["succeeded", "Paid", "bg-green-100 text-green-800"],
    ["unpaid", "Unpaid", "bg-amber-100 text-amber-800"],
    ["open", "Open", "bg-amber-100 text-amber-800"],
    ["overdue", "Overdue", "bg-red-100 text-red-700"],
    ["partially_refunded", "Partially refunded", "bg-purple-100 text-purple-800"],
    ["refunded", "Refunded", "bg-purple-100 text-purple-800"],
    ["disputed", "In dispute", "bg-orange-100 text-orange-800"],
    ["dispute_lost", "Dispute lost", "bg-red-100 text-red-700"],
    ["failed", "Failed", "bg-red-100 text-red-700"],
    [FAILED_LATER_PAID, "Failed — later paid", GREY],
    ["subscription_cancelled", "Subscription cancelled", GREY],
    ["void", "Void", GREY],
  ])("%s → %s", (status, label, tone) => {
    expect(paymentStatusDisplay(status)).toEqual({ label, tone });
  });

  it("no status the webhook writes is left in the grey fallback or shown with an underscore", () => {
    for (const s of ["paid", "partially_refunded", "refunded", "disputed", "dispute_lost", "failed", "subscription_cancelled"]) {
      expect(paymentStatusLabel(s)).not.toContain("_");
    }
    for (const s of ["partially_refunded", "refunded", "disputed", "dispute_lost", "failed"]) {
      expect(paymentStatusDisplay(s).tone).not.toBe(GREY);
    }
  });

  it("accepts the spaced form the member Invoices page passes in", () => {
    expect(paymentStatusDisplay("partially refunded")).toEqual(paymentStatusDisplay("partially_refunded"));
    expect(paymentStatusDisplay("dispute lost").label).toBe("Dispute lost");
  });

  it("falls back to readable words in grey for an unknown status, and to the given default for none", () => {
    expect(paymentStatusDisplay("awaiting_bank_transfer")).toEqual({ label: "Awaiting bank transfer", tone: GREY });
    expect(paymentStatusDisplay(null, "open").label).toBe("Open");
    expect(paymentStatusDisplay(undefined).label).toBe("Unknown");
  });
});
