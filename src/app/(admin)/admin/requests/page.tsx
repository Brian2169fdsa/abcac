import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { RequestReviewActions } from "@/components/admin/request-review-actions";
import { RecordOfflinePayment } from "@/components/admin/record-offline-payment";
import { ViewFileButton } from "@/components/view-file-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Sb = ReturnType<typeof createSupabaseServerClient>;

/** Open requests are always all shown (oldest first); decided ones are history. */
const PENDING_LIMIT = 500;
const DECIDED_LIMIT = 50;

function fmt(d: string | null) { return d ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "—"; }
function name(p: any) { return [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "—"; }

/** Member name linking to the staff cockpit (plain text when there is no member). */
function Member({ id, profile }: { id: string | null; profile: any }) {
  if (!id) return <>{name(profile)}</>;
  return <Link href={`/admin/members/${id}`} className="font-semibold text-brand hover:underline">{name(profile)}</Link>;
}

function Note({ label, text }: { label: string; text: string | null | undefined }) {
  const t = typeof text === "string" ? text.trim() : "";
  if (!t) return null;
  return <div className="mt-1 max-w-xs whitespace-pre-line text-xs text-muted"><span className="font-semibold">{label}:</span> {t}</div>;
}

/**
 * Pending requests (oldest first, so nothing waits unseen) followed by the
 * most recently decided ones. `select("*")` on purpose: the page keeps working
 * when a newer column (e.g. verification_requests.admin_notes, migration 059)
 * is not in the database yet.
 */
async function loadQueue(sb: Sb, table: string) {
  // `!member_id` names the foreign key to embed through: reciprocity_requests
  // also references profiles via reviewed_by (migration 017), and PostgREST
  // rejects an un-hinted embed as ambiguous (PGRST201) — which left the
  // reciprocity card permanently empty.
  const cols = "*, profiles!member_id(first_name,last_name,email)";
  const [open, decided] = await Promise.all([
    sb.from(table).select(cols).eq("status", "pending").order("submitted_at", { ascending: true }).limit(PENDING_LIMIT),
    sb.from(table).select(cols).neq("status", "pending").order("submitted_at", { ascending: false }).limit(DECIDED_LIMIT),
  ]);
  return {
    rows: [...((open.data ?? []) as any[]), ...((decided.data ?? []) as any[])],
    error: open.error?.message ?? decided.error?.message ?? null,
    historyCapped: (decided.data ?? []).length >= DECIDED_LIMIT,
  };
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-6 rounded-xl border border-line bg-surface">
      <h2 className="border-b border-line px-5 py-3 text-base font-semibold">{title}</h2>
      <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">{children}</div>
    </div>
  );
}

