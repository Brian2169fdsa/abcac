import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { RecordOfflinePayment } from "@/components/admin/record-offline-payment";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/format";
import {
  buildRenewalPipeline,
  STAGE_META,
  type CertInput,
  type InvoiceInput,
  type ProfileInput,
  type RenewalStage,
} from "@/lib/renewals";
import { paymentStatusLabel } from "@/lib/payment-status";
import { fetchAllPages, formatBusinessDate } from "@/lib/admin-reports";
import { computeCompliance, requirementsFromSchedule, type CeuLike } from "@/lib/ceu-compliance";
import { findScheduleFor, type CertSchedule } from "@/lib/schedules";
import { applicationTypeForProduct } from "@/lib/portal-routing";
import { matchesSearch, param } from "../finance/helpers";
import {
  parseStageFilter,
  rowsForStage,
  stageTabs,
  urgencyColorClass,
  relativeDays,
  ceuShortfallText,
} from "./helpers";
import { ApproveRenewalForm } from "./approve-renewal-form";
import {
  decideRenewal,
  priorApprovalsFromAudit,
  RENEWAL_APPROVED_ACTION,
  type RenewalApplicationRow,
  type RenewalInvoiceRow,
  type RenewalPaymentRow,
} from "./renewal-approval";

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

/** How many credentials the table shows at once (pick a stage or search to narrow it). */
const LIST_LIMIT = 200;
const field = "h-10 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const button =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

/** A preview reason so decideRenewal reports the new date even when no fee is on file. */
const PREVIEW_REASON = "preview only — nothing is saved";

