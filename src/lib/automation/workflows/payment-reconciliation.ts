// ABCAC — payment_reconciliation deterministic rule (zero-model).
//
// Match money to paper: when a completed Stripe payment exists for a member who
// still has an UNPAID invoice of the exact same amount, auto-mark that invoice
// paid (the webhook only closes invoices it was told about via metadata — admin
// invoices paid out-of-band stay open). The sweep pre-filters to paid payments
// that have at least one matching unpaid invoice; this rule re-validates and
// requires EXACTLY ONE candidate — any ambiguity (two same-amount unpaid
// invoices) is decisively escalated to a human, never guessed.
//
// A payment that is already tied to something is never used: it paid for that
// thing, not for some other invoice that happens to cost the same. That means
//   - offline payments (mode "offline" / stripe_event_id "offline:…") — staff
//     recorded them against one named target (src/lib/offline-payments.ts);
//   - payments carrying an application_id (application fee, certification sync);
//   - payments whose attached form (payment_submissions) is linked to a record
//     (an invoice, an application, an exam request, a reciprocity request).
//
// One exception, because "linked" is not the same as "settled": the Stripe
// webhook records the payment first and marks the linked record paid afterwards,
// and that second step can fail or match nothing (request cancelled mid-checkout).
// A paid payment whose linked invoice / exam request / reciprocity request is
// STILL unpaid is therefore surfaced instead of skipped — its own invoice is
// healed (same amount), anything else is escalated to a human.

import type { SupabaseClient } from "@supabase/supabase-js";
import { formatCents } from "@/lib/format";
import type { DispatchInput, RuleResult } from "../types";

export const PAYMENT_RECONCILIATION_RULE_VERSION = "payrec-1";

/**
 * payments.status values that mean money actually arrived. The Stripe webhook
 * writes "paid" (src/app/api/stripe/webhook/route.ts) and the finance pages
 * filter on it; "completed"/"succeeded" are accepted defensively for manual or
 * legacy rows (the column has no CHECK constraint).
 */
export const PAID_PAYMENT_STATUSES = ["paid", "completed", "succeeded"];

/** Max candidate invoices fetched when matching (>1 already escalates). */
export const INVOICE_MATCH_LIMIT = 5;

/** Columns the "already tied" test reads — select these wherever it is used. */
export const PAYMENT_LINK_COLUMNS = "mode,stripe_event_id,application_id,payment_submission_id";

export interface PaymentLinkFields {
  mode?: string | null;
  stripe_event_id?: string | null;
  application_id?: string | null;
  payment_submission_id?: string | null;
  /** The paying member — a linked record is only ever read within their own rows. */
  member_id?: string | null;
}

/** A record a payment was made for that still reads unpaid. */
export interface UnsettledLink {
  type: "invoices" | "testing_requests" | "reciprocity_requests";
  id: string;
  /** Invoice number, when the record is an invoice. */
  label: string | null;
  /** The record's own status (an exam request may be "cancelled"). */
  status: string | null;
  /** Invoice amount, when the record is an invoice. */
  amountCents: number | null;
}

type PaymentLink = { kind: "none" } | { kind: "tied" } | { kind: "unsettled"; record: UnsettledLink };

/** Linked record types that carry their own "paid" flag, and the columns to read it from. */
export const LINKED_RECORD_COLUMNS: Record<UnsettledLink["type"], string> = {
  invoices: "id,member_id,status,invoice_number,amount_cents",
  testing_requests: "id,member_id,status,payment_status",
  reciprocity_requests: "id,member_id,status,payment_status",
};

/** True for the linked record types whose "paid" flag this workflow can read. */
export function isSettleableLinkType(type: unknown): type is UnsettledLink["type"] {
  return typeof type === "string" && Object.prototype.hasOwnProperty.call(LINKED_RECORD_COLUMNS, type);
}

/** Request statuses that only a settled request reaches (src/app/api/stripe/checkout/route.ts). */
const SETTLED_REQUEST_STATUSES = ["paid", "processing", "pre_registered", "on_hold"];

/** A linked record as read with LINKED_RECORD_COLUMNS. */
export interface LinkedRecordRow {
  id?: string;
  member_id?: string | null;
  status?: string | null;
  payment_status?: string | null;
  invoice_number?: string | null;
  amount_cents?: number | null;
}

