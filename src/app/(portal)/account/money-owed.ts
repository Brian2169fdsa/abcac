/**
 * WHAT A MEMBER STILL OWES — pure helpers for the dashboard's Action Items and
 * the Next Steps plan (src/lib/member-plan.ts). No I/O.
 *
 * "Unpaid" follows the same rule the Invoices & Receipts page uses for its
 * "amount due": an invoice that is not paid, not closed by staff, and not
 * refunded or disputed. Keep the two in step.
 */

export interface OpenInvoiceRow {
  id?: string | null;
  status?: string | null;
  amount_cents?: number | null;
}

const PAID = ["paid"];
/** Closed by staff — not owed. */
const VOID = ["void", "voided", "canceled", "cancelled"];
/** Paid once, then refunded or disputed — not payable again. */
const REVERSED = ["refunded", "partially_refunded", "disputed", "dispute_lost"];

/** True when the member still owes this invoice. */
export function isInvoiceUnpaid(invoice: OpenInvoiceRow | null | undefined): boolean {
  if (!invoice) return false;
  const status = (invoice.status ?? "").trim().toLowerCase();
  return !PAID.includes(status) && !VOID.includes(status) && !REVERSED.includes(status);
}

/** Count and total of the invoices the member still owes. */
export function summarizeUnpaidInvoices(invoices: readonly OpenInvoiceRow[] | null | undefined): {
  count: number;
  totalCents: number;
} {
  const unpaid = (invoices ?? []).filter(isInvoiceUnpaid);
  const totalCents = unpaid.reduce((sum, invoice) => {
    const cents = Number(invoice.amount_cents);
    return sum + (Number.isFinite(cents) && cents > 0 ? cents : 0);
  }, 0);
  return { count: unpaid.length, totalCents };
}

/** How many exam pre-registration requests are saved but not yet paid. */
export function examsAwaitingPayment(requests: readonly { status?: string | null }[] | null | undefined): number {
  return (requests ?? []).filter((request) => request?.status === "awaiting_payment").length;
}
