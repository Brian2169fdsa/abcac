import { InvoicesStatusChip } from "@/components/account/invoices-status-chip";
import { formatDate as fmt } from "@/lib/format";
import {
  computeRevenue,
  invoicesOutstandingCents,
  memberInvoicesHeldBack,
  memberTotalPaidCents,
} from "@/lib/figures";
import { adminExclusionNote, adminPaymentFlag } from "@/lib/admin-payment-provenance";
import { PaymentProvenanceBadge } from "@/components/admin/payment-provenance-badge";

/**
 * ADMIN MIRROR — the member's Invoices & Payments as they see them on
 * /account/invoices, but read-only (no pay / receipt actions). Lets an admin
 * view the client's billing experience from the member detail page.
 *
 * Data shapes mirror src/app/(portal)/account/invoices/page.tsx.
 *
 * The two money tiles come from src/lib/figures.ts rather than being added up
 * here. "Total paid" used to be `paid invoices + paid payments`, which counted
 * every invoice the member settled through the portal TWICE (the Stripe webhook
 * writes both rows), included the seeded `cs_demo_*` fabrications, and ignored
 * refunds. "Amount due" used to be every invoice that was not paid, so a voided
 * or refunded invoice was still shown as owed.
 *
 * WHERE THE MIRROR DELIBERATELY STOPS MIRRORING. #205 taught
 * /account/invoices to omit fabricated rows from the member's list, so this
 * panel is no longer a pixel mirror: it keeps every row and labels the ones the
 * member is not shown, because staff are the people who get a seeded row
 * deleted and they cannot clear what they cannot see. The divergence is
 * printed on the panel rather than left for someone to discover by comparing
 * two screens. THE rule is stated once in
 * src/lib/admin-payment-provenance.ts.
 *
 * SAME OBLIGATION, INVOICE SIDE. "Total paid" also holds out a paid invoice
 * whose Stripe reference is one Stripe could not have issued: it is neither a
 * portal payment (whose `payments` row is already counted) nor an office cheque
 * (which carries no reference at all), so counting it would put money nothing
 * shows arrived under a tile labelled "money received". The note beside the
 * tiles says so, for the same reason it says what the payments side left out —
 * a total that merely got smaller is the failure direction nobody notices. The
 * count and the amount come from `memberInvoicesHeldBack`, the same rule and
 * the same status test as the total itself. No current write path produces such
 * an invoice (the fabricated rows the owner keeps are in `payments`), so this
 * is a guard, not a live correction.
 */

export interface MemberInvoice {
  id: string;
  invoice_number: string | null;
  description: string | null;
  amount_cents: number | null;
  status: string | null;
  paid_at: string | null;
  created_at: string | null;
  /** Present when the member paid this invoice through the portal (migration 068). */
  stripe_session_id?: string | null;
  stripe_payment_intent?: string | null;
}

export interface MemberPayment {
  id: string;
  product_name: string | null;
  amount_cents: number | null;
  amount_refunded_cents?: number | null;
  status: string | null;
  created_at: string | null;
  stripe_session_id?: string | null;
  stripe_payment_intent?: string | null;
  stripe_charge_id?: string | null;
  stripe_event_id?: string | null;
}

function money(c: number | null | undefined) {
  return "$" + ((c ?? 0) / 100).toFixed(2);
}
function isPaid(status: string | null) {
  return status === "paid" || status === "succeeded";
}