/**
 * The one test for "this payment's own record still reads unpaid" — shared by
 * the per-payment rule and the sweep's batched pre-filter so they cannot
 * disagree. Null when the record is settled, or is not the paying member's.
 */
export function unsettledLinkFromRow(
  type: UnsettledLink["type"],
  row: LinkedRecordRow | null | undefined,
  memberId: string | null | undefined,
): UnsettledLink | null {
  if (!row || !row.id || !memberId || row.member_id !== memberId) return null;
  const unpaid = type === "invoices"
    ? row.status === "unpaid"
    // Exam and reciprocity requests: explicitly flagged unpaid (reciprocity
    // "none" means no fee is owed), and not already moved on by staff — the
    // checkout route treats those statuses as settled too.
    : row.payment_status === "unpaid" && !SETTLED_REQUEST_STATUSES.includes(String(row.status ?? ""));
  if (!unpaid) return null;
  return {
    type,
    id: row.id,
    label: row.invoice_number ?? null,
    status: row.status ?? null,
    amountCents: typeof row.amount_cents === "number" ? row.amount_cents : null,
  };
}

/** True when the payment was recorded against one named target and is never re-matched. */
export function paymentTiedByOrigin(pay: PaymentLinkFields): boolean {
  if (pay.mode === "offline") return true;
  if (String(pay.stripe_event_id ?? "").startsWith("offline:")) return true;
  return Boolean(pay.application_id);
}

/**
 * What the payment is attached to. "unsettled" only when the linked record was
 * positively read, belongs to the paying member, and still shows unpaid; any
 * doubt (unreadable form or record, another member's record, a record type with
 * no paid flag such as an application) stays "tied" — leave it to a human
 * rather than guess.
 */
async function paymentLink(admin: SupabaseClient, pay: PaymentLinkFields): Promise<PaymentLink> {
  if (paymentTiedByOrigin(pay)) return { kind: "tied" };
  if (!pay.payment_submission_id) return { kind: "none" };
  const { data, error } = await admin
    .from("payment_submissions")
    .select("linked_record_type,linked_record_id")
    .eq("id", pay.payment_submission_id)
    .maybeSingle();
  if (error) return { kind: "tied" };
  const submission = data as { linked_record_type?: string | null; linked_record_id?: string | null } | null;
  if (!submission?.linked_record_id) return { kind: "none" };

  const type = submission.linked_record_type;
  if (!isSettleableLinkType(type) || !pay.member_id) return { kind: "tied" };
  const { data: linked, error: linkedError } = await admin
    .from(type)
    .select(LINKED_RECORD_COLUMNS[type])
    .eq("id", submission.linked_record_id)
    .eq("member_id", pay.member_id)
    .maybeSingle();
  if (linkedError || !linked || Array.isArray(linked)) return { kind: "tied" };
  // The id comes from the form that was read, not from the row, so a record
  // read without its id column still resolves.
  const record = unsettledLinkFromRow(type, { ...(linked as LinkedRecordRow), id: submission.linked_record_id }, pay.member_id);
  return record ? { kind: "unsettled", record } : { kind: "tied" };
}

/**
 * True when the payment already belongs to something and must not be matched to
 * an unrelated invoice. When the attached form cannot be read, the payment is
 * treated as tied (leave it to a human rather than guess).
 *
 * A payment whose linked record is still unpaid is NOT "tied" here — the sweep
 * must dispatch it so the rule below can heal or escalate it (the rule itself
 * never matches such a payment to any other invoice).
 */
export async function paymentAlreadyTied(admin: SupabaseClient, pay: PaymentLinkFields): Promise<boolean> {
  return (await paymentLink(admin, pay)).kind === "tied";
}

/** The record this payment was made for, when that record still reads unpaid. */
export async function unsettledLinkedRecord(admin: SupabaseClient, pay: PaymentLinkFields): Promise<UnsettledLink | null> {
  const link = await paymentLink(admin, pay);
  return link.kind === "unsettled" ? link.record : null;
}

interface PaymentRow extends PaymentLinkFields {
  id: string;
  member_id: string | null;
  status: string | null;
  amount_cents: number | null;
  stripe_session_id: string | null;
  product_name: string | null;
}

interface InvoiceRow {
  id: string;
  invoice_number: string | null;
  status: string | null;
  amount_cents: number | null;
}

