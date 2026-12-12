import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { PayInvoiceButton } from "@/components/pay-invoice-button";
import { ReceiptDownload } from "@/components/receipt-download";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { InvoicesStatusChip } from "@/components/account/invoices-status-chip";
import { isInvoicePayable, isNonPayableInvoiceStatus } from "@/lib/invoice-payability";
import { formatDate as fmt } from "@/lib/format";
import { memberTotalPaidCents } from "@/lib/figures";
import { memberVisiblePayments } from "@/lib/member-payment-visibility";
import { memberInvoiceReceiptRefusal } from "@/lib/member-invoice-receipt";

export const metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

interface Invoice {
  id: string; invoice_number: string | null; description: string | null;
  amount_cents: number | null; status: string | null; paid_at: string | null; created_at: string | null;
  /** Set when the member paid this invoice through the portal (migration 068). */
  stripe_session_id?: string | null; stripe_payment_intent?: string | null;
}
interface Payment {
  id: string; product_name: string | null; amount_cents: number | null;
  amount_refunded_cents: number | null;
  status: string | null; created_at: string | null; mode: string | null;
  /** The four id columns the provenance rule reads — see the select below. */
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  stripe_charge_id: string | null;
  stripe_event_id: string | null;
}
function money(c: number | null) { return "$" + ((c ?? 0) / 100).toFixed(2); }
function isPaid(status: string | null) { return status === "paid"; }
/**
 * Closed by staff — not owed and not payable. Read from the SAME list
 * /api/stripe/invoice-checkout refuses (src/lib/invoice-payability.ts), so the
 * page never offers a Pay Now button the route will answer 409 to. It missed
 * "refunded" before, and it only used this for the "amount due" total: a
 * voided or refunded invoice still rendered a working-looking Pay Now button
 * whose only possible outcome was "Could not start checkout."
 */
function isVoid(status: string | null) {
  return isNonPayableInvoiceStatus(status);
}

/**
 * Whether this invoice may be offered a receipt, and the plain sentence to
 * print instead when it may not.
 *
 * TWO conditions, and the second one was missing. `isPaid` says the invoice is
 * closed out; it says nothing about whether money ever arrived. The Payments
 * table below has been provenance-filtered since #205 — `memberVisiblePayments`
 * means a fabricated row never reaches its receipt control — but this table was
 * gated on the status column alone, so a paid invoice carrying a reference no
 * payment provider could have issued handed the member a printable, branded
 * ABCAC document stamped PAID for money nobody collected.
 *
 * The test is THE shared provenance rule (src/lib/member-invoice-receipt.ts →
 * `isFabricatedPayment` in src/lib/figures.ts), not a prefix match written
 * here. An invoice with no reference at all is NOT refused: that is the office
 * cheque staff recorded by hand, real money this page already counts in "Total
 * paid", and withholding its receipt would take a member's only proof of
 * payment away from them.
 */
function receiptState(inv: Invoice): { offer: boolean; refusal: string | null } {
  // The status half is left exactly as it was, so this adds one refusal and
  // widens nothing. An unpaid invoice gets no receipt AND no refusal: the
  // refusal is about money that was claimed, not money that is owed.
  if (!isPaid(inv.status)) return { offer: false, refusal: null };
  const refusal = memberInvoiceReceiptRefusal(inv);
  return { offer: refusal === null, refusal };
}

