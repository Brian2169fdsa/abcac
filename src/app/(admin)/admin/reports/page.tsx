import { requireStaff } from "@/lib/auth/current-user";
import { ReportsDashboard } from "@/components/admin/reports-dashboard";
import { adminReportsDashboardEnabled } from "@/lib/feature-flags";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getProducts } from "@/lib/catalog";
import { buildReportsData, fetchAllPages, invoicesAsPaymentRows, type CertRow, type PaymentRow, type ReportsData } from "@/lib/admin-reports";

export const dynamic = "force-dynamic";

type Sb = ReturnType<typeof createSupabaseServerClient>;

const exportBtn =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

async function countOf(sb: Sb, table: string, build?: (q: any) => any) {
  try {
    let q = sb.from(table).select("*", { count: "exact", head: true });
    if (build) q = build(q);
    const { count } = await q;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Fetch the raw rows + queue counts and shape them for the dashboard.
 *
 * Where each figure comes from:
 *   certifications issued per month — certifications.issued_date
 *   active credentials by type      — certifications with status "active"
 *   revenue per month / by stream   — payments, plus invoices staff marked paid
 *                                     with no payment recorded (the same rule as
 *                                     Finance, so the two screens agree); what a
 *                                     row is worth is src/lib/payment-amounts.ts
 *   members / approvals / CEU queue — row counts on profiles and ceu_records
 * Months are Arizona time. Tables are read in pages because one request
 * returns at most 1,000 rows.
 */
async function loadReportsData(): Promise<{ data: ReportsData; loadError: string | null }> {
  const sb = createSupabaseServerClient();

  const [certsRes, paymentsRes, invoicesRes, totalMembers, approvedMembers, pendingApprovals, pendingCeus] = await Promise.all([
    fetchAllPages<CertRow>((from, to) =>
      sb.from("certifications").select("issued_date,cert_type,status").order("id", { ascending: true }).range(from, to),
    ),
    // select("*"): refunded_cents arrives with migration 057, and naming it would
    // fail the query (and blank revenue) on a database that does not have it yet.
    fetchAllPages<PaymentRow & { stripe_event_id?: string | null }>((from, to) =>
      sb.from("payments").select("*").order("id", { ascending: true }).range(from, to),
    ),
    fetchAllPages<Record<string, unknown>>((from, to) => sb.from("invoices").select("*").order("id", { ascending: true }).range(from, to)),
    countOf(sb, "profiles"),
    countOf(sb, "profiles", (q) => q.eq("account_status", "approved")),
    countOf(sb, "profiles", (q) => q.eq("account_status", "pending").not("account_submitted_at", "is", null)),
    countOf(sb, "ceu_records", (q) => q.eq("status", "pending")),
  ]);

  const data = buildReportsData({
    certs: certsRes.rows,
    payments: [...paymentsRes.rows, ...invoicesAsPaymentRows(invoicesRes.rows, paymentsRes.rows)],
    products: getProducts(),
    counts: { totalMembers, approvedMembers, pendingApprovals, pendingCeus },
  });
  return { data, loadError: certsRes.error ?? paymentsRes.error ?? invoicesRes.error };
}

export default async function AdminReportsPage() {
  await requireStaff();
  const loaded = adminReportsDashboardEnabled ? await loadReportsData() : null;
  const data = loaded?.data ?? null;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Reports</h1>
          <p className="mt-1 text-muted">
            Certification and revenue figures for the last 12 months. Months are Arizona time; revenue is net of refunds and matches the Finance page.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/api/admin/export/members" className={exportBtn}>Members CSV</a>
          <a href="/api/admin/export/payments" className={exportBtn}>Payments CSV</a>
          <a href="/api/admin/export/expiring" className={exportBtn}>Expiring CSV</a>
        </div>
      </div>

      {loaded?.loadError && (
        <p className="mb-6 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
          Some report data could not be loaded, so the figures below may be incomplete: {loaded.loadError}
        </p>
      )}
      {data ? (
        <ReportsDashboard data={data} />
      ) : (
        <section className="rounded-2xl border border-line bg-surface p-6 shadow-sm md:p-8">
          <div className="max-w-2xl">
            <span className="inline-flex rounded-full bg-brand/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.16em] text-brand">
              Live dashboard in preparation
            </span>
            <h2 className="mt-4 font-display text-2xl font-bold text-ink">
              Verified exports are available now
            </h2>
            <p className="mt-2 leading-7 text-muted">
              The visual analytics workspace stays hidden until every chart is connected to production data. Use the CSV exports above for current member, payment, and expiration records.
            </p>
          </div>
        </section>
      )}
    </>
  );
}
