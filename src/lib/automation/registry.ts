// ABCAC — staged-action REGISTRY (the automation safety primitive).
//
// The decision engine never performs a free-form write. An auto/propose action
// is a { handler, args } pair whose `handler` MUST be a key here. Each executor
// is a single, vetted service-role write that mirrors exactly what a human admin
// handler would do — same effect, captured before/after for the audit trail.
// The DB guard triggers permit service_role, so these run with system authority;
// adding a new automated capability means adding a reviewed executor here, never
// widening what the model can touch.
//
// Phase 0 ships a representative starter set; more executors are added as each
// workflow is enabled (Phase 1+). Unknown handlers fail closed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { siteConfig } from "@/lib/site-config";
import { isRealPayment, isRealStripeReference } from "@/lib/figures";
import { DAY_MS } from "./time";
import { isPrintProduct, printTaskMarker, PRINT_PRODUCT_SLUG } from "./workflows/print-request";
import { applyCertSyncPlan } from "./workflows/cert-sync-apply";
import { writeLanded } from "@/lib/scoped-write";
import { splitFullName } from "@/lib/person-name";

export interface ExecResult {
  ok: boolean;
  error?: string;
  before?: unknown;
  after?: unknown;
}

export type Executor = (admin: SupabaseClient, args: Record<string, unknown>) => Promise<ExecResult>;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * H3 — cross-check staged-action args against the run's authoritative
 * member/entity before any write. Args originate from a rule/agent (and in the
 * vision path can be steered by document/model output), so a whitelisted write
 * must still be aimed at the SAME row the run is about. Returns an anomaly
 * reason on mismatch, or `null` when the args are consistent. Missing values on
 * either side are not treated as a mismatch (nothing to contradict).
 */
export type RunContext = { memberId?: string | null; entityId?: string | null };

const ENTITY_ID_KEYS = ["entityId", "ceuId", "applicationId", "paymentId", "id"] as const;

export function crossCheckArgs(args: Record<string, unknown>, ctx: RunContext): string | null {
  const ctxMember = str(ctx.memberId);
  const argMember = str(args.memberId);
  if (ctxMember && argMember && argMember !== ctxMember) return "member_mismatch";

  const ctxEntity = str(ctx.entityId);
  if (ctxEntity) {
    for (const key of ENTITY_ID_KEYS) {
      const argEntity = str(args[key]);
      if (argEntity) {
        if (argEntity !== ctxEntity) return "entity_mismatch";
        break; // first present entity-id arg is authoritative
      }
    }
  }
  return null;
}

/**
 * Split a full-name string on its LAST space: everything before is given
 * name(s), the final token is the surname. With 3+ parts the middle token(s)
 * land in middle_name; with 2 parts middle_name is cleared.
 */
/**
 * Split a full name into the three `profiles` columns.
 *
 * Kept as a named export because the automation registry's tests and callers
 * use it, but the RULE now lives in @/lib/person-name and is shared with the
 * admin console's own approve path. The two used to disagree — "Maria de la
 * Cruz" came out as middle "de la", last "Cruz" here and middle "de", last "la
 * Cruz" there — so the same approved request printed a different name
 * depending on which path applied it.
 */
export function parseFullName(full: string): { first: string; middle: string | null; last: string } {
  return splitFullName(full);
}

