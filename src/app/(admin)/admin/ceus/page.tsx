import { ReviewActions } from "@/components/admin/review-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDate as fmt } from "@/lib/format";
import {
  CEU_PENDING,
  CEU_QUEUE_EMPTY,
  CEU_QUEUE_SELECT,
  ceuQueueMemberLabel,
  ceuQueueView,
  isPendingCeu,
} from "@/lib/admin-ceu-queue";

export const dynamic = "force-dynamic";

export default async function AdminCeus() {
  const sb = createSupabaseServerClient();
  // `error` is destructured deliberately: supabase-js resolves a failed read,
  // so dropping it printed "No CEU submissions." over a real backlog. The
  // ordering, the pending count and that sentence all live in
  // src/lib/admin-ceu-queue.ts — a route module may not export consts of its
  // own, and the queue's behaviour is worth testing without a database.
  const { data, error } = await sb
    .from("ceu_records")
    .select(CEU_QUEUE_SELECT)
    .order("submitted_at", { ascending: false });
  const { rows, pending, loadError } = ceuQueueView({ data, error });

  return (
    <>
      <h1 className="text-2xl font-bold">CEU Review</h1>
      <p className="mb-6 text-muted">
        Approve or reject submitted continuing-education hours. Only approved hours count toward a
        member&rsquo;s renewal requirement, so an unreviewed submission reads on their own tracker
        as hours they still owe.
      </p>
      {loadError ? (
        <p className="mb-6 rounded-xl border border-line bg-surface px-5 py-4 text-sm text-muted">
          {loadError}
        </p>
      ) : (
        <p className="mb-6 text-sm font-semibold text-ink">
          {pending === 0
            ? "Nothing is waiting for a decision."
            : `${pending} submission${pending === 1 ? "" : "s"} waiting for a decision, longest wait first.`}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Course</th><th className="px-5 py-3">Hrs</th>
              <th className="px-5 py-3">Category</th><th className="px-5 py-3">Completed</th><th className="px-5 py-3">Cert</th>
              <th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-5 py-8 text-center text-muted">
                  {loadError ? loadError : CEU_QUEUE_EMPTY}
                </td>
              </tr>
            ) : rows.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">{ceuQueueMemberLabel(r)}</td>
                <td className="px-5 py-3 text-muted">{r.course_name ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{r.hours ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{r.category ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(r.completion_date)}</td>
                {/* No certificate is a legitimate state — the member's form makes
                    it optional, and a submission whose upload failed keeps its
                    hours with certificate_url null rather than pointing at a file
                    that is not there. Say which it is so a reviewer knows whether
                    to ask for one. */}
                <td className="px-5 py-3">
                  {r.certificate_url ? (
                    <ViewFileButton bucket="ceu-certificates" path={r.certificate_url} />
                  ) : (
                    <span className="text-xs text-muted">Not attached</span>
                  )}
                </td>
                <td className="px-5 py-3 capitalize text-muted">{r.status ?? "pending"}</td>
                {/* The normalised status, not the raw column. A row whose status
                    is null IS pending (migration 001's default), and handing the
                    control a null offered "Reopen" — which sets the record to
                    pending, the state it was already in — instead of Approve and
                    Reject. The cell above has always printed it as pending, so
                    the two now agree. */}
                <td className="px-5 py-3">
                  <ReviewActions table="ceu_records" id={r.id} status={isPendingCeu(r) ? CEU_PENDING : String(r.status)} memberId={r.member_id} courseName={r.course_name} hours={r.hours} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
