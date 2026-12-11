import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TESTING_STATUS_LABELS } from "@/lib/testing-requests";
import { fetchAllPages, formatBusinessDate } from "@/lib/admin-reports";
import { matchesSearch, param } from "../finance/helpers";
import { STAFF_TESTING_STATUS_LABELS, staffTestingStatusLabel, testingPaymentLabel, sortTestingQueue } from "./helpers";

export const dynamic = "force-dynamic";

const LIST_LIMIT = 500;
const field = "h-10 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const button =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

const COLUMNS =
  "id,exam_code,testing_mode,status,payment_status,tester_first_name,tester_last_name,tester_email,purchaser_first_name,purchaser_last_name,purchaser_email,accommodations_requested,submitted_at";

interface TestingRow {
  id: string;
  exam_code: string;
  testing_mode: string;
  status: string;
  payment_status: string;
  tester_first_name: string;
  tester_last_name: string;
  tester_email: string;
  purchaser_first_name: string | null;
  purchaser_last_name: string | null;
  purchaser_email: string | null;
  accommodations_requested: boolean;
  submitted_at: string;
}

export default async function AdminTestingPage({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const q = param(searchParams?.q);
  const statusParam = param(searchParams?.status);
  // Only the six statuses the table allows (migration 038) are accepted.
  const status = statusParam in TESTING_STATUS_LABELS ? statusParam : "";
  const filtered = Boolean(q || status);

  // A search or status filter looks at every request; the plain queue shows the
  // most recent ones.
  let rows: TestingRow[] = [];
  let loadError: string | null = null;
  if (filtered) {
    const all = await fetchAllPages<TestingRow>((from, to) => {
      let query = sb.from("testing_requests").select(COLUMNS);
      if (status) query = query.eq("status", status);
      return query.order("submitted_at", { ascending: false }).order("id", { ascending: true }).range(from, to);
    });
    loadError = all.error;
    rows = all.rows.filter((r) =>
      matchesSearch(q, [r.tester_first_name, r.tester_last_name, r.tester_email, r.purchaser_first_name, r.purchaser_last_name, r.purchaser_email, r.exam_code]),
    );
  } else {
    const { data, error } = await sb.from("testing_requests").select(COLUMNS).order("submitted_at", { ascending: false }).limit(LIST_LIMIT);
    rows = (data ?? []) as TestingRow[];
    loadError = error?.message ?? null;
  }
  // Work that needs staff first (paid → processing → on hold → awaiting
  // payment), then the rest; newest first inside each group.
  const sorted = sortTestingQueue(rows);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Exam Pre-Registration</h1>
          <p className="mt-1 text-muted">
            Candidate exam requests. Paid requests waiting for ABCAC to pre-register them with the testing vendor (SMT) are listed first; unpaid, completed and cancelled requests follow. Open a request to record a check or money order.
          </p>
        </div>
      </div>

      <form method="get" className="mt-5 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Search by candidate or purchaser name or email</span>
          <input name="q" defaultValue={q} className={`${field} w-72`} placeholder="e.g. Garcia" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Status</span>
          <select name="status" defaultValue={status} className={field}>
            <option value="">Any status</option>
            {Object.entries(STAFF_TESTING_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button type="submit" className={button}>Apply</button>
        {filtered && <Link href="/admin/testing" className="pb-2 text-sm font-semibold text-brand hover:underline">Clear</Link>}
      </form>

      {loadError && <p className="mt-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Could not load testing requests: {loadError}</p>}
      {!filtered && rows.length >= LIST_LIMIT && <p className="mt-4 text-sm text-muted">Showing the {LIST_LIMIT} most recent requests. Search or pick a status to look through older ones.</p>}
      {filtered && <p className="mt-4 text-sm text-muted">{rows.length} request{rows.length === 1 ? "" : "s"} match.</p>}

      <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line bg-bg text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Tester</th>
                <th className="px-5 py-3">Exam</th>
                <th className="px-5 py-3">Mode</th>
                <th className="px-5 py-3">Payment</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Submitted</th>
                <th className="px-5 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr><td colSpan={7} className="px-5 py-10 text-center text-muted">{filtered ? "No testing requests match this search." : "No testing requests yet."}</td></tr>
              ) : sorted.map((request) => (
                <tr key={request.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-4">
                    <p className="font-semibold">{request.tester_first_name} {request.tester_last_name}</p>
                    <p className="text-xs text-muted">{request.tester_email}</p>
                    {request.accommodations_requested && <span className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">Accommodations</span>}
                  </td>
                  <td className="px-5 py-4 font-semibold">{request.exam_code}</td>
                  <td className="px-5 py-4 text-muted">{request.testing_mode === "remote" ? "Remote" : "In person"}</td>
                  <td className="px-5 py-4 text-muted">{testingPaymentLabel(request.payment_status)}</td>
                  <td className="px-5 py-4 text-muted">{staffTestingStatusLabel(request.status)}</td>
                  <td className="px-5 py-4 text-muted">{formatBusinessDate(request.submitted_at)}</td>
                  <td className="px-5 py-4"><Link href={`/admin/testing/${request.id}`} className="font-semibold text-brand">Review →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
