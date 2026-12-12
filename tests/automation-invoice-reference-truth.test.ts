// ABCAC — `mark_invoice_paid` re-validates the Stripe reference it stamps, and
// stops reporting a failed read as a missing invoice.
//
// ── Why the reference matters ───────────────────────────────────────────────
// Whatever `args.stripeSessionId` held went straight into
// `invoices.stripe_payment_intent`, and that column is how every money surface
// tells a payment Stripe collected from one the office marked by hand:
//
//   • `invoiceSettledThroughStripe` (lib/figures) — whether the invoice already
//     has a payment behind it, so counting it again would double-count;
//   • `adminInvoiceReceiptRefusal` (lib/admin-payment-provenance) and
//     `memberInvoiceReceiptRefused` — whether a BRANDED ABCAC RECEIPT may be
//     issued for it;
//   • the reference /admin/invoices prints beside the row.
//
// An id Stripe could not have issued — a seeded `cs_demo_…`, or free text from
// a staged action nobody re-checked — made the invoice read as settled through
// Stripe. A receipt asserting ABCAC collected money nobody collected is the one
// document that cannot be taken back.
//
// ── Why this is defence in depth, not a new rule ────────────────────────────
// `paymentReconciliationRule` already requires `isRealPayment` on the payments
// row before it stages this handler, so nothing the workflow sends today is
// refused. The executor re-checks at EXECUTE time for the same reason it
// re-checks the invoice status there (the `M1` comment in the registry): a
// staged action is executed later, by a dispatcher that does not re-run the
// rule, and a handler can be staged by anything that writes an action.
//
// The test is the one positive Stripe-id grammar in lib/figures
// (`isRealStripeReference`), NOT a `cs_demo_` blocklist — which is why a
// marker in any delimited position of an otherwise well-formed id is caught
// too.
//
// ── Both directions ─────────────────────────────────────────────────────────
// The hand-marked case must survive: an action carrying NO reference at all is
// the office cheque, real money with no Stripe object, and refusing it would
// stop staff recording a payment that really arrived. Pinned below.
//
// Sibling suites: tests/automation-workflows-batch3.test.ts (the executor's
// other branches), tests/automation-payment-provenance.test.ts (the rule's own
// provenance gate), tests/member-total-paid-provenance.test.ts.
//
// Every id and row below is synthetic. No real member data appears.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { makeClient, writesLand, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { REGISTRY } from "@/lib/automation/registry";
import { isRealStripeReference } from "@/lib/figures";
import { adminActionMessage } from "@/lib/admin-action-error";

function client(map: (t: string, op: Op) => QueryResult): FakeClient {
  return makeClient({ id: "admin" }, writesLand(map));
}

const UNPAID = { id: "inv-1", status: "unpaid", paid_at: null, stripe_payment_intent: null };

/** An unpaid invoice that reads cleanly. */
function unpaidClient(row: Record<string, unknown> = UNPAID): FakeClient {
  return client((t, op) => {
    if (t === "invoices" && op === "select") return { data: row };
    return { data: null };
  });
}

const dbError = {
  message: 'relation "public.invoices" does not exist',
  details: null,
  hint: null,
  code: "42P01",
};

// ═══════════════════════════════════════════════════════════════════════════
// 1. A FAILED READ IS NOT A MISSING INVOICE
// ═══════════════════════════════════════════════════════════════════════════

