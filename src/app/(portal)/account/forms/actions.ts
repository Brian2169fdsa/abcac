"use server";

import { createHash, randomBytes, randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/current-user";
import { pushTaskToClickUp } from "@/lib/clickup";
import { sendEmail } from "@/lib/email";
import { getFormDefinition, getFormWorkflow, getWorkflowForms, type FormWorkflow } from "@/lib/form-library";
import { isDigitalPacketComplete } from "@/lib/digital-form-progress";
import { appTypeAliases, draftsNewestFirst, packetCandidates } from "@/lib/digital-packet-rows";
import { answersTooLongMessage, overLongAnswers } from "@/lib/form-answer-limits";
import type { DigitalApplicationDetails, DigitalFormDocument, FormAnnotation, SmartFormField } from "@/lib/digital-form-types";
import { MEMBER_LOAD_ERROR, describeError, logAndMask } from "@/lib/member-safe-error";
import { getNativeFormSchema } from "@/lib/native-form-schemas";
import {
  SIGNER_RESEND_NOT_SENT,
  SIGNER_REVOKED_MESSAGE,
  SIGNER_REVOKE_NOT_SAVED,
  matchedRowCount,
  signerRequestLookup,
  signerWriteMiss,
} from "@/lib/signer-invitation";
import { getPaperExtractionSchema } from "@/lib/paper-extraction-schema";
import { paperScanMediaType } from "@/lib/paper-extraction";
import { applyExtractionToDocuments } from "@/lib/paper-extraction-apply";
import {
  PAPER_EXTRACTION_STATUS_COPY,
  PAPER_EXTRACTION_TABLE,
  armPaperExtractionJob,
  isStartable,
  loadPaperExtractionJob,
  newRunToken,
  toPaperExtractionJobView,
  type PaperExtractionJobView,
} from "@/lib/paper-extraction-jobs";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

/**
 * How many of a member's draft rows for one workflow the save action reads
 * before deciding whether it already has a packet draft to reuse.
 *
 * The page's own read (`/account/forms/page.tsx`) takes 10 rows across every
 * status. This one is drafts only, so it can afford to be wider, and it needs
 * to be: the "is this a digital packet" test runs in JavaScript on
 * `member_notes`, after the database has already truncated, so a legacy
 * free-text draft that will be discarded still costs a slot. 25 is a bound,
 * not a measurement: nobody here has counted a member's draft rows in
 * production, which is exactly why the full-window case is logged instead of
 * assumed away.
 */
const DRAFT_WINDOW = 25;

export type SaveDigitalApplicationInput = {
  id?: string | null;
  workflowKey: string;
  submissionMode: "digital" | "paper";
  status: "draft" | "submitted";
  documents: DigitalFormDocument[];
  paperDocumentPath?: string | null;
  paperFileName?: string | null;
  /** testing:accommodations only — which of the member's own exam pre-registrations this request is for. */
  testingRequestId?: string | null;
};

export type ActionResult =
  | { ok: true; id: string; message?: string; shareUrl?: string; /** ISO time the packet was written, for "Draft saved at <time>". */ savedAt?: string }
  | { ok: false; error: string };

function clean(value: unknown, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character] ?? character);
}

/**
 * Narrow one form's annotations to the shape that is stored.
 *
 * `value` is the one field that is NOT cut to length here. It used to go
 * through the same `clean(..., 2000)` helper as every other field, i.e. a
 * `slice`, which cannot fail — so a long narrative was silently shortened on
 * save and the member's answer came back stopping mid-sentence with nothing on
 * screen to say why. The bound still exists and is still 2000
 * (@/lib/form-answer-limits), but it is now stated in the input and REFUSED at
 * by the caller below, not applied behind the member's back. Trimming stays:
 * whitespace is not an answer.
 */
