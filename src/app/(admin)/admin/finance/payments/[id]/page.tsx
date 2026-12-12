import Link from "next/link";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDateTimeWithYear } from "@/lib/format";
import { RefundPanel } from "./refund-panel";
import { PaymentProvenanceNotice } from "@/components/admin/payment-provenance-badge";
import { adminReceiptRefusal, adminRefundRefusal } from "@/lib/admin-payment-provenance";

export const dynamic = "force-dynamic";

interface PaymentEventRow {
  id: string;
  event_type: string;
  stripe_object_id: string | null;
  amount_cents: number | null;
  currency: string | null;
  detail: Record<string, unknown> | null;
  created_at: string | null;
}

function money(cents: number | null, currency = "usd") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format((cents ?? 0) / 100);
}

function display(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

export default async function AdminPaymentDetailPage({ params }: { params: { id: string } }) {
  const supabase = createSupabaseServerClient();
  const { data: payment } = await supabase.from("payments").select("*").eq("id", params.id).maybeSingle();
  if (!payment) notFound();

  // The intake form attached to this charge: by id first, then by Checkout
  // session id. The session fallback recovers the form for a payment written
  // before `payment_submission_id` existed (migration 039) or one whose link
  // was lost, which is the difference between staff reading the payer's own
  // submitted form and staff reading "no payment form is linked".
  const { data: submission } = payment.payment_submission_id
    ? await supabase.from("payment_submissions").select("*").eq("id", payment.payment_submission_id).maybeSingle()
    : payment.stripe_session_id
      ? await supabase.from("payment_submissions").select("*").eq("stripe_session_id", payment.stripe_session_id).maybeSingle()
      : { data: null };

  // Money events (refunds, disputes, failures) the Stripe webhook recorded
  // against this payment. Null when migration 056 has not been applied yet.
  const { data: eventsData } = await supabase
    .from("payment_events")
    .select("id,event_type,stripe_object_id,amount_cents,currency,detail,created_at")
    .eq("payment_id", payment.id)
    .order("created_at", { ascending: false });
  const moneyEvents = (eventsData ?? []) as PaymentEventRow[];

  const currency: string = payment.currency ?? "usd";
  const refundedCents: number = payment.amount_refunded_cents ?? 0;
  const remainingCents: number = Math.max((payment.amount_cents ?? 0) - refundedCents, 0);
  const hasStripeReference = Boolean(payment.stripe_payment_intent || payment.stripe_charge_id);

  const moneyState: Array<[string, string]> = [];
  if (refundedCents > 0 || payment.refund_status) {
    moneyState.push(["Refunded", money(refundedCents, currency)]);
    moneyState.push(["Refund state", String(payment.refund_status ?? "—")]);
    if (payment.refund_reason) moneyState.push(["Refund reason", String(payment.refund_reason)]);
    if (payment.refunded_at) moneyState.push(["Refunded at", formatDateTimeWithYear(payment.refunded_at)]);
  }
  if (payment.dispute_status) {
    moneyState.push(["Dispute status", String(payment.dispute_status)]);
    moneyState.push(["Disputed amount", money(payment.dispute_amount_cents ?? 0, currency)]);
    if (payment.disputed_at) moneyState.push(["Dispute opened", formatDateTimeWithYear(payment.disputed_at)]);
    if (payment.dispute_closed_at) moneyState.push(["Dispute closed", formatDateTimeWithYear(payment.dispute_closed_at)]);
  }
  if (payment.failed_at || payment.failure_code) {
    moneyState.push(["Failure", String(payment.failure_message || payment.failure_code || "Payment failed")]);
    if (payment.failed_at) moneyState.push(["Failed at", formatDateTimeWithYear(payment.failed_at)]);
  }

  // Why this row may not produce a receipt, and why it may not be refunded.
  // Both come from the one rule in src/lib/admin-payment-provenance.ts, and
  // the refund refusal is checked FIRST: a seeded row whose fake id happens to
  // start `pi_` would otherwise reach `stripe.refunds.create` and come back as
  // a raw Stripe API message. `issueRefund` repeats the same check server-side
  // — this is the UI not offering what the action would refuse.
  //
  // The query above is `select("*")`, so every column the rule reads is on the
  // row. That is load-bearing: `paymentProvenance` reads four id columns and a
  // column absent from a PostgREST row object is indistinguishable from one
  // that is null, which would make a genuine charge read as unverified here.
  const receiptRefusal = adminReceiptRefusal(payment);
  const refundRefusedForProvenance = adminRefundRefusal(payment) !== null;

  const refundBlockedReason = refundRefusedForProvenance
    ? "This is a seeded row, not a real charge — there is nothing at Stripe to refund, and no receipt can be issued for it."
    : payment.status === "refunded" || remainingCents <= 0
      ? "This payment is already fully refunded."
      : !hasStripeReference
        ? "This older record has no Stripe charge reference — refund it from the Stripe dashboard."
        : null;

  const fields = submission ? [
    ["Form type", submission.form_type],
    ["Payer", `${submission.payer_first_name} ${submission.payer_last_name}`],
    ["Email", submission.payer_email],
    ["Phone", submission.payer_phone],
    ["Credential level", submission.credential_level],
    ["Exam mode", submission.exam_mode],
    ["Reference number", submission.reference_number],
    ["Notes", submission.notes],
    ["Linked record", submission.linked_record_type && submission.linked_record_id ? `${submission.linked_record_type}: ${submission.linked_record_id}` : null],
  ] : [];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/finance" className="text-sm font-semibold text-brand hover:underline">← Back to Finance</Link>
        <h1 className="mt-3 text-2xl font-bold">Payment details</h1>
        <p className="text-muted">Stripe payment and its attached processing form.</p>
      </div>

      {/* Above the amount, deliberately: whatever else this page says, the
          reader has to know first whether the figure below it is money. */}
      <PaymentProvenanceNotice row={payment} />

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Amount</div><div className="mt-1 text-2xl font-bold text-brand">{money(payment.amount_cents, payment.currency)}</div></div>
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Product</div><div className="mt-1 font-bold">{payment.product_name || payment.slug || "Payment"}</div></div>
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Status</div><div className="mt-1 font-bold capitalize">{payment.status}</div></div>
      </section>

      {moneyState.length > 0 && (
        <section className="rounded-xl border border-accent/30 bg-surface p-5 sm:p-6">
          <h2 className="text-lg font-bold">Refund / dispute / failure</h2>
          <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
            {moneyState.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
                <dd className="mt-1 text-sm capitalize">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {/* A receipt asserts money changed hands, so the refusal is stated on
          the record itself rather than left for whoever reaches for one. There
          is no receipt control on this page today; if one is ever added it
          must consult `adminReceiptRefusal` — which is why the refusal, and
          not the control, is what lives here. */}
      {receiptRefusal && (
        <section className="rounded-xl border border-accent/30 bg-surface p-5 sm:p-6">
          <h2 className="text-lg font-bold">Receipt</h2>
          <p className="mt-2 text-sm font-semibold leading-6 text-accent">{receiptRefusal}</p>
        </section>
      )}

      <RefundPanel
        paymentId={payment.id}
        remainingCents={remainingCents}
        currency={currency}
        blockedReason={refundBlockedReason}
      />

      {moneyEvents.length > 0 && (
        <section className="rounded-xl border border-line bg-surface p-5 sm:p-6">
          <h2 className="text-lg font-bold">Stripe money events</h2>
          <p className="mt-1 text-sm text-muted">Refunds, disputes and failures recorded by the Stripe webhook.</p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4">When</th>
                  <th className="py-2 pr-4">Event</th>
                  <th className="py-2 pr-4">Amount</th>
                  <th className="py-2">Stripe object</th>
                </tr>
              </thead>
              <tbody>
                {moneyEvents.map((e) => (
                  <tr key={e.id} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDateTimeWithYear(e.created_at)}</td>
                    <td className="py-2 pr-4">{e.event_type}</td>
                    <td className="py-2 pr-4 tabular-nums">{money(e.amount_cents, e.currency ?? currency)}</td>
                    <td className="py-2 text-xs text-muted">{e.stripe_object_id || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-line bg-surface p-5 sm:p-6">
        <h2 className="text-lg font-bold">Attached form</h2>
        {!submission ? <p className="mt-3 text-sm text-red-700">No payment form is linked to this older Stripe transaction.</p> : (
          <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
            {fields.map(([label, value]) => <div key={String(label)}><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 whitespace-pre-wrap text-sm">{display(value)}</dd></div>)}
          </dl>
        )}
      </section>

      {submission && (
        <section className="rounded-xl border border-line bg-surface p-5 sm:p-6">
          <h2 className="text-lg font-bold">Form payload</h2>
          <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-lg bg-bg p-4 text-xs">{JSON.stringify(submission.form_payload ?? {}, null, 2)}</pre>
        </section>
      )}

      <section className="rounded-xl border border-line bg-surface p-5 text-sm">
        <div><span className="font-semibold">Stripe session:</span> {payment.stripe_session_id || "—"}</div>
        <div className="mt-2"><span className="font-semibold">Stripe event:</span> {payment.stripe_event_id || "—"}</div>
        <div className="mt-2"><span className="font-semibold">Stripe payment intent:</span> {payment.stripe_payment_intent || "—"}</div>
        <div className="mt-2"><span className="font-semibold">Stripe charge:</span> {payment.stripe_charge_id || "—"}</div>
      </section>
    </div>
  );
}
