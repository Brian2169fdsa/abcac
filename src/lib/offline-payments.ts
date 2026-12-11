import type { SupabaseClient } from "@supabase/supabase-js";
import { getProductBySlug, getProducts } from "@/lib/catalog";
import { pushTaskToClickUp } from "@/lib/clickup";
import { sendEmail } from "@/lib/email";
import { paymentReceiptEmail } from "@/lib/email-templates";
import { applicationTypeForProduct } from "@/lib/portal-routing";
import { siteUrl } from "@/lib/site-url";
import { TESTING_PRODUCT_BY_MODE, isTestingMode } from "@/lib/testing-requests";

// ── Offline (check / money order / cash) payments ────────────────────────────
//
// Staff record money that arrived outside Stripe. The record uses the SAME
// tables the Stripe webhook writes (src/app/api/stripe/webhook/route.ts), so
// every existing reader (member Invoices page, Application Status, Admin →
// Finance, the automation sweeps) sees it without a schema change:
//
//   payments             mode = "offline" (Stripe rows are "payment" /
//                        "subscription"), stripe_session_id = NULL, and
//                        stripe_event_id = "offline:<target type>:<target id>".
//                        Stripe event ids always start with "evt_", so the key
//                        can never collide with one, and the existing
//                        UNIQUE(stripe_event_id) constraint makes the row the
//                        idempotency point: a second submit for the same target
//                        is rejected by the database, not by a race-prone read.
//   payment_submissions  the "attached form": form_type / linked_record_* match
//                        what checkout writes for that target (Application
//                        Status and the admin application pages read fee-paid
//                        from here), and form_payload carries the offline
//                        details (method, reference, received date, who
//                        recorded it). The staff note is kept in
//                        admin_audit_log only — members can read their own
//                        payment_submissions rows.
//
// The state transition per target mirrors handleCheckoutCompleted in the webhook.
// That logic is inline there (not exported), so it is replicated here — keep the
// two in step when either changes.

export const OFFLINE_PAYMENT_MODE = "offline";
export const OFFLINE_EVENT_PREFIX = "offline:";

export const OFFLINE_PAYMENT_METHODS = ["check", "money_order", "cash", "other"] as const;
export type OfflinePaymentMethod = (typeof OFFLINE_PAYMENT_METHODS)[number];

export const OFFLINE_TARGET_TYPES = ["testing_request", "invoice", "application", "reciprocity_request"] as const;
export type OfflineTargetType = (typeof OFFLINE_TARGET_TYPES)[number];

/** Business timezone used to decide what "today" is for the received date. */
const BUSINESS_TIME_ZONE = "America/Phoenix";
const MAX_AMOUNT_CENTS = 10_000_000; // $100,000 — far above any ABCAC fee; catches fat-finger entries
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TARGET_TABLE: Record<OfflineTargetType, string> = {
  testing_request: "testing_requests",
  invoice: "invoices",
  application: "applications",
  reciprocity_request: "reciprocity_requests",
};

/** form_type the checkout routes write for the same target (see payment-submissions.ts). */
const TARGET_FORM_TYPE: Record<OfflineTargetType, string> = {
  testing_request: "testing_preregistration",
  invoice: "invoice",
  application: "application_fee",
  reciprocity_request: "reciprocity_request",
};

export interface OfflinePaymentInput {
  targetType: string;
  targetId: string;
  /** The member the target must belong to. */
  memberId: string;
  amountCents: number;
  method: string;
  /** Check / money-order number or other free-text reference. Optional. */
  reference?: string | null;
  /** YYYY-MM-DD, not in the future. */
  receivedOn: string;
  note?: string | null;
}

export interface NormalizedOfflinePayment {
  targetType: OfflineTargetType;
  targetId: string;
  memberId: string;
  amountCents: number;
  method: OfflinePaymentMethod;
  reference: string | null;
  receivedOn: string;
  note: string | null;
}

export type OfflinePaymentResult =
  | {
      ok: true;
      paymentId: string | null;
      targetTable: string;
      duplicate: boolean;
      input: NormalizedOfflinePayment;
      /** The payment is recorded and the target settled, but a follow-up step failed (e.g. the attached form). */
      warning?: string;
    }
  | { ok: false; error: string };

// ── Pure helpers (also used by the admin UI) ─────────────────────────────────

