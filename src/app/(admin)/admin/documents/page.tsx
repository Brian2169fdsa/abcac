import { ReviewActions } from "@/components/admin/review-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { RequestDocumentForm } from "@/components/admin/request-document";
import { memberPickerOptions } from "@/lib/member-picker";
import { FulfillRequestButton } from "@/components/admin/fulfill-request-button";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDate as fmt } from "@/lib/format";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
  PENDING_STATUS_FILTER,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";

interface ProfileEmbed {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

interface ProfileRow extends ProfileEmbed {
  id: string;
}

interface DocumentRow {
  id: string;
  member_id: string | null;
  document_type: string | null;
  file_name: string | null;
  file_path: string | null;
  uploaded_at: string | null;
  status: string | null;
  profiles: ProfileEmbed | null;
}

interface DocumentRequestRow {
  id: string;
  document_type: string;
  note: string | null;
  status: string;
  created_at: string | null;
  profiles: ProfileEmbed | null;
}

function memberName(p: ProfileEmbed | null): string {
  if (!p) return "—";
  const full = [p.first_name, p.last_name].filter(Boolean).join(" ");
  return full || p.email || "—";
}

const DOCUMENT_SELECT = "*, profiles(first_name,last_name,email)";

export default async function AdminDocuments({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const reviewPage = adminListPage(sp.review);
  const decidedPage = adminListPage(sp.decided);
  const requestsPage = adminListPage(sp.requests);
  const reviewRange = adminListRange(reviewPage);
  const decidedRange = adminListRange(decidedPage);
  const requestsRange = adminListRange(requestsPage);

  const sb = createSupabaseServerClient();

  // Every read here was unbounded, and `documents` and `document_requests` both
  // grow for ever — one row per member upload and one per staff request. An
  // unbounded read is answered by PostgREST with a silent prefix of the table
  // once it passes the project's row ceiling: no error, no flag, just fewer
  // rows, which a console page then renders as though it were the whole table.
  //
  // Document review is split into two bounded windows for the same reason the
  // CEU queue is (src/lib/admin-ceu-queue.ts): uploaded_at DESC drops the
  // OLDEST rows, and an undecided upload is the one piece of work on this page,
  // so a member's document would sit unreviewed behind years of decided
  // history. Undecided oldest-first, decided newest-first, both counted.
  const [pendingDocResult, decidedDocResult, profileResult, requestResult] = await Promise.all([
    sb
      .from("documents")
      .select(DOCUMENT_SELECT, { count: "exact" })
      .or(PENDING_STATUS_FILTER)
      .order("uploaded_at", { ascending: true })
      .order("id", { ascending: true })
      .range(reviewRange.from, reviewRange.to),
    sb
      .from("documents")
      .select(DOCUMENT_SELECT, { count: "exact" })
      .not("status", "is", null)
      .not("status", "ilike", "pending")
      .order("uploaded_at", { ascending: false })
      .order("id", { ascending: false })
      .range(decidedRange.from, decidedRange.to),
    // The member picker needs every member to be choosable, so this one is
    // bounded by the roster itself (288 rows, far below any ceiling) rather
    // than by a page. Ordered, with `id` as the tiebreaker, and its error bound
    // so a failed read says so instead of silently emptying the picker.
    sb.from("profiles").select("id,first_name,last_name,email").order("last_name", { ascending: true }).order("id", { ascending: true }),
    sb
      .from("document_requests")
      .select(DOCUMENT_SELECT, { count: "exact" })
      .eq("status", "open")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(requestsRange.from, requestsRange.to),
  ]);

  const pendingDocs = adminListWindow<DocumentRow>(pendingDocResult, { page: reviewPage, context: "admin/documents:pending" });
  const decidedDocs = adminListWindow<DocumentRow>(decidedDocResult, { page: decidedPage, context: "admin/documents:decided" });
  const requests = adminListWindow<DocumentRequestRow>(requestResult, { page: requestsPage, context: "admin/documents:requests" });

  // Already in the order the table wants: undecided uploads first, oldest
  // wait at the top, then the decided history newest-first.
  const rows = [...pendingDocs.rows, ...decidedDocs.rows];
  const docsError = pendingDocs.loadError ?? decidedDocs.loadError;
  // One label rule for every admin member picker (@/lib/member-picker). This
  // picker showed the name alone, which made the two "Brian Reinhart" accounts
  // a guess.
  const members = memberPickerOptions(((profileResult.data as ProfileRow[] | null) ?? []));
  const membersError = profileResult.error
    ? logAndMask("admin/documents:members", profileResult.error, ADMIN_LOAD_ERROR)
    : null;
  const openRequests = requests.rows;

  return (
    <>
      {/* Request a document from a member */}
      <h1 className="text-2xl font-bold">Request a Document</h1>
      <p className="mb-6 text-muted">Ask a member to upload a specific document. They will see the request highlighted on their Documents page.</p>
      {membersError && (
        <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{membersError}</p>
      )}
      <div className="mb-10">
        <RequestDocumentForm members={members} />
      </div>

      {/* Open document requests */}
      <h2 className="mb-2 text-xl font-bold">Open Document Requests</h2>
      <p className="mb-4 text-muted">Requests that have not yet been fulfilled by the member.</p>
      <div className="mb-10 overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th>
              <th className="px-5 py-3">Requested Document</th>
              <th className="px-5 py-3">Note</th>
              <th className="px-5 py-3">Requested</th>
              <th className="px-5 py-3">Action</th>
            </tr>
          </thead>
          <tbody>
            {openRequests.length === 0 ? (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-muted">{requests.loadError ?? "No open requests."}</td></tr>
            ) : openRequests.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">{memberName(r.profiles)}</td>
                <td className="px-5 py-3 font-semibold">{r.document_type}</td>
                <td className="px-5 py-3 text-muted">{r.note ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(r.created_at)}</td>
                <td className="px-5 py-3"><FulfillRequestButton id={r.id} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!requests.loadError && (
        <AdminListPager
          list={requests}
          noun="open request"
          prevHref={requestsPage > 1 ? adminListHref("/admin/documents", sp, "requests", requestsPage - 1) : null}
          nextHref={requestsPage < requests.lastPage ? adminListHref("/admin/documents", sp, "requests", requestsPage + 1) : null}
        />
      )}

      {/* Existing document review table */}
      <h2 className="mb-2 text-xl font-bold">Document Review</h2>
      <p className="mb-4 text-muted">Approve or reject member-uploaded documents. Members are emailed on status changes.</p>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Type</th><th className="px-5 py-3">File</th>
              <th className="px-5 py-3">Uploaded</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-muted">{docsError ?? "No documents."}</td></tr>
            ) : rows.map((d) => (
              <tr key={d.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">{memberName(d.profiles)}</td>
                <td className="px-5 py-3 text-muted">{d.document_type ?? "—"}</td>
                <td className="px-5 py-3">{d.file_path ? <ViewFileButton bucket="member-documents" path={d.file_path} label={d.file_name || "View"} /> : "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(d.uploaded_at)}</td>
                <td className="px-5 py-3 capitalize text-muted">{d.status ?? "pending"}</td>
                <td className="px-5 py-3"><ReviewActions table="documents" id={d.id} status={d.status} memberId={d.member_id} documentType={d.document_type} fileName={d.file_name} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!docsError && (
        <>
          <AdminListPager
            list={pendingDocs}
            noun="document waiting for review"
            nounPlural="documents waiting for review"
            prevHref={reviewPage > 1 ? adminListHref("/admin/documents", sp, "review", reviewPage - 1) : null}
            nextHref={reviewPage < pendingDocs.lastPage ? adminListHref("/admin/documents", sp, "review", reviewPage + 1) : null}
          />
          <AdminListPager
            list={decidedDocs}
            noun="document already reviewed"
            nounPlural="documents already reviewed"
            prevHref={decidedPage > 1 ? adminListHref("/admin/documents", sp, "decided", decidedPage - 1) : null}
            nextHref={decidedPage < decidedDocs.lastPage ? adminListHref("/admin/documents", sp, "decided", decidedPage + 1) : null}
          />
        </>
      )}
    </>
  );
}