function sanitizeAnnotations(value: FormAnnotation[]) {
  return (value ?? []).slice(0, 800).map((annotation) => ({
    id: clean(annotation.id, 80),
    fieldId: annotation.fieldId ? clean(annotation.fieldId, 120) : undefined,
    page: Math.max(1, Math.trunc(Number(annotation.page) || 1)),
    x: Math.max(0, Math.min(1, Number(annotation.x) || 0)),
    y: Math.max(0, Math.min(1, Number(annotation.y) || 0)),
    width: annotation.width === undefined ? undefined : Math.max(0.01, Math.min(1, Number(annotation.width) || 0.01)),
    height: annotation.height === undefined ? undefined : Math.max(0.01, Math.min(1, Number(annotation.height) || 0.01)),
    label: annotation.label ? clean(annotation.label, 240) : undefined,
    value: String(annotation.value ?? "").trim(),
    type: ["text", "check", "date", "signature"].includes(annotation.type) ? annotation.type : "text",
    author: annotation.author === "signer" ? "signer" : "applicant",
  })) as FormAnnotation[];
}

export async function saveDigitalApplication(input: SaveDigitalApplicationInput): Promise<ActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const workflow = getFormWorkflow(clean(input.workflowKey, 80));
  if (!workflow) return { ok: false, error: "Select a valid ABCAC form workflow." };
  const allowedKeys = new Set(getWorkflowForms(workflow).map((form) => form.key));

  const documents = (input.documents ?? [])
    .filter((document) => allowedKeys.has(document.formKey))
    .map((document) => ({
      formKey: document.formKey,
      annotations: sanitizeAnnotations(document.annotations),
      completed: document.completed === true,
      completedAt: document.completed === true ? clean(document.completedAt || new Date().toISOString(), 40) : null,
    }));
  // An over-long answer is REFUSED, not trimmed — on a draft save as much as a
  // submit, because a draft that came back shortened is the same lost sentence.
  // `maxLength` on the inputs means a member walking the UI never reaches this;
  // reaching it means something bypassed the input, and the right answer then
  // is to write nothing and say which answer is too long.
  const overLong = overLongAnswers(documents);
  if (overLong.length > 0) {
    return { ok: false, error: answersTooLongMessage(overLong) };
  }
  const submissionMode = input.submissionMode === "paper" ? "paper" : "digital";
  if (input.status === "submitted" && submissionMode === "digital" && !isDigitalPacketComplete(documents, workflow.formKeys)) {
    return { ok: false, error: `Complete and confirm all ${workflow.formKeys.length} required form${workflow.formKeys.length === 1 ? "" : "s"} before submitting this packet.` };
  }
  if (input.status === "submitted" && submissionMode === "paper" && !input.paperDocumentPath) {
    return { ok: false, error: "Upload your completed paper packet before submitting it." };
  }

  // testing:accommodations only — the linked exam pre-registration must belong
  // to this member. Never trust the client's id past that ownership check.
  let testingRequestId: string | null = null;
  if (workflow.appType === "testing_accommodations" && input.testingRequestId) {
    const { data: testingRequest } = await admin
      .from("testing_requests")
      .select("id")
      .eq("id", input.testingRequestId)
      .eq("member_id", memberId)
      .maybeSingle();
    if (!testingRequest) return { ok: false, error: "Select one of your own exam pre-registrations." };
    testingRequestId = testingRequest.id;
  }

  const savedAt = new Date().toISOString();
  const details: DigitalApplicationDetails = {
    version: 1,
    requestKind: "digital_application_packet",
    submissionMode,
    workflowKey: workflow.key,
    workflowTitle: workflow.title,
    credential: workflow.certType,
    documents,
    paperDocumentPath: input.paperDocumentPath || null,
    paperFileName: input.paperFileName || null,
    savedAt,
  };

  // Which row this write lands on. An explicit id (the packet the page opened)
  // wins. Otherwise reuse this member's existing draft for the same workflow
  // instead of inserting a second one: two drafts for one workflow both carry
  // submitted_at = null, `applications` has no created_at, and the page then
  // has no reliable way to tell which one the member just typed into — that is
  // how a saved draft reads as empty after a reload. An insert happens only
  // when the member genuinely has no draft for this workflow yet.
  let targetId: string | null = null;
  let previousStatus: string | null = null;
  if (input.id) {
    const { data: existing, error: existingError } = await admin
      .from("applications")
      .select("id,status")
      .eq("id", input.id)
      .eq("member_id", memberId)
      .in("app_type", appTypeAliases(workflow.appType))
      .maybeSingle();
    if (existingError) return { ok: false, error: logAndMask("account/forms:find-packet", existingError) };
    if (!existing) return { ok: false, error: "Application draft not found." };
    targetId = existing.id;
    previousStatus = existing.status;
    if (!["draft", "submitted"].includes(existing.status)) return { ok: false, error: "This application is already being reviewed." };
    if (existing.status === "submitted") return { ok: false, error: "This packet has already been submitted. Contact ABCAC if a correction is required." };
  } else {
    // Which draft to reuse is decided in JavaScript, not by the database: a
    // row counts as a packet only once `member_notes` parses as one, and the
    // ordering key (`details.savedAt`) lives inside that same JSON text. So
    // every row this window drops is a row the decision never sees.
    //
    // That is why the window is generous and ORDERED. Two things used to go
    // wrong with an unordered `.limit(5)`:
    //
    //   1. PostgREST does not promise an order without one, so WHICH five
    //      drafts came back was arbitrary. `draftsNewestFirst` can only sort
    //      the rows it was handed.
    //   2. `packetCandidates` drops legacy free-text drafts AFTER the limit,
    //      so five legacy rows for one workflow filled the window and the
    //      member's actual packet draft never appeared in it.
    //
    // Either one ends the same way: `targetId` stays null, the save INSERTS,
    // and the member now has two draft rows for one workflow. Both carry
    // `submitted_at = null` and `applications` has no `created_at`, so the
    // page cannot tell which one was just typed into — that is the "my saved
    // draft came back empty" report, manufactured by this read.
    const { data: draftRows, error: draftError } = await admin
      .from("applications")
      .select("id,status,member_notes,submitted_at")
      .eq("member_id", memberId)
      .in("app_type", appTypeAliases(workflow.appType))
      .eq("cert_type", workflow.certType)
      .eq("status", "draft")
      .order("submitted_at", { ascending: false, nullsFirst: true })
      .limit(DRAFT_WINDOW);
    if (draftError) return { ok: false, error: logAndMask("account/forms:find-draft", draftError) };
    // Only a row that already holds a digital packet is reused — a legacy draft
    // carrying the member's own free-text notes must not be overwritten.
    const openDraft = draftsNewestFirst(packetCandidates(draftRows))[0];
    if (openDraft) {
      targetId = openDraft.row.id;
      previousStatus = openDraft.row.status;
    } else if ((draftRows?.length ?? 0) >= DRAFT_WINDOW) {
      // The window came back FULL and none of it was a packet. Beyond the
      // window nobody knows whether a packet draft exists, so inserting is a
      // guess. It is still the right guess: a duplicate draft row is a mess an
      // admin can clear up, and refusing the save would throw away what the
      // member just typed. Logged loudly so the mess is traceable to its cause
      // rather than read as a member mistake.
      console.error(
        `[account/forms:find-draft] draft window full (${DRAFT_WINDOW} rows) for member ${memberId} ` +
          `workflow ${workflow.key} with no digital packet among them — inserting a new draft, ` +
          `which may duplicate one outside the window`,
      );
    }
  }

  const row = {
    member_id: memberId,
    app_type: workflow.appType,
    cert_type: workflow.certType,
    status: input.status,
    // Drafts have not been submitted — leave the timestamp null so Application
    // Status does not show a "Submitted" date on an unsent packet.
    submitted_at: input.status === "submitted" ? new Date().toISOString() : null,
    member_notes: JSON.stringify(details),
    attested: input.status === "submitted" && submissionMode === "digital",
    attested_at: input.status === "submitted" && submissionMode === "digital" ? new Date().toISOString() : null,
    signature_name: documents.flatMap((document) => document.annotations).find((annotation) => annotation.type === "signature" && annotation.author === "applicant")?.value || null,
    ...(workflow.appType === "testing_accommodations" ? { testing_request_id: testingRequestId } : {}),
  };
  const query = targetId
    ? admin.from("applications").update(row).eq("id", targetId).eq("member_id", memberId).select("id").single()
    : admin.from("applications").insert(row).select("id").single();
  const { data, error } = await query;
  // Raw Postgres text (check-constraint violations and the like) is logged, not
  // shown: see src/lib/member-safe-error.ts.
  if (error || !data?.id) {
    return { ok: false, error: logAndMask(`account/forms:${targetId ? "update" : "insert"}-packet`, error ?? "the database returned no row id", `We could not save your ${input.status === "submitted" ? "application" : "draft"} just now. Your entries are still on this page — please try again, and contact ABCAC if it keeps happening.`) };
  }

  if (input.status === "submitted" && previousStatus !== "submitted") {
    await admin.from("member_tasks").insert({
      member_id: memberId,
      title: `Review ${workflow.title}`,
      detail: `${submissionMode === "digital" ? "Digital" : "Uploaded paper"} packet ${data.id} submitted for admin review.`,
      priority: "high",
      status: "open",
      visible_to_member: false,
    });
    void pushTaskToClickUp({
      title: `Review ${workflow.title}`,
      detail: `${submissionMode === "digital" ? "Digital" : "Uploaded paper"} application packet submitted.`,
      priority: "high",
      adminUrl: `${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/admin/applications/${data.id}`,
    });
  }

  revalidatePath("/account/forms");
  revalidatePath("/account/applications");
  revalidatePath("/admin/applications");
  return { ok: true, id: data.id, savedAt };
}