describe("an unreadable invoices row", () => {
  it("reports read_failed, not not_found", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: null, error: dbError };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(res).toMatchObject({ ok: false, error: "read_failed" });
  });

  it("writes nothing — the invoice is left exactly as it was", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: null, error: dbError };
      return { data: null };
    });
    await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("leaks no Postgres text into the result, which dispatch writes into the audit log", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: null, error: dbError };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(JSON.stringify(res)).not.toContain("does not exist");
    expect(JSON.stringify(res)).not.toContain("42P01");
  });

  it("TRUE DIRECTION: an invoice that genuinely does not exist is still not_found", async () => {
    const c = client(() => ({ data: null }));
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-missing" });
    expect(res).toMatchObject({ ok: false, error: "not_found" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE REFERENCE IT WOULD STAMP
// ═══════════════════════════════════════════════════════════════════════════

/** Values Stripe could not have issued. */
const UNISSUABLE = [
  "cs_demo_000111", // the seeded rows' own prefix
  "cs_123", // a placeholder: Stripe sessions are cs_live_/cs_test_
  "paid in cash", // free text from a staged action
  "pi_demo_7", // well-formed prefix, seeder's marker in a delimited position
  "evt_sample_9",
  "INV-204", // ABCAC's own invoice number, not a Stripe id
  "cs_live", // the prefix without its underscore and body
];

/** Values Stripe does issue, across the writers that produce them. */
const ISSUABLE = ["cs_live_a1b2c3", "cs_test_a1b2c3", "pi_3Abc123", "ch_3Abc123", "in_1Abc123"];

describe("a reference Stripe could not have issued", () => {
  it("is refused as bad_args, for every flavour of fake", async () => {
    for (const session of UNISSUABLE) {
      const res = await REGISTRY.mark_invoice_paid(unpaidClient().client, {
        invoiceId: "inv-1",
        stripeSessionId: session,
      });
      expect(res, session).toMatchObject({ ok: false, error: "bad_args" });
    }
  });

  it("and the invoice is NOT marked paid on its strength", async () => {
    for (const session of UNISSUABLE) {
      const c = unpaidClient();
      await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", stripeSessionId: session });
      expect(c.callsFor("invoices", "update"), session).toHaveLength(0);
    }
  });

  it("the fixtures above really are unissuable, by the shared rule", () => {
    for (const session of UNISSUABLE) {
      expect(isRealStripeReference(session), session).toBe(false);
    }
  });
});

describe("a reference Stripe does issue", () => {
  it("marks the invoice paid and stamps the reference", async () => {
    for (const session of ISSUABLE) {
      const c = unpaidClient();
      const res = await REGISTRY.mark_invoice_paid(c.client, {
        invoiceId: "inv-1",
        stripeSessionId: session,
      });
      expect(res.ok, session).toBe(true);
      const upd = c.callsFor("invoices", "update")[0];
      expect(upd.payload, session).toMatchObject({ status: "paid", stripe_payment_intent: session });
    }
  });

  it("the fixtures above really are issuable, by the shared rule", () => {
    for (const session of ISSUABLE) {
      expect(isRealStripeReference(session), session).toBe(true);
    }
  });
});

describe("the hand-marked payment still works — the case that must not be refused", () => {
  it("an action with NO reference marks the invoice paid, as it always did", async () => {
    const c = unpaidClient();
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(res.ok).toBe(true);
    const upd = c.callsFor("invoices", "update")[0];
    expect(upd.payload).toMatchObject({ status: "paid" });
    expect("stripe_payment_intent" in (upd.payload as Record<string, unknown>)).toBe(false);
  });

  it("an empty or blank reference is the same as none, not bad_args", async () => {
    for (const session of ["", "   "]) {
      const c = unpaidClient();
      const res = await REGISTRY.mark_invoice_paid(c.client, {
        invoiceId: "inv-1",
        stripeSessionId: session,
      });
      expect(res.ok, JSON.stringify(session)).toBe(true);
      expect(
        "stripe_payment_intent" in (c.callsFor("invoices", "update")[0].payload as Record<string, unknown>),
      ).toBe(false);
    }
  });

  it("an invoice that already carries a reference keeps it, and a fake one is still refused first", async () => {
    const withRef = { ...UNPAID, stripe_payment_intent: "pi_original" };
    const ok = unpaidClient(withRef);
    expect((await REGISTRY.mark_invoice_paid(ok.client, { invoiceId: "inv-1", stripeSessionId: "cs_test_new" })).ok).toBe(true);
    expect(
      "stripe_payment_intent" in (ok.callsFor("invoices", "update")[0].payload as Record<string, unknown>),
    ).toBe(false);

    // The validation runs on the staged value, before the "already has one"
    // branch — a run carrying a fabricated reference is refused rather than
    // quietly succeeding because the column happened to be occupied.
    const fake = unpaidClient(withRef);
    const res = await REGISTRY.mark_invoice_paid(fake.client, { invoiceId: "inv-1", stripeSessionId: "cs_demo_1" });
    expect(res).toMatchObject({ ok: false, error: "bad_args" });
    expect(fake.callsFor("invoices", "update")).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE OTHER BRANCHES ARE UNCHANGED
// ═══════════════════════════════════════════════════════════════════════════

describe("the executor's existing refusals still answer the same way", () => {
  it("a missing id is still missing_invoice_id, before any read", async () => {
    const c = client(() => ({ data: null }));
    expect((await REGISTRY.mark_invoice_paid(c.client, {})).error).toBe("missing_invoice_id");
    expect(c.callsFor("invoices", "select")).toHaveLength(0);
  });

  // The already-paid and refunded branches return BEFORE the reference check,
  // and should: both write nothing, so a fabricated reference never reaches
  // `stripe_payment_intent` on either path. Turning an already-paid invoice
  // into `bad_args` would only change the audit reason for a run that changes
  // nothing — and would make the executor non-idempotent, which is the whole
  // point of the `M1` re-validation above it.
  it("an already-paid invoice is still an ok no-op, and the staged reference is not stamped", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: { id: "inv-1", status: "paid" } };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", stripeSessionId: "cs_demo_1" });
    expect(res.ok).toBe(true);
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("a refunded invoice with a fabricated reference is state_moved and writes nothing", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: { id: "inv-1", status: "refunded" } };
      return { data: null };
    });
    expect((await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", stripeSessionId: "cs_demo_1" })).error).toBe("state_moved");
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("a refunded invoice is still state_moved", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: { id: "inv-1", status: "refunded" } };
      return { data: null };
    });
    expect((await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" })).error).toBe("state_moved");
  });

  it("the lost status race is still state_moved, not a reported success", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: UNPAID };
      if (t === "invoices" && op === "update") return { data: [] };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", stripeSessionId: "cs_test_1" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE SOURCE — asserted against comment-blanked text
// ═══════════════════════════════════════════════════════════════════════════

const SOURCE = blankComments(
  readFileSync(path.join(process.cwd(), "src/lib/automation/registry.ts"), "utf8"),
);

describe("the source uses the shared rule, not a local prefix list", () => {
  it("validates through isRealStripeReference", () => {
    expect(SOURCE).toContain("isRealStripeReference(session)");
  });

  it("writes no `cs_demo_` blocklist of its own", () => {
    expect(SOURCE).not.toContain("cs_demo");
  });

  it("binds the invoices read's error rather than dropping it", () => {
    expect(SOURCE).toContain("error: beforeError");
    expect(SOURCE).toContain('"read_failed"');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. WHAT STAFF ARE TOLD
// ═══════════════════════════════════════════════════════════════════════════
//
// `read_failed` is a new token, and dispatch hands these to
// `adminActionMessage`. tests/admin-action-token-copy.test.ts already requires
// a sentence for every token reachable from src/ — this pins what the sentence
// has to SAY, which that inventory check cannot.

describe("the sentence staff read when the database did not answer", () => {
  it("exists, so the run is not reported as a bare token", () => {
    expect(adminActionMessage("read_failed")).not.toContain("read_failed");
  });

  it("never claims the record is missing — nobody knows whether it is", () => {
    const text = adminActionMessage("read_failed").toLowerCase();
    for (const wrong of ["no longer there", "deleted", "does not exist", "was removed"]) {
      expect(text, wrong).not.toContain(wrong);
    }
  });

  it("says nothing was written, and is not the same sentence as not_found", () => {
    const text = adminActionMessage("read_failed");
    expect(text.toLowerCase()).toContain("nothing was written");
    expect(text).not.toBe(adminActionMessage("not_found"));
  });

  it("leaks no Postgres detail — the sentence is fixed copy, not the error", () => {
    const text = adminActionMessage("read_failed");
    expect(text).not.toContain("relation");
    expect(text).not.toMatch(/\b\d{5}\b/);
  });
});