export async function paymentReconciliationRule(
  admin: SupabaseClient,
  input: DispatchInput,
): Promise<RuleResult | null> {
  if (!input.entityId) return null;

  const { data } = await admin
    .from("payments")
    .select(`id,member_id,status,amount_cents,stripe_session_id,product_name,${PAYMENT_LINK_COLUMNS}`)
    .eq("id", input.entityId)
    .maybeSingle();
  const pay = data as PaymentRow | null;
  if (!pay || !pay.member_id) return null;
  // Re-validate: only reconcile money that actually arrived.
  if (!PAID_PAYMENT_STATUSES.includes(pay.status ?? "")) return null;
  if (typeof pay.amount_cents !== "number" || pay.amount_cents <= 0) return null;
  // Never spend a payment twice: it already paid for something else.
  const link = await paymentLink(admin, pay);
  if (link.kind === "tied") return null;
  if (link.kind === "unsettled") return unsettledResult(pay, link.record);

  const { data: invData } = await admin
    .from("invoices")
    .select("id,invoice_number,status,amount_cents")
    .eq("member_id", pay.member_id)
    .eq("status", "unpaid")
    .eq("amount_cents", pay.amount_cents)
    .limit(INVOICE_MATCH_LIMIT);
  const candidates = (invData as InvoiceRow[] | null) ?? [];
  if (candidates.length === 0) return null; // nothing to reconcile

  const amount = formatCents(pay.amount_cents);

  if (candidates.length > 1) {
    const nums = candidates.map((c) => c.invoice_number ?? c.id).join(", ");
    return {
      decisive: true,
      tier: "escalate",
      ruleVersion: PAYMENT_RECONCILIATION_RULE_VERSION,
      anomalies: ["ambiguous_invoice_match"],
      summary:
        `Payment of ${amount} (${pay.product_name ?? "unnamed product"}) matches ` +
        `${candidates.length} unpaid invoices (${nums}) — reconcile manually.`,
    };
  }

  const inv = candidates[0];
  const num = inv.invoice_number ?? inv.id;
  return {
    decisive: true,
    tier: "auto",
    ruleVersion: PAYMENT_RECONCILIATION_RULE_VERSION,
    action: {
      handler: "mark_invoice_paid",
      args: {
        invoiceId: inv.id,
        memberId: pay.member_id,
        stripeSessionId: pay.stripe_session_id,
      },
    },
    summary: `Payment of ${amount} reconciled to unpaid invoice ${num} — marking paid.`,
  };
}

const LINKED_RECORD_NOUN: Record<UnsettledLink["type"], string> = {
  invoices: "invoice",
  testing_requests: "exam registration request",
  reciprocity_requests: "reciprocity request",
};

/**
 * The payment was made FOR a record that still reads unpaid (the webhook's
 * follow-up update failed or matched nothing). Its own invoice, same amount, is
 * healed with the same whitelisted write an ordinary match uses; everything else
 * is a human decision (mark paid, reinstate a cancelled request, or refund).
 * It is never matched to some other invoice.
 */
function unsettledResult(pay: PaymentRow, record: UnsettledLink): RuleResult {
  const amount = formatCents(pay.amount_cents ?? 0);
  const product = pay.product_name ?? "unnamed product";
  if (record.type === "invoices" && record.amountCents === pay.amount_cents) {
    return {
      decisive: true,
      tier: "auto",
      ruleVersion: PAYMENT_RECONCILIATION_RULE_VERSION,
      action: {
        handler: "mark_invoice_paid",
        args: {
          invoiceId: record.id,
          memberId: pay.member_id,
          stripeSessionId: pay.stripe_session_id,
        },
      },
      summary: `Payment of ${amount} was made for invoice ${record.label ?? record.id}, which still shows unpaid — marking paid.`,
    };
  }
  const noun = LINKED_RECORD_NOUN[record.type];
  const detail = record.type === "invoices"
    ? `the invoice amount (${formatCents(record.amountCents ?? 0)}) differs from the payment`
    : `its status is "${record.status ?? "unknown"}"`;
  return {
    decisive: true,
    tier: "escalate",
    ruleVersion: PAYMENT_RECONCILIATION_RULE_VERSION,
    anomalies: ["linked_record_unpaid"],
    summary:
      `Payment of ${amount} (${product}) was made for ${noun} ${record.label ?? record.id}, ` +
      `which still shows unpaid (${detail}) — mark it paid, reinstate it, or refund the payment.`,
  };
}
