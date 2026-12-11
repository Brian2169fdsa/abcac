import { requireStaff } from "@/lib/auth/current-user";
import { AppStatusControl } from "@/components/admin/app-status-control";
import { ApplyCertSyncButton } from "@/components/admin/apply-cert-sync-button";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseStoredCertSyncPlan } from "@/lib/automation/workflows/cert-sync-apply";
import { fetchAllPages, formatBusinessDate } from "@/lib/admin-reports";
import { param } from "../finance/helpers";
import { APPLICATION_STATUS_FILTERS, applicationTypeOptions, filterApplications, nextStepFor, titleCase } from "./helpers";

export const dynamic = "force-dynamic";
/** Dates are shown in Arizona time. */
const fmt = formatBusinessDate;
const title = titleCase;

/** How many applications the list shows at once (filter or search to narrow it). */
const LIST_LIMIT = 200;
const CHUNK = 200;
const field = "h-10 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const button =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

function syncDetails(notes: string | null) {
  if (!notes) return null;
  try {
    const details = JSON.parse(notes) as { requestKind?: string; submissionMode?: string; paperFileName?: string | null };
    if (details.requestKind !== "certification_sync") return null;
    return { ...details, plan: parseStoredCertSyncPlan(notes) };
  } catch { return null; }
}

function digitalDetails(notes: string | null) {
  if (!notes) return null;
  try {
    const details = JSON.parse(notes) as { requestKind?: string; workflowTitle?: string; submissionMode?: string; documents?: Array<{ annotations?: unknown[] }>; paperFileName?: string | null };
    return details.requestKind === "digital_application_packet" ? details : null;
  } catch { return null; }
}