async function setCeuStatus(admin: SupabaseClient, args: Record<string, unknown>, status: string): Promise<ExecResult> {
  const id = str(args.ceuId ?? args.id);
  if (!id) return { ok: false, error: "missing_ceu_id" };
  const { data: before } = await admin.from("ceu_records").select("id,status").eq("id", id).maybeSingle();
  if (!before) return { ok: false, error: "not_found" };
  const current = (before as { status?: string | null }).status ?? null;
  // M1 — re-validate entity state at execute time. If the row already reached
  // the target state, no-op (idempotent). If an `expectStatus` precondition was
  // staged and the row has since moved, refuse rather than overwrite a human's
  // intervening change.
  if (current === status) return { ok: true, before, after: { id, status }, error: undefined };
  const expect = str(args.expectStatus ?? args.fromStatus);
  if (expect && current !== expect) return { ok: false, error: "state_moved", before };
  const { error } = await admin
    .from("ceu_records")
    .update({ status, reviewed_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true, before, after: { id, status } };
}

export const REGISTRY: Record<string, Executor> = {
  approve_ceu: (admin, args) => setCeuStatus(admin, args, "approved"),
  reject_ceu: (admin, args) => setCeuStatus(admin, args, "rejected"),

  request_document: async (admin, args) => {
    const memberId = str(args.memberId);
    const documentType = str(args.documentType);
    if (!memberId || !documentType) return { ok: false, error: "bad_args" };
    const { data, error } = await admin
      .from("document_requests")
      .insert({ member_id: memberId, document_type: documentType, note: str(args.note), status: "open" })
      .select("id")
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return { ok: true, after: { id: (data as { id?: string } | null)?.id, documentType } };
  },

  send_member_message: async (admin, args) => {
    const memberId = str(args.memberId);
    const subject = str(args.subject);
    if (!memberId || !subject) return { ok: false, error: "bad_args" };
    const { error } = await admin.from("messages").insert({
      member_id: memberId,
      from_name: "ABCAC",
      subject,
      body: str(args.body),
      is_read: false,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true, after: { memberId, subject } };
  },

  set_verification_result: async (admin, args) => {
    const id = str(args.id ?? args.verificationId);
    const result = str(args.result);
    if (!id || (result !== "verified" && result !== "not_verified")) return { ok: false, error: "bad_args" };
    const { data: before } = await admin
      .from("verification_requests")
      .select("id,status")
      .eq("id", id)
      .maybeSingle();
    if (!before) return { ok: false, error: "not_found" };
    // M1 — only act on a still-pending request; never overwrite a human decision.
    const cur = (before as { status?: string | null }).status ?? null;
    if (cur && cur !== "pending") return { ok: false, error: "state_moved", before };
    const now = new Date().toISOString();
    const status = result === "verified" ? "completed" : "rejected";
    const { data: row, error } = await admin
      .from("verification_requests")
      .update({ verification_result: result, verified_at: now, completed_at: now, status })
      .eq("id", id)
      .eq("status", "pending") // guard: lose the race rather than double-decide
      .select("requester_email,recipient_email,requester_name,recipient_name,subject_name,subject_cert_number")
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!row) return { ok: false, error: "state_moved", before };
    // Best-effort outcome email to the requester (graceful without a key).
    await notifyVerificationOutcome(row as VerificationRow, result).catch(() => {});
    return { ok: true, before, after: { id, result, status } };
  },

  set_application_status: async (admin, args) => {
    const id = str(args.applicationId ?? args.id);
    const status = str(args.status);
    if (!id || !status) return { ok: false, error: "bad_args" };
    const { data: before } = await admin.from("applications").select("id,status").eq("id", id).maybeSingle();
    if (!before) return { ok: false, error: "not_found" };
    const current = (before as { status?: string | null }).status ?? null;
    // M1 — re-validate at execute time (see setCeuStatus).
    if (current === status) return { ok: true, before, after: { id, status } };
    const expect = str(args.expectStatus ?? args.fromStatus);
    if (expect && current !== expect) return { ok: false, error: "state_moved", before };
    const { error } = await admin
      .from("applications")
      .update({ status, reviewed_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    return { ok: true, before, after: { id, status } };
  },

  // Create an unpaid invoice (invoice_generation: renewal billing). Mirrors the
  // admin "new invoice" write. Idempotent — if an unpaid invoice with the same
  // description already exists for the member, no-op rather than double-billing.
  create_invoice: async (admin, args) => {
    const memberId = str(args.memberId);
    const description = str(args.description);
    const amount = typeof args.amountCents === "number" ? args.amountCents : Number(args.amountCents);
    if (!memberId || !description || !Number.isFinite(amount) || amount <= 0) {
      return { ok: false, error: "bad_args" };
    }
    const cents = Math.round(amount);
    const { data: existing } = await admin
      .from("invoices")
      .select("id")
      .eq("member_id", memberId)
      .eq("description", description)
      .eq("status", "unpaid")
      .limit(1)
      .maybeSingle();
    if (existing) {
      return { ok: true, before: existing, after: { id: (existing as { id?: string }).id, deduped: true } };
    }
    const invoiceNumber =
      "INV-AUTO-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const { data, error } = await admin
      .from("invoices")
      .insert({ member_id: memberId, invoice_number: invoiceNumber, description, amount_cents: cents, status: "unpaid" })
      .select("id")
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return { ok: true, after: { id: (data as { id?: string } | null)?.id, invoiceNumber, amountCents: cents } };
  },

  // Reconcile a completed payment to its invoice (payment_reconciliation).
  // Mirrors the webhook's invoice mark-paid write. Idempotent — an already-paid
  // invoice is an ok no-op; a refunded (or otherwise moved) invoice refuses with
  // state_moved rather than resurrecting it. The Stripe session id is stamped
  // into stripe_payment_intent only when that column is still empty.
  mark_invoice_paid: async (admin, args) => {
    const id = str(args.invoiceId ?? args.id);
    if (!id) return { ok: false, error: "missing_invoice_id" };
    const { data: before, error: beforeError } = await admin
      .from("invoices")
      .select("id,status,paid_at,stripe_payment_intent")
      .eq("id", id)
      .maybeSingle();
    // supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing
    // thrown), so this read's error used to arrive as `data: null` and be
    // reported as `not_found` — the run was resolved against an invoice that
    // exists, and staff reading the audit entry would conclude the invoice had
    // been deleted. No write either way; only the reason changes.
    if (beforeError) {
      console.error("[automation/registry] mark_invoice_paid invoices read failed:", beforeError);
      return { ok: false, error: "read_failed" };
    }
    if (!before) return { ok: false, error: "not_found" };
    const b = before as { status?: string | null; stripe_payment_intent?: string | null };
    const current = b.status ?? null;
    // M1 — re-validate at execute time: already paid is a success no-op.
    if (current === "paid") return { ok: true, before, after: { id, status: "paid" } };
    // Refunded (or any non-unpaid state) means a human moved it — never overwrite.
    if (current !== "unpaid") return { ok: false, error: "state_moved", before };
    const patch: Record<string, unknown> = { status: "paid", paid_at: new Date().toISOString() };
    // RE-VALIDATE THE REFERENCE AT EXECUTE TIME, like the status check above.
    //
    // Whatever `args.stripeSessionId` held was stamped straight into
    // `stripe_payment_intent`, which is the column every money surface reads to
    // tell a Stripe-collected payment from one the office marked by hand
    // (`invoiceSettledThroughStripe`, `adminInvoiceReceiptRefusal`,
    // `memberInvoiceReceiptRefused`, and the reference printed by
    // /admin/invoices). An id Stripe could not have issued — a seeded
    // `cs_demo_…`, or free text from a staged action nobody re-checked — made
    // the invoice read as settled through Stripe, and a receipt asserting
    // ABCAC collected money nobody collected is the one document that cannot
    // be taken back.
    //
    // The rule that stages this handler already requires `isRealPayment` on the
    // payments row, so this refuses nothing the reconciliation workflow sends
    // today. It is the same positive Stripe-id grammar read through the one
    // helper in lib/figures, not a `cs_demo_` blocklist, and the refusal is
    // `bad_args` rather than a silent drop: a staged reference that fails it
    // means the payment behind the run is not one Stripe can account for, so
    // the invoice must not be marked paid on its strength at all.
    const session = str(args.stripeSessionId);
    if (session && !isRealStripeReference(session)) return { ok: false, error: "bad_args" };
    if (session && !str(b.stripe_payment_intent)) patch.stripe_payment_intent = session;
    const { data: paid, error } = await admin
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .eq("status", "unpaid") // guard: lose the race rather than double-mark
      .select("id");
    if (error) return { ok: false, error: error.message };
    // Losing that race matches zero rows and is NOT an error, so without this
    // the executor reported ok with `after.status = "paid"` — and dispatch.ts
    // writes `after` straight into admin_audit_log.payload_after and resolves
    // the run as approved. `decide_verification` below already answers this way.
    if (!writeLanded(paid)) return { ok: false, error: "state_moved", before };
    return { ok: true, before, after: { id, status: "paid", stripePaymentIntent: patch.stripe_payment_intent ?? b.stripe_payment_intent ?? null } };
  },

  // Extend an active certification to a rule-computed target expiration
  // (certificate_issuance: paid renewal). The TARGET is staged by the rule
  // (2 years from max(today, current expiration)), so a re-run is a no-op: an
  // expiration already at/past the target never gets pushed out again. A cert
  // that is no longer active means a human intervened — refuse (state_moved).
  extend_certification: async (admin, args) => {
    const id = str(args.certId ?? args.id);
    const target = str(args.targetExpiration);
    if (!id || !target || !/^\d{4}-\d{2}-\d{2}$/.test(target)) return { ok: false, error: "bad_args" };
    const targetMs = Date.parse(target);
    if (Number.isNaN(targetMs)) return { ok: false, error: "bad_args" };
    // Sanity bound on a staged date: never set an expiration > 10 years out.
    if (targetMs > Date.now() + 10 * 365.25 * DAY_MS) return { ok: false, error: "bad_args" };
    const { data: before } = await admin
      .from("certifications")
      .select("id,status,expiration_date")
      .eq("id", id)
      .maybeSingle();
    if (!before) return { ok: false, error: "not_found" };
    const b = before as { status?: string | null; expiration_date?: string | null };
    // M1 — idempotent: already at/past the staged target is a success no-op.
    const currentMs = b.expiration_date ? Date.parse(b.expiration_date) : NaN;
    if (!Number.isNaN(currentMs) && currentMs >= targetMs) {
      return { ok: true, before, after: { id, expirationDate: b.expiration_date } };
    }
    // Only extend a still-active cert; anything else moved under us.
    if ((b.status ?? null) !== "active") return { ok: false, error: "state_moved", before };
    const { data: extended, error } = await admin
      .from("certifications")
      .update({ expiration_date: target, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "active") // guard: lose the race rather than extend a moved cert
      .select("id");
    if (error) return { ok: false, error: error.message };
    if (!writeLanded(extended)) return { ok: false, error: "state_moved", before };
    return { ok: true, before, after: { id, expirationDate: target } };
  },

  // Approve a pending member registration (account_approval). Mirrors the
  // status flip of the admin Approve button on /admin/approvals. Idempotent —
  // already-approved is an ok no-op. M1 — any OTHER status (e.g. a human
  // rejected it after staging) is `state_moved`: never overwrite a human
  // decision. Pending self-reported cert activation and the welcome/credentials
  // emails deliberately stay with the human flow for now.
  approve_account: async (admin, args) => {
    const id = str(args.memberId ?? args.id);
    if (!id) return { ok: false, error: "bad_args" };
    const { data: before } = await admin
      .from("profiles")
      .select("id,account_status")
      .eq("id", id)
      .maybeSingle();
    if (!before) return { ok: false, error: "not_found" };
    const cur = (before as { account_status?: string | null }).account_status ?? null;
    if (cur === "approved") return { ok: true, before, after: { id, account_status: "approved" } };
    if (cur !== "pending") return { ok: false, error: "state_moved", before };
    const { data: approved, error } = await admin
      .from("profiles")
      .update({ account_status: "approved", account_reviewed_at: new Date().toISOString() })
      .eq("id", id)
      .eq("account_status", "pending") // guard: lose the race rather than re-decide
      .select("id");
    if (error) return { ok: false, error: error.message };
    if (!writeLanded(approved)) return { ok: false, error: "state_moved", before };
    return { ok: true, before, after: { id, account_status: "approved" } };
  },

  // Email a reply to a public contact-form submission (inbox_faq).
  //
  // PROMPT-INJECTION HARDENING: the recipient is ALWAYS the email on the
  // contact_messages row, re-read here by id (which H3 cross-checks against the
  // run's entity) — never anything in the staged args, so model output can
  // never redirect a reply. IDEMPOTENCY: contact_messages has no status/reply
  // column to flip, so the one-run-per-entity dedup in sweepInboxFaq
  // (hasExistingRun) is the idempotency boundary — this executor performs NO
  // database writes. Unlike best-effort notification emails, the reply IS this
  // workflow's whole effect: without RESEND_API_KEY it fails loudly
  // (email_not_configured) so the run is marked failed rather than silently
  // pretending the visitor was answered.
  send_contact_reply: async (admin, args) => {
    const id = str(args.id ?? args.contactMessageId);
    const subject = str(args.subject);
    const body = str(args.body);
    if (!id || !subject || !body) return { ok: false, error: "bad_args" };
    const { data } = await admin
      .from("contact_messages")
      .select("id,name,email")
      .eq("id", id)
      .maybeSingle();
    if (!data) return { ok: false, error: "not_found" };
    const row = data as { id: string; name: string | null; email: string | null };
    const to = (row.email ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, error: "invalid_recipient" };
    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) return { ok: false, error: "email_not_configured" };
    const html = `
<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#111">
  <h2 style="color:#1a3c5e">${esc(siteConfig.shortName)}</h2>
  <p>Hi ${esc(row.name || "there")},</p>
  <p style="white-space:pre-wrap">${esc(body)}</p>
  <p style="color:#6b7280;font-size:14px">If this doesn't answer your question, just reply to this
     email or contact us at <a href="${esc(siteConfig.contact.emailHref)}">${esc(siteConfig.contact.email)}</a>
     or ${esc(siteConfig.contact.phone)}.</p>
  <p style="color:#6b7280;font-size:12px;margin-top:24px">${esc(siteConfig.shortName)} &mdash; ${esc(siteConfig.name)}<br/>
     ${esc(siteConfig.contact.addressLine)}, ${esc(siteConfig.contact.cityStateZip)}</p>
</div>`.trim();
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.RESEND_FROM_EMAIL ?? "ABCAC <noreply@abcac.org>",
          to,
          reply_to: siteConfig.contact.email,
          subject,
          html,
        }),
      });
      if (!res.ok) return { ok: false, error: `resend_error_${res.status}` };
    } catch {
      return { ok: false, error: "resend_unreachable" };
    }
    return { ok: true, before: { id: row.id }, after: { id: row.id, to, subject } };
  },

  // Apply a name change request (name_change). Mirrors the admin decideRequest
  // approve path: mark the request 'completed' + reviewed_at, then write the
  // parsed new name back to the member's canonical profile. The new name is
  // re-read from the request row at execute time (never trusted from args).
  // Idempotent — already-completed is an ok no-op; any other non-pending status
  // (e.g. human-rejected) is `state_moved`.
  apply_name_change: async (admin, args) => {
    const id = str(args.id ?? args.requestId);
    if (!id) return { ok: false, error: "bad_args" };
    const { data: reqData } = await admin
      .from("name_change_requests")
      .select("id,member_id,new_name,status")
      .eq("id", id)
      .maybeSingle();
    if (!reqData) return { ok: false, error: "not_found" };
    const req = reqData as { id: string; member_id: string | null; new_name: string | null; status: string | null };
    if (req.status === "completed") {
      return { ok: true, before: { request: req }, after: { request: { id, status: "completed" } } };
    }
    if (req.status !== "pending") return { ok: false, error: "state_moved", before: { request: req } };
    const fullName = (req.new_name ?? "").trim();
    if (!fullName || !req.member_id) return { ok: false, error: "bad_state", before: { request: req } };

    const { data: profileBefore } = await admin
      .from("profiles")
      .select("id,first_name,middle_name,last_name")
      .eq("id", req.member_id)
      .maybeSingle();

    // Profile write FIRST, request completion second: if the second write fails,
    // the request stays pending and a retry re-applies the same parsed name
    // idempotently then completes the request. (The reverse order would strand a
    // 'completed' request with a stale profile that no retry could ever fix.)
    const name = parseFullName(fullName);
    const namePatch = { first_name: name.first, middle_name: name.middle, last_name: name.last };
    const { error: profErr } = await admin.from("profiles").update(namePatch).eq("id", req.member_id);
    if (profErr) {
      return { ok: false, error: `profile_update_failed:${profErr.message}`, before: { request: req, profile: profileBefore } };
    }

    const { data: completed, error: reqErr } = await admin
      .from("name_change_requests")
      .update({ status: "completed", reviewed_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "pending") // guard: lose the race rather than re-decide
      .select("id");
    if (reqErr) return { ok: false, error: reqErr.message, before: { request: req, profile: profileBefore } };
    // The profile name is already written (idempotently, so a retry is safe),
    // but the request was decided by someone else in between. Say so instead of
    // recording a second completion of it.
    if (!writeLanded(completed)) {
      return { ok: false, error: "state_moved", before: { request: req, profile: profileBefore } };
    }
    return {
      ok: true,
      before: { request: req, profile: profileBefore },
      after: { request: { id, status: "completed" }, profile: { id: req.member_id, ...namePatch } },
    };
  },

  // Open the staff fulfillment task for a paid printed-certificate order
  // (print_request). Mirrors what an admin does by hand on the member-detail
  // page (task-actions.ts createMemberTask) — same table, same status/priority
  // vocabulary — with `created_by` NULL because the system, not an admin,
  // created it. Everything is re-read server-side by the payment id (which H3
  // cross-checks against the run's entity); display strings are never trusted
  // from args. IDEMPOTENCY: the detail carries the stable marker
  // `[print_request:<paymentId>]` — the executor FIRST looks the marker up and
  // no-ops ok when a task already exists, so a re-run can never open a second
  // task. M1 — a payment that is no longer 'paid' (refunded/voided by a human)
  // refuses with state_moved instead of shipping a certificate anyway, and a
  // payment Stripe cannot account for (a seeded `cs_demo_…` fabrication, which
  // `payments` still holds) refuses with unverified_payment rather than mailing
  // a certificate for money that was never collected.
  create_print_task: async (admin, args) => {
    const paymentId = str(args.paymentId ?? args.id);
    if (!paymentId) return { ok: false, error: "bad_args" };
    const { data: payData } = await admin
      .from("payments")
      .select(
        "id,member_id,slug,product_name,status,amount_cents,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id",
      )
      .eq("id", paymentId)
      .maybeSingle();
    if (!payData) return { ok: false, error: "not_found" };
    const pay = payData as {
      id: string;
      member_id: string | null;
      slug: string | null;
      product_name: string | null;
      status: string | null;
      amount_cents: number | null;
      stripe_session_id: string | null;
      stripe_payment_intent: string | null;
      stripe_charge_id: string | null;
      stripe_event_id: string | null;
    };
    if (!isPrintProduct(pay.slug, pay.product_name)) {
      return { ok: false, error: "bad_state", before: { payment: pay } };
    }
    if (pay.status !== "paid") return { ok: false, error: "state_moved", before: { payment: pay } };
    if (!pay.member_id) return { ok: false, error: "bad_state", before: { payment: pay } };
    // PROVENANCE GUARD — the last gate before a real-world action. `payments`
    // holds seeded demo rows that look paid, and this executor's output is a
    // staff task to print and MAIL a certificate. The rule checks too, but the
    // executor re-reads everything server-side on purpose (args are staged by
    // a rule and, on the vision path, steerable by model output), so the
    // provenance check belongs on this side of the boundary as well. Its own
    // error code rather than `bad_state`: an admin reading the audit trail
    // should see unattributable money, not a mislabelled product.
    if (!isRealPayment(pay)) {
      return { ok: false, error: "unverified_payment", before: { payment: pay } };
    }

    // Idempotency — a task already carrying this payment's marker means the
    // order was handled (by this engine or a backfill); ok no-op.
    const marker = printTaskMarker(pay.id);
    const { data: existing } = await admin
      .from("member_tasks")
      .select("id")
      .eq("member_id", pay.member_id)
      .ilike("detail", `%${marker}%`)
      .limit(1)
      .maybeSingle();
    if (existing) {
      return {
        ok: true,
        before: { task: existing },
        after: { taskId: (existing as { id?: string }).id, deduped: true },
      };
    }

    // Cert info for the task body is re-read here (never trusted from args).
    // No certification at execute time fails closed — nothing to print.
    const { data: certData } = await admin
      .from("certifications")
      .select("cert_type,cert_number,status,expiration_date")
      .eq("member_id", pay.member_id);
    const certs =
      (certData as {
        cert_type: string | null;
        cert_number: string | null;
        status: string | null;
        expiration_date: string | null;
      }[] | null) ?? [];
    if (certs.length === 0) {
      return { ok: false, error: "no_certification_to_print", before: { payment: pay } };
    }

    const certLines = certs
      .map((c) => {
        const name = c.cert_type ?? "Certification";
        const num = c.cert_number ? ` #${c.cert_number}` : "";
        const state = c.status ? `${c.status}${c.expiration_date ? `, expires ${c.expiration_date}` : ""}` : "";
        return `- ${name}${num}${state ? ` (${state})` : ""}`;
      })
      .join("\n");
    const amount =
      typeof pay.amount_cents === "number" && pay.amount_cents > 0
        ? `$${(pay.amount_cents / 100).toFixed(2)}`
        : "the catalog fee";
    const detail =
      `Member paid ${amount} for ${pay.product_name || PRINT_PRODUCT_SLUG}. ` +
      `Print the certificate and mail it to the member's address on file.\n\n` +
      `Certification(s) on record:\n${certLines}\n\n${marker}`;

    const { data: task, error } = await admin
      .from("member_tasks")
      .insert({
        member_id: pay.member_id,
        title: "Mail printed certificate",
        detail,
        status: "open",
        priority: "high",
        visible_to_member: true,
        created_by: null, // system-created, not an admin
      })
      .select("id")
      .maybeSingle();
    if (error) return { ok: false, error: error.message, before: { payment: pay } };
    return {
      ok: true,
      before: { payment: pay },
      after: { taskId: (task as { id?: string } | null)?.id ?? null, paymentId: pay.id, marker },
    };
  },

  // Approve a cert_sync application. Delegates to applyCertSyncPlan(), the
  // same function the admin cockpit's manual "Apply synchronized dates"
  // button calls — real target expiration date, computed and stored from the
  // member's own certifications at submission time, not a blanket
  // sync_enabled flip. M1 — any non-pending status (e.g. a human rejected it
  // after staging) is `state_moved`; already-approved is an ok no-op.
  enable_cert_sync: async (admin, args) => {
    const id = str(args.applicationId ?? args.id);
    if (!id) return { ok: false, error: "bad_args" };
    const { data: appData } = await admin
      .from("applications")
      .select("id,member_id,app_type,status,member_notes")
      .eq("id", id)
      .maybeSingle();
    if (!appData) return { ok: false, error: "not_found" };
    const app = appData as { id: string; member_id: string | null; app_type: string | null; status: string | null; member_notes: string | null };
    const expect = str(args.expectStatus ?? args.fromStatus);
    if (expect && app.status !== expect && app.status !== "approved") {
      return { ok: false, error: "state_moved", before: { application: app } };
    }

    const result = await applyCertSyncPlan(admin, app);
    if (!result.ok) return { ok: false, error: result.error, before: { application: app } };
    return {
      ok: true,
      before: { application: app },
      after: { applicationId: id, status: "approved", syncedCertIds: result.appliedCertIds, targetExpiration: result.targetExpiration },
    };
  },
};

