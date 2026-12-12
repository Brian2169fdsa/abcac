import { createSupabaseServerClient } from "@/lib/supabase/server";
import Link from "next/link";
import {
  computeRevenue,
  countsTowardRevenue,
  invoicesMarkedPaidCents,
  invoicesOutstandingCents,
  isRealPayment,
  type PaymentFigureRow,
} from "@/lib/figures";

export const dynamic = "force-dynamic";

// ── Types ──────────────────────────────────────────────────────────────────────

interface PaymentRow {
  id: string;
  payment_submission_id: string | null;
  stripe_session_id: string | null;
  amount_cents: number | null;
  amount_refunded_cents: number | null;
  status: string | null;
  slug: string | null;
  product_name: string | null;
  created_at: string | null;
  member_id: string | null;
}

interface PaymentSubmissionRow {
  id: string;
  stripe_session_id: string | null;
  form_type: string;
  payer_first_name: string;
  payer_last_name: string;
  payer_email: string;
  product_name: string;
  status: string;
  created_at: string;
}

interface InvoiceRow {
  amount_cents: number | null;
  status: string | null;
  description: string | null;
  paid_at: string | null;
  created_at: string | null;
}

interface ProductStat {
  name: string;
  count: number;
  totalCents: number;
}

interface MonthStat {
  month: string; // "YYYY-MM"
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

function toYearMonth(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function last12Months(): string[] {
  const months: string[] = [];
  const now = new Date();
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    months.push(`${y}-${m}`);
  }
  return months; // most-recent first
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-lg font-bold">{children}</h2>;
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      <div className="font-display text-3xl font-bold text-brand">{value}</div>
      <div className="mt-1 text-sm text-muted">{label}</div>
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default async function AdminFinancePage() {
  const sb = createSupabaseServerClient();

  const [paymentsData, invoicesData] = await Promise.all([
    sb
      .from("payments")
      // member_id is selected for the unmatched-payments count below: a payment
      // with no member is one finance has to match to a person by hand.
      .select("id,payment_submission_id,stripe_session_id,amount_cents,amount_refunded_cents,status,slug,product_name,created_at,member_id")
      .order("created_at", { ascending: false }),
    sb
      .from("invoices")
      .select("amount_cents,status,paid_at,created_at,description"),
  ]);

  const payments = (paymentsData.data ?? []) as PaymentRow[];
  const invoices = (invoicesData.data ?? []) as InvoiceRow[];

  // The payer and form for the payments actually shown in the table below.
  //
  // This used to read "the 50 newest payment_submissions" and look each payment
  // up in that window, so a payment whose intake row happened to fall outside
  // it rendered as "Form unavailable" even though the form was right there in
  // the table — the exact payment-to-paperwork gap this chunk is about. The
  // rows are now fetched BY the ids on the payments being rendered, with the
  // Checkout session id as a second key for a payment that predates the
  // payment_submission_id column (migration 039) or lost it.
  //
  // A payment with genuinely no intake row still reads "Form unavailable", and
  // that is deliberate: migration 056 documents it as the signal that a second
  // Checkout session was paid for a record that was already settled, i.e. a
  // charge that needs refunding.
  // Real rows only. This table is headed "Recent Stripe payments" and shows an
  // amount per row, so a seeded demo row in it reads as a charge that happened.
  // The excluded rows are not buried — they are counted under "Needs review"
  // below and exported in full by /api/admin/export/payments?include=all.
  const realPayments = payments.filter((p) => isRealPayment(p as PaymentFigureRow));
  const visiblePayments = realPayments.slice(0, 25);
  const submissionIds = Array.from(new Set(visiblePayments.map((p) => p.payment_submission_id).filter((id): id is string => Boolean(id))));
  const sessionIds = Array.from(new Set(visiblePayments.filter((p) => !p.payment_submission_id).map((p) => p.stripe_session_id).filter((id): id is string => Boolean(id))));

  const SUBMISSION_COLUMNS = "id,stripe_session_id,form_type,payer_first_name,payer_last_name,payer_email,product_name,status,created_at";
  const [byIdData, bySessionData] = await Promise.all([
    submissionIds.length
      ? sb.from("payment_submissions").select(SUBMISSION_COLUMNS).in("id", submissionIds)
      : Promise.resolve({ data: [] as PaymentSubmissionRow[] }),
    sessionIds.length
      ? sb.from("payment_submissions").select(SUBMISSION_COLUMNS).in("stripe_session_id", sessionIds)
      : Promise.resolve({ data: [] as PaymentSubmissionRow[] }),
  ]);

  const submissionById = new Map<string, PaymentSubmissionRow>();
  for (const row of (byIdData.data ?? []) as PaymentSubmissionRow[]) submissionById.set(row.id, row);
  const submissionBySession = new Map<string, PaymentSubmissionRow>();
  for (const row of (bySessionData.data ?? []) as PaymentSubmissionRow[]) {
    if (row.stripe_session_id) submissionBySession.set(row.stripe_session_id, row);
  }

  /** The intake form attached to a payment, by id first and session id second. */
  function submissionFor(payment: PaymentRow): PaymentSubmissionRow | undefined {
    if (payment.payment_submission_id) return submissionById.get(payment.payment_submission_id);
    if (payment.stripe_session_id) return submissionBySession.get(payment.stripe_session_id);
    return undefined;
  }

  // ── Stat computations ──────────────────────────────────────────────────────

  // ONE revenue definition, shared with the Dashboard, Reports and the AI Agent
  // (src/lib/figures.ts). Two bugs this page used to ship:
  //   • it added paid invoices to paid payments. When a member settles an
  //     invoice through the portal the Stripe webhook writes BOTH rows, so
  //     every portal-paid invoice was counted twice.
  //   • it never subtracted refunds, so partial refunds showed as revenue.
  // Fabricated `cs_demo_` rows are excluded and reported separately below.
  const revenue = computeRevenue(payments as PaymentFigureRow[]);
  const countedPayments = payments.filter((p) => countsTowardRevenue(p as PaymentFigureRow));

  // Invoices are BILLING, not revenue. `invoicesPaidCents` overlaps the payments
  // above and is shown under its own label, never added to revenue.
  const invoicesPaidCents = invoicesMarkedPaidCents(invoices);
  const outstandingCents = invoicesOutstandingCents(invoices);

  // ── Rows that need a human, counted so filtering them is not the same as
  //    hiding them ─────────────────────────────────────────────────────────────
  //
  // Excluding the fabricated rows from every figure fixes the numbers but, on
  // its own, means nobody ever discovers the rows. Finance needs them visible
  // to clear them: the seeded fabrications are the owner's to delete, and an
  // UNMATCHED payment is real money with no member attached — a guest checkout
  // or an imported historical charge the importer could not prove an identity
  // for (scripts/import-stripe-history.ts deliberately never guesses one).
  const unmatched = realPayments.filter(
    (p) => !p.member_id && countsTowardRevenue(p as PaymentFigureRow),
  );
  const unmatchedCents = unmatched.reduce(
    (sum, p) => sum + computeRevenue([p as PaymentFigureRow]).netCents,
    0,
  );
  const needsReview =
    revenue.excludedFabricatedCount + revenue.excludedUnidentifiedCount + unmatched.length;

  // ── Revenue by product ─────────────────────────────────────────────────────

  const productMap = new Map<string, ProductStat>();
  for (const p of countedPayments) {
    const name: string =
      (p.product_name !== null && p.product_name !== ""
        ? p.product_name
        : null) ??
      (p.slug !== null && p.slug !== "" ? p.slug : null) ??
      "Unknown";
    const existing = productMap.get(name);
    if (existing) {
      existing.count += 1;
      existing.totalCents += computeRevenue([p as PaymentFigureRow]).netCents;
    } else {
      productMap.set(name, {
        name,
        count: 1,
        totalCents: computeRevenue([p as PaymentFigureRow]).netCents,
      });
    }
  }
  const productStats: ProductStat[] = Array.from(productMap.values()).sort(
    (a, b) => b.totalCents - a.totalCents
  );

  // ── Revenue by month ───────────────────────────────────────────────────────

  const monthMap = new Map<string, number>();

  // Payments only — adding paid invoices here double-counted every invoice
  // settled through the portal.
  for (const p of countedPayments) {
    const ym = toYearMonth(p.created_at);
    if (ym) {
      monthMap.set(ym, (monthMap.get(ym) ?? 0) + computeRevenue([p as PaymentFigureRow]).netCents);
    }
  }

  const months = last12Months();
  const monthStats: MonthStat[] = months.map((month) => ({
    month,
    totalCents: monthMap.get(month) ?? 0,
  }));

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      <h1 className="text-2xl font-bold">Financial Report</h1>
      <p className="mb-6 text-muted">
        Net revenue from the payments ledger, plus what is billed and what is
        still owed. Revenue is after refunds and does not include invoices —
        settling an invoice through the portal already records a payment.
      </p>

      {/* ── Stat cards ── */}
      <section className="mb-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label={`Net revenue (after ${money(revenue.refundedCents)} refunded)`}
            value={money(revenue.netCents)}
          />
          <StatCard label="Paid transactions" value={revenue.transactions} />
          <StatCard label="Outstanding (unpaid invoices)" value={money(outstandingCents)} />
          <StatCard label="Invoices marked paid (billing)" value={money(invoicesPaidCents)} />
        </div>
        <p className="mt-3 text-xs leading-5 text-muted">
          &ldquo;Invoices marked paid&rdquo; is a billing total, not extra revenue: an
          invoice paid through the portal is already counted in net revenue above.
          An invoice marked paid by hand — an office cheque — has no payment
          record, so it is not in revenue either; reconcile those by hand.
          {revenue.excludedFabricatedCount > 0 && (
            <>
              {" "}
              {money(revenue.excludedFabricatedCents)} across{" "}
              {revenue.excludedFabricatedCount} seeded demo payment
              {revenue.excludedFabricatedCount === 1 ? "" : "s"} is excluded from
              every figure on this page.
            </>
          )}
        </p>
      </section>

      {/* ── Needs review: what was held out, and what has no member ── */}
      {needsReview > 0 && (
        <section className="mb-8">
          <div className="rounded-xl border border-accent/30 bg-accent/[0.04] p-5">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-accent">
              Needs review — {needsReview} payment row{needsReview === 1 ? "" : "s"}
            </h2>
            <p className="mb-3 text-xs leading-5 text-muted">
              None of these are in the revenue figures above. They are listed so
              they get cleared rather than quietly filtered out forever.
            </p>
            <ul className="space-y-1.5 text-sm text-ink">
              {revenue.excludedFabricatedCount > 0 && (
                <li>
                  <span className="font-semibold tabular-nums">
                    {revenue.excludedFabricatedCount}
                  </span>{" "}
                  fabricated (seeded demo) row
                  {revenue.excludedFabricatedCount === 1 ? "" : "s"} carrying{" "}
                  {money(revenue.excludedFabricatedCents)} of money that was never
                  collected. Safe to delete once the owner says so.
                </li>
              )}
              {revenue.excludedUnidentifiedCount > 0 && (
                <li>
                  <span className="font-semibold tabular-nums">
                    {revenue.excludedUnidentifiedCount}
                  </span>{" "}
                  row{revenue.excludedUnidentifiedCount === 1 ? "" : "s"} with no
                  Stripe reference at all, carrying{" "}
                  {money(revenue.excludedUnidentifiedCents)}. Nothing attributes
                  these to a charge, so they are held out of revenue — check
                  whether they are real before trusting any total that includes
                  them.
                </li>
              )}
              {unmatched.length > 0 && (
                <li>
                  <span className="font-semibold tabular-nums">{unmatched.length}</span>{" "}
                  unmatched payment{unmatched.length === 1 ? "" : "s"} totalling{" "}
                  {money(unmatchedCents)} — real money with no member attached
                  (guest checkout, or an imported historical charge whose payer
                  could not be proven). These DO count toward revenue; they need
                  linking to a member, not excluding.
                </li>
              )}
            </ul>
            <a
              href="/api/admin/export/payments?include=all"
              className="mt-4 inline-flex items-center rounded-lg border border-brand px-3 py-1.5 text-xs font-semibold text-brand transition-colors hover:bg-brand hover:text-white"
            >
              Download every payment row (CSV)
            </a>
          </div>
        </section>
      )}

      <section className="mb-8">
        <SectionHeading>Recent Stripe payments and attached forms</SectionHeading>
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Payer</th>
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Form</th>
                <th className="px-5 py-3">Amount</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {visiblePayments.length === 0 ? (
                <tr><td colSpan={6} className="px-5 py-6 text-center text-muted">No Stripe payments recorded.</td></tr>
              ) : visiblePayments.map((payment) => {
                const submission = submissionFor(payment);
                return (
                  <tr key={payment.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3">
                      <div>{submission ? `${submission.payer_first_name} ${submission.payer_last_name}` : "Form unavailable"}</div>
                      {submission && <div className="text-xs text-muted">{submission.payer_email}</div>}
                    </td>
                    <td className="px-5 py-3">{payment.product_name || payment.slug || "Payment"}</td>
                    <td className="px-5 py-3 text-muted">{submission?.form_type || "Missing"}</td>
                    <td className="px-5 py-3 tabular-nums">{money(payment.amount_cents ?? 0)}</td>
                    <td className="px-5 py-3 capitalize">{payment.status || "unknown"}</td>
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
        <SectionHeading>Revenue by product</SectionHeading>
        <div className="rounded-xl border border-line bg-surface overflow-x-auto">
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
        <SectionHeading>Revenue by month (last 12 months)</SectionHeading>
        <div className="rounded-xl border border-line bg-surface overflow-x-auto">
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