export default async function AdminRequests() {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const [nc, ver, rec] = await Promise.all([
    loadQueue(sb, "name_change_requests"),
    loadQueue(sb, "verification_requests"),
    loadQueue(sb, "reciprocity_requests"),
  ]);
  const loadError = nc.error ?? ver.error ?? rec.error;
  const capped = nc.historyCapped || ver.historyCapped || rec.historyCapped;

  return (
    <>
      <h1 className="text-2xl font-bold">Member Requests</h1>
      <p className="mb-6 text-muted">
        Name changes, verification letters, and IC&amp;RC reciprocity transfers. Pending requests are listed first, oldest at the top
        {capped ? `; decided requests show the most recent ${DECIDED_LIMIT} per type (older ones are on each member's page)` : ""}.
      </p>
      {loadError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Some requests could not be loaded: {loadError}</p>
      )}

      <Card title="Name Change Requests">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Member</th><th className="px-5 py-3">Current</th><th className="px-5 py-3">New</th>
            <th className="px-5 py-3">Reason</th><th className="px-5 py-3">Doc</th><th className="px-5 py-3">Submitted</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {nc.rows.length === 0 ? <tr><td colSpan={8} className="px-5 py-6 text-center text-muted">None.</td></tr> :
              nc.rows.map((r: any) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3"><Member id={r.member_id} profile={r.profiles} /></td>
                  <td className="px-5 py-3 text-muted">{r.current_name}</td>
                  <td className="px-5 py-3 text-muted">{r.new_name}</td>
                  <td className="px-5 py-3 text-muted">{r.reason}</td>
                  <td className="px-5 py-3">{r.doc_path ? <ViewFileButton bucket="name-change-docs" path={r.doc_path} /> : "—"}</td>
                  <td className="px-5 py-3 text-muted">{fmt(r.submitted_at)}</td>
                  <td className="px-5 py-3 text-muted"><span className="capitalize">{r.status}</span>{r.status !== "pending" && <Note label="Note to member" text={r.admin_notes} />}</td>
                  <td className="px-5 py-3"><RequestReviewActions table="name_change_requests" id={r.id} status={r.status} /></td>
                </tr>
              ))}
          </tbody>
        </table>
      </Card>

      <Card title="Verification Requests">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Source</th><th className="px-5 py-3">Requester</th><th className="px-5 py-3">Verifying</th>
            <th className="px-5 py-3">Reason</th><th className="px-5 py-3">Submitted</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Result</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {ver.rows.length === 0 ? <tr><td colSpan={8} className="px-5 py-6 text-center text-muted">None.</td></tr> :
              ver.rows.map((r: any) => {
                const isPublic = r.source === "public";
                const requester = isPublic
                  ? [r.requester_name, r.organization].filter(Boolean).join(" · ")
                  : name(r.profiles);
                const decided = r.status !== "pending";
                const subject = [r.subject_name, r.subject_cert_number].filter(Boolean).join(" · ") || (isPublic ? "—" : name(r.profiles));
                return (
                  <tr key={r.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3"><span className="rounded px-2 py-0.5 text-xs font-medium capitalize text-muted">{r.source ?? "portal"}</span></td>
                    <td className="px-5 py-3">
                      <div>{!isPublic && r.member_id ? <Member id={r.member_id} profile={r.profiles} /> : requester || "—"}</div>
                      <div className="text-xs text-muted">{isPublic ? r.requester_email ?? "—" : r.profiles?.email ?? "—"}</div>
                      {!isPublic && (r.recipient_name || r.recipient_email) && (
                        <div className="mt-1 text-xs text-muted"><span className="font-semibold">Send to:</span> {[r.recipient_name, r.recipient_email].filter(Boolean).join(" · ")}</div>
                      )}
                    </td>
                    <td className="px-5 py-3 text-muted">{subject}</td>
                    <td className="px-5 py-3 text-muted">{r.purpose}<Note label="Requester notes" text={r.notes} /></td>
                    <td className="px-5 py-3 text-muted">{fmt(r.submitted_at)}</td>
                    <td className="px-5 py-3 capitalize text-muted">{r.status}</td>
                    <td className="px-5 py-3 text-muted">
                      <span className="capitalize">{r.verification_result ? r.verification_result.replace(/_/g, " ") : "—"}</span>
                      {decided && <Note label="Note to member" text={r.admin_notes} />}
                      {decided && r.letter_path && <div className="mt-1"><ViewFileButton bucket="member-documents" path={r.letter_path} label="View letter" /></div>}
                    </td>
                    <td className="px-5 py-3"><RequestReviewActions table="verification_requests" id={r.id} status={r.status} /></td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </Card>

      <Card title="Reciprocity Requests">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-5 py-3">Member</th><th className="px-5 py-3">Direction</th><th className="px-5 py-3">Credential</th>
            <th className="px-5 py-3">From / To</th><th className="px-5 py-3">Submitted</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
          </tr></thead>
          <tbody>
            {rec.rows.length === 0 ? <tr><td colSpan={7} className="px-5 py-6 text-center text-muted">None.</td></tr> :
              rec.rows.map((r: any) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3"><Member id={r.member_id} profile={r.profiles} /></td>
                  <td className="px-5 py-3 capitalize text-muted">{(r.direction ?? "").replace(/_/g, " ")}</td>
                  <td className="px-5 py-3 text-muted">{r.credential ?? "—"}</td>
                  <td className="px-5 py-3 text-muted">
                    {r.direction === "into_az" ? (
                      <>
                        <div>{r.origin_board ?? r.destination ?? "—"}</div>
                        {r.origin_board_email && <div className="text-xs">{r.origin_board_email}</div>}
                      </>
                    ) : (
                      <>
                        <div>{r.destination ?? "—"}</div>
                        <div className="text-xs">{r.destination_board_email ?? (r.direction === "out_of_az" ? "No board email on file — the board will not be notified on approval" : "")}</div>
                      </>
                    )}
                    <Note label="Member's reason" text={r.reason} />
                  </td>
                  <td className="px-5 py-3 text-muted">{fmt(r.submitted_at)}</td>
                  <td className="px-5 py-3 text-muted"><span className="capitalize">{r.status}{r.direction === "out_of_az" && r.payment_status && r.payment_status !== "none" ? ` · fee ${r.payment_status}` : ""}</span>{r.status !== "pending" && <Note label="Note to member" text={r.admin_notes} />}</td>
                  <td className="px-5 py-3"><RequestReviewActions table="reciprocity_requests" id={r.id} status={r.status} />{r.direction === "out_of_az" && r.payment_status !== "paid" && !["rejected", "denied", "cancelled"].includes(r.status ?? "") && r.member_id && <div className="mt-2"><RecordOfflinePayment compact targetType="reciprocity_request" targetId={r.id} memberId={r.member_id} defaultAmountCents={r.fee_cents > 0 ? r.fee_cents : 15000} /></div>}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