export function isWhitelisted(handler: string): boolean {
  return Object.prototype.hasOwnProperty.call(REGISTRY, handler);
}

// ── Verification outcome email (mirrors the admin one-click decision email) ──

interface VerificationRow {
  requester_email?: string | null;
  recipient_email?: string | null;
  requester_name?: string | null;
  recipient_name?: string | null;
  subject_name?: string | null;
  subject_cert_number?: string | null;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

/** Best-effort Resend email of a verification outcome. No-op without a key. */
async function notifyVerificationOutcome(row: VerificationRow, result: "verified" | "not_verified"): Promise<void> {
  const to = row.requester_email || row.recipient_email || null;
  const resendKey = process.env.RESEND_API_KEY;
  if (!to || !resendKey) return;
  const name = row.requester_name || row.recipient_name || "there";
  const subjectLine = row.subject_name || row.subject_cert_number || "the requested certification";
  const verified = result === "verified";
  const outcome = verified
    ? `We can confirm that <strong>${esc(subjectLine)}</strong> holds a valid ${esc(siteConfig.shortName)} certification in good standing.`
    : `We are unable to verify a valid ${esc(siteConfig.shortName)} certification for <strong>${esc(subjectLine)}</strong> based on the information provided.`;
  const html = `
<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#111">
  <h2 style="color:#1a3c5e">${esc(siteConfig.shortName)} Certification Verification</h2>
  <p>Hi ${esc(name)},</p>
  <p>${outcome}</p>
  ${row.subject_cert_number ? `<p style="color:#6b7280">Certification number: ${esc(row.subject_cert_number)}</p>` : ""}
  <p style="color:#6b7280;font-size:14px">If you have questions, contact us at
     <a href="${esc(siteConfig.contact.emailHref)}">${esc(siteConfig.contact.email)}</a>.</p>
  <p style="color:#6b7280;font-size:12px;margin-top:24px">${esc(siteConfig.shortName)} &mdash; ${esc(siteConfig.name)}</p>
</div>`.trim();
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL ?? "ABCAC <noreply@abcac.org>",
      to,
      subject: verified
        ? `${siteConfig.shortName} certification verified`
        : `${siteConfig.shortName} certification verification result`,
      html,
    }),
  });
}