export default async function AdminApplications({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const filters = { q: param(searchParams?.q), type: param(searchParams?.type), status: param(searchParams?.status) };
  const filtered = Boolean(filters.q || filters.type || filters.status);

  // Every submitted application, read in pages (one request returns at most
  // 1,000 rows), then filtered here so the Type menu lists every type on file.
  const loaded = await fetchAllPages<any>((from, to) =>
    sb
      .from("applications")
      .select("*, profiles(first_name,last_name,email)")
      .neq("status", "draft")
      .order("submitted_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );
  const allRows = loaded.rows;
  const typeOptions = applicationTypeOptions(allRows);
  const matching = filterApplications(allRows, filters);
  const rows = matching.slice(0, LIST_LIMIT);
  const rowIds = rows.map((a: any) => a.id as string);

  // Fee-paid indicator: paid payment_submissions linked to these applications.
  const paidApplicationIds = new Set<string>();
  for (let i = 0; i < rowIds.length; i += CHUNK) {
    const { data: paidFees } = await sb
      .from("payment_submissions")
      .select("linked_record_id")
      .eq("linked_record_type", "applications")
      .eq("status", "paid")
      .in("linked_record_id", rowIds.slice(i, i + CHUNK));
    for (const fee of paidFees ?? []) if (fee.linked_record_id) paidApplicationIds.add(fee.linked_record_id);
  }

  // Certificate-issuance indicator: an approved initial/renewal application
  // with no certifications row pointing back at it yet still needs one.
  const issuedApplicationIds = new Set<string>();
  for (let i = 0; i < rowIds.length; i += CHUNK) {
    const { data: issued } = await sb
      .from("certifications")
      .select("source_application_id")
      .not("source_application_id", "is", null)
      .in("source_application_id", rowIds.slice(i, i + CHUNK));
    for (const row of issued ?? []) if (row.source_application_id) issuedApplicationIds.add(row.source_application_id);
  }

  // Testing accommodations requests carry a testing_request_id — resolve the
  // linked exam pre-registration so staff see exactly which exam it is for.
  const linkedTestingRequests = new Map<string, { examCode: string; testingMode: string }>();
  const testingRequestIds = rows.filter((a: any) => a.testing_request_id).map((a: any) => a.testing_request_id);
  if (testingRequestIds.length) {
    const { data: linked } = await sb.from("testing_requests").select("id,exam_code,testing_mode").in("id", testingRequestIds);
    for (const request of linked ?? []) linkedTestingRequests.set(request.id, { examCode: request.exam_code, testingMode: request.testing_mode });
  }

  return (
    <>
      <h1 className="text-2xl font-bold">Applications</h1>
      <p className="mb-5 text-muted">Review certification and recertification applications. Open an application to see its packet, record a fee paid by check or money order, and send the member a note with your decision. Members are notified when the status changes.</p>
      <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Search by member name or email</span>
          <input name="q" defaultValue={filters.q} className={`${field} w-64`} placeholder="e.g. Garcia" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Type</span>
          <select name="type" defaultValue={filters.type} className={field}>
            <option value="">Any type</option>
            {typeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Status</span>
          <select name="status" defaultValue={filters.status} className={field}>
            {APPLICATION_STATUS_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <button type="submit" className={button}>Apply</button>
        {filtered && <Link href="/admin/applications" className="pb-2 text-sm font-semibold text-brand hover:underline">Clear</Link>}
      </form>
      {loaded.error && <p className="mb-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Some applications could not be loaded, so this list may be incomplete: {loaded.error}</p>}
      <p className="mb-3 text-sm text-muted">
        {matching.length > rows.length
          ? `Showing the ${rows.length} most recent of ${matching.length} applications. Filter or search to narrow the list.`
          : `${matching.length} application${matching.length === 1 ? "" : "s"}${filtered ? " match" : ""}.`}
      </p>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Type</th><th className="px-5 py-3">Cert / request details</th>
              <th className="px-5 py-3">Signed</th><th className="px-5 py-3">Fee</th><th className="px-5 py-3">Submitted</th><th className="px-5 py-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-muted">{filtered ? "No applications match these filters." : "No applications."}</td></tr>
            ) : rows.map((a: any) => {
              const sync = a.app_type === "cert_sync" ? syncDetails(a.member_notes) : null;
              const digital = digitalDetails(a.member_notes);
              const nextStep = nextStepFor(a, issuedApplicationIds.has(a.id));
              return <tr key={a.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3"><Link href={`/admin/applications/${a.id}`} className="font-semibold text-brand hover:underline">{[a.profiles?.first_name, a.profiles?.last_name].filter(Boolean).join(" ") || a.profiles?.email || "—"}</Link></td>
                <td className="px-5 py-3 text-muted">{title(a.app_type)}</td>
                <td className="px-5 py-3 text-muted">
                  <div>{a.cert_type ?? "—"}</div>
                  {sync && (
                    <div className="mt-1 text-xs">
                      {sync.plan
                        ? <>{sync.plan.items.length} credential(s) → {fmt(sync.plan.targetExpiration)} · {sync.plan.totalMonths} month(s) · ${(sync.plan.totalFeeCents / 100).toFixed(2)}</>
                        : "no computed plan (legacy or paper)"} · {title(sync.submissionMode ?? "digital")}{sync.paperFileName ? ` · ${sync.paperFileName}` : ""}
                    </div>
                  )}
                  {digital && <div className="mt-1 text-xs">{digital.workflowTitle} · {title(digital.submissionMode ?? "digital")} · {digital.documents?.reduce((total, document) => total + (document.annotations?.length ?? 0), 0) ?? 0} mark(s){digital.paperFileName ? ` · ${digital.paperFileName}` : ""}</div>}
                  {a.app_type === "testing_accommodations" && (
                    <div className="mt-1 text-xs">
                      {a.testing_request_id && linkedTestingRequests.has(a.testing_request_id) ? (
                        <Link href={`/admin/testing/${a.testing_request_id}`} className="font-semibold text-brand hover:underline">
                          For: {linkedTestingRequests.get(a.testing_request_id)!.examCode} · {linkedTestingRequests.get(a.testing_request_id)!.testingMode === "remote" ? "Remote" : "In person"} →
                        </Link>
                      ) : (
                        <span className="text-amber-700">Not linked to a pre-registration</span>
                      )}
                    </div>
                  )}
                  {sync?.plan && a.status === "under_review" && <div className="mt-2"><ApplyCertSyncButton applicationId={a.id} /></div>}
                  {nextStep && (
                    <Link href={nextStep.href} className="mt-2 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-200">
                      {nextStep.linkLabel} →
                    </Link>
                  )}
                </td>
                <td className="px-5 py-3 text-muted">{a.signature_name ? `✓ ${a.signature_name}` : "—"}</td>
                <td className="px-5 py-3">{!["initial", "renewal", "ceu_workshop", "cert_sync"].includes(a.app_type) ? <span className="text-muted">—</span> : paidApplicationIds.has(a.id) ? <span className="rounded-full bg-success/10 px-2.5 py-1 text-xs font-semibold text-success">Fee paid</span> : <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Unpaid</span>}</td>
                <td className="px-5 py-3 text-muted">{fmt(a.submitted_at)}</td>
                <td className="px-5 py-3"><AppStatusControl id={a.id} status={a.status} note={a.admin_notes} /></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