export function offlineMethodLabel(method: string | null | undefined): string {
  return ({
    check: "Check",
    money_order: "Money order",
    cash: "Cash",
    other: "Other",
  } as Record<string, string>)[method ?? ""] ?? "Offline";
}

/** "Check #1042", "Money order", … */
export function offlinePaymentSummary(method: string | null | undefined, reference: string | null | undefined): string {
  const label = offlineMethodLabel(method);
  return reference ? `${label} #${reference}` : label;
}

export function offlineEventKey(targetType: OfflineTargetType, targetId: string): string {
  return `${OFFLINE_EVENT_PREFIX}${targetType}:${targetId}`;
}

/** True for a `payments` row written by recordOfflinePayment (never true for a Stripe row). */
export function isOfflinePayment(row: { mode?: string | null; stripe_event_id?: string | null } | null | undefined): boolean {
  if (!row) return false;
  return row.mode === OFFLINE_PAYMENT_MODE || String(row.stripe_event_id ?? "").startsWith(OFFLINE_EVENT_PREFIX);
}

export interface OfflinePaymentDetails {
  method: string | null;
  reference: string | null;
  receivedOn: string | null;
  recordedBy: string | null;
}

/** Read the offline details back out of a payment_submissions row. */
export function offlineDetailsFromSubmission(
  submission: { form_payload?: unknown; reference_number?: string | null } | null | undefined,
): OfflinePaymentDetails {
  const raw = submission?.form_payload;
  const offline = raw && typeof raw === "object" ? (raw as { offline_payment?: unknown }).offline_payment : null;
  const o = (offline && typeof offline === "object" ? offline : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    method: text(o.method),
    reference: text(o.reference) ?? submission?.reference_number ?? null,
    receivedOn: text(o.received_on),
    recordedBy: text(o.recorded_by),
  };
}

/** Today's date (YYYY-MM-DD) in ABCAC's timezone. */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Catalog price of an exam pre-registration, in cents (exam + certification fee when requested). */
export function expectedTestingAmountCents(request: { testing_mode?: string | null; seeks_abcac_credential?: boolean | null }): number | null {
  if (!request.testing_mode || !isTestingMode(request.testing_mode)) return null;
  const exam = getProductBySlug(TESTING_PRODUCT_BY_MODE[request.testing_mode]);
  if (!exam) return null;
  let dollars = exam.price;
  if (request.seeks_abcac_credential) {
    const certification = getProductBySlug("certification-certification-only-fee-already-passed-icrc-exam");
    if (certification) dollars += certification.price;
  }
  return Math.round(dollars * 100);
}

/** Application types that carry a catalog fee (same rule as the checkout route). */
export function applicationHasFee(appType: string | null | undefined): boolean {
  return appType === "initial" || appType === "renewal" || appType === "ceu_workshop";
}

