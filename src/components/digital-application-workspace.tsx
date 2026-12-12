"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Circle, FileDown, Loader2, Send, Upload } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { MEMBER_LOAD_ERROR, logAndMask } from "@/lib/member-safe-error";
import type { DigitalFormDocument, FormAnnotation, SmartFormField } from "@/lib/digital-form-types";
import type { PaperExtractionJobView } from "@/lib/paper-extraction-jobs";
import type { FormDefinition } from "@/lib/form-library";
import { FORM_REOPENED_BY_EDIT, editClearsConfirmation, hasCompletedEntry, isDigitalFormComplete, isDigitalPacketComplete, isPacketReadyToSubmit, paperUploadRejection, reopenedMarkerAfterToggle, showsReopenedNotice } from "@/lib/digital-form-progress";
import { getWorkflowFees } from "@/lib/form-library";
import {
  AUTOSAVE_EDITABLE_STATUSES,
  AUTOSAVE_FAILED,
  AUTOSAVE_IDLE_MS,
  AUTOSAVE_SAVED,
  AUTOSAVE_SAVING,
  AUTOSAVE_UNSAVED_WARNING,
  autosaveDecision,
  autosaveDelayMs,
  packetSnapshot,
} from "@/lib/packet-autosave";
import { paymentsEnabled } from "@/lib/feature-flags";
import { PaymentsPausedNotice } from "@/components/payments-paused-notice";
import { getNativeFormSchema, getSignerInviteFields, missingRequiredNativeFields } from "@/lib/native-form-schemas";
import { DigitalPdfEditor } from "@/components/digital-pdf-editor";
import { NativeFormEditor } from "@/components/native-form-editor";
import { PaperExtractionPanel } from "@/components/paper-extraction-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { inviteApplicationSigner, resendApplicationSigner, revokeApplicationSigner, saveDigitalApplication } from "@/app/(portal)/account/forms/actions";
import { formatDate, formatTime } from "@/lib/format";

/** "9:41 PM" on ABCAC's own clock (see DISPLAY_TIME_ZONE), for the draft-saved confirmation. */
function formatSavedTime(iso: string | null | undefined) {
  return formatTime(iso, "");
}

type SignerRequest = { id: string; form_key: string; signer_role: string; signer_name: string; signer_email: string; status: string; signed_at: string | null; annotations?: FormAnnotation[] | null };