export default async function InvoicesPage({ searchParams }: { searchParams?: { paid?: string } }) {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const justPaid = searchParams?.paid === "1";

  const [
    { data: invData, error: invError },
    { data: payData, error: payError },
    { data: profData, error: profError },
  ] = await Promise.all([
    supabase.from("invoices").select("*").eq("member_id", __authUserId).order("created_at", { ascending: false }),
    // amount_refunded_cents is selected so "Total paid" can be net of a partial
    // refund (migration 057) rather than showing the member the gross charge.
    //
    // All FOUR stripe_* id columns are named, written out literally, because
    // `paymentProvenance` reads all four and a column missing from the row is
    // indistinguishable from a column that is null — selecting only
    // stripe_session_id made a row identified solely by its charge id or event
    // id read as "unidentified" and drop out of "Total paid". They exist:
    // stripe_session_id / stripe_event_id from migration 004, and
    // stripe_payment_intent / stripe_charge_id from 057, which production has
    // applied. (Naming one that did NOT exist would 400 the WHOLE select.)
    supabase.from("payments").select("id,product_name,amount_cents,amount_refunded_cents,status,created_at,mode,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id").eq("member_id", __authUserId).order("created_at", { ascending: false }),
    supabase.from("profiles").select("first_name,last_name,email").eq("id", __authUserId).maybeSingle(),
  ]);

  // A failed read must never render as "No invoices yet" or as a $0.00 total:
  // a member who reads either concludes ABCAC has no record of the money they
  // sent, and the next thing they do is pay again or email staff. Say the
  // figures could not be loaded, in one plain sentence, and never show the
  // Postgres text. Same convention as /account/renewals and /account/documents.
  const loadError =
    invError || payError || profError
      ? logAndMask(
          "account/invoices:load",
          invError ?? payError ?? profError,
          MEMBER_LOAD_ERROR,
        )
      : null;

  const invoices = (invData as Invoice[]) ?? [];
  // The "Total paid" tile below was already safe (memberTotalPaidCents runs
  // every row through the provenance rule), but the Payments TABLE, the
  // "N payments recorded" count and the subscription banner all read the raw
  // list — so a seeded fabrication sitting against this member's id rendered
  // as one of their payments, complete with a downloadable receipt. One filter
  // for all four. See src/lib/member-payment-visibility.ts.
  const payments = memberVisiblePayments((payData as Payment[]) ?? []);
  const prof = (profData as { first_name: string | null; last_name: string | null; email: string | null } | null) ?? null;
  const billedTo = prof
    ? ([prof.first_name, prof.last_name].filter(Boolean).join(" ") || prof.email || "")
    : "";

  // A recurring product on file (Certification Sync, annual CEU-provider fee)
  // means the member has a Stripe subscription to manage — surface the
  // Billing Portal so they can update the card, view invoices, or cancel.
  const hasSubscription = payments.some((p) => p.mode === "subscription");
  const openInvoices = invoices.filter((inv) => !isPaid(inv.status) && !isVoid(inv.status));
  const amountDue = openInvoices.reduce((s, inv) => s + (inv.amount_cents ?? 0), 0);
  // ONE definition, shared with the admin mirror of this page
  // (src/lib/figures.ts memberTotalPaidCents). This used to be
  // `paid invoices + paid payments`, which showed a member $300 for the one
  // $150 invoice they settled through the portal — the Stripe webhook writes
  // BOTH rows — and counted any seeded demo row sitting against their account.
  const totalPaid = memberTotalPaidCents({ payments, invoices });

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Invoices & Receipts" intro="View and pay invoices issued by ABCAC, and download receipts for completed payments." />
      <Section compact>
        {loadError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} The totals and the lists below are incomplete while that is true — do not
            treat them as a statement of what you owe or have paid.
          </div>
        )}
        {hasSubscription && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/15 bg-brand/[0.04] p-4">
            <p className="text-sm text-ink">
              Manage the card on file, view Stripe&apos;s billing history, or cancel a recurring subscription
              (Certification Sync, or the annual CEU-provider credential fee).
            </p>
            <a href="/api/stripe/portal" className="shrink-0 rounded-lg border border-brand px-4 py-2 text-sm font-semibold text-brand hover:bg-brand/10">
              Manage billing &amp; subscriptions
            </a>
          </div>
        )}
        {justPaid && (
          <div role="status" className="mb-6 rounded-xl border border-success/40 bg-success/5 p-4 text-sm text-success">
            Thank you — your payment was received. It can take a moment for the invoice below to show as paid; refresh if it still shows open.
          </div>
        )}
        {/* Summary stat tiles */}
        <div className="mb-6 grid gap-5 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Amount due</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{money(amountDue)}</div>
            <div className="mt-2 text-sm text-muted">{openInvoices.length} open invoice{openInvoices.length !== 1 ? "s" : ""}</div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Total paid</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{money(totalPaid)}</div>
            <div className="mt-2 text-sm text-muted">money received, net of refunds</div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Invoices on file</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{invoices.length}</div>
            <div className="mt-2 text-sm text-muted">{payments.length} payment{payments.length !== 1 ? "s" : ""} recorded</div>
          </div>
        </div>

        <h2 className="mb-3 font-display text-lg font-bold text-ink">Invoices</h2>
        {invoices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-bg px-5 py-10 text-center text-sm text-muted">
            {loadError
              ? "Your invoices could not be loaded just now, so none are listed here. This is not a statement that you have no invoices."
              : "No invoices yet. Any charges issued by ABCAC will appear here for payment and receipts."}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3">Invoice #</th><th className="px-4 py-3">Description</th><th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Amount</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => {
                  const receipt = receiptState(inv);
                  return (
                  <tr key={inv.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 font-semibold text-ink">{inv.invoice_number ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{inv.description ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{fmt(inv.created_at)}</td>
                    <td className="px-4 py-3 font-semibold text-ink">{money(inv.amount_cents)}</td>
                    <td className="px-4 py-3"><InvoicesStatusChip status={inv.status} /></td>
                    <td className="px-4 py-3">
                      {receipt.offer ? (
                        <div className="flex items-center justify-end gap-3">
                          <span className="text-xs text-muted">Paid {fmt(inv.paid_at)}</span>
                          <ReceiptDownload
                            receipt={{
                              invoiceNumber: inv.invoice_number,
                              description: inv.description,
                              amountCents: inv.amount_cents,
                              paidAt: inv.paid_at ?? inv.created_at,
                              id: inv.id,
                              billedTo,
                            }}
                          />
                        </div>
                      ) : receipt.refusal ? (
                        /* A missing button teaches the member nothing and reads
                           as a bug, which is the email to staff this portal
                           exists to avoid. Say why, in one plain sentence, on
                           the row it belongs to. */
                        <div className="flex justify-end">
                          <span className="block max-w-xs text-right text-xs font-semibold leading-5 text-ink">
                            {receipt.refusal}
                          </span>
                        </div>
                      ) : isInvoicePayable(inv.status) ? (
                        <div className="flex justify-end">
                          <PayInvoiceButton invoiceId={inv.id} />
                        </div>
                      ) : (
                        <div className="flex justify-end text-xs text-muted">
                          Closed by ABCAC — nothing to pay
                        </div>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {payments.length > 0 && (
          <>
            <h2 className="mb-3 mt-10 font-display text-lg font-bold text-ink">Payments</h2>
            <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-sm">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                    <th className="px-4 py-3">Description</th><th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Amount</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3 font-semibold text-ink">{p.product_name ?? "Payment"}</td>
                      <td className="px-4 py-3 text-muted">{fmt(p.created_at)}</td>
                      <td className="px-4 py-3 font-semibold text-ink">{money(p.amount_cents)}</td>
                      <td className="px-4 py-3"><InvoicesStatusChip status={p.status} /></td>
                      <td className="px-4 py-3">
                        {isPaid(p.status) ? (
                          <div className="flex justify-end">
                            <ReceiptDownload
                              receipt={{
                                invoiceNumber: p.stripe_session_id,
                                description: p.product_name,
                                amountCents: p.amount_cents,
                                paidAt: p.created_at,
                                id: p.id,
                                billedTo,
                              }}
                            />
                          </div>
                        ) : (
                          <div className="flex justify-end text-muted">—</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Section>
    </>
  );
}