/** Validate + normalize the staff-entered form. Pure. */
export function validateOfflinePaymentInput(
  input: OfflinePaymentInput,
  now: Date = new Date(),
): { ok: true; value: NormalizedOfflinePayment } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Invalid request." };
  if (!OFFLINE_TARGET_TYPES.includes(input.targetType as OfflineTargetType)) return { ok: false, error: "Unknown payment target." };
  if (typeof input.targetId !== "string" || !UUID.test(input.targetId)) return { ok: false, error: "Invalid target id." };
  if (typeof input.memberId !== "string" || !UUID.test(input.memberId)) return { ok: false, error: "Invalid member id." };
  if (typeof input.amountCents !== "number" || !Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  if (input.amountCents > MAX_AMOUNT_CENTS) return { ok: false, error: "That amount is too large — check the figure." };
  if (!OFFLINE_PAYMENT_METHODS.includes(input.method as OfflinePaymentMethod)) return { ok: false, error: "Choose a payment method." };

  const receivedOn = typeof input.receivedOn === "string" ? input.receivedOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) return { ok: false, error: "Enter the date the payment was received." };
  const parsed = new Date(`${receivedOn}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== receivedOn) {
    return { ok: false, error: "Enter a valid received date." };
  }
  if (receivedOn > businessToday(now)) return { ok: false, error: "The received date cannot be in the future." };
  if (receivedOn < "2000-01-01") return { ok: false, error: "Enter a valid received date." };

  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  if (reference.length > 120) return { ok: false, error: "The reference is too long (120 characters max)." };
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > 2000) return { ok: false, error: "The note is too long (2000 characters max)." };

  return {
    ok: true,
    value: {
      targetType: input.targetType as OfflineTargetType,
      targetId: input.targetId,
      memberId: input.memberId,
      amountCents: input.amountCents,
      method: input.method as OfflinePaymentMethod,
      reference: reference || null,
      receivedOn,
      note: note || null,
    },
  };
}

// ── Recording ────────────────────────────────────────────────────────────────

interface ResolvedTarget {
  slug: string;
  productName: string;
  credentialLevel: string | null;
  examMode: string | null;
  applicationId: string | null;
  payer: { firstName: string; lastName: string; email: string; phone: string };
  formPayload: Record<string, unknown>;
  /** testing only */
  examCode?: string;
}

type Row = Record<string, any>;

function formatMoney(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** When the money arrived, as a timestamp: "now" for today, otherwise noon UTC on the received date. */
function receivedTimestamp(receivedOn: string, now: Date): string {
  return receivedOn === businessToday(now) ? now.toISOString() : `${receivedOn}T12:00:00.000Z`;
}

function isUniqueViolation(error: { code?: string; message?: string } | null | undefined) {
  return Boolean(error) && (error!.code === "23505" || /duplicate key|unique/i.test(error!.message ?? ""));
}

/** Pick the catalog product an application fee of this amount corresponds to. */
function applicationFeeProduct(appType: string, certType: string | null, amountCents: number): { slug: string; name: string } {
  const candidates = getProducts().filter((p) => applicationTypeForProduct(p.slug) === appType);
  if (appType === "initial" && certType === "PRA") {
    const pra = candidates.find((p) => p.slug === "peer-recovery-associate-application-fee");
    if (pra) return { slug: pra.slug, name: pra.name };
  }
  if (candidates.length === 1) return { slug: candidates[0].slug, name: candidates[0].name };
  const byPrice = candidates.filter((p) => Math.round(p.price * 100) === amountCents);
  if (byPrice.length === 1) return { slug: byPrice[0].slug, name: byPrice[0].name };
  const label = appType === "initial" ? "Initial certification" : appType === "renewal" ? "Certification renewal" : "CEU workshop endorsement";
  return { slug: "offline-application-fee", name: `${label} application fee` };
}

/** The payments row an earlier attempt for this same target wrote (keyed by offlineEventKey), if any. */
interface OwnPayment {
  id: string;
  payment_submission_id: string | null;
}

async function loadOwnPayment(admin: SupabaseClient, eventKey: string): Promise<OwnPayment | null> {
  const { data } = await admin.from("payments")
    .select("id,payment_submission_id").eq("stripe_event_id", eventKey).maybeSingle();
  const row = data as { id?: unknown; payment_submission_id?: unknown } | null;
  if (!row || Array.isArray(row) || typeof row.id !== "string" || !row.id) return null;
  return { id: row.id, payment_submission_id: typeof row.payment_submission_id === "string" ? row.payment_submission_id : null };
}

function isOfflineSubmission(row: { form_payload?: unknown } | null | undefined): boolean {
  const payload = row?.form_payload;
  return Boolean(payload && typeof payload === "object" && (payload as { offline_payment?: unknown }).offline_payment);
}

/**
 * `own` is the payments row a previous attempt for this exact target already
 * wrote. When it exists this call is a retry, so the "already paid" state that
 * row (and its attached form / the transition it applied) produced must NOT
 * refuse the request — otherwise the idempotent insert + heal path in
 * recordOfflinePayment could never run and a half-finished first attempt would
 * stay stuck. Anything paid by a DIFFERENT payment still refuses.
 */
async function loadTarget(
  admin: SupabaseClient,
  p: NormalizedOfflinePayment,
  own: OwnPayment | null = null,
): Promise<{ ok: true; target: ResolvedTarget } | { ok: false; error: string }> {
  const ownKey = offlineEventKey(p.targetType, p.targetId);
  const table = TARGET_TABLE[p.targetType];
  const { data, error } = await admin.from(table).select("*").eq("id", p.targetId).maybeSingle();
  if (error) return { ok: false, error: `Could not load the record: ${error.message ?? "unknown error"}` };
  const row = data as Row | null;
  if (!row) return { ok: false, error: "That record was not found." };
  if (row.member_id !== p.memberId) return { ok: false, error: "That record does not belong to this member." };

  const { data: profileData } = await admin.from("profiles").select("first_name,last_name,email,phone").eq("id", p.memberId).maybeSingle();
  const profile = (profileData as Row | null) ?? {};
  const profilePayer = {
    firstName: String(profile.first_name || "Member").slice(0, 100),
    lastName: String(profile.last_name || "Account holder").slice(0, 100),
    email: String(profile.email || "").slice(0, 254),
    phone: String(profile.phone || "Not provided").slice(0, 40),
  };

  if (p.targetType === "testing_request") {
    // Paid, with this target's own offline payment on file = a retry: healable.
    const healable = Boolean(own) && row.payment_status === "paid";
    if (!healable && (row.payment_status === "paid" || row.status !== "awaiting_payment")) {
      return { ok: false, error: row.payment_status === "paid" ? "This exam request is already paid." : "This exam request is not awaiting payment." };
    }
    const slug = isTestingMode(row.testing_mode) ? TESTING_PRODUCT_BY_MODE[row.testing_mode as "in_person" | "remote"] : "testing-for-licensure-with-azbbhe";
    return {
      ok: true,
      target: {
        slug,
        productName: `IC&RC ${row.exam_code} exam pre-registration`,
        credentialLevel: row.credential_level ?? row.exam_code ?? null,
        examMode: row.testing_mode ?? null,
        applicationId: null,
        examCode: row.exam_code,
        payer: {
          firstName: String(row.purchaser_first_name || profilePayer.firstName).slice(0, 100),
          lastName: String(row.purchaser_last_name || profilePayer.lastName).slice(0, 100),
          email: String(row.purchaser_email || profilePayer.email).slice(0, 254),
          phone: String(row.purchaser_phone || profilePayer.phone).slice(0, 40),
        },
        formPayload: { examCode: row.exam_code, testerName: `${row.tester_first_name} ${row.tester_last_name}`, testerEmail: row.tester_email },
      },
    };
  }

  if (p.targetType === "invoice") {
    const status = String(row.status ?? "unpaid");
    // Paid by this very offline payment (a retry) is healable; paid any other way is not.
    const paidByOwn = Boolean(own) && status === "paid" && row.stripe_payment_intent === ownKey;
    if (status === "paid" && !paidByOwn) return { ok: false, error: "This invoice is already paid." };
    if (status !== "unpaid" && !paidByOwn) return { ok: false, error: `This invoice is ${status.replace(/_/g, " ")} and cannot take a payment.` };
    if (typeof row.amount_cents === "number" && row.amount_cents !== p.amountCents) {
      return { ok: false, error: `The amount must match the invoice total (${formatMoney(row.amount_cents)}). Edit the invoice first if the amount owed changed.` };
    }
    return {
      ok: true,
      target: {
        slug: "invoice",
        productName: String(row.description || `Invoice ${row.invoice_number ?? ""}`).trim(),
        credentialLevel: null,
        examMode: null,
        applicationId: null,
        payer: profilePayer,
        formPayload: { invoiceNumber: row.invoice_number, description: row.description },
      },
    };
  }

  if (p.targetType === "application") {
    if (!applicationHasFee(row.app_type)) return { ok: false, error: "This application type does not carry an application fee." };
    if (!["submitted", "under_review"].includes(String(row.status ?? ""))) {
      return { ok: false, error: "This application is not open for payment (it must be submitted or under review)." };
    }
    // Fee-paid is read from payment_submissions by Application Status and the
    // admin application pages; payments.application_id is what the certificate
    // automation reads. Either one means the fee is already settled — unless
    // the row is the one THIS target's own offline payment wrote on an earlier,
    // half-finished attempt (matched on the offline key; filtered here rather
    // than with .neq() so a row with a NULL stripe_event_id still counts).
    const { data: paidSubmissions, error: subError } = await admin.from("payment_submissions")
      .select("id,form_payload").eq("linked_record_type", "applications").eq("linked_record_id", p.targetId).eq("status", "paid").limit(50);
    if (subError) return { ok: false, error: `Could not check the fee status: ${subError.message ?? "unknown error"}` };
    const { data: paidPayments, error: payError } = await admin.from("payments")
      .select("id,stripe_event_id").eq("application_id", p.targetId).eq("status", "paid").limit(50);
    if (payError) return { ok: false, error: `Could not check the fee status: ${payError.message ?? "unknown error"}` };
    const otherPayments = (Array.isArray(paidPayments) ? (paidPayments as Row[]) : [])
      .filter((r) => !(own && (r.id === own.id || r.stripe_event_id === ownKey)));
    const otherSubmissions = (Array.isArray(paidSubmissions) ? (paidSubmissions as Row[]) : [])
      .filter((r) => !(own && (r.id === own.payment_submission_id || isOfflineSubmission(r))));
    if (otherSubmissions.length > 0 || otherPayments.length > 0) {
      return { ok: false, error: "This application's fee is already paid." };
    }
    const product = applicationFeeProduct(String(row.app_type), row.cert_type ?? null, p.amountCents);
    return {
      ok: true,
      target: {
        slug: product.slug,
        productName: product.name,
        credentialLevel: row.cert_type ?? null,
        examMode: null,
        applicationId: p.targetId,
        payer: profilePayer,
        formPayload: { applicationId: p.targetId, appType: row.app_type, certType: row.cert_type, status: row.status },
      },
    };
  }

  // reciprocity_request — only the outbound transfer carries a fee.
  if (row.direction !== "out_of_az") return { ok: false, error: "Only an outbound (out of Arizona) reciprocity transfer carries a fee." };
  if (row.payment_status === "paid" && !own) return { ok: false, error: "This reciprocity fee is already paid." };
  if (["rejected", "denied", "cancelled"].includes(String(row.status ?? ""))) return { ok: false, error: "This reciprocity request is closed." };
  const reciprocityProduct = getProductBySlug("icrc-reciprocity-transfer");
  return {
    ok: true,
    target: {
      slug: "icrc-reciprocity-transfer",
      productName: reciprocityProduct?.name ?? "IC&RC Reciprocity Transfer",
      credentialLevel: row.credential ?? null,
      examMode: null,
      applicationId: null,
      payer: profilePayer,
      formPayload: { direction: row.direction, credential: row.credential, destination: row.destination },
    },
  };
}

/** Apply the transition the Stripe webhook applies for this target. Idempotent (guarded updates). */
async function applyTransition(admin: SupabaseClient, p: NormalizedOfflinePayment, paidAt: string): Promise<string | null> {
  let result: { error: { message?: string } | null };
  if (p.targetType === "testing_request") {
    result = await admin.from("testing_requests")
      .update({ payment_status: "paid", status: "paid", paid_at: paidAt })
      .eq("id", p.targetId).eq("member_id", p.memberId).eq("status", "awaiting_payment");
  } else if (p.targetType === "invoice") {
    // stripe_payment_intent doubles as "the payments row that settled this
    // invoice" (the webhook stores the payment intent there, reconciliation the
    // session id). Stamping the offline key tells Finance / Reports
    // (invoiceSettledByPayment in payment-amounts.ts) that this money is
    // already on a payments row, so it is not counted twice. It can never match
    // a Stripe "pi_…" id in the webhook's refund lookup.
    result = await admin.from("invoices")
      .update({ status: "paid", paid_at: paidAt, stripe_payment_intent: offlineEventKey("invoice", p.targetId) })
      .eq("id", p.targetId).eq("member_id", p.memberId).eq("status", "unpaid");
  } else if (p.targetType === "application") {
    // Already under_review stays where it is, exactly as in the webhook.
    result = await admin.from("applications")
      .update({ status: "under_review" })
      .eq("id", p.targetId).eq("member_id", p.memberId).eq("status", "submitted");
  } else {
    result = await admin.from("reciprocity_requests")
      .update({ payment_status: "paid" })
      .eq("id", p.targetId).eq("member_id", p.memberId);
  }
  return result.error ? (result.error.message ?? "update failed") : null;
}

const FORM_NOT_SAVED =
  "The payment was recorded, but its attached form could not be saved, so the member's pages may not show it as paid yet. Submit the same payment again to finish — it will not create a second payment.";
const FORM_NOT_LINKED =
  "The payment was recorded, but its attached form could not be linked to it. Submit the same payment again to finish — it will not create a second payment.";

/** Link an attached form to its payment. Returns a warning for the caller, or null. */
async function linkSubmission(admin: SupabaseClient, paymentId: string | null, submissionId: string): Promise<string | null> {
  if (!paymentId) return null;
  const { error } = await admin.from("payments").update({ payment_submission_id: submissionId }).eq("id", paymentId);
  if (!error) return null;
  console.error("offline payment: attached form not linked:", error.message);
  return FORM_NOT_LINKED;
}

/**
 * Create the attached payment_submissions row (if the payment has none yet) and
 * link it. Returns null on success, or a warning to show staff: the money is
 * recorded either way, so a failure here is not an error, but it must not be
 * swallowed — Application Status and the admin pages read fee-paid from this row.
 * `retry` = the payment row pre-existed, so an earlier attempt may have saved
 * the form without linking it; reuse that one rather than inserting a second.
 */
async function ensureSubmission(
  admin: SupabaseClient,
  p: NormalizedOfflinePayment,
  target: ResolvedTarget,
  payment: { id: string | null; payment_submission_id?: string | null },
  recordedBy: string,
  paidAt: string,
  retry = false,
): Promise<string | null> {
  if (payment.payment_submission_id) return null;
  if (retry) {
    const { data: earlier } = await admin.from("payment_submissions")
      .select("id,form_payload")
      .eq("linked_record_type", TARGET_TABLE[p.targetType]).eq("linked_record_id", p.targetId).eq("status", "paid").limit(50);
    const orphan = (Array.isArray(earlier) ? (earlier as Row[]) : []).find((r) => typeof r.id === "string" && isOfflineSubmission(r));
    if (orphan) return linkSubmission(admin, payment.id, orphan.id);
  }
  const { data, error } = await admin.from("payment_submissions").insert({
    member_id: p.memberId,
    form_type: TARGET_FORM_TYPE[p.targetType],
    linked_record_type: TARGET_TABLE[p.targetType],
    linked_record_id: p.targetId,
    product_slug: target.slug,
    product_name: target.productName,
    payer_first_name: target.payer.firstName,
    payer_last_name: target.payer.lastName,
    payer_email: target.payer.email || "unknown@invalid",
    payer_phone: target.payer.phone,
    credential_level: target.credentialLevel,
    exam_mode: target.examMode,
    reference_number: p.reference,
    // The staff note is NOT stored here: members can read their own
    // payment_submissions rows (RLS). It lives in admin_audit_log only.
    notes: null,
    form_payload: {
      ...target.formPayload,
      offline_payment: {
        method: p.method,
        reference: p.reference,
        received_on: p.receivedOn,
        recorded_by: recordedBy,
      },
    },
    status: "paid",
    amount_cents: p.amountCents,
    currency: "usd",
    paid_at: paidAt,
  }).select("id").single();
  const submissionId = (data as { id?: string } | null)?.id;
  if (error || !submissionId) {
    console.error("offline payment: attached form not saved:", (error as { message?: string } | null)?.message);
    return FORM_NOT_SAVED;
  }
  return linkSubmission(admin, payment.id, submissionId);
}

/** In-app notification, staff task and receipt email — best effort, like the webhook. */
async function notify(admin: SupabaseClient, p: NormalizedOfflinePayment, target: ResolvedTarget) {
  try {
    if (p.targetType === "testing_request") {
      const title = `Pre-register ${target.examCode || "IC&RC"} exam candidate with SMT`;
      await admin.from("member_tasks").insert({
        member_id: p.memberId,
        title,
        detail: `Payment received. Review testing request ${p.targetId}, complete SMT pre-registration, then mark the request complete.`,
        status: "open",
        priority: "high",
        visible_to_member: false,
      });
      void pushTaskToClickUp({
        title,
        detail: `Payment received for testing request ${p.targetId}.`,
        priority: "high",
        adminUrl: siteUrl(`/admin/testing/${p.targetId}`),
      });
      await admin.from("notifications").insert({
        member_id: p.memberId,
        category: "application",
        title: "Exam registration payment received",
        body: "ABCAC received your payment and your request is ready for staff pre-registration with SMT.",
        link: "/account/testing",
      });
    } else if (p.targetType === "application") {
      await admin.from("notifications").insert({
        member_id: p.memberId,
        category: "application",
        title: "Application fee received",
        body: "ABCAC received your application fee. Your packet is now in the review queue.",
        link: "/account/applications",
      });
    } else {
      // The webhook sends no in-app notice for these two (the member has just
      // come back from Checkout). A mailed check has no such moment, so say so.
      await admin.from("notifications").insert({
        member_id: p.memberId,
        category: "billing",
        title: "Payment received",
        body: `ABCAC received your payment of ${formatMoney(p.amountCents)} for ${target.productName}.`,
        link: p.targetType === "invoice" ? "/account/invoices" : "/account/requests",
      });
    }
  } catch (err) {
    console.error("offline payment notification skipped:", err);
  }

  // Receipt email (template: paymentReceiptEmail). sendEmail is a no-op when
  // RESEND_API_KEY is unset and never throws.
  if (!target.payer.email) return;
  try {
    const receipt = paymentReceiptEmail({
      firstName: target.payer.firstName,
      productName: target.productName,
      amount: formatMoney(p.amountCents),
      paidBy: offlinePaymentSummary(p.method, p.reference),
      receivedOn: p.receivedOn,
      portalPath:
        p.targetType === "testing_request"
          ? "/account/testing"
          : p.targetType === "application"
            ? "/account/applications"
            : p.targetType === "invoice"
              ? "/account/invoices"
              : "/account/requests",
    });
    await sendEmail({ to: target.payer.email, ...receipt });
  } catch (err) {
    console.error("offline payment receipt email skipped:", err);
  }
}

/**
 * Record an offline payment and settle its target. The caller MUST have verified
 * the staff role already — this function uses the service-role client it is
 * given and performs no authorization of its own.
 *
 * Order (mirrors the webhook): payment row first — UNIQUE(stripe_event_id) is
 * the idempotency point — then the attached form, then the target's state, then
 * notifications. A second submit for the same target never inserts a second
 * payment: it only re-applies the (guarded) state update so a half-finished
 * first attempt heals, and sends nothing twice.
 */
export async function recordOfflinePayment(
  admin: SupabaseClient,
  rawInput: OfflinePaymentInput,
  recordedBy: string,
  now: Date = new Date(),
): Promise<OfflinePaymentResult> {
  const validated = validateOfflinePaymentInput(rawInput, now);
  if (!validated.ok) return validated;
  const p = validated.value;
  const targetTable = TARGET_TABLE[p.targetType];

  const eventKey = offlineEventKey(p.targetType, p.targetId);
  // A row already keyed to this target means an earlier attempt got at least as
  // far as the payment insert. loadTarget must not treat what that attempt
  // wrote as "already paid", or the heal path below is unreachable.
  const own = await loadOwnPayment(admin, eventKey);

  const loaded = await loadTarget(admin, p, own);
  if (!loaded.ok) return loaded;
  const target = loaded.target;

  const paidAt = receivedTimestamp(p.receivedOn, now);

  const { data: inserted, error: insertError } = await admin.from("payments").insert({
    member_id: p.memberId,
    payment_submission_id: null,
    stripe_session_id: null,
    stripe_event_id: eventKey,
    slug: target.slug,
    product_name: target.productName,
    amount_cents: p.amountCents,
    currency: "usd",
    mode: OFFLINE_PAYMENT_MODE,
    credential_level: target.credentialLevel,
    exam_mode: target.examMode,
    application_id: target.applicationId,
    status: "paid",
  }).select("id").single();

  if (insertError) {
    if (!isUniqueViolation(insertError as { code?: string; message?: string })) {
      return { ok: false, error: `The payment could not be recorded: ${(insertError as { message?: string }).message ?? "unknown error"}` };
    }
    // Double submit (or a retry after a half-finished attempt): the payment
    // already exists. Finish what the first attempt may not have, notify nobody.
    const existingRow = own ?? (await loadOwnPayment(admin, eventKey));
    const healWarning = existingRow
      ? await ensureSubmission(admin, p, target, existingRow, recordedBy, paidAt, true)
      : null;
    const healError = await applyTransition(admin, p, paidAt);
    if (healError) return { ok: false, error: `An offline payment is already recorded for this item, but its status could not be updated: ${healError}` };
    return { ok: true, paymentId: existingRow?.id ?? null, targetTable, duplicate: true, input: p, ...(healWarning ? { warning: healWarning } : {}) };
  }

  const paymentId = (inserted as { id?: string } | null)?.id ?? null;
  const formWarning = await ensureSubmission(admin, p, target, { id: paymentId, payment_submission_id: null }, recordedBy, paidAt);

  const transitionError = await applyTransition(admin, p, paidAt);
  if (transitionError) {
    return { ok: false, error: `The payment was recorded, but the record's status could not be updated (${transitionError}). Submit again to retry — it will not create a second payment.` };
  }

  await notify(admin, p, target);
  return { ok: true, paymentId, targetTable, duplicate: false, input: p, ...(formWarning ? { warning: formWarning } : {}) };
}