export async function inviteApplicationSigner(input: {
  applicationId: string;
  formKey: string;
  signerRole: string;
  signerName: string;
  signerEmail: string;
  signatureField?: SmartFormField | null;
}): Promise<ActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const { data: application } = await admin.from("applications").select("id,status,member_notes").eq("id", input.applicationId).eq("member_id", memberId).maybeSingle();
  if (!application || !["draft", "submitted"].includes(application.status)) return { ok: false, error: "Save the application before inviting a signer." };
  let applicationFormKeys: string[] = [];
  try {
    const details = JSON.parse(application.member_notes ?? "{}") as Partial<DigitalApplicationDetails>;
    applicationFormKeys = details.requestKind === "digital_application_packet" ? (details.documents ?? []).map((document) => document.formKey) : [];
  } catch { /* Invalid legacy notes cannot receive a digital signer request. */ }
  if (!getFormDefinition(input.formKey) || !applicationFormKeys.includes(input.formKey)) return { ok: false, error: "Choose a form from this application packet." };
  const signerName = clean(input.signerName, 160);
  const signerEmail = clean(input.signerEmail, 240).toLowerCase();
  const signerRole = clean(input.signerRole, 120);
  if (!signerName || !signerRole || !/^\S+@\S+\.\S+$/.test(signerEmail)) return { ok: false, error: "Enter the signer's name, role, and email." };

  const field = input.signatureField;
  if (!field || field.type !== "signature" || field.page < 1) {
    return { ok: false, error: "Choose an available signature line for this signer." };
  }
  const reservedSignature: FormAnnotation = {
    id: randomUUID(),
    fieldId: clean(field.id, 120),
    page: Math.trunc(field.page),
    x: Math.max(0, Math.min(1, Number(field.x) || 0)),
    y: Math.max(0, Math.min(1, Number(field.y) || 0)),
    width: Math.max(0.01, Math.min(1, Number(field.width) || 0.1)),
    height: Math.max(0.01, Math.min(1, Number(field.height) || 0.03)),
    label: clean(field.label || "Signature", 240),
    value: "",
    type: "signature",
    author: "signer",
  };

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const { data, error } = await admin.from("application_signer_requests").insert({
    application_id: application.id,
    member_id: memberId,
    form_key: input.formKey,
    signer_role: signerRole,
    signer_name: signerName,
    signer_email: signerEmail,
    token_hash: tokenHash,
    annotations: [reservedSignature],
  }).select("id").single();
  if (error || !data?.id) {
    return { ok: false, error: logAndMask("account/forms:insert-signer-request", error ?? "the database returned no row id", "We could not create that signer invitation just now. Please try again, and contact ABCAC if it keeps happening.") };
  }

  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const shareUrl = `${origin}/sign/application/${token}`;
  const sent = await sendEmail({
    to: signerEmail,
    subject: `ABCAC ${signerRole} form request`,
    html: `<p>Hello ${escapeHtml(signerName)},</p><p>An ABCAC applicant has asked you to complete and sign a portion of an application packet as <strong>${escapeHtml(signerRole)}</strong>.</p><p><a href="${shareUrl}">Open the secure form request</a></p><p>This private link is intended only for you.</p>`,
  });
  revalidatePath("/account/forms");
  return { ok: true, id: data.id, shareUrl, message: sent ? "Invitation emailed." : "Invitation created. Copy the secure link to the signer." };
}

