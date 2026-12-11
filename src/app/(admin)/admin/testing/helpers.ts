// ABCAC — pure helpers for the staff Exam Pre-Registration pages.
//
// The status and payment_status values are the ones testing_requests allows
// (CHECK constraints in migration 038).

/**
 * Status names as staff read them. src/lib/testing-requests.ts holds the
 * member-facing wording ("ABCAC is pre-registering you"), which reads wrongly
 * on a staff screen.
 */
export const STAFF_TESTING_STATUS_LABELS: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  paid: "Paid — ready to pre-register",
  processing: "Pre-registration in progress",
  pre_registered: "Pre-registered with SMT",
  on_hold: "On hold — waiting for information",
  cancelled: "Cancelled",
};

export function staffTestingStatusLabel(status: string | null | undefined): string {
  if (!status) return "—";
  return STAFF_TESTING_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

/** payment_status is unpaid | paid | refunded. */
export function testingPaymentLabel(paymentStatus: string | null | undefined): string {
  if (paymentStatus === "paid") return "Paid";
  if (paymentStatus === "refunded") return "Refunded";
  return "Not paid";
}

const QUEUE_ORDER = ["paid", "processing", "on_hold", "awaiting_payment"];

/** Work that needs staff first; the incoming order (newest first) is kept inside each group. */
export function sortTestingQueue<T extends { status: string }>(rows: readonly T[]): T[] {
  const rank = (status: string) => {
    const i = QUEUE_ORDER.indexOf(status);
    return i === -1 ? QUEUE_ORDER.length : i;
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row.status) - rank(b.row.status) || a.index - b.index)
    .map((entry) => entry.row);
}
