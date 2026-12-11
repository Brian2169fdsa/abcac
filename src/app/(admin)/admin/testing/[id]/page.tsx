import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TestingRequestActions } from "@/components/admin/testing-request-actions";
import { RecordOfflinePayment } from "@/components/admin/record-offline-payment";
import { ViewFileButton } from "@/components/view-file-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBusinessDate } from "@/lib/admin-reports";
import { staffTestingStatusLabel, testingPaymentLabel } from "../helpers";
import { expectedTestingAmountCents, offlineDetailsFromSubmission, offlineEventKey, offlinePaymentSummary } from "@/lib/offline-payments";

export const dynamic = "force-dynamic";

function Detail({ label, value }: { label: string; value: React.ReactNode }) { return <div><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 text-sm font-medium text-ink">{value || "—"}</dd></div>; }
function title(s: string | null) { return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()); }

export default async function AdminTestingDetail({ params }: { params: { id: string } }) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const { data: request } = await sb.from("testing_requests").select("*").eq("id", params.id).maybeSingle();
  if (!request) notFound();
  const supportingDocuments = Array.isArray(request.supporting_documents) ? request.supporting_documents as { name: string; path: string }[] : [];
  const { data: accommodationsApplication } = await sb
    .from("applications")
    .select("id,status")
    .eq("testing_request_id", request.id)
    .eq("app_type", "testing_accommodations")
    .order("submitted_at", { ascending: false, nullsFirst: true })
    .limit(1)
    .maybeSingle();
  // An offline (check / money order) payment recorded by staff for this request.
  const { data: offlinePayment } = await sb.from("payments").select("id,amount_cents,payment_submission_id").eq("stripe_event_id", offlineEventKey("testing_request", request.id)).maybeSingle();
  const { data: offlineSubmission } = offlinePayment?.payment_submission_id
    ? await sb.from("payment_submissions").select("form_payload,reference_number").eq("id", offlinePayment.payment_submission_id).maybeSingle()
    : { data: null };
  const offline = offlinePayment ? offlineDetailsFromSubmission(offlineSubmission) : null;
  const awaitingPayment = request.status === "awaiting_payment" && request.payment_status !== "paid";
  return <><Link href="/admin/testing" className="text-sm font-semibold text-brand">← Exam queue</Link><div className="mt-4 flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-2xl font-bold">{request.exam_code} Pre-Registration</h1><p className="mt-1 text-muted">{request.tester_first_name} {request.tester_last_name} · {staffTestingStatusLabel(request.status)} · Submitted {formatBusinessDate(request.submitted_at)}</p></div><span className="rounded-full bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand">{testingPaymentLabel(request.payment_status)}</span></div><div className="mt-6 grid gap-6 lg:grid-cols-[1fr_0.75fr]"><div className="space-y-6"><section className="rounded-2xl border border-line bg-surface p-6"><h2 className="text-xl">Tester details</h2><dl className="mt-5 grid gap-5 sm:grid-cols-2"><Detail label="Legal name" value={`${request.tester_first_name} ${request.tester_last_name}`} /><Detail label="Email" value={<a className="text-brand" href={`mailto:${request.tester_email}`}>{request.tester_email}</a>} /><Detail label="Date of birth" value={request.tester_date_of_birth} /><Detail label="Address matching ID" value={request.tester_address} /><Detail label="Exam" value={request.exam_code} /><Detail label="Mode" value={request.testing_mode === "remote" ? "Remote proctored" : "In person"} /><Detail label="Preferred location" value={request.testing_location} /><Detail label="AZBBHE approved" value={request.azbbhe_approved ? "Yes" : "No / certification path"} /></dl></section><section className="rounded-2xl border border-line bg-surface p-6"><h2 className="text-xl">Request details</h2><dl className="mt-5 grid gap-5 sm:grid-cols-2"><Detail label="ABCAC credential" value={request.seeks_abcac_credential ? request.credential_level : "No"} /><Detail label="Accommodations" value={request.accommodations_requested ? (request.accommodations_detail || "Requested — see accommodations form") : "Not requested"} /><Detail label="Accommodations application" value={accommodationsApplication ? <Link href={`/admin/applications/${accommodationsApplication.id}`} className="text-brand hover:underline">{title(accommodationsApplication.status)} →</Link> : "None filed yet"} /><Detail label="Paying for another tester" value={request.paying_for_other ? "Yes" : "No"} />{offlinePayment && offline ? <Detail label="Payment" value={<Link href={`/admin/finance/payments/${offlinePayment.id}`} className="text-brand hover:underline">Offline · {offlinePaymentSummary(offline.method, offline.reference)}{offline.receivedOn ? ` · received ${offline.receivedOn}` : ""} →</Link>} /> : <Detail label="Payment" value={request.payment_status === "paid" ? `Paid by card${request.paid_at ? ` on ${formatBusinessDate(request.paid_at)}` : ""}` : request.payment_status === "refunded" ? "Refunded" : "Not paid yet"} />}<Detail label="Member account" value={request.member_id ? <Link href={`/admin/members/${request.member_id}`} className="text-brand hover:underline">Open member record →</Link> : null} /><Detail label="Purchaser" value={`${request.purchaser_first_name} ${request.purchaser_last_name}`} /><Detail label="Purchaser contact" value={`${request.purchaser_email} · ${request.purchaser_phone}`} /></dl>{supportingDocuments.length > 0 && <div className="mt-6 border-t border-line pt-5"><h3 className="text-base">Supporting documents</h3><ul className="mt-3 space-y-2">{supportingDocuments.map((document) => <li key={document.path} className="flex items-center justify-between gap-3 rounded-xl bg-bg px-4 py-3 text-sm"><span className="truncate">{document.name}</span><ViewFileButton bucket="member-documents" path={document.path} /></li>)}</ul></div>}</section></div><div className="space-y-6">{awaitingPayment && <div className="rounded-2xl border border-line bg-surface p-5"><h2 className="text-xl">Payment</h2><p className="mt-2 text-sm text-muted">This request is awaiting payment. If the candidate paid by check or money order, record it here to move the request into the pre-registration queue.</p><div className="mt-4"><RecordOfflinePayment targetType="testing_request" targetId={request.id} memberId={request.member_id} defaultAmountCents={expectedTestingAmountCents(request)} /></div></div>}{request.status === "on_hold" && request.payment_status !== "paid" && <p className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">This request is on hold and unpaid. A payment can only be recorded while a request is awaiting payment, so it cannot move forward from here. Cancel it and ask the candidate to submit a new request, or ask a developer to set it back to awaiting payment.</p>}{request.payment_status === "paid" && request.status !== "cancelled" && <p className="text-xs text-muted">Cancelling a paid request does not refund the fee. Arrange any refund separately.</p>}<TestingRequestActions id={request.id} status={request.status} initialReference={request.smt_candidate_id} initialNote={request.admin_notes} /></div></div></>;
}