/** Withdraws a not-yet-signed signer invitation, freeing its reserved signature line for a new invite. */
export async function revokeApplicationSigner(requestId: string): Promise<ActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  // `error` is BOUND: a failed read resolves in supabase-js, so dropping it
  // told a member whose database was simply unreachable that their invitation
  // does not exist. Those are two different sentences (@/lib/signer-invitation).
  const { data: request, error: readError } = await admin
    .from("application_signer_requests")
    .select("id,status")
    .eq("id", requestId)
    .eq("member_id", memberId)
    .maybeSingle();
  const lookup = signerRequestLookup({ readFailed: Boolean(readError), request });
  if (lookup.kind === "unreadable") {
    return { ok: false, error: logAndMask("account/forms:revoke-signer:read", readError, lookup.error) };
  }
  if (lookup.kind !== "ok") return { ok: false, error: lookup.error };

  // Already withdrawn: there is nothing to write, so no write is attempted and
  // no row count is read. The skip stays deliberately — a zero-row match on an
  // already-revoked row is a no-op, not a failure, and reporting one would
  // refuse a member a second press of a button that has already done its job.
  if (lookup.status !== "revoked") {
    const { data: revoked, error } = await admin
      .from("application_signer_requests")
      .update({ status: "revoked" })
      .eq("id", requestId)
      // Scoped to this member's own row, and never over a signature that
      // landed in the meantime: status "revoked" on a signed row would hide a
      // section the signer has already submitted.
      .eq("member_id", memberId)
      .neq("status", "signed")
      .select("id");
    if (error) {
      return { ok: false, error: logAndMask("account/forms:revoke-signer", error, SIGNER_REVOKE_NOT_SAVED) };
    }
    // No error does NOT mean a row changed: a PostgREST UPDATE that matches
    // zero rows succeeds. The rows it returned are the only proof.
    if (matchedRowCount(revoked) === 0) {
      const { data: current, error: recheckError } = await admin
        .from("application_signer_requests")
        .select("status")
        .eq("id", requestId)
        .eq("member_id", memberId)
        .maybeSingle();
      const miss = signerWriteMiss({ action: "revoke", recheckFailed: Boolean(recheckError), status: current?.status });
      if (miss.expected) return { ok: false, error: miss.error };
      return { ok: false, error: logAndMask("account/forms:revoke-signer", recheckError ?? `withdraw matched no row (status=${current?.status ?? "unknown"})`, miss.error) };
    }
  }
  revalidatePath("/account/forms");
  return { ok: true, id: requestId, message: SIGNER_REVOKED_MESSAGE };
}

