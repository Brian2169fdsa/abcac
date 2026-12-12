import { AppStatusControl } from "@/components/admin/app-status-control";
import { ApplyCertSyncButton } from "@/components/admin/apply-cert-sync-button";
import {
  ApplicationStageHistory,
  type ApplicationStatusAuditEntry,
} from "@/components/admin/application-stage-history";
import { ApplicationStageTrail } from "@/components/admin/application-stage-trail";
import Link from "next/link";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseStoredCertSyncPlan } from "@/lib/automation/workflows/cert-sync-apply";
import { formatDate as fmt } from "@/lib/format";
import { requireUserId } from "@/lib/auth/current-user";
import { isAdminRole } from "@/lib/auth/roles";
import { AUDIT_LOG_SELECT } from "@/lib/audit-log";
import {
  APPLICATIONS_NOT_DRAFT_OR,
  APPLICATION_AUDIT_TARGET_TABLE,
  APPLICATION_STATUS_AUDIT_ACTION,
  applicationHistoryTruncatedNote,
} from "@/lib/application-stages";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
  adminReadError,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";
function title(s: string | null) { return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()); }

/**
 * How many `admin_audit_log` rows the history read asks for, for the whole page
 * of applications at once.
 *
 * Generous on purpose: 50 applications with a handful of status moves each sits
 * far inside it, so the bound normally never bites. When it does, the read
 * reports it (`{ count: "exact" }`) and every entry-less row says its history
 * may have fallen outside the window instead of saying it has none — see
 * APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE. A bound whose being reached is
 * invisible is the bug src/lib/admin-list-window.ts exists to prevent, and it
 * would be the same bug here.
 */
