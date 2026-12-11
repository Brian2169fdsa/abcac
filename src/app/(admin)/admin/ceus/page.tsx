import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { ReviewActions } from "@/components/admin/review-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
function fmt(d: string | null) { return d ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "—"; }

const DECIDED_LIMIT = 100;

export default async function AdminCeus() {
  await requireStaff();
  const sb = createSupabaseServerClient();
  // Pending submissions first (oldest at the top so nothing waits unseen), then
  // the most recently decided ones for reference / reopening.
  const cols = "*, profiles(first_name,last_name,email)";
  const [pending, decided] = await Promise.all([
    sb.from("ceu_records").select(cols).eq("status", "pending").order("submitted_at", { ascending: true }).limit(500),
    sb.from("ceu_records").select(cols).neq("status", "pending").order("reviewed_at", { ascending: false, nullsFirst: false }).limit(DECIDED_LIMIT),
  ]);
  const loadError = pending.error?.message ?? decided.error?.message ?? null;
  const rows = [...(pending.data ?? []), ...(decided.data ?? [])];

  return (
    <>
      <h1 className="text-2xl font-bold">CEU Review</h1>
      <p className="mb-6 text-muted">
        Approve or reject submitted continuing-education hours. Pending submissions are listed first (oldest at the top), followed by
        the {DECIDED_LIMIT} most recently reviewed. A member&apos;s full CEU history is on their member page.
      </p>
      {loadError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Could not load CEU submissions: {loadError}</p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Course / Provider</th><th className="px-5 py-3">Hrs</th>
              <th className="px-5 py-3">Category</th><th className="px-5 py-3">Completed</th><th className="px-5 py-3">Cert</th>
              <th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-muted">No CEU submissions.</td></tr>
            ) : rows.map((r: any) => (
              <tr key={r.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3"><Link href={`/admin/members/${r.member_id}`} className="font-semibold text-brand hover:underline">{[r.profiles?.first_name, r.profiles?.last_name].filter(Boolean).join(" ") || r.profiles?.email || "View member"}</Link></td>
                <td className="px-5 py-3 text-muted">
                  <div>{r.course_name ?? "—"}</div>
                  {r.provider && <div className="text-xs">{r.provider}</div>}
                </td>
                <td className="px-5 py-3 text-muted">{r.hours ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{r.category ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(r.completion_date)}</td>
                <td className="px-5 py-3">{r.certificate_url ? <ViewFileButton bucket="ceu-certificates" path={r.certificate_url} /> : "—"}</td>
                <td className="px-5 py-3 text-muted">
                  <span className="capitalize">{r.status ?? "pending"}</span>
                  {r.status !== "pending" && r.admin_notes && <div className="mt-1 max-w-xs whitespace-pre-line text-xs"><span className="font-semibold">Note to member:</span> {r.admin_notes}</div>}
                </td>
                <td className="px-5 py-3"><ReviewActions table="ceu_records" id={r.id} status={r.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