/** Re-invites a signer with a fresh secure link and a reset 30-day expiration, and re-sends the email. */
export async function resendApplicationSigner(requestId: string): Promise<ActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  // Same bound read as the withdraw path: "we could not look it up" is never
  // reported as "that invitation does not exist".
  const { data: request, error: readError } = await admin
    .from("application_signer_requests")
    .select("id,status,signer_name,signer_email,signer_role")
    .eq("id", requestId)
    .eq("member_id", memberId)
    .maybeSingle();
  const lookup = signerRequestLookup({ readFailed: Boolean(readError), request });
  if (lookup.kind === "unreadable") {
    return { ok: false, error: logAndMask("account/forms:resend-signer:read", readError, lookup.error) };
  }
  if (lookup.kind !== "ok") return { ok: false, error: lookup.error };

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  // ORDER MATTERS, and this is the whole point of the chunk. The email below
  // carries /sign/application/<token>, and that page finds the request ONLY by
  // sha256(token) = token_hash — so a token whose hash was never stored is a
  // 404 for the supervisor or employer who clicks it, with nothing they can do
  // about it, while the member has been told the invitation is live.
  //
  // A PostgREST UPDATE that matches no row reports NO error, so `error === null`
  // is not proof the hash landed; the row this statement returns is. The write
  // therefore happens first, its row count is checked, and only then does the
  // email go out. Nothing between these two statements may send anything.
  const { data: reinvited, error } = await admin
    .from("application_signer_requests")
    .update({
      token_hash: tokenHash,
      status: "invited",
      invited_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      opened_at: null,
    })
    .eq("id", requestId)
    // The member's own row, and never one that has been signed since the read:
    // resetting a signed row to "invited" would discard a submitted section.
    .eq("member_id", memberId)
    .neq("status", "signed")
    .select("id");
  if (error) {
    return { ok: false, error: logAndMask("account/forms:resend-signer", error, SIGNER_RESEND_NOT_SENT) };
  }
  if (matchedRowCount(reinvited) === 0) {
    const { data: current, error: recheckError } = await admin
      .from("application_signer_requests")
      .select("status")
      .eq("id", requestId)
      .eq("member_id", memberId)
      .maybeSingle();
    const miss = signerWriteMiss({ action: "resend", recheckFailed: Boolean(recheckError), status: current?.status });
    if (miss.expected) return { ok: false, error: miss.error };
    return { ok: false, error: logAndMask("account/forms:resend-signer", recheckError ?? `re-send matched no row (status=${current?.status ?? "unknown"})`, miss.error) };
  }

  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const shareUrl = `${origin}/sign/application/${token}`;
  const signer = lookup.request;
  const sent = await sendEmail({
    to: signer.signer_email,
    subject: `ABCAC ${signer.signer_role} form request`,
    html: `<p>Hello ${escapeHtml(signer.signer_name)},</p><p>An ABCAC applicant has asked you to complete and sign a portion of an application packet as <strong>${escapeHtml(signer.signer_role)}</strong>.</p><p><a href="${shareUrl}">Open the secure form request</a></p><p>This private link is intended only for you.</p>`,
  });
  revalidatePath("/account/forms");
  return { ok: true, id: requestId, shareUrl, message: sent ? "New invitation emailed." : "New invitation created. Copy the secure link to the signer." };
}

