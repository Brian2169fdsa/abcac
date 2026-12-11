import { requireStaff } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import Link from "next/link";
import { isOfflinePayment, offlineDetailsFromSubmission, offlinePaymentSummary } from "@/lib/offline-payments";
import {
  invoicesNotOnPayments,
  isFailedLaterPaid,
  paymentAmounts,
  settledReferences,
  sumPaymentAmounts,
} from "@/lib/payment-amounts";
import { FAILED_LATER_PAID, paymentStatusLabel } from "@/lib/payment-status";
import { fetchAllPages, formatBusinessDate } from "@/lib/admin-reports";
import {
  filterPayments,
  param,
  PAYMENT_METHOD_FILTERS,
  PAYMENT_STATUS_FILTERS,
  revenueByMonth,
  type PayerInfo,
} from "./helpers";

export const dynamic = "force-dynamic";

// ── Types ──────────────────────────────────────────────────────────────────────

interface PaymentRow {
  id: string;
  payment_submission_id: string | null;
  stripe_session_id: string | null;
  /** "offline:<target>:<id>" for a payment staff recorded by hand (check / money order). */
  stripe_event_id?: string | null;
  mode?: string | null;
  amount_cents: number | null;
  status: string | null;
  slug: string | null;
  product_name: string | null;
  created_at: string | null;
  /** Cumulative refunded amount (migration 057); absent on older databases. */
  refunded_cents?: number | null;
}

interface PaymentSubmissionRow {
  id: string;
  form_type: string;
  payer_first_name: string;
  payer_last_name: string;
  payer_email: string;
  form_payload?: unknown;
  reference_number?: string | null;
}

