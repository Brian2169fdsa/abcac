import Link from "next/link";
import { paymentsEnabled } from "@/lib/feature-flags";
import { CheckCircle2, Clock3, CreditCard, FileText } from "lucide-react";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { ViewFileButton } from "@/components/view-file-button";
import { MEMBER_TESTING_STAGES, isTestingMode, memberTestingStatus } from "@/lib/testing-requests";
import { formatDate } from "@/lib/format";
import { TestingRegistrationForm } from "./testing-registration-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Exam Registration" };

export default async function TestingRegistrationPage({ searchParams }: { searchParams: { mode?: string } }) {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const [
    { data: profile, error: profileError },
    { data: requests, error: requestsError },
  ] = await Promise.all([
    admin.from("profiles").select("first_name,last_name,email,phone,date_of_birth,address_line1,city,state,zip_code").eq("id", memberId).maybeSingle(),
    admin.from("testing_requests").select("id,exam_code,testing_mode,status,payment_status,smt_candidate_id,submitted_at,preregistered_at,created_at,azbbhe_approved,azbbhe_reference,azbbhe_letter_name,azbbhe_verified_at,exam_date,exam_score,exam_result,exam_score_report_path,exam_score_report_name").eq("member_id", memberId).order("created_at", { ascending: false }).limit(10),
  ]);
  // A failed testing_requests read hid the whole "Your testing requests" panel
  // — so a member whose exam pre-registration is in flight saw a page offering
  // only a NEW registration, and the next thing they do is register and pay a
  // second $225-$275 exam fee. Say the requests could not be read.
  const loadError =
    requestsError || profileError
      ? logAndMask("account/testing:load", requestsError ?? profileError, MEMBER_LOAD_ERROR)
      : null;
  const address = [profile?.address_line1, profile?.city, profile?.state, profile?.zip_code].filter(Boolean).join(", ");
  const initialMode = isTestingMode(searchParams.mode ?? "") ? searchParams.mode as "in_person" | "remote" : "in_person";

  // Which of these requests already have a "Testing Special Accommodations
  // Request" packet linked, so the member sees it without hunting for it.
  const accommodationsByRequest = new Map<string, { id: string; status: string }>();
  let accommodationsUnknown = false;
  const requestIds = (requests ?? []).map((r: any) => r.id);
  if (requestIds.length) {
    const { data: accommodationsApplications, error: accommodationsError } = await admin
      .from("applications")
      .select("id,status,testing_request_id")
      .eq("app_type", "testing_accommodations")
      .in("testing_request_id", requestIds);
    // Best-effort: the link is a convenience. Logged so a failure is visible,
    // and the line below says "could not check" rather than offering a second
    // accommodations packet as though none existed.
    if (accommodationsError) {
      logAndMask("account/testing:accommodations-link", accommodationsError, MEMBER_LOAD_ERROR);
    }
    accommodationsUnknown = Boolean(accommodationsError);
    for (const app of accommodationsApplications ?? []) {
      if (app.testing_request_id) accommodationsByRequest.set(app.testing_request_id, { id: app.id, status: app.status });
    }
  }

  return <>
    <PageHero eyebrow="IC&RC Exam Testing" title="Pre-Register for Your Exam" intro="Save your tester information, pay securely, and follow ABCAC’s SMT pre-registration progress from one place." />
    {loadError && <Section className="pb-0"><div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{loadError} Any exam request you have already saved is not listed below while that is true — refresh in a moment rather than registering again.</div></Section>}
    {(requests ?? []).length > 0 && <Section className="pb-0"><div className="rounded-3xl border border-line bg-surface p-6 shadow-sm"><div className="flex items-center gap-3"><Clock3 className="h-6 w-6 text-brand" /><h2 className="text-2xl">Your testing requests</h2></div><div className="mt-5 grid gap-3">{(requests ?? []).map((request: any) => {
      const stage = memberTestingStatus(request.status);
      return <div key={request.id} className="flex flex-col gap-3 rounded-2xl border border-line bg-bg p-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="font-semibold">{request.exam_code} · {request.testing_mode === "remote" ? "Remote proctored" : "In person"}</p>
          <p className="mt-1 text-sm text-muted">{request.submitted_at ? `Submitted ${formatDate(request.submitted_at)}` : request.created_at ? `Started ${formatDate(request.created_at)}` : "Not yet submitted"}{stage.step ? ` · Step ${stage.step} of ${MEMBER_TESTING_STAGES.length}` : ""}</p>
          <p className="mt-1 text-sm text-muted">{stage.detail}</p>
          {request.smt_candidate_id && <p className="mt-1 text-xs text-muted">SMT reference: {request.smt_candidate_id}</p>}
          {request.azbbhe_approved && <p className="mt-1 text-xs text-muted">AZBBHE approval: {request.azbbhe_letter_name ? (request.azbbhe_verified_at ? "letter confirmed by ABCAC" : "letter received, awaiting ABCAC confirmation") : "approval letter not received yet"}</p>}
          {request.exam_result && <p className="mt-2 rounded-xl bg-surface px-3 py-2 text-sm"><span className="font-semibold">Exam result: {request.exam_result === "pass" ? "Pass" : "Fail"}</span>{request.exam_score ? ` · Score ${request.exam_score}` : ""}{request.exam_date ? ` · Taken ${formatDate(request.exam_date)}` : ""}{request.exam_score_report_path && <span className="ml-2"><ViewFileButton bucket="member-documents" path={request.exam_score_report_path} label="View score report" /></span>}</p>}
          <p className="mt-1 text-xs">{accommodationsUnknown ? <span className="text-muted">Accommodations form: could not be checked just now</span> : accommodationsByRequest.has(request.id) ? <span className="text-muted">Accommodations form: {accommodationsByRequest.get(request.id)!.status.replace(/_/g, " ")}</span> : <Link href={`/account/forms?workflow=testing%3Aaccommodations&testingRequestId=${request.id}`} className="font-semibold text-brand hover:underline">File accommodations form for this exam →</Link>}</p>
        </div>
        {request.status === "awaiting_payment"
          ? (paymentsEnabled
              ? <Link href={`/account/testing/checkout?id=${request.id}`} className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white"><CreditCard className="h-4 w-4" /> Complete payment</Link>
              : <span className="inline-flex items-center gap-2 self-start rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800"><Clock3 className="h-4 w-4" /> Saved — payment opens shortly</span>)
          : <span className="inline-flex items-center gap-2 self-start rounded-full bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand"><CheckCircle2 className="h-4 w-4" /> {stage.label}</span>}
      </div>;
    })}</div></div></Section>}
    <Section><div className="mb-7 flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-3xl">New pre-registration request</h2><p className="mt-2 text-muted">Complete every field before continuing to Stripe.</p></div><Link href="/account/forms?workflow=testing%3Aaccommodations" className="inline-flex items-center gap-2 rounded-xl border border-brand px-4 py-2.5 text-sm font-semibold text-brand"><FileText className="h-4 w-4" /> Accommodations form</Link></div><TestingRegistrationForm defaults={{ firstName: profile?.first_name ?? "", lastName: profile?.last_name ?? "", email: profile?.email ?? "", phone: profile?.phone ?? "", address, dateOfBirth: profile?.date_of_birth ?? "" }} initialMode={initialMode} /></Section>
  </>;
}