export function MemberInvoicesPanel({
  invoices,
  payments,
}: {
  invoices: MemberInvoice[];
  payments: MemberPayment[];
}) {
  // "Open" has to mean the same thing as the money beside it: `unpaid`. It used
  // to be "not paid", which counted a voided or refunded invoice as owed.
  const openInvoices = invoices.filter((inv) => inv.status === "unpaid");
  const amountDue = invoicesOutstandingCents(invoices);
  const totalPaid = memberTotalPaidCents({ payments, invoices });
  // What "Total paid" left out. `memberTotalPaidCents` runs the payments through
  // `computeRevenue`, so this reads the exclusions out of the same call rather
  // than re-deriving them.
  const exclusionNote = adminExclusionNote(computeRevenue(payments));
  const hiddenFromMember = payments.filter(
    (p) => adminPaymentFlag(p)?.provenance === "fabricated",
  ).length;
  // And what it left out on the INVOICES side. A paid invoice whose reference
  // no provider could have issued is neither Stripe-settled nor an office
  // cheque, so `memberTotalPaidCents` counts nothing for it — and a total that
  // merely got smaller, with nothing said, is the failure direction nobody
  // notices. Same predicate and same `status` test as the total, so the words
  // and the number come from one rule. Nothing in production reaches this yet:
  // the fabricated rows the owner keeps are in `payments`, not `invoices`.
  const invoicesHeldBack = memberInvoicesHeldBack(invoices);

  return (
    <div className="space-y-6">
      {/* Summary stat tiles — same three the member sees. */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Amount due</div>
          <div className="mt-1 font-display text-2xl font-bold text-brand">{money(amountDue)}</div>
          <div className="mt-1 text-sm text-muted">
            {openInvoices.length} open invoice{openInvoices.length !== 1 ? "s" : ""}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Total paid</div>
          <div className="mt-1 font-display text-2xl font-bold text-brand">{money(totalPaid)}</div>
          <div className="mt-1 text-sm text-muted">money received, net of refunds</div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Invoices on file</div>
          <div className="mt-1 font-display text-2xl font-bold text-brand">{invoices.length}</div>
          <div className="mt-1 text-sm text-muted">
            {payments.length} payment{payments.length !== 1 ? "s" : ""} recorded
          </div>
        </div>
      </div>

      {/* Said here, beside the tiles, because "Total paid" is the number an
          admin quotes to a member on the phone. */}
      {(exclusionNote || invoicesHeldBack.count > 0) && (
        <p className="rounded-xl border border-accent/30 bg-accent/[0.04] px-4 py-3 text-xs font-semibold leading-5 text-accent">
          {exclusionNote}
          {hiddenFromMember > 0 && (
            <>
              {" "}
              {hiddenFromMember} of them {hiddenFromMember === 1 ? "is" : "are"}{" "}
              seeded and the member does not see {hiddenFromMember === 1 ? "it" : "them"} on
              their own Invoices page, so their row count is lower than the one above.
            </>
          )}
          {invoicesHeldBack.count > 0 && (
            <>
              {" "}
              {`Also held out of this total: ${money(invoicesHeldBack.cents)} across ` +
                `${invoicesHeldBack.count} invoice${invoicesHeldBack.count === 1 ? "" : "s"} ` +
                "marked paid whose Stripe reference is one Stripe could not have issued, so " +
                "nothing shows the money arrived — neither a payment taken through the portal " +
                "nor an office cheque. Find the payment in Stripe, or correct the invoice."}
            </>
          )}
        </p>
      )}

      {/* Invoices */}
      {invoices.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-bg px-5 py-10 text-center text-sm text-muted">
          No invoices yet. Any charges issued by ABCAC will appear here for the member to pay.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Invoice #</th>
                <th className="px-5 py-3">Description</th>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Amount</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Paid</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => (
                <tr key={inv.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3 font-semibold text-ink">{inv.invoice_number ?? "—"}</td>
                  <td className="px-5 py-3 text-muted">{inv.description ?? "—"}</td>
                  <td className="px-5 py-3 text-muted">{fmt(inv.created_at)}</td>
                  <td className="px-5 py-3 font-semibold text-ink">{money(inv.amount_cents)}</td>
                  <td className="px-5 py-3">
                    <InvoicesStatusChip status={inv.status} />
                  </td>
                  <td className="px-5 py-3 text-muted">{isPaid(inv.status) ? fmt(inv.paid_at ?? inv.created_at) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Payments (only when present, matching the member page) */}
      {payments.length > 0 && (
        <div>
          <div className="mb-2 text-sm font-semibold text-ink">Payments</div>
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-5 py-3">Description</th>
                  <th className="px-5 py-3">Date</th>
                  <th className="px-5 py-3">Amount</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Provenance</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3 font-semibold text-ink">{p.product_name ?? "Payment"}</td>
                    <td className="px-5 py-3 text-muted">{fmt(p.created_at)}</td>
                    <td className="px-5 py-3 font-semibold text-ink">{money(p.amount_cents)}</td>
                    <td className="px-5 py-3">
                      <InvoicesStatusChip status={p.status} />
                    </td>
                    <td className="px-5 py-3 text-xs text-muted">
                      {adminPaymentFlag(p) ? <PaymentProvenanceBadge row={p} /> : "Stripe"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