/** Plain-English name for the kind of form a payment came with. */
const FORM_LABELS: Record<string, string> = {
  testing_preregistration: "Exam pre-registration",
  application_fee: "Application fee",
  invoice: "Invoice",
  reciprocity_request: "Reciprocity transfer",
};
function formLabel(formType: string | null | undefined): string {
  if (!formType) return "No form attached";
  return FORM_LABELS[formType] ?? formType.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** How many payments the list shows at once (search or filter to narrow it). */
const LIST_LIMIT = 100;

const field = "h-10 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const exportBtn =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

interface InvoiceRow {
  id?: string;
  amount_cents: number | null;
  status: string | null;
  description: string | null;
  paid_at: string | null;
  created_at: string | null;
  refunded_cents?: number | null;
  stripe_payment_intent?: string | null;
}

interface ProductStat {
  name: string;
  count: number;
  totalCents: number;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function money(cents: number): string {
  return (
    "$" +
    (cents / 100).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-lg font-bold">{children}</h2>;
}

function StatCard({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      <div className="font-display text-3xl font-bold text-brand">{value}</div>
      <div className="mt-1 text-sm text-muted">{label}</div>
      {note && <div className="mt-1 text-xs text-muted">{note}</div>}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default async function AdminFinancePage({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const filters = { q: param(searchParams?.q), status: param(searchParams?.status), method: param(searchParams?.method) };
  const filtered = Boolean(filters.q || filters.status || filters.method);

  // Whole tables, read in pages (one request returns at most 1,000 rows, which
  // would silently shorten every total below).
  const [paymentsData, invoicesData, submissionsData] = await Promise.all([
    // select("*") on the two money tables: refunded_cents arrives with migration
    // 057, and naming it would fail the query on a database without the column.
    fetchAllPages<PaymentRow>((from, to) =>
      sb.from("payments").select("*").order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to),
    ),
    fetchAllPages<InvoiceRow>((from, to) => sb.from("invoices").select("*").order("id", { ascending: true }).range(from, to)),
    // Who paid, for the search box and the Payer column.
    fetchAllPages<PaymentSubmissionRow>((from, to) =>
      sb
        .from("payment_submissions")
        .select("id,form_type,payer_first_name,payer_last_name,payer_email,reference_number")
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  const loadError = paymentsData.error ?? invoicesData.error ?? submissionsData.error;

  const payments = paymentsData.rows;
  const invoices = invoicesData.rows;
  const submissionById = new Map(submissionsData.rows.map((submission) => [submission.id, submission]));
  const payerOf = (payment: PaymentRow): PayerInfo | undefined => {
    const submission = payment.payment_submission_id ? submissionById.get(payment.payment_submission_id) : undefined;
    if (!submission) return undefined;
    return {
      name: `${submission.payer_first_name ?? ""} ${submission.payer_last_name ?? ""}`.trim(),
      email: submission.payer_email ?? null,
      reference: submission.reference_number ?? null,
    };
  };

  const matchingPayments = filterPayments(payments, filters, payerOf);
  const listedPayments = matchingPayments.slice(0, LIST_LIMIT);

  // Offline (check / money order) payments recorded by staff: load the attached
  // form of the ones listed below so the row can show the method and reference.
  const offlineSubmissionIds = listedPayments
    .filter((payment) => isOfflinePayment(payment) && payment.payment_submission_id)
    .map((payment) => payment.payment_submission_id as string);
  if (offlineSubmissionIds.length > 0) {
    const { data: offlineSubmissions } = await sb
      .from("payment_submissions")
      .select("id,form_type,payer_first_name,payer_last_name,payer_email,form_payload,reference_number")
      .in("id", offlineSubmissionIds);
    for (const submission of (offlineSubmissions ?? []) as PaymentSubmissionRow[]) submissionById.set(submission.id, submission);
  }

  // ── Stat computations ──────────────────────────────────────────────────────

  // What a row is worth is decided in src/lib/payment-amounts.ts: paid and
  // partially refunded rows count net of refunds; refunded, disputed,
  // dispute-lost, failed and subscription-cancelled rows count as 0.
  // An invoice paid through Stripe, or by an offline payment recorded against
  // it, already has a payments row — only the remaining invoices (marked paid
  // by staff with no payment recorded) are added on top.
  const standaloneInvoices = invoicesNotOnPayments(invoices, payments);
  const revenuePayments = payments.filter((p) => paymentAmounts(p).countsAsRevenue);
  const unpaidInvoices = invoices.filter((inv) => inv.status === "unpaid");

  const moneyTotals = sumPaymentAmounts([...payments, ...standaloneInvoices]);
  const totalRevenueCents = moneyTotals.collectedCents;
  const paidTransactionCount = moneyTotals.count;
  const refundedCents = moneyTotals.refundedCents;
  const inDisputeCents = moneyTotals.inDisputeCents;
  const disputeLostCents = moneyTotals.disputeLostCents;

  // A declined renewal leaves a `failed` row; Stripe's successful retry adds a
  // paid row under the same Stripe invoice id. The failed row is worth 0 either
  // way — this only changes its label.
  const settledRefs = settledReferences(payments);

  const outstandingCents = unpaidInvoices.reduce(
    (s, inv) => s + (inv.amount_cents ?? 0),
    0
  );

  // ── Revenue by product ─────────────────────────────────────────────────────

  const productMap = new Map<string, ProductStat>();
  for (const p of revenuePayments) {
    const netCents = paymentAmounts(p).collectedCents;
    const name: string =
      (p.product_name !== null && p.product_name !== ""
        ? p.product_name
        : null) ??
      (p.slug !== null && p.slug !== "" ? p.slug : null) ??
      "Unknown";
    const existing = productMap.get(name);
    if (existing) {
      existing.count += 1;
      existing.totalCents += netCents;
    } else {
      productMap.set(name, {
        name,
        count: 1,
        totalCents: netCents,
      });
    }
  }
  const productStats: ProductStat[] = Array.from(productMap.values()).sort(
    (a, b) => b.totalCents - a.totalCents
  );

  // ── Revenue by month (Arizona time) ───────────────────────────────────────

  const monthStats = revenueByMonth(payments, invoices);

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Financial Report</h1>
          <p className="mt-1 text-muted">
            Revenue, transactions, and outstanding balances across payments and
            invoices. Months and dates are Arizona time.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/api/admin/export/payments" className={exportBtn}>Payments CSV</a>
          <Link href="/admin/invoices" className={exportBtn}>Invoices</Link>
        </div>
      </div>
      {loadError && (
        <p className="mb-6 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
          Some financial data could not be loaded, so the figures below may be incomplete: {loadError}
        </p>
      )}

      {/* ── Stat cards ── */}
      <section className="mb-8">
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard label="Total revenue (net of refunds)" value={money(totalRevenueCents)} note="Excludes amounts in dispute or lost to a dispute" />
          <StatCard label="Paid transactions" value={paidTransactionCount} />
          <StatCard label="Outstanding (unpaid invoices)" value={money(outstandingCents)} />
          <StatCard label="Refunded" value={money(refundedCents)} note="Full and partial refunds, all time" />
          <StatCard label="In dispute" value={money(inDisputeCents)} note="Open chargebacks — not counted as revenue" />
          <StatCard label="Lost to disputes" value={money(disputeLostCents)} note="Returned to the cardholder" />
        </div>
      </section>

      <section className="mb-8">
        <SectionHeading>Payments</SectionHeading>
        <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-muted">Search payer, product or check number</span>
            <input name="q" defaultValue={filters.q} className={`${field} w-72`} placeholder="e.g. Garcia or 1042" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-muted">Status</span>
            <select name="status" defaultValue={filters.status} className={field}>
              {PAYMENT_STATUS_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-muted">Paid by</span>
            <select name="method" defaultValue={filters.method} className={field}>
              {PAYMENT_METHOD_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <button type="submit" className={exportBtn}>Apply</button>
          {filtered && <Link href="/admin/finance" className="pb-2 text-sm font-semibold text-brand hover:underline">Clear</Link>}
        </form>
        <p className="mb-3 text-sm text-muted">
          {matchingPayments.length === 0
            ? "No payments to show."
            : matchingPayments.length > listedPayments.length
              ? `Showing the ${listedPayments.length} most recent of ${matchingPayments.length} payments. Search or filter to narrow the list, or download the Payments CSV for all of them.`
              : `${matchingPayments.length} payment${matchingPayments.length === 1 ? "" : "s"}${filtered ? " match" : ""}.`}
        </p>
        <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Payer</th>
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Paid by</th>
                <th className="px-5 py-3">Amount</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {listedPayments.length === 0 ? (
                <tr><td colSpan={7} className="px-5 py-6 text-center text-muted">{filtered ? "No payments match this search." : "No payments recorded."}</td></tr>
              ) : listedPayments.map((payment) => {
                const submission = payment.payment_submission_id ? submissionById.get(payment.payment_submission_id) : undefined;
                const offline = isOfflinePayment(payment) ? offlineDetailsFromSubmission(submission) : null;
                const refunded = paymentAmounts(payment).refundedCents;
                return (
                  <tr key={payment.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-5 py-3 text-muted">{formatBusinessDate(payment.created_at)}</td>
                    <td className="px-5 py-3">
                      <div>{submission ? `${submission.payer_first_name} ${submission.payer_last_name}` : "No payer details on file"}</div>
                      {submission && <div className="text-xs text-muted">{submission.payer_email}</div>}
                    </td>
                    <td className="px-5 py-3">
                      <div>{payment.product_name || payment.slug || "Payment"}</div>
                      <div className="text-xs text-muted">{formLabel(submission?.form_type)}</div>
                    </td>
                    <td className="px-5 py-3">
                      {offline ? offlinePaymentSummary(offline.method, offline.reference) : isOfflinePayment(payment) ? "Offline" : "Card (Stripe)"}
                    </td>
                    <td className="px-5 py-3 tabular-nums">
                      {money(payment.amount_cents ?? 0)}
                      {refunded > 0 && <div className="text-xs text-muted">{money(refunded)} refunded</div>}
                    </td>
                    <td className="px-5 py-3">{paymentStatusLabel(isFailedLaterPaid(payment, settledRefs) ? FAILED_LATER_PAID : payment.status)}</td>
                    <td className="px-5 py-3">
                      <Link className="font-semibold text-brand hover:underline" href={`/admin/finance/payments/${payment.id}`}>View</Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Revenue by product ── */}
      <section className="mb-8">
        <SectionHeading>Revenue by product (net of refunds)</SectionHeading>
        <div className="rounded-xl border border-line bg-surface overflow-x-auto" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Count</th>
                <th className="px-5 py-3">Total</th>
              </tr>
            </thead>
            <tbody>
              {productStats.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-5 py-6 text-center text-muted">
                    No paid payment data.
                  </td>
                </tr>
              ) : (
                productStats.map((ps) => (
                  <tr key={ps.name} className="border-b border-line last:border-0">
                    <td className="px-5 py-3">{ps.name}</td>
                    <td className="px-5 py-3 text-muted">{ps.count}</td>
                    <td className="px-5 py-3 tabular-nums">{money(ps.totalCents)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Revenue by month ── */}
      <section className="mb-8">
        <SectionHeading>Revenue by month (last 12 months, net of refunds, Arizona time)</SectionHeading>
        <div className="rounded-xl border border-line bg-surface overflow-x-auto" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Month</th>
                <th className="px-5 py-3">Total</th>
              </tr>
            </thead>
            <tbody>
              {monthStats.map((ms) => (
                <tr key={ms.month} className="border-b border-line last:border-0">
                  <td className="px-5 py-3 tabular-nums">{ms.month}</td>
                  <td className="px-5 py-3 tabular-nums">{money(ms.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
