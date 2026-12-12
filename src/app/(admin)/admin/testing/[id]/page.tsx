import Link from "next/link";
import { notFound } from "next/navigation";
import { TestingRequestActions, type AdminTestingRequest } from "@/components/admin/testing-request-actions";
import { ViewFileButton } from "@/components/view-file-button";
import { ApplicationThread } from "@/components/application-thread";
import { listThreadMessages, markThreadRead, THREAD_LOAD_ERROR_STAFF } from "@/lib/application-threads-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { postAdminTestingMessage } from "./actions";
import { testingStatusLabel } from "@/lib/testing-requests";
import { formatDate } from "@/lib/format";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";

export const dynamic = "force-dynamic";

function Detail({ label, value }: { label: string; value: React.ReactNode }) { return <div><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 text-sm font-medium text-ink">{value || "—"}</dd></div>; }
function title(s: string | null) { return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()); }

export default async function AdminTestingDetail({ params }: { params: { id: string } }) {
  const sb = createSupabaseServerClient();
  // A failed read and a request that does not exist are different things: the
  // first used to render as 404, telling staff a paid candidate's registration
  // was gone. Only a clean read of nothing is notFound().
  const { data: request, error } = await sb.from("testing_requests").select("*").eq("id", params.id).maybeSingle();
  if (error) {
    const loadError = logAndMask("admin/testing:detail-load", error, ADMIN_LOAD_ERROR);
    return <><Link href="/admin/testing" className="text-sm font-semibold text-brand">← Exam queue</Link><div className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{loadError}</div></>;
  }
  if (!request) notFound();
  const supportingDocuments = Array.isArray(request.supporting_documents) ? request.supporting_documents as { name: string; path: string }[] : [];
  const { data: accommodationsApplication, error: accommodationsError } = await sb
    .from("applications")
    .select("id,status")
    .eq("testing_request_id", request.id)
    .eq("app_type", "testing_accommodations")
    .order("submitted_at", { ascending: false, nullsFirst: true })
    .limit(1)
    .maybeSingle();
  if (accommodationsError) logAndMask("admin/testing:detail-accommodations", accommodationsError, ADMIN_LOAD_ERROR);

  // ── THE MESSAGE THREAD (migration 076) ────────────────────────────────────
  // The `testing_request` branch of the same thread the applications console
  // shows. `sb` is already the caller's own cookie-scoped session, so 076's
  // policies are the gate; `caller.role` decides whether the composer appears,
  // because 076 grants INSERT to `is_admin()` and `isAdminRole` is false for
  // the limited-staff tier. A failed read is reported as a failed read, never
  // drawn as an empty thread — in THREAD_LOAD_ERROR_STAFF's words rather than
  // the member's, and branching on `thread.unreadable`, which is always there.
  const thread = await listThreadMessages(sb, { kind: "testing_request", id: request.id });
  const threadMessages = thread.ok ? thread.messages : [];
  const stamp = thread.ok ? await markThreadRead(sb, "admin", threadMessages) : null;
  return <><Link href="/admin/testing" className="text-sm font-semibold text-brand">← Exam queue</Link><div className="mt-4 flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-2xl font-bold">{request.exam_code} Pre-Registration</h1><p className="mt-1 text-muted">{request.tester_first_name} {request.tester_last_name} · {testingStatusLabel(request.status)}</p></div><span className="rounded-full bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand">{request.payment_status === "paid" ? "Paid" : "Payment pending"}</span></div><div className="mt-6 grid gap-6 lg:grid-cols-[1fr_0.75fr]"><div className="space-y-6"><section className="rounded-2xl border border-line bg-surface p-6"><h2 className="text-xl">Tester details</h2><dl className="mt-5 grid gap-5 sm:grid-cols-2"><Detail label="Legal name" value={`${request.tester_first_name} ${request.tester_last_name}`} /><Detail label="Email" value={<a className="text-brand" href={`mailto:${request.tester_email}`}>{request.tester_email}</a>} /><Detail label="Date of birth" value={formatDate(request.tester_date_of_birth)} /><Detail label="Address matching ID" value={request.tester_address} /><Detail label="Exam" value={request.exam_code} /><Detail label="Mode" value={request.testing_mode === "remote" ? "Remote proctored" : "In person"} /><Detail label="Preferred location" value={request.testing_location} /><Detail label="AZBBHE approved" value={request.azbbhe_approved ? `Yes — ${request.azbbhe_reference || "no number provided"}${request.azbbhe_verified_at ? " · confirmed by staff" : " · not yet confirmed"}` : "No / certification path"} /><Detail label="Exam result" value={request.exam_result ? `${request.exam_result === "pass" ? "Pass" : "Fail"} · score ${request.exam_score || "—"}` : "Not recorded"} /></dl></section><section className="rounded-2xl border border-line bg-surface p-6"><h2 className="text-xl">Request details</h2><dl className="mt-5 grid gap-5 sm:grid-cols-2"><Detail label="ABCAC credential" value={request.seeks_abcac_credential ? request.credential_level : "No"} /><Detail label="Accommodations" value={request.accommodations_requested ? (request.accommodations_detail || "Requested — see accommodations form") : "Not requested"} /><Detail label="Accommodations application" value={accommodationsError ? "Could not be checked just now — reload before acting on this" : accommodationsApplication ? <Link href={`/admin/applications/${accommodationsApplication.id}`} className="text-brand hover:underline">{title(accommodationsApplication.status)} →</Link> : "None filed yet"} /><Detail label="Paying for another tester" value={request.paying_for_other ? "Yes" : "No"} /><Detail label="Stripe session" value={request.stripe_session_id} /><Detail label="Purchaser" value={`${request.purchaser_first_name} ${request.purchaser_last_name}`} /><Detail label="Purchaser contact" value={`${request.purchaser_email} · ${request.purchaser_phone}`} /></dl>{supportingDocuments.length > 0 && <div className="mt-6 border-t border-line pt-5"><h3 className="text-base">Supporting documents</h3><ul className="mt-3 space-y-2">{supportingDocuments.map((document) => <li key={document.path} className="flex items-center justify-between gap-3 rounded-xl bg-bg px-4 py-3 text-sm"><span className="truncate">{document.name}</span><ViewFileButton bucket="member-documents" path={document.path} /></li>)}</ul></div>}</section></div><TestingRequestActions request={request as AdminTestingRequest} /></div><div className="mt-6"><ApplicationThread
    messages={threadMessages}
    side="admin"
    loadError={thread.unreadable.length > 0 ? THREAD_LOAD_ERROR_STAFF : null}
    readStampError={stamp?.error ?? null}
    /* `.bind` and not a local closure: a plain async function declared in a
       server component is not a server action. Binding the id keeps the record
       this reply is filed against on the server. */
    post={postAdminTestingMessage.bind(null, request.id)}
  /></div></>;
}
