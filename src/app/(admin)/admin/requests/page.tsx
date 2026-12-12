import { RequestReviewActions } from "@/components/admin/request-review-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDate as fmt } from "@/lib/format";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
  type AdminListWindow,
} from "@/lib/admin-list-window";
import { reciprocityStaffStatus } from "@/lib/request-rules";
import { RECIPROCITY_MEMBER_EMBED } from "@/lib/profile-embed";

export const dynamic = "force-dynamic";
function name(p: any) { return [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "—"; }

function Card({ title, footer, children }: { title: string; footer?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mb-6 rounded-xl border border-line bg-surface">
      <div className="border-b border-line px-5 py-3 font-semibold">{title}</div>
      <div className="overflow-x-auto">{children}</div>
      {footer ? <div className="border-t border-line px-5 pb-4">{footer}</div> : null}
    </div>
  );
}

/**
 * Each card's own page of its own table, with the summary sentence and the
 * links that reach the rest. Rendered outside the table's scroll box so it is
 * read as a statement about the list rather than part of it.
 */
function RequestsPager({
  list,
  noun,
  nounPlural,
  param,
  page,
  params,
}: {
  list: AdminListWindow<unknown>;
  noun: string;
  nounPlural?: string;
  param: string;
  page: number;
  params: Record<string, string | string[] | undefined>;
}) {
  if (list.loadError) return null;
  return (
    <AdminListPager
      list={list}
      noun={noun}
      nounPlural={nounPlural}
      prevHref={page > 1 ? adminListHref("/admin/requests", params, param, page - 1) : null}
      nextHref={page < list.lastPage ? adminListHref("/admin/requests", params, param, page + 1) : null}
    />
  );
}

export default async function AdminRequests({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const ncPage = adminListPage(sp.names);
  const verPage = adminListPage(sp.verifications);
  const recPage = adminListPage(sp.reciprocity);
  const ncRange = adminListRange(ncPage);
  const verRange = adminListRange(verPage);
  const recRange = adminListRange(recPage);

  const sb = createSupabaseServerClient();
  // All three cards asked for their whole table and dropped the error, which is
  // two failures with one appearance: PostgREST answers an over-large request
  // with a silent prefix, and supabase-js resolves a failed read with
  // `data: null`, so a truncated list and a refused one both render as "None."
  // — the card's own way of saying there is nothing to review. Each read is now
  // bounded to a page, ordered with `id` as the tiebreaker so the window cannot
  // shuffle between loads, counted so the card can say how many requests there
  // really are, and its error is bound and printed in place of "None."
  const [nc, ver, rec] = await Promise.all([
    sb.from("name_change_requests").select("*, profiles(first_name,last_name,email)", { count: "exact" }).order("submitted_at", { ascending: false }).order("id", { ascending: false }).range(ncRange.from, ncRange.to),
    sb.from("verification_requests").select("*, profiles(first_name,last_name,email)", { count: "exact" }).order("submitted_at", { ascending: false }).order("id", { ascending: false }).range(verRange.from, verRange.to),
    // reciprocity_requests has two FKs into profiles (member_id, reviewed_by),
    // so the embed names the one it means or PostgREST refuses the query and
    // this card renders empty. See src/lib/profile-embed.ts.
    sb.from("reciprocity_requests").select(`*, ${RECIPROCITY_MEMBER_EMBED}`, { count: "exact" }).order("submitted_at", { ascending: false }).order("id", { ascending: false }).range(recRange.from, recRange.to),
  ]);

  const ncList = adminListWindow<any>(nc, { page: ncPage, context: "admin/requests:name-changes" });
  const verList = adminListWindow<any>(ver, { page: verPage, context: "admin/requests:verifications" });
  const recList = adminListWindow<any>(rec, { page: recPage, context: "admin/requests:reciprocity" });

  return (
    <>
      <h1 className="text-2xl font-bold">Member Requests</h1>
      <p className="mb-6 text-muted">Name changes, verification letters, and IC&amp;RC reciprocity transfers.</p>

      <Card
        title="Name Change Requests"
        footer={<RequestsPager list={ncList} noun="name change request" param="names" page={ncPage} params={sp} />}
      >
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Member</th><th className="px-5 py-3">Current</th><th className="px-5 py-3">New</th>
            <th className="px-5 py-3">Reason</th><th className="px-5 py-3">Doc</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {ncList.rows.length === 0 ? <tr><td colSpan={7} className="px-5 py-6 text-center text-muted">{ncList.loadError ?? "None."}</td></tr> :
              ncList.rows.map((r: any) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3">{name(r.profiles)}</td>
                  <td className="px-5 py-3 text-muted">{r.current_name}</td>
                  <td className="px-5 py-3 text-muted">{r.new_name}</td>
                  <td className="px-5 py-3 text-muted">{r.reason}</td>
                  <td className="px-5 py-3">{r.doc_path ? <ViewFileButton bucket="name-change-docs" path={r.doc_path} /> : "—"}</td>
                  <td className="px-5 py-3 capitalize text-muted">{r.status}</td>
                  <td className="px-5 py-3"><RequestReviewActions table="name_change_requests" id={r.id} status={r.status} /></td>
                </tr>
              ))}
          </tbody>
        </table>
      </Card>

      <Card
        title="Verification Requests"
        footer={<RequestsPager list={verList} noun="verification request" param="verifications" page={verPage} params={sp} />}
      >
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Source</th><th className="px-5 py-3">Requester</th><th className="px-5 py-3">Verifying</th>
            <th className="px-5 py-3">Reason</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Result</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {verList.rows.length === 0 ? <tr><td colSpan={7} className="px-5 py-6 text-center text-muted">{verList.loadError ?? "None."}</td></tr> :
              verList.rows.map((r: any) => {
                const isPublic = r.source === "public";
                const requester = isPublic
                  ? [r.requester_name, r.organization].filter(Boolean).join(" · ")
                  : name(r.profiles);
                const subject = [r.subject_name, r.subject_cert_number].filter(Boolean).join(" · ") || (isPublic ? "—" : name(r.profiles));
                return (
                  <tr key={r.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3"><span className="rounded px-2 py-0.5 text-xs font-medium capitalize text-muted">{r.source ?? "portal"}</span></td>
                    <td className="px-5 py-3">
                      <div>{requester || "—"}</div>
                      <div className="text-xs text-muted">{r.requester_email ?? r.recipient_email ?? "—"}</div>
                    </td>
                    <td className="px-5 py-3 text-muted">{subject}</td>
                    <td className="px-5 py-3 text-muted">{r.purpose}</td>
                    <td className="px-5 py-3 capitalize text-muted">{r.status}</td>
                    <td className="px-5 py-3 capitalize text-muted">{r.verification_result ? r.verification_result.replace(/_/g, " ") : "—"}</td>
                    <td className="px-5 py-3"><RequestReviewActions table="verification_requests" id={r.id} status={r.status} /></td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </Card>

      <Card
        title="Reciprocity Requests"
        footer={<RequestsPager list={recList} noun="reciprocity request" param="reciprocity" page={recPage} params={sp} />}
      >
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Member</th><th className="px-5 py-3">Direction</th><th className="px-5 py-3">Credential</th>
            <th className="px-5 py-3">Destination</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {recList.rows.length === 0 ? <tr><td colSpan={6} className="px-5 py-6 text-center text-muted">{recList.loadError ?? "None."}</td></tr> :
              recList.rows.map((r: any) => {
                // An out-of-Arizona transfer whose $150 fee has not arrived is
                // waiting on the member, not on a reviewer — it says so here
                // instead of sitting in the queue looking like any other
                // pending request.
                const staffStatus = reciprocityStaffStatus(r);
                return (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3">{name(r.profiles)}</td>
                  <td className="px-5 py-3 capitalize text-muted">{(r.direction ?? "").replace(/_/g, " ")}</td>
                  <td className="px-5 py-3 text-muted">{r.credential ?? "—"}</td>
                  <td className="px-5 py-3 text-muted">{r.destination ?? "—"}</td>
                  <td className="px-5 py-3">
                    {staffStatus.awaitingPayment ? (
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">{staffStatus.label}</span>
                    ) : (
                      <span className="capitalize text-muted">{staffStatus.label}</span>
                    )}
                  </td>
                  <td className="px-5 py-3"><RequestReviewActions table="reciprocity_requests" id={r.id} status={r.status} /></td>
                </tr>
                );
              })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
