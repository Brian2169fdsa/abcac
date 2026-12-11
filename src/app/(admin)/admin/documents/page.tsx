import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { ReviewActions } from "@/components/admin/review-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { RequestDocumentForm } from "@/components/admin/request-document";
import { FulfillRequestButton } from "@/components/admin/fulfill-request-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
function fmt(d: string | null) { return d ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "—"; }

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
  member_id: string;
  related_cert: string | null;
  admin_notes: string | null;
  document_type: string | null;
  file_name: string | null;
  file_path: string | null;
  uploaded_at: string | null;
  status: string | null;
  profiles: ProfileEmbed | null;
}

interface DocumentRequestRow {
  id: string;
  member_id: string;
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

const DECIDED_LIMIT = 100;

async function allProfiles(sb: ReturnType<typeof createSupabaseServerClient>): Promise<{ data: ProfileRow[] }> {
  const all: ProfileRow[] = [];
  const PAGE = 1000;
  for (let from = 0; from < 20_000; from += PAGE) {
    const { data, error } = await sb
      .from("profiles")
      .select("id,first_name,last_name,email")
      .order("last_name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error || !data) break;
    all.push(...(data as ProfileRow[]));
    if (data.length < PAGE) break;
  }
  return { data: all };
}

function MemberLink({ id, profile }: { id: string; profile: ProfileEmbed | null }) {
  return <Link href={`/admin/members/${id}`} className="font-semibold text-brand hover:underline">{memberName(profile) === "—" ? "View member" : memberName(profile)}</Link>;
}

export default async function AdminDocuments() {
  await requireStaff();
  const sb = createSupabaseServerClient();

  // Review queue: pending uploads first (oldest at the top), then the most
  // recently reviewed ones for reference / reopening.
  const docCols = "*, profiles(first_name,last_name,email)";
  const [
    pendingDocs,
    decidedDocs,
    { data: profileData },
    { data: reqData, error: reqError },
  ] = await Promise.all([
    sb.from("documents").select(docCols).eq("status", "pending").order("uploaded_at", { ascending: true }).limit(500),
    sb.from("documents").select(docCols).neq("status", "pending").order("reviewed_at", { ascending: false, nullsFirst: false }).limit(DECIDED_LIMIT),
    // PostgREST returns at most 1,000 rows per request; page through so the
    // member picker is never silently cut short.
    allProfiles(sb),
    sb.from("document_requests").select("*, profiles(first_name,last_name,email)").eq("status", "open").order("created_at", { ascending: true }).limit(500),
  ]);
  const loadError = pendingDocs.error?.message ?? decidedDocs.error?.message ?? reqError?.message ?? null;

  const rows = [...((pendingDocs.data as DocumentRow[] | null) ?? []), ...((decidedDocs.data as DocumentRow[] | null) ?? [])];
  const members = ((profileData as ProfileRow[]) ?? []).map((p) => ({
    id: p.id,
    label: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "—",
  }));
  const openRequests = (reqData as DocumentRequestRow[]) ?? [];

  return (
    <>
      {/* Request a document from a member */}
      <h1 className="text-2xl font-bold">Request a Document</h1>
      <p className="mb-6 text-muted">Ask a member to upload a specific document. They will see the request highlighted on their Documents page.</p>
      {loadError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Some document data could not be loaded: {loadError}</p>
      )}
      <div className="mb-10">
        <RequestDocumentForm members={members} />
      </div>

      {/* Open document requests */}
      <h2 className="mb-2 text-xl font-bold">Open Document Requests</h2>
      <p className="mb-4 text-muted">Requests that have not yet been fulfilled by the member, oldest first. Mark one fulfilled once the requested document has arrived (uploaded below, or received another way).</p>
      <div className="mb-10 overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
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
              <tr><td colSpan={5} className="px-5 py-8 text-center text-muted">No open requests.</td></tr>
            ) : openRequests.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3"><MemberLink id={r.member_id} profile={r.profiles} /></td>
                <td className="px-5 py-3 font-semibold">{r.document_type}</td>
                <td className="px-5 py-3 text-muted">{r.note ?? "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(r.created_at)}</td>
                <td className="px-5 py-3"><FulfillRequestButton id={r.id} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Existing document review table */}
      <h2 className="mb-2 text-xl font-bold">Document Review</h2>
      <p className="mb-4 text-muted">Approve or reject member-uploaded documents. Members are notified on status changes. Pending uploads are listed first (oldest at the top), followed by the {DECIDED_LIMIT} most recently reviewed; a member&apos;s full document history is on their member page.</p>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Type</th><th className="px-5 py-3">File</th>
              <th className="px-5 py-3">Uploaded</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-muted">No documents.</td></tr>
            ) : rows.map((d) => (
              <tr key={d.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3"><MemberLink id={d.member_id} profile={d.profiles} /></td>
                <td className="px-5 py-3 text-muted">
                  <div>{d.document_type ?? "—"}</div>
                  {d.related_cert && <div className="text-xs">For: {d.related_cert}</div>}
                </td>
                <td className="px-5 py-3">{d.file_path ? <ViewFileButton bucket="member-documents" path={d.file_path} label={d.file_name || "View"} /> : "—"}</td>
                <td className="px-5 py-3 text-muted">{fmt(d.uploaded_at)}</td>
                <td className="px-5 py-3 text-muted">
                  <span className="capitalize">{(d.status ?? "pending").replace(/_/g, " ")}</span>
                  {d.status !== "pending" && d.admin_notes && <div className="mt-1 max-w-xs whitespace-pre-line text-xs"><span className="font-semibold">Note to member:</span> {d.admin_notes}</div>}
                </td>
                <td className="px-5 py-3"><ReviewActions table="documents" id={d.id} status={d.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