// ---------------------------------------------------------------------------
// PAPER PACKET → DIGITAL APPLICATION (Chunk 3, plus the minimum of Chunk 4).
//
// A member who filled the ABCAC forms in by hand uploads the scan, the model
// reads it (src/lib/paper-extraction.ts) against the schema derived from the
// real form definitions (src/lib/paper-extraction-schema.ts), and the answers
// land in their own draft for them to check and submit through the EXISTING
// flow. The actions below are the member's four verbs: start, check, put in my
// application, try again.
//
// The scan itself stays in the PRIVATE `member-documents` bucket under the
// member's own folder. Nothing here makes a bucket or an object public, and no
// signed URL is minted: the worker reads the file with the service-role client
// server-side.
// ---------------------------------------------------------------------------

/** The forms of a workflow that a scan can actually be read into. */
function extractableFormKeys(workflow: FormWorkflow): string[] {
  return workflow.formKeys.filter((formKey) => getPaperExtractionSchema(formKey) && getNativeFormSchema(formKey));
}

/**
 * Hand the job to the worker route without waiting for it to finish.
 *
 * The fetch is aborted after a moment: by then the worker invocation has the
 * request and runs on its own (with its own, much longer, maxDuration), and the
 * member's action returns at once. A kick that never lands is harmless — the
 * row is already 'queued' and the next status poll re-arms and re-kicks it.
 */
async function kickPaperExtractionWorker(jobId: string, token: string): Promise<void> {
  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  try {
    await fetch(`${origin}/api/account/paper-extraction`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId, token }),
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    // Expected on the abort, and tolerable on a network failure.
  }
}

export type PaperExtractionActionResult =
  | { ok: true; job: PaperExtractionJobView; message?: string }
  | { ok: false; error: string };

/**
 * Start reading an uploaded paper packet.
 *
 * `storagePath` is supplied by the browser (it uploaded the file), so it is
 * only ever accepted when it sits inside this member's own folder — a path
 * belonging to anybody else is refused outright.
 */
