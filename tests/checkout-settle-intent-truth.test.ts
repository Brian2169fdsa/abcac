// ABCAC — settling an invoice through Stripe records the payment intent it has,
// and records nothing when there is none.
//
// ── The defect ─────────────────────────────────────────────────────────────
// `settleWorkflowRecord` wrote `stripe_payment_intent: String(target.paymentIntent ?? "")`.
// A Checkout session carries no payment intent when it is zero-amount, or when
// it is subscription-mode and the charge hangs off an invoice instead. In those
// cases the column received the EMPTY STRING: not a Stripe reference, and not
// "unknown" either, but a fabricated value in the column whose whole job is to
// name the payment.
//
// ── Why this is hygiene and NOT a live defect — measured, so nobody
//    re-escalates it ───────────────────────────────────────────────────────
// Provenance survived the empty string, because the same update stamps
// `stripe_session_id` with a real session id and `invoiceSettledThroughStripe`
// (lib/figures) is an OR over the two columns. So the invoice still read as
// settled through Stripe: no receipt was wrongly issued or wrongly refused, and
// no revenue figure was ever wrong because of this. The single reader of the
// column on its own — /admin/invoices' reference cell — uses `||`, so it
// skipped the empty string too. Both of those facts are pinned below, because
// they are the reason the severity is low and they are not obvious from the
// diff.
//
// The fix matters for what comes next: `stripe_payment_intent` cannot be made
// authoritative on its own while a Stripe-settled invoice may carry "" in it.
//
// ── Why it is NOT validated through isRealStripeReference ───────────────────
// Unlike the staged reference in `mark_invoice_paid`
// (tests/automation-invoice-reference-truth.test.ts), this value comes straight
// back from the Stripe API in the session object, so it is real by
// construction; a grammar check here would only refuse a prefix Stripe
// introduces later. The registry's value arrives on a staged action that a
// dispatcher executes later without re-running the rule that staged it, which
// is why that one is re-checked. The distinction is asserted below so the two
// sites are not "made consistent" by accident.
//
// Every id and row below is synthetic. No real member data appears.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Nothing may leave the test process.
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => {} }));