export function DigitalApplicationWorkspace({
  workflowKey,
  workflowTitle,
  certType,
  packet,
  applicationId: initialApplicationId,
  initialMode,
  initialStatus,
  initialDocuments,
  initialPaperPath,
  initialPaperName,
  signerRequests,
  feePaid = false,
  feeStateUnknown = false,
  reviewNotes = null,
  submittedAt = null,
  canStartNew = false,
  otherPackets = [],
  testingRequests = [],
  initialTestingRequestId = null,
  savedAt = null,
  loadFailed = false,
  extractionJob = null,
}: {
  workflowKey: string;
  workflowTitle: string;
  certType: string;
  packet: FormDefinition[];
  applicationId: string | null;
  initialMode: "digital" | "paper";
  initialStatus: string | null;
  initialDocuments: DigitalFormDocument[];
  initialPaperPath: string | null;
  initialPaperName: string | null;
  signerRequests: SignerRequest[];
  /** A paid payment_submission is linked to this application. */
  feePaid?: boolean;
  /**
   * The payment records could not be READ, so `feePaid` means nothing. Without
   * this, a failed read looked exactly like "no payment found" and this
   * workspace showed "Final step: pay your fee" to a member who had already
   * paid — the one silent failure that can cost them money twice.
   */
  feeStateUnknown?: boolean;
  /** Reviewer note from ABCAC (shown once a decision or review is recorded). */
  reviewNotes?: string | null;
  submittedAt?: string | null;
  /** Nothing for this workflow is in flight — the member may start a fresh packet. */
  canStartNew?: boolean;
  /** Other packets for the same workflow (history), so nothing is hidden. */
  otherPackets?: Array<{ id: string; status: string; submittedAt: string | null }>;
  /** testing:accommodations only — the member's own exam pre-registrations to link this request to. */
  testingRequests?: Array<{ id: string; examCode: string; testingMode: string; status: string }>;
  initialTestingRequestId?: string | null;
  /** When the open draft was last written (ISO) — shown as "Draft saved at <time>". */
  savedAt?: string | null;
  /** The page could not read this member's packets. Never pass a blank workspace off as "nothing saved". */
  loadFailed?: boolean;
  /**
   * The member's most recent reading of an uploaded paper packet, if any (see
   * src/components/paper-extraction-panel.tsx). Null when they have never asked
   * for one.
   */
  extractionJob?: PaperExtractionJobView | null;
}) {
  const [applicationId, setApplicationId] = useState(initialApplicationId);
  const [status, setStatus] = useState(initialStatus);
  const [mode, setMode] = useState(initialMode);
  const [documents, setDocuments] = useState<DigitalFormDocument[]>(packet.map((form) => initialDocuments.find((document) => document.formKey === form.key) ?? { formKey: form.key, annotations: [] }));
  const [activeFormKey, setActiveFormKey] = useState(packet[0]?.key ?? "");
  const [signatureName, setSignatureName] = useState("");
  const [paperPath, setPaperPath] = useState(initialPaperPath);
  const [paperName, setPaperName] = useState(initialPaperName);
  const [paperFile, setPaperFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<"save" | "submit" | "upload" | "invite" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [signerRole, setSignerRole] = useState("Supervisor / Attestor");
  const [signerFormKey, setSignerFormKey] = useState(packet[0]?.key ?? "");
  const [signerRequestsState, setSignerRequestsState] = useState(signerRequests);
  const [detectedFields, setDetectedFields] = useState<Record<string, SmartFormField[]>>({});
  const [signatureFieldId, setSignatureFieldId] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const isTestingAccommodations = workflowKey === "testing:accommodations";
  const [testingRequestId, setTestingRequestId] = useState(initialTestingRequestId ?? "");
  const [signerActionBusyId, setSignerActionBusyId] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(savedAt);
  // ── D6: an edit un-confirms a confirmed form, and now says so ───────────
  //
  // Which form had its confirmation cleared by the member's own typing (null
  // when none has). The rule it reports is unchanged — a changed form must be
  // confirmed again — and nothing here blocks or delays re-confirming it. The
  // bug was that Submit went dead, the card flipped to "Still needs your
  // attention" and the counter dropped, with no sentence connecting any of it
  // to the keystroke. Deliberately NOT derived state: "was confirmed, then
  // edited" is history, and the documents only hold the present.
  const [reopenedByEdit, setReopenedByEdit] = useState<string | null>(null);


  // ── Autosave ───────────────────────────────────────────────────────────
  //
  // Until this existed, nothing a member typed into a 93-to-195-field packet
  // was written anywhere until they pressed Save draft. A closed laptop threw
  // the lot away and the page never warned them.
  //
  // EVERY RULE about whether a save is due lives in @/lib/packet-autosave,
  // where it is a pure function with tests. What is here is plumbing only:
  // a timer, a snapshot of what was last saved, and two refs that stop two
  // saves racing. The one rule worth repeating at the call site is that the
  // status written below is the LITERAL "draft" — reusing the `status` state
  // would let an autosave re-write a submitted packet as a draft.
  //
  // The snapshot covers EVERYTHING the save writes — mode, documents, the
  // attached paper packet and the linked testing request — not the documents
  // alone. While it hashed the documents only, a Paper-mode member who
  // attached their completed packet and typed nothing had made no "change",
  // so nothing was autosaved and `beforeunload` raised no warning either.
  const [autosave, setAutosave] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const savedSnapshotRef = useRef(packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId }));
  const lastAttemptRef = useRef(0);
  const inFlightRef = useRef(false);
  // The timer fires later than it was set, so it must read the CURRENT values
  // rather than the ones it closed over. A ref updated on every render is the
  // smallest way to do that without making the effect depend on all of them.
  const latestRef = useRef({ applicationId, mode, documents, paperPath, paperName, testingRequestId, status, busy });
  latestRef.current = { applicationId, mode, documents, paperPath, paperName, testingRequestId, status, busy };

  async function autosaveNow() {
    const current = latestRef.current;
    // Taken BEFORE the await: if the member types during the save, the next
    // decision must see the newer answers as unsaved. `current` is the whole
    // draft state, so an attachment made mid-save is unsaved too.
    const snapshot = packetSnapshot(current);
    inFlightRef.current = true;
    lastAttemptRef.current = Date.now();
    setAutosave("saving");
    const result = await saveDigitalApplication({
      id: current.applicationId,
      workflowKey,
      submissionMode: current.mode,
      status: "draft",
      documents: current.documents,
      paperDocumentPath: current.paperPath,
      paperFileName: current.paperName,
      testingRequestId: isTestingAccommodations ? (current.testingRequestId || null) : undefined,
    });
    inFlightRef.current = false;
    if (!result.ok) {
      // Deliberately NOT setError: the member may be mid-sentence in a field,
      // and nothing they typed is lost — it is all still in React state, and
      // Save draft still works. The quiet line in the sticky bar says so.
      setAutosave("failed");
      return;
    }
    savedSnapshotRef.current = snapshot;
    setApplicationId(result.id);
    if (result.savedAt) setLastSavedAt(result.savedAt);
    setAutosave("saved");
  }

  useEffect(() => {
    let handle: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      const current = latestRef.current;
      const decision = autosaveDecision({
        status: current.status,
        draft: current,
        hasSavedRow: current.applicationId !== null,
        savedSnapshot: savedSnapshotRef.current,
        busy: current.busy !== null,
        inFlight: inFlightRef.current,
        now: Date.now(),
        lastAttemptAt: lastAttemptRef.current,
      });
      if (decision.save) {
        void autosaveNow();
        return;
      }
      // "Too soon" is the only refusal that becomes a yes on its own. Coming
      // back when the floor has passed is what stops a member who types
      // steadily from never being saved at all.
      if (decision.because === "too-soon") {
        handle = setTimeout(tick, autosaveDelayMs(decision, Date.now() - lastAttemptRef.current));
      }
    };
    handle = setTimeout(tick, AUTOSAVE_IDLE_MS);
    return () => {
      if (handle) clearTimeout(handle);
    };
    // `mode`, `testingRequestId` and `applicationId` are in the list because
    // the autosave writes all three: without them, switching Digital → Paper
    // or picking a testing request did not even re-arm the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documents, status, busy, mode, paperPath, paperName, testingRequestId, applicationId]);

  // The last line of defence: a member who navigates away with answers that
  // have not reached the server gets the browser's own warning. It fires only
  // when there is something unsaved AND the packet is still theirs to edit.
  //
  // It compares the SAME widened snapshot the autosave decides on, so the
  // warning and the autosave cannot disagree about what is unsaved. Comparing
  // the documents alone here is what let a Paper-mode member close the tab on
  // an unsaved attachment without a word.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const current = latestRef.current;
      if (!AUTOSAVE_EDITABLE_STATUSES.includes(current.status)) return;
      if (packetSnapshot(current) === savedSnapshotRef.current) return;
      event.preventDefault();
      event.returnValue = AUTOSAVE_UNSAVED_WARNING;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
  // Anything past "draft" is read-only for the member. "submitted" still awaits
  // the fee; under_review / approved / rejected are ABCAC's stages.
  const locked = status !== null && status !== "draft";
  const inReview = status === "under_review";
  const decided = status === "approved" || status === "rejected";
  const awaitingFee =
    locked && !decided && !feePaid && !feeStateUnknown && getWorkflowFees(workflowKey).length > 0;
  /** Submitted, undecided, and we cannot say whether the fee is recorded. */
  const feeUnreadable = locked && !decided && feeStateUnknown;
  /**
   * Is there a reviewer note on this packet at all?
   *
   * `reviewNotes` is `applications.admin_notes`, which is null unless staff
   * typed into the review panel. The "Not approved" copy below used to send the
   * member to "the reviewer note below" unconditionally, and the sticky footer
   * to "the note above" — on a packet with no note that is a dead end on the
   * one screen where a member most needs an answer. Both sentences now depend
   * on whether a note exists, and the note block itself is guarded on the same
   * trimmed value, so neither can point at an empty box.
   */
  const hasReviewNote = Boolean((reviewNotes ?? "").trim());
  const stageCopy: Record<string, { title: string; body: string }> = {
    submitted: { title: "Submitted — locked for ABCAC review", body: "Your packet is in. Outside signers you invited may still complete their sections." },
    under_review: { title: "ABCAC is reviewing your packet", body: "Your fee is recorded and staff are working through your application. The decision appears on this page and in your notifications — check back here rather than waiting for an email." },
    approved: { title: "Approved", body: "ABCAC approved this application. Your credential and certificate appear under Certificate & Wallet Card once issued." },
    rejected: {
      title: "Not approved",
      body: hasReviewNote
        ? "ABCAC did not approve this application. Read the note from ABCAC below, and contact the office with questions."
        : "ABCAC did not approve this application. No reason has been added here — contact the office to ask why.",
    },
  };
  const stage = status ? stageCopy[status] : undefined;
  const fmtDate = (value: string | null) => formatDate(value, "");
  const activeForm = packet.find((form) => form.key === activeFormKey) ?? packet[0];
  const activeDocument = documents.find((document) => document.formKey === activeFormKey) ?? { formKey: activeFormKey, annotations: [], completed: false };
  const activeFormIndex = packet.findIndex((form) => form.key === activeFormKey);
  const completedForms = documents.filter(isDigitalFormComplete).length;
  // Shown only while it is still TRUE: the form that was reopened by an edit is
  // in the packet, is not confirmed, and the member can still act on it. A
  // member who re-confirms, or whose packet locks, is not nagged. The rule is
  // a pure function with tests on both directions (@/lib/digital-form-progress).
  const showReopenedNotice = showsReopenedNotice({ locked, reopenedFormKey: reopenedByEdit, documents });
  const digitalPacketComplete = isDigitalPacketComplete(documents, packet.map((form) => form.key));
  // Paper packets are ready only once the completed form is attached — see
  // isPacketReadyToSubmit(); saveDigitalApplication() enforces the same rule.
  const readyToSubmit = isPacketReadyToSubmit({ mode, documents, requiredFormKeys: packet.map((form) => form.key), hasPaperUpload: Boolean(paperPath) });
  const usedSignatureFieldIds = new Set(signerRequestsState.filter((request) => request.status !== "revoked").flatMap((request) => request.annotations ?? []).map((annotation) => annotation.fieldId).filter(Boolean));
  const activeNativeSchema = activeForm ? getNativeFormSchema(activeForm.key) : undefined;
  const availableSignatureFields = (detectedFields[signerFormKey] ?? []).filter((field) => field.type === "signature" && !usedSignatureFieldIds.has(field.id));

  // Native (HTML) forms know their signature fields up front — no PDF scan needed.
  useEffect(() => {
    setDetectedFields((current) => {
      const seeded = { ...current };
      let changed = false;
      for (const form of packet) {
        const schema = getNativeFormSchema(form.key);
        if (schema && !seeded[form.key]?.length) {
          seeded[form.key] = getSignerInviteFields(schema);
          changed = true;
        }
      }
      return changed ? seeded : current;
    });
  }, [packet]);

  useEffect(() => {
    if (!availableSignatureFields.some((field) => field.id === signatureFieldId)) {
      setSignatureFieldId(availableSignatureFields[0]?.id ?? "");
    }
  }, [availableSignatureFields, signatureFieldId]);

  function setActiveAnnotations(annotations: DigitalFormDocument["annotations"]) {
    // Recorded BEFORE the write, because the write is what clears the flag:
    // afterwards there is nothing left to tell the member from.
    if (editClearsConfirmation(activeDocument)) setReopenedByEdit(activeFormKey);
    setDocuments((current) => current.map((document) => document.formKey === activeFormKey ? { ...document, annotations, completed: false, completedAt: null } : document));
  }

  function toggleActiveFormComplete() {
    if (!hasCompletedEntry(activeDocument)) {
      setError("Fill at least one field in this form before marking your section complete.");
      return;
    }
    if (activeNativeSchema && !isDigitalFormComplete(activeDocument)) {
      const missing = missingRequiredNativeFields(activeNativeSchema, activeDocument.annotations);
      if (missing.length) {
        setError(`Complete the required fields before confirming this form: ${missing.slice(0, 5).join("; ")}${missing.length > 5 ? ` — and ${missing.length - 5} more` : ""}.`);
        return;
      }
    }
    setError(null);
    // Pressing Confirm or Reopen is the member acting on this form knowingly,
    // so the "your confirmation was cleared" line has done its job and goes.
    // Scoped to the active form: another form's notice is still true.
    setReopenedByEdit((current) => reopenedMarkerAfterToggle(current, activeFormKey));
    const completed = !isDigitalFormComplete(activeDocument);
    setDocuments((current) => current.map((document) => document.formKey === activeFormKey ? { ...document, completed, completedAt: completed ? new Date().toISOString() : null } : document));
    if (completed && activeFormIndex >= 0 && activeFormIndex < packet.length - 1) setActiveFormKey(packet[activeFormIndex + 1].key);
  }

  /**
   * The member asked us to read their uploaded paper packet and we did: the
   * answers are already saved to their draft server-side, so adopt them into
   * the open page and move them to the digital forms to check and submit.
   */
  function adoptExtractedDocuments(next: DigitalFormDocument[], savedApplicationId: string) {
    setDocuments(packet.map((form) => next.find((document) => document.formKey === form.key) ?? { formKey: form.key, annotations: [] }));
    // The reading was saved to this packet row; keep editing that one.
    setApplicationId(savedApplicationId);
    setMode("digital");
    setActiveFormKey(packet[0]?.key ?? "");
    setMessage("Your answers are in the digital forms below. Check them, then submit your packet.");
  }

  async function uploadPaper() {
    if (!paperFile) return;
    // Before `busy` is raised and before any network call: nothing has been
    // attempted, so the sentence can say "nothing has been uploaded" truthfully.
    const tooLarge = paperUploadRejection(paperFile);
    if (tooLarge) { setError(tooLarge); return; }
    setBusy("upload"); setError(null);
    const supabase = createSupabaseBrowserClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setError("Please sign in again."); setBusy(null); return; }
    const path = `${user.id}/applications/${Date.now()}_${paperFile.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const { error: uploadError } = await supabase.storage.from("member-documents").upload(path, paperFile);
    if (uploadError) {
      setError(logAndMask("account/forms:upload-paper-packet", uploadError, "We could not upload that file. It must be a PDF, JPG or PNG under 10MB — check both and try again, then contact ABCAC if it keeps happening."));
      setBusy(null);
      return;
    }
    const { error: recordError } = await supabase.from("documents").insert({ member_id: user.id, document_type: `${workflowTitle} Paper Packet`, related_cert: certType, file_name: paperFile.name, file_path: path, file_size_kb: Math.round(paperFile.size / 1024), status: "pending" });
    setPaperPath(path); setPaperName(paperFile.name);
    // The file itself is in storage and the packet references it by path, so the
    // member is not blocked. But without the documents row staff cannot see it
    // in Document Review, so say so plainly instead of reporting a clean
    // "Uploaded" — the real reason goes to the console.
    if (recordError) {
      setError(logAndMask("account/forms:record-paper-packet", recordError, "Your file uploaded, but we could not add it to your document list. Save your packet and let ABCAC know, so staff can confirm they have it."));
      setBusy(null);
      return;
    }
    setMessage("Paper packet uploaded. Save or submit when ready."); setBusy(null);
  }

  async function save(status: "draft" | "submitted") {
    setBusy(status === "draft" ? "save" : "submit"); setError(null); setMessage(null);
    const result = await saveDigitalApplication({ id: applicationId, workflowKey, submissionMode: mode, status, documents, paperDocumentPath: paperPath, paperFileName: paperName, testingRequestId: isTestingAccommodations ? (testingRequestId || null) : undefined });
    if (!result.ok) setError(result.error);
    else {
      setApplicationId(result.id);
      setStatus(status);
      // The explicit save is a save: the autosave's baseline moves with it, or
      // the next tick would write the same answers again.

      savedSnapshotRef.current = packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId });
      setAutosave("saved");
      if (result.savedAt) setLastSavedAt(result.savedAt);
      const savedTime = formatSavedTime(result.savedAt);
      setMessage(status === "draft"
        ? `${savedTime ? `Draft saved at ${savedTime}` : "Draft saved"}. You can safely leave and return later.`
        : "Application submitted to ABCAC for review.");
    }
    setBusy(null);
  }

  async function inviteSigner() {
    setError(null); setMessage(null); setShareUrl(null);
    // Busy goes up BEFORE the first save, not after it.
    //
    // The autosave stands down while an explicit action is in flight (rule 4
    // in @/lib/packet-autosave), and this function's own first save IS an
    // explicit action. Raised afterwards, as it was, the autosave timer could
    // fire into the same window and both saves would arrive with no id.
    // saveDigitalApplication reuses the member's existing draft rather than
    // inserting a second one, but neither of two concurrent first saves can
    // see a row the other has not inserted yet: both take the insert branch,
    // and the member ends up with two drafts for one workflow, both with
    // submitted_at null and no created_at to tell them apart. That is the
    // state actions.ts goes to such lengths to avoid, manufactured on the
    // client instead. Every exit below hands busy back.
    setBusy("invite");
    let savedId = applicationId;
    if (!savedId) {
      const saved = await saveDigitalApplication({
        workflowKey,
        // Read from state, not hardcoded "digital". The invite panel renders
        // only inside the digital branch today, so this is the same value it
        // always was; reading it means a panel that moves cannot quietly
        // rewrite the member's choice of how to complete the packet. The
        // attachment and the linked testing request are sent for the blunter
        // reason that leaving them out of the payload wrote null over both.
        submissionMode: mode,
        status: "draft",
        documents,
        paperDocumentPath: paperPath,
        paperFileName: paperName,
        testingRequestId: isTestingAccommodations ? (testingRequestId || null) : undefined,
      });
      if (!saved.ok) { setError(saved.error); setBusy(null); return; }
      savedId = saved.id; setApplicationId(saved.id);
      // That was a save of this packet, so the autosave's baseline moves with
      // it exactly as the explicit Save draft moves it. Without this the next
      // tick writes the same answers again the moment this action finishes.
      savedSnapshotRef.current = packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId });
      setAutosave("saved");
      if (saved.savedAt) setLastSavedAt(saved.savedAt);
    }
    const signatureField = availableSignatureFields.find((field) => field.id === signatureFieldId);
    if (!signatureField) { setError("Open this form and choose an available signature line before inviting the signer."); setBusy(null); return; }
    const result = await inviteApplicationSigner({ applicationId: savedId, formKey: signerFormKey, signerRole, signerName, signerEmail, signatureField });
    if (!result.ok) setError(result.error);
    else {
      setMessage(result.message ?? "Signer invited.");
      setShareUrl(result.shareUrl ?? null);
      setSignerRequestsState((current) => [...current, { id: result.id, form_key: signerFormKey, signer_role: signerRole, signer_name: signerName, signer_email: signerEmail, status: "pending", signed_at: null, annotations: [{ id: result.id, fieldId: signatureField.id, page: signatureField.page, x: signatureField.x, y: signatureField.y, width: signatureField.width, height: signatureField.height, label: signatureField.label, value: "", type: "signature", author: "signer" }] }]);
      setSignerName(""); setSignerEmail("");
    }
    setBusy(null);
  }

  async function revokeSigner(requestId: string) {
    setError(null); setMessage(null);
    setSignerActionBusyId(requestId);
    const result = await revokeApplicationSigner(requestId);
    if (!result.ok) setError(result.error);
    else {
      setMessage(result.message ?? "Signer invitation withdrawn.");
      setSignerRequestsState((current) => current.map((request) => (request.id === requestId ? { ...request, status: "revoked" } : request)));
    }
    setSignerActionBusyId(null);
  }

  async function resendSigner(requestId: string) {
    setError(null); setMessage(null); setShareUrl(null);
    setSignerActionBusyId(requestId);
    const result = await resendApplicationSigner(requestId);
    if (!result.ok) setError(result.error);
    else {
      setMessage(result.message ?? "New invitation sent.");
      setShareUrl(result.shareUrl ?? null);
      setSignerRequestsState((current) => current.map((request) => (request.id === requestId ? { ...request, status: "invited", signed_at: null } : request)));
    }
    setSignerActionBusyId(null);
  }

  return (
    <div className="space-y-8">
      {loadFailed && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{MEMBER_LOAD_ERROR}</div>
      )}
      <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div><p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand">{workflowTitle}</p><h2 className="mt-1 text-2xl">Choose how you want to complete your packet</h2></div>
          <div className="flex rounded-full border border-line bg-bg p-1"><button type="button" disabled={locked} onClick={() => setMode("digital")} className={`rounded-full px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed ${mode === "digital" ? "bg-brand text-white" : "text-muted"}`}>Digital form</button><button type="button" disabled={locked} onClick={() => setMode("paper")} className={`rounded-full px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed ${mode === "paper" ? "bg-brand text-white" : "text-muted"}`}>Paper upload</button></div>
        </div>
      </div>

      {isTestingAccommodations && (
        <div className="rounded-2xl border border-line bg-surface p-5">
          <h3 className="text-base font-semibold">Which exam pre-registration is this for?</h3>
          {testingRequests.length > 0 ? (
            <>
              <p className="mt-1 text-sm text-muted">Link this accommodations request to one of your exam pre-registrations so ABCAC knows exactly which upcoming exam it applies to.</p>
              <select
                value={testingRequestId}
                onChange={(event) => setTestingRequestId(event.target.value)}
                disabled={locked}
                className="mt-3 h-11 w-full max-w-md rounded-lg border border-line bg-bg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-70"
              >
                <option value="">Not linked to a specific pre-registration</option>
                {testingRequests.map((request) => (
                  <option key={request.id} value={request.id}>
                    {request.examCode} · {request.testingMode === "remote" ? "Remote proctored" : "In person"} · {request.status.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">You have not started an exam pre-registration yet. You can still submit this request, or <Link href="/account/testing" className="font-semibold text-brand">start your pre-registration</Link> first and link it here.</p>
          )}
        </div>
      )}

      {locked && stage && (
        <div className={`rounded-2xl border p-5 sm:p-6 ${status === "rejected" ? "border-red-200 bg-red-50" : status === "approved" ? "border-success/30 bg-success/5" : "border-info/30 bg-info/5"}`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Application status{submittedAt ? ` · submitted ${fmtDate(submittedAt)}` : ""}</p>
              <h2 className="mt-1 text-xl">{stage.title}</h2>
              <p className="mt-2 max-w-2xl text-sm text-muted">{stage.body}</p>
              {hasReviewNote && (inReview || decided) && (
                <div className="mt-3 rounded-lg border border-line bg-surface p-3 text-sm"><span className="font-semibold text-ink">Note from ABCAC: </span><span className="text-muted">{reviewNotes}</span></div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/account/applications" className={buttonVariants({ variant: "outline", size: "sm" })}>Application Status</Link>
              {canStartNew && <Link href={`/account/forms?workflow=${encodeURIComponent(workflowKey)}&new=1`} className={buttonVariants({ size: "sm" })}>Start a new {workflowTitle.toLowerCase().includes("recert") ? "recertification" : "application"}</Link>}
            </div>
          </div>
          <p className="mt-4 text-xs text-muted">Below is a read-only copy of exactly what you submitted.</p>
        </div>
      )}

      {otherPackets.length > 0 && (
        <details className="rounded-2xl border border-line bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-ink">Other {workflowTitle} packets on your account ({otherPackets.length})</summary>
          <ul className="mt-3 space-y-2">
            {otherPackets.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-2">
                <span className="capitalize text-muted">{item.status.replace(/_/g, " ")}{item.submittedAt ? ` · submitted ${fmtDate(item.submittedAt)}` : " · draft"}</span>
                <Link href={`/account/forms?workflow=${encodeURIComponent(workflowKey)}&application=${encodeURIComponent(item.id)}`} className="font-semibold text-brand">{item.status === "draft" ? "Continue" : "View"}</Link>
              </li>
            ))}
          </ul>
        </details>
      )}

      <PaperExtractionPanel
        workflowKey={workflowKey}
        applicationId={applicationId}
        paperPath={paperPath}
        paperName={paperName}
        initialJob={extractionJob}
        locked={locked}
        onApplied={adoptExtractedDocuments}
      />

      {mode === "digital" ? (
        <>
          <div className="rounded-2xl border border-brand/15 bg-gradient-to-br from-brand/[0.07] via-surface to-info/[0.05] p-5 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div><p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand">Your required application packet</p><h2 className="mt-1 text-2xl">Complete every form below</h2><p className="mt-2 max-w-2xl text-sm text-muted">This application has {packet.length} required {packet.length === 1 ? "form" : "forms"}. We keep them together, save your progress, and guide you from one to the next.</p></div>
              <div className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink shadow-sm">{completedForms} of {packet.length} confirmed</div>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {packet.map((form, index) => {
                const document = documents.find((item) => item.formKey === form.key) ?? { formKey: form.key, annotations: [] };
                const complete = isDigitalFormComplete(document);
                const active = activeFormKey === form.key;
                return <button key={form.key} type="button" onClick={() => setActiveFormKey(form.key)} className={`rounded-xl border p-4 text-left transition ${active ? "border-info bg-white shadow-md ring-2 ring-info/10" : "border-line bg-white/70 hover:border-brand/30 hover:bg-white"}`}>
                  <div className="flex items-start gap-3">{complete ? <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" /> : <Circle className="mt-0.5 h-6 w-6 shrink-0 text-muted/50" />}<div><p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Part {index + 1} of {packet.length} · Required</p><h3 className="mt-1 text-base">{form.shortTitle}</h3><p className="mt-1 text-xs text-muted">{form.pages} pages · {document.annotations.length} fields entered</p><p className={`mt-2 text-xs font-semibold ${complete ? "text-success" : active ? "text-info" : "text-brand"}`}>{complete ? "Your section is confirmed" : active ? "Currently working here" : "Still needs your attention"}</p></div></div>
                </button>;
              })}
            </div>
          </div>

          <div className="rounded-2xl border border-line bg-surface p-4 sm:p-6">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4"><div><p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand">Required part {activeFormIndex + 1} of {packet.length}</p><h2 className="mt-1 text-xl">{activeForm?.title}</h2><p className="mt-1 text-sm text-muted">{activeNativeSchema ? "This is the digital version of the ABCAC form — every field is a real input. Your work saves to this packet." : "Complete your portion directly on the original ABCAC form. Your work saves to this packet."}</p></div><span className="rounded-full bg-bg px-3 py-1.5 text-xs font-semibold text-muted">{activeDocument.annotations.filter((annotation) => annotation.value.trim()).length} fields entered</span></div>
            {activeForm && (activeNativeSchema
              ? <NativeFormEditor schema={activeNativeSchema} annotations={activeDocument.annotations} onChange={setActiveAnnotations} signatureName={signatureName} onSignatureNameChange={setSignatureName} readOnly={locked} />
              : <DigitalPdfEditor form={activeForm} annotations={activeDocument.annotations} onChange={setActiveAnnotations} signatureName={signatureName} onSignatureNameChange={setSignatureName} onFieldsDetected={(fields) => setDetectedFields((current) => ({ ...current, [activeForm.key]: fields }))} readOnly={locked} />)}
            {showReopenedNotice && reopenedByEdit === activeFormKey && (
              <p role="status" className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{FORM_REOPENED_BY_EDIT}</p>
            )}
            {!locked && <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-bg p-4"><div><p className="text-sm font-semibold">Finished your portion of this form?</p><p className="mt-1 text-xs text-muted">Confirm it here. You can reopen it before submitting the full packet.</p></div><Button type="button" variant={isDigitalFormComplete(activeDocument) ? "outline" : "primary"} onClick={toggleActiveFormComplete}>{isDigitalFormComplete(activeDocument) ? "Reopen this form" : <>Confirm this form <ArrowRight className="h-4 w-4" /></>}</Button></div>}
          </div>

          {!(inReview || decided) && <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
            <div className="rounded-2xl border border-line bg-surface p-5"><h3>Need someone else to complete or sign a section?</h3><p className="mt-2 text-sm text-muted">Invite a supervisor, evaluator, colleague, or attestor. Their private form opens with the selected signature space already prepared.</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><input value={signerName} onChange={(event) => setSignerName(event.target.value)} className="h-11 rounded-lg border border-line bg-bg px-3 text-sm" placeholder="Signer name" /><input value={signerEmail} onChange={(event) => setSignerEmail(event.target.value)} className="h-11 rounded-lg border border-line bg-bg px-3 text-sm" placeholder="Signer email" type="email" /><input value={signerRole} onChange={(event) => setSignerRole(event.target.value)} className="h-11 rounded-lg border border-line bg-bg px-3 text-sm" placeholder="Role" /><select value={signerFormKey} onChange={(event) => { setSignerFormKey(event.target.value); setActiveFormKey(event.target.value); }} className="h-11 rounded-lg border border-line bg-bg px-3 text-sm">{packet.map((form) => <option key={form.key} value={form.key}>{form.shortTitle}</option>)}</select><select value={signatureFieldId} onChange={(event) => setSignatureFieldId(event.target.value)} className="h-11 rounded-lg border border-line bg-bg px-3 text-sm sm:col-span-2" disabled={!availableSignatureFields.length}><option value="">{availableSignatureFields.length ? "Choose signature space" : "No unassigned signature spaces found"}</option>{availableSignatureFields.map((field, index) => <option key={field.id} value={field.id}>Signature space {index + 1} · page {field.page} · {field.label}</option>)}</select></div><Button type="button" className="mt-4" onClick={inviteSigner} disabled={busy !== null || !signatureFieldId}>{busy === "invite" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Invite signer</Button>{shareUrl && <div className="mt-4 rounded-lg bg-bg p-3 text-xs"><p className="font-semibold">Secure signer link</p><p className="mt-1 break-all text-muted">{shareUrl}</p></div>}</div>
            <div className="rounded-2xl border border-line bg-surface p-5"><h3>Signer status</h3><div className="mt-3 space-y-3">{signerRequestsState.length ? signerRequestsState.map((request) => <div key={request.id} className="rounded-lg border border-line p-3 text-sm"><div className="flex flex-wrap items-start justify-between gap-2"><div><div className="font-semibold">{request.signer_name} · {request.signer_role}</div><div className="text-muted">{request.signer_email} · {request.status}</div><div className="mt-1 text-xs text-muted">{request.annotations?.find((annotation) => annotation.type === "signature")?.label ?? "Signature space reserved"}</div></div>{!["signed", "revoked"].includes(request.status) && <div className="flex shrink-0 gap-2"><Button type="button" variant="outline" size="sm" onClick={() => resendSigner(request.id)} disabled={signerActionBusyId !== null}>{signerActionBusyId === request.id ? <Loader2 className="h-4 w-4 animate-spin" /> : "Resend"}</Button><Button type="button" variant="outline" size="sm" onClick={() => revokeSigner(request.id)} disabled={signerActionBusyId !== null}>Withdraw</Button></div>}</div></div>) : <p className="text-sm text-muted">No outside signers invited yet.</p>}</div></div>
          </div>}
        </>
      ) : (
        <div className="rounded-2xl border border-line bg-surface p-6"><h2>Complete the original packet on paper</h2><p className="mt-2 text-muted">Download every required packet below, complete all pages, gather signatures, then upload the finished documents as one PDF.</p><div className="mt-5 flex flex-wrap gap-3">{packet.map((form) => <Link key={form.key} href={form.href} target="_blank" className={buttonVariants({ variant: "outline" })}><FileDown className="h-4 w-4" />{form.shortTitle}</Link>)}</div>{!locked && <div className="mt-6 rounded-xl border border-dashed border-brand/30 bg-brand/[0.03] p-5"><input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(event) => setPaperFile(event.target.files?.[0] ?? null)} /><Button type="button" className="mt-4" onClick={uploadPaper} disabled={!paperFile || busy !== null}>{busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}Upload completed packet</Button>{paperName && <p className="mt-3 text-sm font-semibold text-success">Uploaded: {paperName}</p>}</div>}</div>
      )}

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</div>}
      {message && <div className="rounded-xl border border-success/20 bg-success/10 p-4 text-sm font-semibold text-success">{message}</div>}
      {feeUnreadable && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900">
          <h3 className="text-base font-bold">We could not check whether your fee has been recorded.</h3>
          <p className="mt-1">
            Your packet is submitted and safe. Because the payment records could not be read just
            now, this page is not asking you to pay — refresh in a moment, and contact ABCAC
            before paying again if it keeps happening.
          </p>
        </div>
      )}
      {awaitingFee && !paymentsEnabled && <PaymentsPausedNotice />}
      {awaitingFee && paymentsEnabled && (
        <div className="rounded-2xl border border-brand/20 bg-brand/[0.05] p-5 sm:p-6">
          <h3 className="text-lg font-bold text-ink">Final step: pay your fee</h3>
          <p className="mt-1 text-sm text-muted">Your packet is submitted. Complete the matching payment so ABCAC can begin review — it is attached to your account automatically.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            {getWorkflowFees(workflowKey).map((fee) => (
              <Link key={fee.slug} href={`/account/payments?product=${encodeURIComponent(fee.slug)}${applicationId ? `&application=${encodeURIComponent(applicationId)}` : ""}`} className={buttonVariants({})}>
                {fee.label} <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            ))}
          </div>
        </div>
      )}
      {locked ? <div className={`sticky bottom-4 z-20 rounded-2xl border p-4 text-center text-sm font-semibold shadow-lg backdrop-blur ${status === "rejected" ? "border-red-200 bg-red-600/95 text-white" : "border-success/20 bg-success/95 text-white"}`}>{status === "submitted" ? (feePaid ? "Submitted and fee received — ABCAC will begin review shortly." : "This packet has been submitted and is locked for ABCAC review. Outside signers may still complete invited sections.") : status === "under_review" ? "ABCAC is reviewing this packet. It is read-only." : status === "approved" ? "This application was approved." : hasReviewNote ? "This application was not approved. Read the note from ABCAC above." : "This application was not approved. Contact ABCAC to ask why."}</div> : <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface/95 p-4 shadow-lg backdrop-blur"><div className="text-sm"><p className="font-semibold">{readyToSubmit ? "Your packet is ready to submit." : mode === "paper" ? "Upload your completed paper packet to submit." : `${completedForms} of ${packet.length} required forms confirmed`}</p>{mode === "digital" && !digitalPacketComplete && <p className="mt-1 text-xs text-muted">Complete and confirm every form before submitting.</p>}{showReopenedNotice && <p role="status" className="mt-1 text-xs font-semibold text-amber-700">{FORM_REOPENED_BY_EDIT}</p>}{mode === "paper" && !readyToSubmit && <p className="mt-1 text-xs text-muted">Complete the packet above and upload the finished documents before submitting. You can save a draft meanwhile.</p>}{lastSavedAt && <p className="mt-1 text-xs text-muted">Draft saved at {formatSavedTime(lastSavedAt)}</p>}{autosave !== "idle" && <p role="status" className={`mt-1 text-xs ${autosave === "failed" ? "font-semibold text-amber-700" : "text-muted"}`}>{autosave === "saving" ? AUTOSAVE_SAVING : autosave === "saved" ? AUTOSAVE_SAVED : AUTOSAVE_FAILED}</p>}</div><div className="flex flex-wrap gap-3"><Button type="button" variant="outline" size="lg" onClick={() => save("draft")} disabled={busy !== null}>{busy === "save" ? <Loader2 className="h-5 w-5 animate-spin" /> : "Save draft"}</Button><Button type="button" size="lg" onClick={() => save("submitted")} disabled={busy !== null || !readyToSubmit}>{busy === "submit" ? <Loader2 className="h-5 w-5 animate-spin" /> : "Submit complete packet"}</Button></div></div>}
    </div>
  );
}