export default async function AdminRenewalsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireStaff();
  const filter = parseStageFilter(searchParams.stage);
  const q = param(searchParams.q);

  const sb = createSupabaseServerClient();

  // Whole tables, read in pages: one request returns at most 1,000 rows, and a
  // credential missing from the list is a renewal nobody sees.
  const pages = <T,>(table: string, columns: string, build?: (query: any) => any) =>
    fetchAllPages<T>((from, to) => {
      let query = sb.from(table).select(columns);
      if (build) query = build(query);
      return query.order("id", { ascending: true }).range(from, to);
    });

  const [certsData, invoicesData, profilesData, paymentsData, applicationsData, ceusData, approvalsData, schedulesData] = await Promise.all([
    pages<CertInput>("certifications", "id,member_id,cert_type,cert_number,status,expiration_date"),
    // "*" so refunded_cents (migration 057) is read when the column exists.
    pages<InvoiceInput & RenewalInvoiceRow>("invoices", "*"),
    pages<ProfileInput>("profiles", "id,first_name,last_name,email"),
    pages<RenewalPaymentRow & { mode?: string | null }>("payments", "*"),
    pages<RenewalApplicationRow>("applications", "id,member_id,app_type,cert_type,status", (query) => query.eq("app_type", "renewal")),
    pages<{ member_id: string; hours: number | null; category: string | null }>("ceu_records", "id,member_id,hours,category", (query) => query.eq("status", "approved")),
    pages<{ target_id: string | null; created_at: string | null; details: unknown }>("admin_audit_log", "id,target_id,created_at,details", (query) => query.eq("action", RENEWAL_APPROVED_ACTION)),
    sb.from("cert_schedules").select("credential_type,renewal_cycle_months,ceu_total_required,ceu_ethics_required,ceu_cultural_required,grace_period_days"),
  ]);
  const loadError =
    certsData.error ?? invoicesData.error ?? profilesData.error ?? paymentsData.error ?? applicationsData.error ?? ceusData.error ?? approvalsData.error ?? schedulesData.error?.message ?? null;

  const certs = certsData.rows;
  const payments = paymentsData.rows;
  const schedules = (schedulesData.data ?? []) as CertSchedule[];
  const priorApprovals = priorApprovalsFromAudit(approvalsData.rows);

  // Renewal fees paid without an invoice (a card payment for the catalog
  // renewal product, or a check staff recorded on a renewal application) —
  // folded into the pipeline as paid renewal "invoices" so those members move
  // to "paid — processing" without a manually issued invoice.
  const renewalApplicationIds = new Set(applicationsData.rows.map((a) => a.id));
  const selfServeRenewals: InvoiceInput[] = payments
    .filter((payment) => ["paid", "partially_refunded"].includes(payment.status ?? ""))
    .filter((payment) => (payment.slug && applicationTypeForProduct(payment.slug) === "renewal") || (payment.application_id && renewalApplicationIds.has(payment.application_id)))
    .map((payment) => ({
      member_id: payment.member_id ?? null,
      // mode "offline" = a check / money order staff recorded (src/lib/offline-payments.ts).
      invoice_number: payment.mode === "offline" ? "Offline payment" : "Card payment",
      description: `${payment.product_name ?? "Certification renewal fee"} (renewal)`,
      amount_cents: payment.amount_cents ?? null,
      status: payment.status ?? "paid",
      refunded_cents: payment.refunded_cents ?? null,
      created_at: payment.created_at ?? null,
    }));
  const invoices = [...(invoicesData.rows as InvoiceInput[]), ...selfServeRenewals];
  const profiles = profilesData.rows;

  const pipeline = buildRenewalPipeline(certs, invoices, profiles);
  const { counts, outstandingCents, collectedCents } = pipeline;

  const stageRows = rowsForStage(pipeline, filter);
  const matchingRows = stageRows.filter((r) => matchesSearch(q, [r.memberName, r.email, r.certType, r.certNumber]));
  const rows = matchingRows.slice(0, LIST_LIMIT);
  const tabs = stageTabs(pipeline);

  // Per-credential detail for the rows on screen: CEU readiness against THAT
  // credential's schedule, and what "Approve renewal" would do.
  const ceusByMember = new Map<string, CeuLike[]>();
  for (const record of ceusData.rows) {
    const list = ceusByMember.get(record.member_id) ?? [];
    list.push({ hours: record.hours, category: record.category, status: "approved" });
    ceusByMember.set(record.member_id, list);
  }
  const openRenewalApplication = (memberId: string, certType: string | null) =>
    applicationsData.rows.find(
      (a) => a.member_id === memberId && ["submitted", "under_review"].includes(a.status ?? "") && (!a.cert_type || (a.cert_type ?? "").toLowerCase() === (certType ?? "").toLowerCase()),
    ) ?? null;

  const detailFor = (r: (typeof rows)[number]) => {
    const schedule = findScheduleFor(schedules, r.certType);
    const compliance = schedule ? computeCompliance(ceusByMember.get(r.memberId) ?? [], requirementsFromSchedule(schedule)) : null;
    const preview = r.certId
      ? decideRenewal({
          cert: { id: r.certId, member_id: r.memberId, cert_type: r.certType, cert_number: r.certNumber, status: r.certStatus, expiration_date: r.expirationDate },
          schedules,
          payments: payments.filter((p) => p.member_id === r.memberId),
          invoices: (invoicesData.rows as RenewalInvoiceRow[]).filter((inv) => inv.member_id === r.memberId),
          applications: applicationsData.rows.filter((a) => a.member_id === r.memberId),
          priorApprovals,
          overrideUnpaid: true,
          overrideReason: PREVIEW_REASON,
        })
      : null;
    const lastApproval = priorApprovals
      .filter((a) => a.certificationId === r.certId && a.approvedAt)
      .sort((a, b) => (b.approvedAt ?? "").localeCompare(a.approvedAt ?? ""))[0];
    return { schedule, compliance, preview, lastApproval, application: openRenewalApplication(r.memberId, r.certType) };
  };

  return (
    <>
      <h1 className="text-2xl font-bold">Renewals Pipeline</h1>
      <p className="mb-6 text-muted">
        Every credential that is expiring soon, being renewed, or lapsed. For each one: check continuing
        education against that credential&apos;s requirements on the{" "}
        <Link href="/admin/schedules" className="font-semibold text-brand hover:underline">Cert Schedules</Link> page,
        record the renewal fee when the check or money order arrives, then approve the renewal. Approving moves the
        expiration date forward by the credential&apos;s renewal cycle, notifies the member and is written to the audit log.
        Days are counted in Arizona time.
      </p>
      {loadError && (
        <p className="mb-6 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
          Some renewal data could not be loaded, so this page may be incomplete: {loadError}
        </p>
      )}

      {/* ── KPI cards ── */}
      <section className="mb-8">
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-4">
          <StatCard label="Lapsed" value={counts.lapsed} />
          <StatCard label="Upcoming" value={counts.upcoming} />
          <StatCard label="Invoiced" value={counts.invoiced} />
          <StatCard label="Paid — processing" value={counts.paid_processing} />
          <StatCard label="Renewed" value={counts.renewed} />
          <StatCard label="Outstanding renewal revenue" value={formatMoney(outstandingCents)} />
          <StatCard label="Collected renewal revenue (net of refunds)" value={formatMoney(collectedCents)} />
        </div>
      </section>

      {/* ── Stage filter ── */}
      <section className="mb-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by stage">
          {tabs.map((t) => {
            const active = t.key === filter;
            const query = new URLSearchParams();
            if (t.key !== "all") query.set("stage", t.key);
            if (q) query.set("q", q);
            const href = query.toString() ? `/admin/renewals?${query}` : "/admin/renewals";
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

      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        {filter !== "all" && <input type="hidden" name="stage" value={filter} />}
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Search by member, email or certificate number</span>
          <input name="q" defaultValue={q} className={`${field} w-72`} placeholder="e.g. Garcia" />
        </label>
        <button type="submit" className={button}>Search</button>
        {q && <Link href={filter === "all" ? "/admin/renewals" : `/admin/renewals?stage=${filter}`} className="pb-2 text-sm font-semibold text-brand hover:underline">Clear</Link>}
        <a href="/api/admin/export/expiring" className={button}>Expiring CSV</a>
      </form>
      {matchingRows.length > rows.length && (
        <p className="mb-3 text-sm text-muted">Showing the {rows.length} most urgent of {matchingRows.length} credentials. Pick a stage or search to narrow the list.</p>
      )}

      {/* ── Pipeline table ── */}
      <section className="mb-8">
        <div className="rounded-xl border border-line bg-surface overflow-x-auto" tabIndex={0} role="region" aria-label="Renewal pipeline">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Member</th>
                <th className="px-5 py-3">Credential</th>
                <th className="px-5 py-3">Expiration</th>
                <th className="px-5 py-3">Stage</th>
                <th className="px-5 py-3">Continuing education</th>
                <th className="px-5 py-3">Renewal fee</th>
                <th className="px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-muted">
                    {q
                      ? "No credentials match this search."
                      : filter === "all"
                        ? "No credentials are due for renewal, being renewed, or lapsed."
                        : `No credentials in the “${STAGE_META[filter].label}” stage.`}
                  </td>
                </tr>
              ) : (
                rows.map((r, i) => {
                  const { schedule, compliance, preview, lastApproval, application } = detailFor(r);
                  const credentialLabel = `${r.certType ?? "Credential"}${r.certNumber ? ` #${r.certNumber}` : ""}`;
                  const fee = preview?.ok ? preview.fee : null;
                  return (
                  <tr
                    key={r.certId ?? `${r.memberId}-${r.certNumber ?? r.certType ?? i}`}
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
                      <div className="tabular-nums">{formatBusinessDate(r.expirationDate)}</div>
                      <div className={`text-xs ${urgencyColorClass(r.daysToExpiry)}`}>
                        {relativeDays(r.daysToExpiry)}
                      </div>
                      {lastApproval && <div className="mt-1 text-xs text-muted">Renewal approved {formatBusinessDate(lastApproval.approvedAt)}</div>}
                    </td>
                    <td className="px-5 py-3">
                      <StageBadge stage={r.stage} />
                      {r.stage === "paid_processing" && preview?.ok && !fee && (
                        <div className="mt-1 max-w-[12rem] text-xs text-amber-700">The paid renewal fee on file is from an earlier cycle or was already used.</div>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {!schedule || !compliance ? (
                        <span className="text-amber-700">No schedule set for {r.certType ?? "this credential"}</span>
                      ) : (
                        <>
                          <div className={compliance.compliant ? "font-semibold text-success" : "font-semibold text-amber-700"}>
                            {compliance.compliant ? "Requirement met" : "Not complete"}
                          </div>
                          <div className="text-xs text-muted tabular-nums">
                            {compliance.totalApproved} of {compliance.requiredTotal} hours · Ethics {compliance.ethics} of {compliance.requiredEthics} · Cultural diversity {compliance.cultural} of {compliance.requiredCultural}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {fee ? (
                        <>
                          <div className="font-semibold text-success">Paid {formatMoney(fee.amountCents)}</div>
                          <div className="text-xs text-muted">{fee.paidOn ? formatBusinessDate(fee.paidOn) : ""} · {fee.label}</div>
                        </>
                      ) : r.invoiceId && r.invoiceStatus === "unpaid" ? (
                        <>
                          <div className="tabular-nums">Invoice {r.invoiceNumber} · {formatMoney(r.invoiceAmountCents ?? 0)}</div>
                          <div className="mb-2 text-xs text-muted">{paymentStatusLabel(r.invoiceStatus)}</div>
                          <RecordOfflinePayment compact targetType="invoice" targetId={r.invoiceId} memberId={r.memberId} defaultAmountCents={r.invoiceAmountCents} amountLocked />
                        </>
                      ) : application ? (
                        <>
                          <div className="text-amber-700">Not paid</div>
                          <Link href={`/admin/applications/${application.id}`} className="text-sm text-brand hover:underline">Record the fee on the renewal application →</Link>
                        </>
                      ) : r.stage === "renewed" ? (
                        <span className="text-muted">—</span>
                      ) : (
                        <>
                          <div className="text-amber-700">Not paid — no renewal invoice</div>
                          <Link href="/admin/invoices" className="text-sm text-brand hover:underline">Create a renewal invoice →</Link>
                          <div className="text-xs text-muted">Put the word “renewal” in the description so it is matched here.</div>
                        </>
                      )}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      {r.certId && preview?.ok && r.stage !== "renewed" ? (
                        <div className="mb-2">
                          <ApproveRenewalForm
                            certificationId={r.certId}
                            memberId={r.memberId}
                            memberName={r.memberName}
                            credential={credentialLabel}
                            currentExpiration={formatBusinessDate(preview.previousExpiration)}
                            newExpiration={formatBusinessDate(preview.newExpiration)}
                            cycleMonths={preview.cycleMonths}
                            feeSummary={fee ? `${formatMoney(fee.amountCents)}${fee.paidOn ? ` paid ${formatBusinessDate(fee.paidOn)}` : ""}` : null}
                            ceuShortfall={compliance ? ceuShortfallText(compliance) : null}
                          />
                        </div>
                      ) : preview && !preview.ok && preview.error !== "already_renewed" ? (
                        <p className="mb-2 max-w-xs whitespace-normal text-xs text-muted">{preview.message}</p>
                      ) : null}
                      <Link
                        href={`/admin/members/${r.memberId}`}
                        className="text-sm text-brand hover:underline"
                      >
                        Member record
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
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
