// ABCAC — which record does a Stripe payment belong to?
//
// Matching a payment to the paperwork it paid for is, in the owner's own
// operations review, the single biggest manual task in the office. The portal
// creates a `payment_submissions` intake row for every Checkout session and
// puts the same identifiers in Stripe metadata, but nothing tied the Checkout
// session back to the WORKFLOW record (the application, exam request,
// reciprocity request or invoice) until the webhook arrived — and then only
// through metadata, which is Stripe-side state the portal cannot re-read if it
// is ever lost or truncated.
//
// This module is the single, pure description of that link:
//
//   sessionStampTarget()   — given the server-set form_type and linked record,
//                            WHICH table and row the Checkout session id is
//                            stamped on, and under what status guard.
//   feeStatusForRecords()  — given the intake rows for a set of records, what
//                            fee status staff should see for each one.
//
// Both are pure so they can be unit-tested without Stripe or Supabase; the two
// Stripe routes and the admin pages share them so the rule cannot drift.

/** A row the Checkout session id is stamped on. */
export interface SessionStampTarget {
  /** Table holding the record the payment settles. */
  table: "testing_requests" | "reciprocity_requests" | "applications" | "invoices";
  /** Primary key of that record. */
  id: string;
  /**
   * When set, the stamp is additionally scoped to this `status` value. Only the
   * exam request uses one: its stamp must not touch a request a staff member
   * has already moved on (processing / pre_registered / cancelled), which is the
   * behaviour chunk 12 shipped and this keeps unchanged.
   */
  requireStatus?: string;
  /**
   * Whether the write may be scoped by `member_id`. True for the member-owned
   * workflow tables; `invoices` is also member-owned, so every target is scoped.
   */
  scopeToMember: boolean;
}

/**
 * form_type (set exclusively by our own checkout routes, never by a client)
 * → the table that holds the record the payment settles.
 *
 * `general_payment` is absent on purpose: an ad-hoc catalog purchase (a printed
 * certificate copy, a one-off fee) settles no workflow record at all. Its only
 * record is the `payment_submissions` intake row, which both checkout routes
 * already stamp with the session id directly.
 */
export const RECORD_TABLE_BY_FORM_TYPE: Record<string, SessionStampTarget["table"]> = {
  testing_preregistration: "testing_requests",
  reciprocity_request: "reciprocity_requests",
  application_fee: "applications",
  certification_sync: "applications",
  invoice: "invoices",
};

/** The tables a Checkout session id may ever be stamped on. */
const STAMPABLE_TABLES = new Set<string>(Object.values(RECORD_TABLE_BY_FORM_TYPE));

/**
 * Where to stamp the Checkout session id for one settled record, or null when
 * there is no workflow record to stamp (an ad-hoc catalog purchase).
 *
 * `linkedRecordType` is checked against `form_type` rather than trusted on its
 * own: both are reserved metadata keys the checkout routes set from verified,
 * member-owned rows, and requiring them to AGREE means a mismatched pair (the
 * shape a tampered or half-written session would have) stamps nothing.
 */
export function sessionStampTarget(
  formType: string | null | undefined,
  linkedRecordType: string | null | undefined,
  linkedRecordId: string | null | undefined,
): SessionStampTarget | null {
  const type = String(formType ?? "");
  const table = RECORD_TABLE_BY_FORM_TYPE[type];
  if (!table) return null;
  if (String(linkedRecordType ?? "") !== table) return null;
  const id = String(linkedRecordId ?? "").trim();
  if (!id) return null;
  return {
    table,
    id,
    scopeToMember: true,
    // Chunk 12's exam stamp: only while the request is still awaiting payment.
    ...(table === "testing_requests" ? { requireStatus: "awaiting_payment" } : {}),
  };
}

/** True when `table` is one this module is willing to write a session id to. */
export function isStampableTable(table: string | null | undefined): boolean {
  return STAMPABLE_TABLES.has(String(table ?? ""));
}

// ── Fee status staff see ──────────────────────────────────────────────────────

/**
 * Fee status for one record, as staff read it.
 *
 * "refunded" is a state of its own and is decided BEFORE "paid" everywhere it
 * is computed: a refunded payment keeps the paid-shaped values on the records
 * around it (this is why `examPaymentGate` in src/lib/testing-requests.ts
 * checks refunded first), so a status that collapsed refunded into paid would
 * tell staff money is in hand that has already gone back out.
 */
export type FeeStatus = "paid" | "refunded" | "in_checkout" | "unpaid";

/** The intake-row fields fee status is computed from. */
export interface FeeSubmissionRow {
  linked_record_id?: string | null;
  status?: string | null;
}

/** Rank so the strongest signal wins when a record has several intake rows. */
const FEE_STATUS_RANK: Record<FeeStatus, number> = {
  refunded: 4,
  paid: 3,
  in_checkout: 2,
  unpaid: 1,
};

/** One `payment_submissions.status` value → the fee status staff see. */
export function feeStatusForSubmissionStatus(status: string | null | undefined): FeeStatus {
  switch (String(status ?? "").trim().toLowerCase()) {
    case "refunded":
      return "refunded";
    case "paid":
      return "paid";
    case "checkout_created":
      return "in_checkout";
    default:
      // "draft" and "cancelled" both mean no money arrived.
      return "unpaid";
  }
}

/**
 * Fold the intake rows for a set of records into one fee status per record.
 *
 * A record can legitimately carry more than one intake row — an abandoned
 * Checkout session leaves a `checkout_created` row behind and the member starts
 * a new one — so the strongest signal wins, with "refunded" ahead of "paid".
 * Records with no intake row at all are simply absent from the map; callers
 * render those as unpaid.
 */
export function feeStatusForRecords(rows: FeeSubmissionRow[]): Map<string, FeeStatus> {
  const byRecord = new Map<string, FeeStatus>();
  for (const row of rows) {
    const id = String(row.linked_record_id ?? "").trim();
    if (!id) continue;
    const next = feeStatusForSubmissionStatus(row.status);
    const current = byRecord.get(id);
    if (!current || FEE_STATUS_RANK[next] > FEE_STATUS_RANK[current]) {
      byRecord.set(id, next);
    }
  }
  return byRecord;
}

/** Short label + tone class for a fee status chip on an admin page. */
export const FEE_STATUS_META: Record<FeeStatus, { label: string; tone: string }> = {
  paid: { label: "Fee paid", tone: "bg-success/10 text-success" },
  refunded: { label: "Refunded", tone: "bg-accent/10 text-accent" },
  in_checkout: { label: "In checkout", tone: "bg-brand/10 text-brand" },
  unpaid: { label: "Unpaid", tone: "bg-amber-100 text-amber-800" },
};

/**
 * Fee status for one record id, defaulting to "unpaid" when nothing is on file.
 * Staff must never see a blank where a fee decision belongs — a dash reads as
 * "not applicable", and an unpaid fee is very much applicable.
 */
export function feeStatusFor(
  byRecord: Map<string, FeeStatus>,
  recordId: string | null | undefined,
): FeeStatus {
  const id = String(recordId ?? "").trim();
  if (!id) return "unpaid";
  return byRecord.get(id) ?? "unpaid";
}
