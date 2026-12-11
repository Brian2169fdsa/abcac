import { businessDate, businessToday, fetchAllPages } from "@/lib/admin-reports";
import { paymentAmounts } from "@/lib/payment-amounts";
import { isOfflinePayment, offlineDetailsFromSubmission, offlinePaymentSummary } from "@/lib/offline-payments";
import { csvResponse, staffClientOrForbidden } from "../csv";

export const runtime = "nodejs";

interface PaymentRow {
  id?: string | null;
  member_id?: string | null;
  created_at: string | null;
  product_name: string | null;
  amount_cents: number | null;
  currency: string | null;
  status: string | null;
  slug: string | null;
  refunded_cents?: number | null;
  mode?: string | null;
  stripe_event_id?: string | null;
  payment_submission_id?: string | null;
}

interface SubmissionRow {
  id: string;
  form_payload?: unknown;
  reference_number?: string | null;
  payer_first_name?: string | null;
  payer_last_name?: string | null;
  payer_email?: string | null;
}

const CHUNK = 200;

export async function GET() {
  const staff = await staffClientOrForbidden();
  if (!staff.ok) return staff.response;
  const sb = staff.sb;

  // Read in pages: a single request returns at most 1,000 rows.
  const { rows, error } = await fetchAllPages<PaymentRow>((from, to) =>
    sb
      .from("payments")
      // select("*"): refunded_cents arrives with migration 057; naming it would
      // empty the export on a database that does not have the column yet.
      .select("*")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) return new Response(`The payments export could not be created: ${error}`, { status: 500 });

  // The attached form (payment_submissions) holds who paid and, for an offline
  // payment (check / money order / cash), the method and reference. Looked up
  // in chunks so a long id list does not overflow the request.
  const submissionIds = Array.from(
    new Set(rows.filter((p) => p.payment_submission_id).map((p) => p.payment_submission_id as string)),
  );
  const submissionById = new Map<string, SubmissionRow>();
  for (let i = 0; i < submissionIds.length; i += CHUNK) {
    const { data: submissions } = await sb
      .from("payment_submissions")
      .select("id,form_payload,reference_number,payer_first_name,payer_last_name,payer_email")
      .in("id", submissionIds.slice(i, i + CHUNK));
    for (const sub of (submissions ?? []) as SubmissionRow[]) submissionById.set(sub.id, sub);
  }
  const submissionOf = (p: PaymentRow) => (p.payment_submission_id ? submissionById.get(p.payment_submission_id) : undefined);
  const paidBy = (p: PaymentRow): string => {
    if (!isOfflinePayment(p)) return "Stripe";
    const submission = submissionOf(p);
    if (!submission) return "Offline";
    const details = offlineDetailsFromSubmission(submission);
    if (!details.method && !details.reference) return "Offline";
    return `Offline (${offlinePaymentSummary(details.method, details.reference)})`;
  };

  // Date is the Arizona calendar date the payment was recorded. Amount is what
  // was charged. Refunded is the cumulative amount sent back. Net is what
  // counts as revenue under src/lib/payment-amounts.ts: amount minus refunds
  // for paid / partially refunded rows, 0.00 for refunded, disputed,
  // dispute-lost, failed and subscription-cancelled rows — so the Net column
  // adds up to the payments part of "Total revenue" on Finance. New columns are
  // appended so existing spreadsheets keep their column positions. "Paid by" is
  // "Stripe", or "Offline (Check #1042)" for a payment staff recorded by hand.
  const header = ["Date", "Product", "Amount", "Currency", "Status", "Slug", "Refunded", "Net", "Paid by", "Payer", "Payer email"];
  const body = rows.map((p) => {
    const dollars = p.amount_cents != null ? (p.amount_cents / 100).toFixed(2) : "";
    const amounts = paymentAmounts(p);
    const submission = submissionOf(p);
    return [
      businessDate(p.created_at) ?? "",
      p.product_name ?? "",
      dollars,
      p.currency ?? "",
      p.status ?? "",
      p.slug ?? "",
      (amounts.refundedCents / 100).toFixed(2),
      (amounts.collectedCents / 100).toFixed(2),
      paidBy(p),
      [submission?.payer_first_name, submission?.payer_last_name].filter(Boolean).join(" "),
      submission?.payer_email ?? "",
    ];
  });

  return csvResponse(`abcac-payments-${businessToday()}`, [header, ...body]);
}
