import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  NON_PAYABLE_INVOICE_STATUSES,
  isInvoicePayable,
  isNonPayableInvoiceStatus,
  isPaidInvoiceStatus,
} from "@/lib/invoice-payability";

// ---------------------------------------------------------------------------
// Which invoices the portal may offer for payment.
//
// /api/stripe/invoice-checkout refused a Checkout session for a voided,
// cancelled or refunded invoice, but /account/invoices decided whether to
// render "Pay Now" from `status !== 'paid'` alone. So an invoice ABCAC had
// voided or already refunded showed the member a Pay Now button whose only
// possible outcome was the route's 409 and the alert "Could not start
// checkout." — a dead end on a bill they do not owe.
//
// One list now, read by the page, the route and the admin billing action, so
// what is offered and what is accepted cannot disagree.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

describe("isNonPayableInvoiceStatus", () => {
  it("covers every closed-out spelling this codebase writes or tolerates", () => {
    // "void" is what the admin member-detail control writes; the member status
    // chip also tolerates voided/canceled/cancelled; "refunded" is written by
    // the webhook's refund handler.
    for (const status of ["void", "voided", "canceled", "cancelled", "refunded"]) {
      expect(isNonPayableInvoiceStatus(status)).toBe(true);
    }
    expect([...NON_PAYABLE_INVOICE_STATUSES].sort()).toEqual(
      ["canceled", "cancelled", "refunded", "void", "voided"],
    );
  });

  it("ignores case and surrounding whitespace", () => {
    expect(isNonPayableInvoiceStatus(" VOID ")).toBe(true);
    expect(isNonPayableInvoiceStatus("Refunded")).toBe(true);
  });

  it("does not treat 'paid' as closed out — the two are reported differently", () => {
    // The route answers `already_paid` for one and `invoice_not_payable` for
    // the other, and the page shows a receipt rather than "closed by ABCAC".
    expect(isNonPayableInvoiceStatus("paid")).toBe(false);
    expect(isPaidInvoiceStatus("paid")).toBe(true);
  });

  it("says nothing is closed out for a missing status", () => {
    expect(isNonPayableInvoiceStatus(null)).toBe(false);
    expect(isNonPayableInvoiceStatus(undefined)).toBe(false);
    expect(isNonPayableInvoiceStatus(42)).toBe(false);
  });
});

describe("isInvoicePayable", () => {
  it("offers every shape of an open bill", () => {
    // `invoices.status` is free-text with DEFAULT 'unpaid', so a bill must stay
    // payable even under a status word this module has never met. A bill the
    // office issued must never become unpayable because of a spelling.
    for (const status of ["unpaid", "open", "overdue", "pending", "", null, undefined, "something_new"]) {
      expect(isInvoicePayable(status)).toBe(true);
    }
  });

  it("offers neither a paid invoice nor a closed-out one", () => {
    for (const status of ["paid", "void", "voided", "canceled", "cancelled", "refunded"]) {
      expect(isInvoicePayable(status)).toBe(false);
    }
  });
});

describe("the page, the route and the admin action read the same list", () => {
  it("/account/invoices gates the Pay Now button on isInvoicePayable", () => {
    const page = source("src/app/(portal)/account/invoices/page.tsx");
    expect(page).toContain('from "@/lib/invoice-payability"');
    expect(page).toContain("isInvoicePayable(inv.status)");
    // The old local list is gone, so it cannot drift from the route's.
    expect(page).not.toContain('["void", "voided", "canceled", "cancelled"]');
  });

  it("/api/stripe/invoice-checkout keeps no private copy of the list", () => {
    const route = source("src/app/api/stripe/invoice-checkout/route.ts");
    expect(route).toContain('from "@/lib/invoice-payability"');
    expect(route).not.toMatch(/const NON_PAYABLE_INVOICE_STATUSES\s*=/);
  });

  it("the admin billing action keeps no private copy either", () => {
    const action = source("src/app/(admin)/admin/members/[id]/billing-actions.ts");
    expect(action).toContain('from "@/lib/invoice-payability"');
    expect(action).not.toMatch(/const NON_PAYABLE_INVOICE_STATUSES\s*=/);
  });
});
