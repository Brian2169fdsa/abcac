import Link from "next/link";
import { paymentsEnabled } from "@/lib/feature-flags";
import { CheckCircle2, Clock3, CreditCard, FileText } from "lucide-react";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { ViewFileButton } from "@/components/view-file-button";
import { accommodationsSummary, ownSupportingDocuments, testingMemberNote, testingPaymentSummary } from "../staff-decisions";
import { isTestingMode, testingStatusLabel } from "@/lib/testing-requests";
import { TestingRegistrationForm } from "./testing-registration-form";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";
import { formatFee, testingFees } from "./pricing";
import { formatBusinessDate } from "@/lib/admin-reports";

export const dynamic = "force-dynamic";
export const metadata = { title: "Exam Registration" };

// Every request a member has is listed. The cap only guards against a runaway
// list; when it is hit the page says so instead of silently dropping rows.
const REQUEST_LIST_CAP = 50;

export default async function TestingRegistrationPage({ searchParams }: { searchParams: { mode?: string; saved?: string } }) {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const [{ data: profile }, { data: requestRows }] = await Promise.all([
    admin.from("profiles").select("first_name,last_name,email,phone,date_of_birth,address_line1,city,state,zip_code").eq("id", memberId).maybeSingle(),
    // Service-role read, so the column list is the only thing limiting what
    // reaches the page: keep it to member-facing columns (never smt_notes or
    // the Stripe session id). admin_notes is filtered by testingMemberNote.
    admin.from("testing_requests").select("id,exam_code,testing_mode,status,payment_status,paid_at,smt_candidate_id,admin_notes,accommodations_requested,accommodations_detail,supporting_documents,submitted_at,preregistered_at,created_at").eq("member_id", memberId).order("created_at", { ascending: false }).limit(REQUEST_LIST_CAP + 1),
  ]);
  // One extra row is fetched only to learn whether older requests exist.
  const moreRequestsExist = (requestRows ?? []).length > REQUEST_LIST_CAP;
  const requests = (requestRows ?? []).slice(0, REQUEST_LIST_CAP);
  const address = [profile?.address_line1, profile?.city, profile?.state, profile?.zip_code].filter(Boolean).join(", ");
  const initialMode = isTestingMode(searchParams.mode ?? "") ? searchParams.mode as "in_person" | "remote" : "in_person";

  // Which of these requests already have a "Testing Special Accommodations
  // Request" packet linked, so the member sees it without hunting for it.
  const accommodationsByRequest = new Map<string, { id: string; status: string }>();
  const requestIds = (requests ?? []).map((r: any) => r.id);
  if (requestIds.length) {
    const { data: accommodationsApplications } = await admin
      .from("applications")
      .select("id,status,testing_request_id")
      .eq("app_type", "testing_accommodations")
      .in("testing_request_id", requestIds);
    for (const app of accommodationsApplications ?? []) {
      if (app.testing_request_id) accommodationsByRequest.set(app.testing_request_id, { id: app.id, status: app.status });
    }
  }

  // Amount paid per request, from the member's own payment records (read
  // through the cookie-bound client so row-level security applies). Best
  // effort: without it the row still shows "Paid" and the date.
  // A full refund is recorded on the payment record (the request row keeps
  // payment_status "paid"), so the payment record's status wins when present.
  const paymentByRequest = new Map<string, { amountCents: number | null; status: string }>();
  if (requestIds.length) {
    const { data: paymentRows } = await createSupabaseServerClient()
      .from("payment_submissions")
      .select("linked_record_id,amount_cents,status")
      .eq("member_id", memberId)
      .eq("linked_record_type", "testing_requests")
      .in("linked_record_id", requestIds)
      .in("status", ["paid", "refunded"]);
    for (const row of paymentRows ?? []) {
      if (row.linked_record_id) paymentByRequest.set(row.linked_record_id, { amountCents: row.amount_cents ?? null, status: row.status });
    }
  }
  const paymentLine = (request: { id: string; payment_status: string | null; paid_at: string | null }) => {
    const payment = paymentByRequest.get(request.id);
    return testingPaymentSummary(payment?.status === "refunded" ? "refunded" : request.payment_status, request.paid_at, payment?.amountCents);
  };

  // Catalog prices for the form's labels (same source checkout charges from).
  const fees = testingFees();
  const awaitingPayment = (requests ?? []).filter((request: any) => request.status === "awaiting_payment").length;
  const justSaved = searchParams.saved === "1";

  return <>
    <PageHero eyebrow="IC&RC Exam Testing" title="Pre-Register for Your Exam" intro={paymentsEnabled ? "Save your tester information, pay securely, and follow ABCAC’s SMT pre-registration progress from one place." : "Save your tester information and follow ABCAC’s SMT pre-registration progress from one place."} />
    {justSaved && <Section className="pb-0"><div role="status" className="rounded-2xl border border-success/40 bg-success/5 p-5 text-sm text-success"><p className="font-bold">Your exam request is saved.</p><p className="mt-1">{paymentsEnabled ? "It is listed below. Use “Complete payment” to finish — ABCAC starts your pre-registration once the fee is paid." : "It is listed below and ABCAC staff can already see it. See the payment note that follows for how to pay."}</p></div></Section>}
    {!paymentsEnabled && (awaitingPayment > 0 || justSaved) && <Section className="pb-0"><OfflinePaymentNotice /></Section>}
    {(requests ?? []).length > 0 && <Section className="pb-0"><div className="rounded-3xl border border-line bg-surface p-6 shadow-sm"><div className="flex items-center gap-3"><Clock3 className="h-6 w-6 text-brand" /><h2 className="text-2xl">Your testing requests</h2></div>{moreRequestsExist && <p className="mt-2 text-sm text-muted">Showing your {REQUEST_LIST_CAP} most recent requests. For an older request, contact ABCAC.</p>}<div className="mt-5 grid gap-3">{(requests ?? []).map((request: any) => <div key={request.id} className="flex flex-col gap-3 rounded-2xl border border-line bg-bg p-4 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0 flex-1"><p className="font-semibold">{request.exam_code} · {request.testing_mode === "remote" ? "Remote proctored" : "In person"}</p><p className="mt-1 text-sm text-muted">{request.submitted_at ? `Submitted ${formatBusinessDate(request.submitted_at)}` : request.created_at ? `Started ${formatBusinessDate(request.created_at)}` : "Not yet submitted"} · {testingStatusLabel(request.status)}</p>{request.smt_candidate_id && <p className="mt-1 text-xs text-muted">SMT reference: {request.smt_candidate_id}</p>}
          {paymentLine(request) && <p className="mt-1 text-xs text-muted">Payment: {paymentLine(request)}</p>}
          <p className="mt-1 text-xs text-muted">Accommodations: {accommodationsSummary(request.accommodations_requested, request.accommodations_detail)}</p>
          <p className="mt-1 text-xs">{accommodationsByRequest.has(request.id) ? <span className="text-muted">Accommodations form: {accommodationsByRequest.get(request.id)!.status.replace(/_/g, " ")}</span> : <Link href={`/account/forms?workflow=testing%3Aaccommodations&testingRequestId=${request.id}`} className="font-semibold text-brand hover:underline">File accommodations form for this exam →</Link>}</p>
          {ownSupportingDocuments(request.supporting_documents, memberId).length > 0 && <div className="mt-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Supporting documents</p><ul className="mt-1 space-y-1">{ownSupportingDocuments(request.supporting_documents, memberId).map((document) => <li key={document.path} className="flex items-center justify-between gap-3 text-xs text-muted"><span className="truncate">{document.name}</span><ViewFileButton bucket="member-documents" path={document.path} /></li>)}</ul></div>}
          {testingMemberNote(request.status, request.admin_notes) && <p className="mt-2 whitespace-pre-line rounded border border-line bg-surface px-3 py-2 text-sm text-muted"><span className="font-semibold text-ink">Note from ABCAC: </span>{testingMemberNote(request.status, request.admin_notes)}</p>}
        </div>{request.status === "awaiting_payment" ? (paymentsEnabled ? <Link href={`/account/testing/checkout?id=${request.id}`} className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white"><CreditCard className="h-4 w-4" /> Complete payment</Link> : <Link href={`/account/testing/checkout?id=${request.id}`} className="inline-flex items-center gap-2 self-start rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-200"><Clock3 className="h-4 w-4" /> Saved — see amount and how to pay</Link>) : <span className="inline-flex items-center gap-2 self-start rounded-full bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand"><CheckCircle2 className="h-4 w-4" /> {testingStatusLabel(request.status)}</span>}</div>)}</div></div></Section>}
    <Section><div className="mb-7 flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-3xl">New pre-registration request</h2><p className="mt-2 text-muted">{paymentsEnabled ? "Complete every field before continuing to secure payment." : "Complete every field, then save your request."}</p></div><Link href="/account/forms?workflow=testing%3Aaccommodations" className="inline-flex items-center gap-2 rounded-xl border border-brand px-4 py-2.5 text-sm font-semibold text-brand"><FileText className="h-4 w-4" /> Accommodations form</Link></div><TestingRegistrationForm defaults={{ firstName: profile?.first_name ?? "", lastName: profile?.last_name ?? "", email: profile?.email ?? "", phone: profile?.phone ?? "", address, dateOfBirth: profile?.date_of_birth ?? "" }} initialMode={initialMode} fees={{ inPerson: formatFee(fees.inPersonCents), remote: formatFee(fees.remoteCents), credentialAddOn: formatFee(fees.credentialAddOnCents) }} /></Section>
  </>;
}
