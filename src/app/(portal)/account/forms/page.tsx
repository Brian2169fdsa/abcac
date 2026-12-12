import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { appTypeAliases, choosePacket, packetCandidates } from "@/lib/digital-packet-rows";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import { MEMBER_LOAD_ERROR, describeError, logAndMask } from "@/lib/member-safe-error";
import {
  PAPER_EXTRACTION_TABLE,
  latestPaperExtractionJob,
  paperExtractionJobUnreadable,
  toPaperExtractionJobView,
} from "@/lib/paper-extraction-jobs";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { DigitalApplicationWorkspace } from "@/components/digital-application-workspace";
import Link from "next/link";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";

/**
 * The columns a packet needs, named once.
 *
 * Two reads below ask for the same row — the bounded list, and the exact read
 * of a `?application=<id>` the list did not reach. A column in one and not the
 * other would arrive as `undefined` on whichever path happened to run.
 */
const PACKET_SELECT =
  "id,status,member_notes,submitted_at,reviewed_at,admin_notes,est_completion,testing_request_id";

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
    .select(PACKET_SELECT)
    .eq("member_id", memberId)
    .in("app_type", appTypeAliases(workflow.appType))
    .eq("cert_type", workflow.certType)
    .order("submitted_at", { ascending: false, nullsFirst: true })
    .limit(10);
  // A failed read must never pass as "you have nothing saved": the real reason
  // goes to the log and the member is told their work is still there, instead
  // of being silently handed a blank packet to redo.
  //
  // AND IT MUST NOT PRODUCE A WRITABLE EMPTY FORM. That is why this returns,
  // instead of carrying on with a banner.
  //
  // The workspace below is fully editable, and a save that carries no
  // `applicationId` DELIBERATELY reuses the member's existing draft row for
  // this workflow rather than filing a second one (saveDigitalApplication, the
  // `else` branch — that reuse is correct and stays). Put those two together
  // over a read that did not answer and the member is handed a blank packet,
  // presses Save draft, the write lands on their REAL draft, and "Draft saved.
  // You can safely leave and return later." is printed over answers that have
  // just been replaced with nothing. Since PR #273 a single click on "Paper
  // upload" is enough to start that save; it used to need a keystroke.
  //
  // `loadFailed` was the old answer and it is not enough: it prints a banner
  // and nothing else — it does not stop the typing, the autosave or the button.
  //
  // BOTH DIRECTIONS, and this is the trap. `data: null` and `[]` are not the
  // same thing. A member filing for the first time genuinely has no packet row
  // and must reach the workspace exactly as before, blank and saveable; the
  // fact that separates them is `rowsError`, never the emptiness. So the
  // refusal is keyed on the bound error alone.
  if (rowsError) {
    console.error(`[account/forms:load-packets] ${describeError(rowsError)}`);
    return (
      <>
        <PageHero eyebrow="Digital application" title={workflow.title} />
        <Section compact>
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="text-muted">
              {MEMBER_LOAD_ERROR} We have not opened a blank application in its place, because saving one would
              write over the answers you already have.
            </p>
            <p className="mt-4">
              <Link href="/account/applications" className="font-semibold text-brand underline">
                Back to Application Status
              </Link>
            </p>
          </div>
        </Section>
      </>
    );
  }
  const candidates = packetCandidates(rows);
  const packets = candidates.map((candidate) => candidate.row);

  // ?application=<id> opens a specific packet (from Application Status).
  // ?new=1 explicitly starts a fresh packet — allowed only when nothing for this
  // workflow is still in flight or half-typed, so a member cannot file a
  // duplicate, or orphan their own draft, by accident.
  const requestedId = searchParams.application ?? "";

  // ?application=<id> MUST open that packet. The list above is bounded at ten,
  // so a member with more than ten packets for one workflow could click a row
  // in Application Status and be handed a different one — with the id they
  // asked for still in the address bar and nothing on the page saying so. They
  // would then type a whole application into the wrong record.
  //
  // So the id is read on its own terms when the list did not already carry it.
  // `member_id` and the workflow are pinned as well, which is what makes a
  // guessed id answer "not found" rather than open someone else's packet.
  let requestedError: string | null = null;
  let resolved = candidates;
  if (requestedId && !candidates.some((candidate) => candidate.row.id === requestedId)) {
    const { data: exact, error: exactError } = await admin
      .from("applications")
      .select(PACKET_SELECT)
      .eq("id", requestedId)
      .eq("member_id", memberId)
      .in("app_type", appTypeAliases(workflow.appType))
      .eq("cert_type", workflow.certType)
      .maybeSingle();
    // A failed read is NOT an absent packet. Saying "we have no application
    // with that reference" to a member whose packet is sitting there would be
    // the same lie in a politer form.
    if (exactError) requestedError = logAndMask("account/forms:load-requested-packet", exactError, MEMBER_LOAD_ERROR);
    else if (exact) resolved = [...packetCandidates([exact]), ...candidates];
  }

  const { packet: currentPacket, inFlight, requestedMissing } = choosePacket({ candidates: resolved, requestedId, requestNew: searchParams.new === "1" });
  // Asked for a specific packet and we cannot produce it: say so and open
  // nothing. The workspace below would otherwise be a blank packet or, worse,
  // another one of theirs.
  if (requestedId && (requestedError || requestedMissing)) {
    return (
      <>
        <PageHero eyebrow="Digital application" title={workflow.title} />
        <Section compact>
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="text-muted">
              {requestedError
                ? `${requestedError} We have not opened a different application in its place.`
                : "We have no application with that reference on your account."}
            </p>
            <p className="mt-4">
              <Link href="/account/applications" className="font-semibold text-brand underline">
                Back to Application Status
              </Link>
            </p>
          </div>
        </Section>
      </>
    );
  }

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
  // Which of the secondary reads did not answer. ALWAYS an array: `[]` is
  // "every read answered", and nothing below may treat it as optional.
  const unreadable: string[] = signersError ? ["application_signer_requests"] : [];
  const feeStateUnknown = Boolean(paidSubmissionsError);
  const feePaid = !feeStateUnknown && (paidSubmissions ?? []).length > 0;

  // The member's most recent reading of an uploaded paper packet, so the page
  // comes back showing where it got to (and the lines they still have to
  // check) instead of offering to start again.
  //
  // This read used to degrade to "no reading yet", which is the same shape the
  // panel shows a member who has uploaded nothing: a "Read my uploaded packet"
  // button over a reading that may already be running, and nothing saying the
  // page could not look. Pressing it files a SECOND job against the same scan.
  // So the surface joins `unreadable` and is named on screen; `extractionJob`
  // stays null, and the notice says which of the two kinds of null it is.
  const extraction = await latestPaperExtractionJob(admin, {
    memberId,
    applicationId: application?.id ?? null,
    workflowKey: workflow.key,
  });
  if (paperExtractionJobUnreadable(extraction)) unreadable.push(PAPER_EXTRACTION_TABLE);
  const extractionJob = extraction.row ? toPaperExtractionJobView(extraction.row) : null;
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
      unreadable.push("testing_requests");
    }
    testingRequests = (memberTestingRequests ?? []).map((r) => ({ id: r.id, examCode: r.exam_code, testingMode: r.testing_mode, status: r.status }));
    const requestedTestingRequestId = searchParams.testingRequestId ?? "";
    initialTestingRequestId =
      (application as { testing_request_id?: string | null } | null)?.testing_request_id ??
      (requestedTestingRequestId && testingRequests.some((r) => r.id === requestedTestingRequestId) ? requestedTestingRequestId : null);
  }

  const readNotice = unreadableNotice(unreadable);

  return (
    <>
      <PageHero eyebrow="Digital application" title={workflow.title} intro="Complete the unchanged ABCAC forms online, save your draft, return later, and invite supervisors or attestors when their signatures are required." />
      <Section>
        {/*
          Rendered HERE, by the page, rather than handed to the workspace as a
          prop. The sentence is about reads this page made, and a string that
          only ever reaches a component as a prop is a string nobody can prove
          reached the screen.
        */}
        {readNotice && (
          <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
            {readNotice}
          </div>
        )}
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
          // Always false by the time this renders — the page returns above on a
          // failed packet read rather than handing over an empty one. Left in
          // place as the workspace's own second line of defence, and because
          // the prop is its contract, not this page's.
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

/**
 * The three secondary reads on this page, by the surface a member would see
 * them as.
 *
 * The packet read itself is told apart from an empty one above: on its bound
 * error the page returns and renders no form. These were logged and then
 * DROPPED into the shapes that read as "none":
 *
 *   * `application_signer_requests` → `signers ?? []`, which the workspace
 *     prints as "No outside signers invited yet." A member who has invited a
 *     supervisor, and whose invitation list simply could not be read, reads
 *     that and invites them again — a second email to the supervisor and a
 *     second signature line reserved on the form.
 *   * `testing_requests` → an empty picker, which reads as "you have no exam
 *     pre-registrations", and silently drops a `?testingRequestId=` the member
 *     arrived with.
 *   * `paper_extraction_jobs` → `extractionJob: null`, which the panel prints
 *     as its opening offer, "Read my uploaded packet". A member whose packet is
 *     already being read, and whose job row simply could not be read, presses
 *     it — and that files a second extraction job over the same scan, which is
 *     a second paid model read of a 15-30 page packet. Its key is the exported
 *     `PAPER_EXTRACTION_TABLE`, not a copy of the name, so the entry below and
 *     the table that was read cannot drift.
 *
 * A failed `select` resolves in supabase-js with `data: null` and the error
 * discarded unless it is bound, so `?? []` is where a refused read becomes an
 * empty one. The shape below is `unreadable: string[]` — ALWAYS present, `[]`
 * when every read answered — as in @/lib/admin-read-truth and `unreadable` in
 * @/lib/assistant/member-tools, so a caller cannot read it as "probably fine"
 * by forgetting to look.
 *
 * It sits BELOW the component on purpose. `tests/forms-requested-packet.test.ts`
 * proves the `?application=<id>` refusal returns before any later read runs by
 * comparing where each read's table name first appears in this file, and a
 * label table naming those tables above the refusal would satisfy that test
 * with text that is not a read. The lookup runs at render time, long after the
 * module has evaluated.
 */
const SURFACE_LABELS: Record<string, string> = {
  application_signer_requests: "the outside signers invited on this packet",
  testing_requests: "your exam pre-registrations",
  [PAPER_EXTRACTION_TABLE]: "the reading of the packet you uploaded",
};

/**
 * What a member must not conclude from each unreadable surface, and the one
 * thing not to do about it.
 *
 * Each entry is the action a member takes when the empty state is believed,
 * and each costs something that cannot be taken back: a second email to a
 * supervisor who already holds the form, or a second paid reading of a packet
 * that is already uploaded. `testing_requests` has NO entry — an empty picker
 * costs a member nothing but the wait — which is also what keeps this table
 * from being decoration on the end of every sentence.
 */
const SURFACE_CAVEATS: Record<string, string> = {
  application_signer_requests: "do not re-invite a signer you have already invited — they may already have your form",
  [PAPER_EXTRACTION_TABLE]:
    "do not upload your packet again — this is not a statement that your upload is missing, and the file you "
    + "uploaded is still saved",
};

/**
 * The sentence for the reads that did not answer, or null when they all did.
 *
 * Null for `[]` is as much a requirement as the sentence is: a member with no
 * signers and no pre-registrations must keep the ordinary empty copy, or the
 * warning that matters becomes the one they have learned to scroll past.
 */
function unreadableNotice(unreadable: string[]): string | null {
  const named = unreadable.map((key) => SURFACE_LABELS[key]).filter(Boolean);
  if (named.length === 0) return null;
  // Joined for ANY number of surfaces. The old two-surface conditional printed
  // only the first name as soon as a third read could fail, and a notice that
  // names the wrong thing is worse than none.
  const subject = named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} or ${named[named.length - 1]}`;
  const caveats = unreadable.map((key) => SURFACE_CAVEATS[key]).filter(Boolean);
  return (
    `We could not load ${subject} just now, so this page cannot show you what is there. Everything you have `
    + "saved is safe. Refresh in a moment rather than re-entering anything"
    + (caveats.length ? `, and ${caveats.join(", and ")}` : "")
    + "."
  );
}