export async function startPaperExtraction(input: {
  applicationId?: string | null;
  workflowKey: string;
  storagePath: string;
  fileName?: string | null;
}): Promise<PaperExtractionActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const workflow = getFormWorkflow(clean(input.workflowKey, 80));
  if (!workflow) return { ok: false, error: "Select a valid ABCAC form workflow." };

  const formKeys = extractableFormKeys(workflow);
  if (!formKeys.length) {
    return { ok: false, error: "This packet cannot be read from a scan yet. Upload it and ABCAC staff will enter it for you." };
  }

  const storagePath = clean(input.storagePath, 400);
  if (!storagePath || !storagePath.startsWith(`${memberId}/`)) {
    return { ok: false, error: "Upload your completed packet again before we read it." };
  }
  if (!paperScanMediaType(storagePath)) {
    return { ok: false, error: "We can only read a PDF, JPG or PNG scan. Upload your packet in one of those formats." };
  }

  // Only this member's own packet may be linked.
  let applicationId: string | null = null;
  if (input.applicationId) {
    const { data: application } = await admin
      .from("applications")
      .select("id")
      .eq("id", input.applicationId)
      .eq("member_id", memberId)
      .maybeSingle();
    if (!application) return { ok: false, error: "Save your packet before we read your upload into it." };
    applicationId = application.id;
  }

  const { token, hash } = newRunToken();
  const { data, error } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .insert({
      member_id: memberId,
      application_id: applicationId,
      workflow_key: workflow.key,
      form_keys: formKeys,
      storage_bucket: "member-documents",
      storage_path: storagePath,
      file_name: clean(input.fileName, 240) || null,
      status: "queued",
      run_token_hash: hash,
    })
    .select("id")
    .single();
  if (error || !data?.id) {
    return {
      ok: false,
      error: logAndMask(
        "account/forms:insert-extraction-job",
        error ?? "the database returned no row id",
        "We could not start reading your packet just now. Your upload is saved — please try again, and contact ABCAC if it keeps happening.",
      ),
    };
  }

  await kickPaperExtractionWorker(data.id, token);
  const row = await loadPaperExtractionJob(admin, data.id, memberId);
  revalidatePath("/account/forms");
  return row
    ? { ok: true, job: toPaperExtractionJobView(row), message: PAPER_EXTRACTION_STATUS_COPY.queued }
    : { ok: false, error: "We could not start reading your packet just now. Your upload is saved — please try again." };
}

/**
 * Where a reading has got to. Also the self-healing path: a job still sitting
 * 'queued' (its first worker invocation never arrived) or 'running' long past
 * any plausible finish is re-armed and re-kicked here, so an upload cannot get
 * permanently stuck without the member doing anything.
 */
export async function getPaperExtractionStatus(jobId: string): Promise<PaperExtractionActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const row = await loadPaperExtractionJob(admin, clean(jobId, 80), memberId);
  if (!row) return { ok: false, error: "We could not find that upload. Please upload your packet again." };

  if (isStartable(row)) {
    const token = await armPaperExtractionJob(admin, row.id);
    if (token) await kickPaperExtractionWorker(row.id, token);
  }

  const current = (await loadPaperExtractionJob(admin, row.id, memberId)) ?? row;
  return { ok: true, job: toPaperExtractionJobView(current) };
}

/** Try a failed reading again. The uploaded file is reused, never re-requested. */
export async function retryPaperExtraction(jobId: string): Promise<PaperExtractionActionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const row = await loadPaperExtractionJob(admin, clean(jobId, 80), memberId);
  if (!row) return { ok: false, error: "We could not find that upload. Please upload your packet again." };
  if (row.status === "running" && !isStartable(row)) {
    return { ok: false, error: "We are still reading this packet. Give it a moment." };
  }
  const token = await armPaperExtractionJob(admin, row.id);
  if (!token) {
    return { ok: false, error: "We could not start reading your packet again just now. Your upload is saved — please try again shortly." };
  }
  await kickPaperExtractionWorker(row.id, token);
  const current = (await loadPaperExtractionJob(admin, row.id, memberId)) ?? row;
  revalidatePath("/account/forms");
  return { ok: true, job: toPaperExtractionJobView(current), message: PAPER_EXTRACTION_STATUS_COPY.queued };
}

export type ApplyPaperExtractionResult =
  | {
      ok: true;
      job: PaperExtractionJobView;
      applicationId: string;
      /** The packet with the read answers written in, so the open page can show them at once. */
      documents: DigitalFormDocument[];
      appliedFields: number;
      appliedSignatures: number;
      keptMemberEntries: number;
      flaggedCount: number;
      message: string;
    }
  | { ok: false; error: string };

/**
 * Put a finished reading into the member's draft.
 *
 * The merge itself is pure (src/lib/paper-extraction-apply.ts): it fills only
 * empty lines, never overwrites what the member typed, never writes into a
 * pre-printed table label, and records a signature line only as
 * "Signed on paper, page N". The write then goes through
 * `saveDigitalApplication` — the same draft save the workspace uses — so the
 * member submits through the existing flow with nothing new in the path.
 */
