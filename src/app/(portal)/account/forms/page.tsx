import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { appTypeAliases, choosePacket, packetCandidates } from "@/lib/digital-packet-rows";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import { describeError } from "@/lib/member-safe-error";
import { latestPaperExtractionJob, toPaperExtractionJobView } from "@/lib/paper-extraction-jobs";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { DigitalApplicationWorkspace } from "@/components/digital-application-workspace";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";

export const dynamic = "force-dynamic";
export const metadata = { title: "Applications & Forms" };

export default async function FormsPage({ searchParams }: { searchParams: { credential?: string; workflow?: string; application?: string; new?: string; testingRequestId?: string } }) {
  const memberId = await requireUserId();
  const credential = (searchParams.credential ?? "").toUpperCase();
  const requestedKey = searchParams.workflow ?? (credential ? `initial:${credential.toLowerCase()}` : "");
  const workflow = getFormWorkflow(requestedKey);
  // No workflow selected: the Certification hub is the single place to choose
  // initial vs recertification and the credential (it replaces the old picker
  // landing that duplicated the hub).
  if (!workflow) redirect("/account/certification");

  const admin = createSupabaseAdminClient();
  // Every packet for this workflow, ANY status. Drafts carry a null submitted_at
  // and sort first; submitted/reviewed packets follow newest-first. The member
  // must always be able to see the packet they paid for — the old draft|submitted
  // filter hid it the moment the webhook moved it to under_review, and offered a
  // blank duplicate instead.
  // app_type is matched on both the current "initial" spelling and the legacy
  // "initial_certification" one, so a member's own saved packet is never missed.
  const { data: rows, error: rowsError } = await admin
    .from("applications")
    .select("id,status,member_notes,submitted_at,reviewed_at,admin_notes,est_completion,testing_request_id")
    .eq("member_id", memberId)
    .in("app_type", appTypeAliases(workflow.appType))
    .eq("cert_type", workflow.certType)
    .order("submitted_at", { ascending: false, nullsFirst: true })
    .limit(10);
  // A failed read must never pass as "you have nothing saved": log the real
  // reason and tell the member their work is still there (see the notice in the
  // workspace), instead of silently handing them a blank packet to redo.
  if (rowsError) console.error(`[account/forms:load-packets] ${describeError(rowsError)}`);
  const candidates = packetCandidates(rows);
  const packets = candidates.map((candidate) => candidate.row);

  // ?application=<id> opens a specific packet (from Application Status).
  // ?new=1 explicitly starts a fresh packet — allowed only when nothing for this
  // workflow is still in flight or half-typed, so a member cannot file a
  // duplicate, or orphan their own draft, by accident.
  const requestedId = searchParams.application ?? "";
  const { packet: currentPacket, inFlight } = choosePacket({ candidates, requestedId, requestNew: searchParams.new === "1" });
  const application = currentPacket?.row ?? null;
  const details = currentPacket?.details ?? null;

  const [
    { data: signers, error: signersError },
    { data: paidSubmissions, error: paidSubmissionsError },
  ] = application?.id
    ? await Promise.all([
        admin.from("application_signer_requests").select("id,form_key,signer_role,signer_name,signer_email,status,signed_at,annotations").eq("application_id", application.id).order("created_at"),
        admin.from("payment_submissions").select("id").eq("member_id", memberId).eq("linked_record_type", "applications").eq("linked_record_id", application.id).eq("status", "paid").limit(1),
      ])
    : [{ data: [], error: null }, { data: [], error: null }];
  // `feePaid` is false both when nothing has been paid AND when the payment
  // records could not be read — and on a submitted packet the workspace turns
  // that into "Final step: pay your fee". A member who has already paid and
  // reads that pays twice, so a failed read is reported as unknown instead.
  if (paidSubmissionsError) {
    console.error(`[account/forms:load-fee-state] ${describeError(paidSubmissionsError)}`);
  }
  if (signersError) {
    console.error(`[account/forms:load-signers] ${describeError(signersError)}`);
  }
  const feeStateUnknown = Boolean(paidSubmissionsError);
  const feePaid = !feeStateUnknown && (paidSubmissions ?? []).length > 0;

  // The member's most recent reading of an uploaded paper packet, so the page
  // comes back showing where it got to (and the lines they still have to
  // check) instead of offering to start again. Read failures degrade to "no
  // reading yet" — the job row and the uploaded file are untouched either way.
  const extractionRow = await latestPaperExtractionJob(admin, {
    memberId,
    applicationId: application?.id ?? null,
    workflowKey: workflow.key,
  });
  const extractionJob = extractionRow ? toPaperExtractionJobView(extractionRow) : null;
  const packet = getWorkflowForms(workflow);
  const canStartNew = !inFlight && Boolean(application) && application?.status !== "draft";

  // testing:accommodations only — offer the member's own exam pre-registrations
  // so this request can be linked to the specific one it is for.
  let testingRequests: Array<{ id: string; examCode: string; testingMode: string; status: string }> = [];
  let initialTestingRequestId: string | null = null;
  if (workflow.appType === "testing_accommodations") {
    const { data: memberTestingRequests, error: testingRequestsError } = await admin
      .from("testing_requests")
      .select("id,exam_code,testing_mode,status")
      .eq("member_id", memberId)
      .order("created_at", { ascending: false });
    // The picker lists the member's own exam pre-registrations. An empty list
    // reads as "you have none", so a failed read is logged rather than passed
    // off as that.
    if (testingRequestsError) {
      console.error(`[account/forms:load-testing-requests] ${describeError(testingRequestsError)}`);
    }
    testingRequests = (memberTestingRequests ?? []).map((r) => ({ id: r.id, examCode: r.exam_code, testingMode: r.testing_mode, status: r.status }));
    const requestedTestingRequestId = searchParams.testingRequestId ?? "";
    initialTestingRequestId =
      (application as { testing_request_id?: string | null } | null)?.testing_request_id ??
      (requestedTestingRequestId && testingRequests.some((r) => r.id === requestedTestingRequestId) ? requestedTestingRequestId : null);
  }

  return (
    <>
      <PageHero eyebrow="Digital application" title={workflow.title} intro="Complete the unchanged ABCAC forms online, save your draft, return later, and invite supervisors or attestors when their signatures are required." />
      <Section>
        <DigitalApplicationWorkspace
          workflowKey={workflow.key}
          workflowTitle={workflow.title}
          certType={workflow.certType}
          packet={packet}
          applicationId={application?.id ?? null}
          initialMode={details?.submissionMode ?? "digital"}
          initialStatus={application?.status ?? null}
          initialDocuments={details?.documents ?? []}
          initialPaperPath={details?.paperDocumentPath ?? null}
          initialPaperName={details?.paperFileName ?? null}
          signerRequests={signers ?? []}
          feePaid={feePaid}
          feeStateUnknown={feeStateUnknown}
          reviewNotes={application?.admin_notes ?? null}
          submittedAt={application?.submitted_at ?? null}
          canStartNew={canStartNew}
          savedAt={details?.savedAt ?? null}
          loadFailed={Boolean(rowsError)}
          extractionJob={extractionJob}
          otherPackets={packets.filter((row) => row.id !== application?.id).map((row) => ({ id: row.id, status: row.status ?? "draft", submittedAt: row.submitted_at ?? null }))}
          testingRequests={testingRequests}
          initialTestingRequestId={initialTestingRequestId}
        />
      </Section>
    </>
  );
}