const HISTORY_READ_LIMIT = 1000;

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
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const page = adminListPage(sp.page);
  const { from, to } = adminListRange(page);

  const sb = createSupabaseServerClient();
  const viewerId = await requireUserId();
  // Bounded, ordered on a total key, counted, and its error bound. This asked
  // for every non-draft row of `applications` and dropped the error, which made
  // a truncated list and a refused read look identical: "No applications." —
  // the page's own way of saying there is nothing to process. `applications`
  // takes a row per application ever filed and never shrinks, so PostgREST's
  // row ceiling would eventually answer with a silent prefix of it. The three
  // lookups below are keyed by the ids of the rows actually rendered, so they
  // are bounded by this window and need no bound of their own.
  const result = await sb
    .from("applications")
    .select("*, profiles(first_name,last_name,email)", { count: "exact" })
    // Not a draft — INCLUDING a row whose status is null, which `.neq` drops.
    // See APPLICATIONS_NOT_DRAFT_OR in src/lib/application-stages.ts.
    .or(APPLICATIONS_NOT_DRAFT_OR)
    .order("submitted_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  const list = adminListWindow<any>(result, { page, context: "admin/applications:list" });
  const rows = list.rows;

  // Fee-paid indicator: paid payment_submissions linked to these applications.
  const paidApplicationIds = new Set<string>();
  if (rows.length) {
    const { data: paidFees } = await sb
      .from("payment_submissions")
      .select("linked_record_id")
      .eq("linked_record_type", "applications")
      .eq("status", "paid")
      .in("linked_record_id", rows.map((a: any) => a.id));
    for (const fee of paidFees ?? []) if (fee.linked_record_id) paidApplicationIds.add(fee.linked_record_id);
  }

  // Certificate-issuance indicator: an approved initial/renewal application
  // with no certifications row pointing back at it yet still needs one.
  const issuedApplicationIds = new Set<string>();
  if (rows.length) {
    const { data: issued } = await sb
      .from("certifications")
      .select("source_application_id")
      .not("source_application_id", "is", null)
      .in("source_application_id", rows.map((a: any) => a.id));
    for (const row of issued ?? []) if (row.source_application_id) issuedApplicationIds.add(row.source_application_id);
  }

  // ── Who moved each application, and when ────────────────────────────────
  // `admin_audit_log` already records this: app-status-control.tsx inserts a
  // row with action "application_status", target_table "applications",
  // target_id the application, and details { status } after every status write.
  // No migration is needed to source the history; what IS needed is care about
  // the three ways an empty result lies.
  //
  //   1. A FAILED read. supabase-js resolves it, `data` is null, and `?? []`
  //      turns a database fault into "nothing has happened to this
  //      application" — beside a status, that invites a reviewer to re-decide
  //      it. `adminReadError` binds the error so the panel can say so instead.
  //   2. A HIDDEN read. Migration 064 gives admin_audit_log no staff SELECT
  //      policy, deliberately. RLS filters rows without raising an error, so a
  //      limited-staff viewer gets a successful read of zero rows — identical
  //      to an application with no history. Hence the viewer's role is read
  //      below and passed down; a role we could not read counts as "cannot",
  //      because guessing the wrong way prints "no entry recorded" to the one
  //      tier the log is hidden from.
  //   3. A TRUNCATED read. Bounded and counted, and the bound being reached
  //      changes the empty-state sentence rather than passing unnoticed.
  const historyEntries = new Map<string, ApplicationStatusAuditEntry[]>();
  let historyReadFailed = false;
  let historyIncomplete = false;
  let historyTruncatedNote: string | null = null;
  if (rows.length) {
    const historyResult = await sb
      .from("admin_audit_log")
      .select(AUDIT_LOG_SELECT, { count: "exact" })
      .eq("target_table", APPLICATION_AUDIT_TARGET_TABLE)
      .eq("action", APPLICATION_STATUS_AUDIT_ACTION)
      .in("target_id", rows.map((a: any) => a.id))
      .order("created_at", { ascending: false })
      .limit(HISTORY_READ_LIMIT);
    historyReadFailed = Boolean(
      adminReadError(historyResult, "admin/applications:status-history"),
    );
    if (!historyReadFailed) {
      const entries = ((historyResult.data as (ApplicationStatusAuditEntry & {
        target_id?: string | null;
      })[] | null) ?? []);
      for (const entry of entries) {
        if (!entry.target_id) continue;
        const bucket = historyEntries.get(entry.target_id);
        if (bucket) bucket.push(entry);
        else historyEntries.set(entry.target_id, [entry]);
      }
      const total = typeof historyResult.count === "number" ? historyResult.count : entries.length;
      historyIncomplete = total > entries.length;
      if (historyIncomplete) {
        historyTruncatedNote = applicationHistoryTruncatedNote(entries.length, total);
      }
    }
  }

  // Can this viewer read `admin_audit_log` at all? Only admin|superadmin hold a
  // SELECT policy on it (migration 064). A role read that fails leaves this
  // false on purpose: see point 2 above.
  const viewerRoleResult = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", viewerId)
    .maybeSingle();
  const viewerCanReadAudit =
    !viewerRoleResult.error && isAdminRole(viewerRoleResult.data?.portal_role);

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
      <p className="mb-6 text-muted">Update certification and recertification application status. A change shows up in the member&apos;s portal straight away; no email is sent, so tell them yourself if it is urgent. The stage column shows the same ordered stages the member sees on their own Application Status page.</p>
      {historyTruncatedNote && (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {historyTruncatedNote}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Type</th><th className="px-5 py-3">Cert / request details</th>
              <th className="px-5 py-3">Signed</th><th className="px-5 py-3">Fee</th><th className="px-5 py-3">Submitted</th>
              <th className="px-5 py-3">Stage &amp; history</th><th className="px-5 py-3">Status &amp; note to the member</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-muted">{list.loadError ?? "No applications."}</td></tr>
            ) : rows.map((a: any) => {
              const sync = a.app_type === "cert_sync" ? syncDetails(a.member_notes) : null;
              const digital = digitalDetails(a.member_notes);
              return <tr key={a.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">{digital ? <Link href={`/admin/applications/${a.id}`} className="font-semibold text-brand hover:underline">{[a.profiles?.first_name, a.profiles?.last_name].filter(Boolean).join(" ") || a.profiles?.email || "—"}</Link> : ([a.profiles?.first_name, a.profiles?.last_name].filter(Boolean).join(" ") || a.profiles?.email || "—")}</td>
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
                  {["initial", "initial_certification", "renewal"].includes(a.app_type) && a.status === "approved" && a.cert_type && !issuedApplicationIds.has(a.id) && (
                    <Link href={`/admin/members/${a.member_id}#certifications`} className="mt-2 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-200">
                      Needs certificate →
                    </Link>
                  )}
                </td>
                <td className="px-5 py-3 text-muted">{a.signature_name ? `✓ ${a.signature_name}` : "—"}</td>
                <td className="px-5 py-3">{!["initial", "renewal", "ceu_workshop", "cert_sync"].includes(a.app_type) ? <span className="text-muted">—</span> : paidApplicationIds.has(a.id) ? <span className="rounded-full bg-success/10 px-2.5 py-1 text-xs font-semibold text-success">Fee paid</span> : <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Unpaid</span>}</td>
                <td className="px-5 py-3 text-muted">{fmt(a.submitted_at)}</td>
                {/* The rows in hand came back from a read whose error is
                    already bound by adminListWindow above — a failed list read
                    renders no rows at all — so `readFailed` is false here and
                    the trail's fault branch is reached by a status value the
                    stages do not cover, not by this call site. */}
                <td className="px-5 py-3">
                  <ApplicationStageTrail status={a.status ?? null} />
                  <div className="mt-2 max-w-xs border-t border-line pt-2">
                    <ApplicationStageHistory
                      entries={historyEntries.get(a.id) ?? []}
                      readFailed={historyReadFailed}
                      viewerCanReadAudit={viewerCanReadAudit}
                      historyIncomplete={historyIncomplete}
                    />
                  </div>
                </td>
                <td className="px-5 py-3">
                  {/* The note travels with the status in one write
                      (src/lib/application-decision.ts). It is the
                      MEMBER-FACING `admin_notes` column, which could
                      previously only be written from the member detail
                      page — so the reviewer rejecting a packet here had
                      no way to leave the note the member is sent to
                      read. */}
                  <AppStatusControl id={a.id} status={a.status} memberId={a.member_id} appType={a.app_type} note={{ current: a.admin_notes ?? null }} />
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      {!list.loadError && (
        <AdminListPager
          list={list}
          noun="application"
          prevHref={page > 1 ? adminListHref("/admin/applications", sp, "page", page - 1) : null}
          nextHref={page < list.lastPage ? adminListHref("/admin/applications", sp, "page", page + 1) : null}
        />
      )}
    </>
  );
}