export async function applyPaperExtraction(jobId: string): Promise<ApplyPaperExtractionResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const row = await loadPaperExtractionJob(admin, clean(jobId, 80), memberId);
  if (!row) return { ok: false, error: "We could not find that upload. Please upload your packet again." };
  if (row.status !== "done" || !row.result) {
    return { ok: false, error: "We have not finished reading this packet yet. Check back in a moment." };
  }
  const workflow = getFormWorkflow(row.workflow_key);
  if (!workflow) return { ok: false, error: "Select a valid ABCAC form workflow." };

  // The packet as it stands now: the member's own entries win over the reading,
  // so start from exactly what is saved.
  const packetForms = getWorkflowForms(workflow);
  let documents: DigitalFormDocument[] = packetForms.map((form) => ({ formKey: form.key, annotations: [] }));
  let paperDocumentPath: string | null = row.storage_path;
  let paperFileName: string | null = row.file_name;
  let targetId: string | null = row.application_id;

  const { data: applicationRows, error: readError } = await admin
    .from("applications")
    .select("id,status,member_notes,submitted_at")
    .eq("member_id", memberId)
    .in("app_type", appTypeAliases(workflow.appType))
    .eq("cert_type", workflow.certType)
    .order("submitted_at", { ascending: false, nullsFirst: true })
    .limit(10);
  if (readError) return { ok: false, error: logAndMask("account/forms:apply-extraction-read", readError, MEMBER_LOAD_ERROR) };

  const candidates = packetCandidates(applicationRows);
  const current =
    (targetId ? candidates.find((candidate) => candidate.row.id === targetId) : undefined) ??
    draftsNewestFirst(candidates)[0];
  if (current) {
    if (current.row.status && current.row.status !== "draft") {
      return { ok: false, error: "This packet has already been submitted. Contact ABCAC if a correction is required." };
    }
    targetId = current.row.id;
    const saved = current.details?.documents ?? [];
    documents = packetForms.map(
      (form) => saved.find((document) => document.formKey === form.key) ?? { formKey: form.key, annotations: [] },
    );
    paperDocumentPath = current.details?.paperDocumentPath ?? paperDocumentPath;
    paperFileName = current.details?.paperFileName ?? paperFileName;
  }

  const outcome = applyExtractionToDocuments(documents, row.result);
  if (!outcome.appliedFields && !outcome.appliedSignatures) {
    return {
      ok: false,
      error:
        "There was nothing new to add to your application — everything we could read is already filled in. Open the forms to check your answers.",
    };
  }

  // The packet becomes a digital application from here on: the member checks
  // the filled-in forms and submits them the normal way.
  const saved = await saveDigitalApplication({
    id: targetId,
    workflowKey: workflow.key,
    submissionMode: "digital",
    status: "draft",
    documents: outcome.documents,
    paperDocumentPath,
    paperFileName,
  });
  if (!saved.ok) return { ok: false, error: saved.error };

  const { error: stampError } = await admin
    .from(PAPER_EXTRACTION_TABLE)
    .update({
      applied_at: new Date().toISOString(),
      applied_fields: outcome.appliedFields + outcome.appliedSignatures,
      ...(row.application_id ? {} : { application_id: saved.id }),
    })
    .eq("id", row.id);
  // The answers are in the draft either way; the stamp is only bookkeeping.
  if (stampError) console.error(`[account/forms:stamp-extraction-applied] ${describeError(stampError)}`);

  const refreshed = (await loadPaperExtractionJob(admin, row.id, memberId)) ?? row;
  revalidatePath("/account/forms");
  return {
    ok: true,
    job: toPaperExtractionJobView(refreshed),
    applicationId: saved.id,
    documents: outcome.documents,
    appliedFields: outcome.appliedFields,
    appliedSignatures: outcome.appliedSignatures,
    keptMemberEntries: outcome.keptMemberEntries,
    flaggedCount: outcome.flagged.length,
    message: `We filled in ${outcome.appliedFields} ${outcome.appliedFields === 1 ? "answer" : "answers"} from your pages${
      outcome.appliedSignatures ? ` and marked ${outcome.appliedSignatures} signature ${outcome.appliedSignatures === 1 ? "line" : "lines"} as signed on paper` : ""
    }. Open the digital forms to check them${outcome.flagged.length ? `, starting with the ${outcome.flagged.length} we flagged` : ""}, then submit your packet.`,
  };
}