import { makeClient, writesLand, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { settleWorkflowRecord } from "@/lib/checkout-settle";
import { invoiceSettledThroughStripe } from "@/lib/figures";

const ROOT = path.join(__dirname, "..");

/** An unpaid invoice that reads cleanly, and whose update lands one row. */
function db(invoice: Record<string, unknown> = { id: "inv-1", status: "overdue" }): FakeClient {
  const map = (table: string, op: Op): QueryResult => {
    if (table === "invoices" && op === "select") return { data: invoice };
    return { data: null };
  };
  return makeClient({ id: "member-1" }, writesLand(map));
}

const BASE = {
  formType: "invoice" as const,
  linkedRecordType: "invoices",
  linkedRecordId: "inv-1",
  memberId: "member-1",
  sessionId: "cs_test_settle1",
};

/** The payload of the invoices UPDATE, as a plain record. */
function payload(client: FakeClient): Record<string, unknown> {
  const calls = client.callsFor("invoices", "update");
  expect(calls.length, "no invoices UPDATE was made").toBeGreaterThan(0);
  return calls[0].payload as Record<string, unknown>;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. NO INTENT — the column is left alone, not filled with ""
// ═══════════════════════════════════════════════════════════════════════════

describe("a session with no payment intent", () => {
  it("still marks the invoice paid — the money arrived", async () => {
    const c = db();
    const result = await settleWorkflowRecord(c.client, { ...BASE });
    expect(result.transitions).toEqual(["invoice_paid"]);
    expect(payload(c)).toMatchObject({ status: "paid" });
  });

  it("writes no stripe_payment_intent key at all", async () => {
    const c = db();
    await settleWorkflowRecord(c.client, { ...BASE });
    expect("stripe_payment_intent" in payload(c)).toBe(false);
  });

  it("never writes the empty string into it", async () => {
    // The whole defect in one assertion: absent is truthful, "" is invented.
    for (const intent of [undefined, null, "", "   "]) {
      const c = db();
      await settleWorkflowRecord(c.client, {
        ...BASE,
        ...(intent === undefined ? {} : { paymentIntent: intent as string }),
      });
      expect(payload(c).stripe_payment_intent, JSON.stringify(intent)).not.toBe("");
      expect("stripe_payment_intent" in payload(c), JSON.stringify(intent)).toBe(false);
    }
  });

  it("still records the session id, which is what carries the provenance", async () => {
    const c = db();
    await settleWorkflowRecord(c.client, { ...BASE });
    expect(payload(c)).toMatchObject({ stripe_session_id: "cs_test_settle1" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. AN INTENT — recorded, unchanged
// ═══════════════════════════════════════════════════════════════════════════

describe("a session that does carry a payment intent", () => {
  it("records it, so the fix does not quietly stop recording anything", async () => {
    const c = db();
    const result = await settleWorkflowRecord(c.client, { ...BASE, paymentIntent: "pi_3Abc123" });
    expect(result.transitions).toEqual(["invoice_paid"]);
    expect(payload(c)).toMatchObject({
      status: "paid",
      stripe_payment_intent: "pi_3Abc123",
      stripe_session_id: "cs_test_settle1",
    });
  });

  it("trims surrounding whitespace rather than storing it", async () => {
    const c = db();
    await settleWorkflowRecord(c.client, { ...BASE, paymentIntent: "  pi_3Abc123  " });
    expect(payload(c).stripe_payment_intent).toBe("pi_3Abc123");
  });

  it("does not apply a Stripe-id grammar check here — the value comes from Stripe itself", async () => {
    // Deliberate asymmetry with mark_invoice_paid, which DOES re-validate: see
    // this file's header. If a future change adds a grammar check here, this
    // test is the place to argue it, not a silent refusal in production.
    const c = db();
    const result = await settleWorkflowRecord(c.client, { ...BASE, paymentIntent: "pi_future_prefix" });
    expect(result.transitions).toEqual(["invoice_paid"]);
    expect(payload(c).stripe_payment_intent).toBe("pi_future_prefix");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. WHY THE OLD BEHAVIOUR WAS NOT A LIVE DEFECT
// ═══════════════════════════════════════════════════════════════════════════

describe("provenance comes from either column, which is why \"\" never showed", () => {
  it("an invoice with a real session id and NO intent still reads as settled through Stripe", () => {
    expect(
      invoiceSettledThroughStripe({
        stripe_session_id: "cs_test_settle1",
        stripe_payment_intent: null,
      } as Parameters<typeof invoiceSettledThroughStripe>[0]),
    ).toBe(true);
  });

  it("and did so even with the empty string the old code wrote", () => {
    expect(
      invoiceSettledThroughStripe({
        stripe_session_id: "cs_test_settle1",
        stripe_payment_intent: "",
      } as Parameters<typeof invoiceSettledThroughStripe>[0]),
    ).toBe(true);
  });

  it("but an empty string on its own is not a reference — the column is not authoritative alone", () => {
    // This is the claim the fix is for: without it, "settled through Stripe"
    // could never be answered from `stripe_payment_intent` by itself.
    expect(
      invoiceSettledThroughStripe({
        stripe_session_id: null,
        stripe_payment_intent: "",
      } as Parameters<typeof invoiceSettledThroughStripe>[0]),
    ).toBe(false);
  });

  it("/admin/invoices' reference cell falls through an empty value with ||, not ??", () => {
    // `||` treats "" as absent and prints the session id or the dash; `??`
    // would have printed an empty cell. Pinned because the severity of the old
    // behaviour depended on it.
    const page = blankComments(
      readFileSync(path.join(ROOT, "src/app/(admin)/admin/invoices/page.tsx"), "utf8"),
    );
    expect(page).toContain("inv.stripe_session_id || inv.stripe_payment_intent");
    expect(page).not.toContain("inv.stripe_session_id ?? inv.stripe_payment_intent");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE SOURCE
// ═══════════════════════════════════════════════════════════════════════════

describe("the source no longer coerces a missing intent to a string", () => {
  const SOURCE = blankComments(
    readFileSync(path.join(ROOT, "src/lib/checkout-settle.ts"), "utf8"),
  );

  it("contains no `String(... ?? \"\")` around the payment intent", () => {
    expect(SOURCE).not.toContain('String(target.paymentIntent ?? "")');
  });

  it("writes the column conditionally", () => {
    expect(SOURCE).toContain("if (settledIntent) invoicePatch.stripe_payment_intent = settledIntent;");
  });

  it("is the only place that writes invoices.stripe_payment_intent from a settlement", () => {
    const writes = SOURCE.match(/stripe_payment_intent/g) ?? [];
    expect(writes).toHaveLength(1);
  });
});
