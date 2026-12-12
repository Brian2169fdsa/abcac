import Link from "next/link";
import { APPLICATIONS_NOT_DRAFT_OR } from "@/lib/application-stages";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatCents, formatDateTimeWithYear } from "@/lib/format";
import {
  buildRenewalPipeline,
  STAGE_META,
  type CertInput,
  type InvoiceInput,
  type ProfileInput,
  type RenewalStage,
} from "@/lib/renewals";
import {
  FEE_STATUS_META,
  feeStatusFor,
  feeStatusForRecords,
  type FeeStatus,
} from "@/lib/payment-linkage";
import {
  parseStageFilter,
  rowsForStage,
  selfServeRenewalInvoices,
  stageTabs,
  urgencyColorClass,
  relativeDays,
  type RenewalPaymentRow,
} from "./helpers";

export const dynamic = "force-dynamic";

// ── Sub-components ─────────────────────────────────────────────────────────────

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      <div className="font-display text-3xl font-bold text-brand">{value}</div>
      <div className="mt-1 text-sm text-muted">{label}</div>
    </div>
  );
}

function StageBadge({ stage }: { stage: RenewalStage }) {
  const meta = STAGE_META[stage];
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.tone}`}>
      {meta.label}
    </span>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default async function AdminRenewalsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const filter = parseStageFilter(searchParams.stage);

  const sb = createSupabaseServerClient();

  const [certsData, invoicesData, profilesData, renewalPaymentsData] = await Promise.all([
    sb
      .from("certifications")
      .select("member_id,cert_type,cert_number,status,expiration_date"),
    sb
      .from("invoices")
      .select("member_id,invoice_number,description,amount_cents,status,created_at"),
    sb.from("profiles").select("id,first_name,last_name,email"),
    // Self-serve renewal fees paid via portal checkout (webhook-written) — fold
    // them into the pipeline as paid renewal "invoices" so members who paid
    // online advance to paid-processing without a manually issued invoice.
    //
    // All four STRIPE_ID_FIELDS are selected so `countsTowardRevenue` in
    // ./helpers can classify these rows: this query was the one revenue figure
    // on the site that still read `payments` naively, so fabricated demo money
    // was being added to "Collected renewal revenue" and fabricated members
    // were being shown as paid-processing.
    //
    // It then named `stripe_session_id` alone, which fixed the fabrications but
    // introduced the opposite error — a genuine renewal fee identified only by
    // `stripe_charge_id` read as "unidentified" and was dropped, taking a
    // member who HAD paid back out of paid-processing and out of "Collected
    // renewal revenue". See src/lib/admin-payment-provenance.ts.
    sb
      .from("payments")
      .select("member_id,product_name,amount_cents,status,created_at,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id")
      .eq("slug", "certification-renewal-2-year-credential-renewal-fee")
      .eq("status", "paid"),
  ]);

  const certs = (certsData.data ?? []) as CertInput[];

  // ── Fee status staff can see on the row ────────────────────────────────────
  //
  // The pipeline's "Renewal invoice" column only knows about a manually issued
  // invoice, so a member who renewed by paying the fee through the portal
  // showed a dash where staff needed to read a fee decision. This resolves the
  // member's most recent renewal APPLICATION and the intake rows linked to it,
  // which is where a portal renewal fee is actually recorded.
  //
  // Display only: it adds a column and changes none of the pipeline figures
  // above (outstanding / collected renewal revenue are computed by
  // buildRenewalPipeline from invoices exactly as before).
  const { data: renewalApplicationsData } = await sb
    .from("applications")
    .select("id,member_id,submitted_at,stripe_session_id")
    .eq("app_type", "renewal")
    // Not a draft — INCLUDING a row whose status is null, which `.neq` drops.
    // See APPLICATIONS_NOT_DRAFT_OR in src/lib/application-stages.ts.
    .or(APPLICATIONS_NOT_DRAFT_OR)
    .order("submitted_at", { ascending: false });
  const renewalApplications = (renewalApplicationsData ?? []) as Array<{
    id: string; member_id: string | null; submitted_at: string | null; stripe_session_id: string | null;
  }>;

  // Newest renewal application per member (the list is already newest-first).
  const renewalApplicationByMember = new Map<string, { id: string; stripe_session_id: string | null }>();
  for (const application of renewalApplications) {
    const memberId = application.member_id;
    if (!memberId || renewalApplicationByMember.has(memberId)) continue;
    renewalApplicationByMember.set(memberId, { id: application.id, stripe_session_id: application.stripe_session_id });
  }

  let renewalFeeByApplication = new Map<string, FeeStatus>();
  if (renewalApplications.length) {
    const { data: feeRows } = await sb
      .from("payment_submissions")
      .select("linked_record_id,status")
      .eq("linked_record_type", "applications")
      .in("linked_record_id", renewalApplications.map((application) => application.id));
    renewalFeeByApplication = feeStatusForRecords(feeRows ?? []);
  }

  /** Fee status for a member's current renewal, or null when none is filed. */
  function renewalFeeStatus(memberId: string): FeeStatus | null {
    const application = renewalApplicationByMember.get(memberId);
    if (!application) return null;
    return feeStatusFor(renewalFeeByApplication, application.id);
  }

  // Real money only — seeded `cs_demo_*` fabrications credited renewals nobody
  // paid for. The filter is in ./helpers (selfServeRenewalInvoices) so a test
  // can pin it; this page is a server component and cannot be rendered in one.
  const selfServeRenewals = selfServeRenewalInvoices(
    (renewalPaymentsData.data ?? []) as RenewalPaymentRow[],
  );
  const invoices = [...((invoicesData.data ?? []) as InvoiceInput[]), ...selfServeRenewals];
  const profiles = (profilesData.data ?? []) as ProfileInput[];

  const pipeline = buildRenewalPipeline(certs, invoices, profiles);
  const { counts, outstandingCents, collectedCents } = pipeline;

  const rows = rowsForStage(pipeline, filter);
  const tabs = stageTabs(pipeline);

  return (
    <>
      <h1 className="text-2xl font-bold">Renewals Pipeline</h1>
      <p className="mb-6 text-muted">
        The credential-continuity lifecycle: an active credential nears expiration
        (<span className="font-medium">upcoming</span>), a renewal invoice is issued
        (<span className="font-medium">invoiced</span>), the member pays
        (<span className="font-medium">paid — processing</span>), and the credential is
        extended (<span className="font-medium">renewed</span>) — or it
        (<span className="font-medium">lapses</span>). This is read-only reporting; use a
        member&apos;s detail page to invoice or send reminders.
      </p>

      {/* ── KPI cards ── */}
      <section className="mb-8">
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-4">
          <StatCard label="Lapsed" value={counts.lapsed} />
          <StatCard label="Upcoming" value={counts.upcoming} />
          <StatCard label="Invoiced" value={counts.invoiced} />
          <StatCard label="Paid — processing" value={counts.paid_processing} />
          <StatCard label="Renewed" value={counts.renewed} />
          {/* Both figures are all-time totals over renewal invoices and paid
              portal renewal fees, each counted once (src/lib/renewals.ts). The
              period is in the label because "Collected renewal revenue" with no
              period reads as "this year" to anyone shown this page. */}
          <StatCard label="Outstanding renewal revenue (all time)" value={formatCents(outstandingCents)} />
          <StatCard label="Collected renewal revenue (all time)" value={formatCents(collectedCents)} />
        </div>
      </section>

      {/* ── Stage filter ── */}
      <section className="mb-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter by stage">
          {tabs.map((t) => {
            const active = t.key === filter;
            const href = t.key === "all" ? "/admin/renewals" : `/admin/renewals?stage=${t.key}`;
            return (
              <Link
                key={t.key}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  "inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm transition-colors " +
                  (active
                    ? "border-accent bg-accent/10 font-semibold text-brand"
                    : "border-line text-ink/75 hover:bg-bg hover:text-brand")
                }
              >
                <span>{t.label}</span>
                <span className="rounded-full bg-muted/15 px-2 py-0.5 text-xs tabular-nums text-muted">
                  {t.count}
                </span>
              </Link>
            );
          })}
        </div>
      </section>

      {/* ── Pipeline table ── */}
      <section className="mb-8">
        <div className="rounded-xl border border-line bg-surface overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Member</th>
                <th className="px-5 py-3">Credential</th>
                <th className="px-5 py-3">Expiration</th>
                <th className="px-5 py-3">Stage</th>
                <th className="px-5 py-3">Renewal invoice</th>
                <th className="px-5 py-3">Fee</th>
                <th className="px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-muted">
                    {filter === "all"
                      ? "No credentials in the actionable renewal pipeline."
                      : `No credentials in the “${STAGE_META[filter].label}” stage.`}
                  </td>
                </tr>
              ) : (
                rows.map((r, i) => (
                  <tr
                    key={`${r.memberId}-${r.certNumber ?? r.certType ?? i}`}
                    className="border-b border-line last:border-0 align-top"
                  >
                    <td className="px-5 py-3">
                      <Link
                        href={`/admin/members/${r.memberId}`}
                        className="font-medium text-brand hover:underline"
                      >
                        {r.memberName}
                      </Link>
                      {r.email ? (
                        <div className="text-xs text-muted">{r.email}</div>
                      ) : null}
                    </td>
                    <td className="px-5 py-3">
                      <div>{r.certType ?? "—"}</div>
                      {r.certNumber ? (
                        <div className="text-xs text-muted tabular-nums">{r.certNumber}</div>
                      ) : null}
                    </td>
                    <td className="px-5 py-3">
                      <div className="tabular-nums">{formatDateTimeWithYear(r.expirationDate)}</div>
                      <div className={`text-xs ${urgencyColorClass(r.daysToExpiry)}`}>
                        {relativeDays(r.daysToExpiry)}
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <StageBadge stage={r.stage} />
                    </td>
                    <td className="px-5 py-3">
                      {r.invoiceNumber ? (
                        <>
                          <div className="tabular-nums">{r.invoiceNumber}</div>
                          {r.invoiceStatus ? (
                            <div className="text-xs text-muted capitalize">{r.invoiceStatus}</div>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {(() => {
                        const fee = renewalFeeStatus(r.memberId);
                        if (!fee) {
                          return (
                            <span className="text-xs text-muted">No renewal filed</span>
                          );
                        }
                        const meta = FEE_STATUS_META[fee];
                        return (
                          <span
                            className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.tone}`}
                          >
                            {meta.label}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <Link
                        href={`/admin/members/${r.memberId}#invoices`}
                        className="text-sm text-brand hover:underline"
                      >
                        Manage
                      </Link>
                      {r.email ? (
                        <>
                          <span className="px-1.5 text-muted">·</span>
                          <a
                            href={`mailto:${r.email}`}
                            className="text-sm text-brand hover:underline"
                          >
                            Email
                          </a>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
