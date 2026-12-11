import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isOfflinePayment, offlineDetailsFromSubmission, offlineMethodLabel } from "@/lib/offline-payments";
import { FAILED_LATER_PAID, paymentStatusLabel } from "@/lib/payment-status";
import { paymentAmounts } from "@/lib/payment-amounts";
import { formatBusinessDate } from "@/lib/admin-reports";

export const dynamic = "force-dynamic";

function money(cents: number | null, currency = "usd") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format((cents ?? 0) / 100);
}

/** Plain-English name for the kind of form a payment came with. */
const FORM_LABELS: Record<string, string> = {
  testing_preregistration: "Exam pre-registration",
  application_fee: "Application fee",
  invoice: "Invoice",
  reciprocity_request: "Reciprocity transfer",
};

/** Where staff work on the record a payment settled. */
function linkedRecord(type: string | null | undefined, id: string | null | undefined, memberId: string | null | undefined): { label: string; href: string } | null {
  if (!type || !id) return null;
  if (type === "testing_requests") return { label: "Open the exam pre-registration", href: `/admin/testing/${id}` };
  if (type === "applications") return { label: "Open the application", href: `/admin/applications/${id}` };
  if (type === "invoices") return memberId ? { label: "Open the member's invoices", href: `/admin/members/${memberId}` } : { label: "Open invoices", href: "/admin/invoices" };
  if (type === "reciprocity_requests") return { label: "Open member requests", href: "/admin/requests" };
  return null;
}

function display(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

export default async function AdminPaymentDetailPage({ params }: { params: { id: string } }) {
  await requireStaff();
  const supabase = createSupabaseServerClient();
  const { data: payment } = await supabase.from("payments").select("*").eq("id", params.id).maybeSingle();
  if (!payment) notFound();

  const { data: submission } = payment.payment_submission_id
    ? await supabase.from("payment_submissions").select("*").eq("id", payment.payment_submission_id).maybeSingle()
    : { data: null };

  // A declined renewal stays on file as `failed`; when Stripe's retry succeeds a
  // paid row is added under the same Stripe invoice id. Say so on the old row.
  let laterPaid = false;
  if (payment.status === "failed" && payment.stripe_session_id) {
    const { data: settled } = await supabase.from("payments").select("id")
      .eq("stripe_session_id", payment.stripe_session_id)
      .in("status", ["paid", "partially_refunded", "refunded", "disputed", "dispute_lost"])
      .limit(1);
    laterPaid = (settled ?? []).length > 0;
  }

  // Offline (check / money order / cash) payment recorded by staff — see
  // src/lib/offline-payments.ts. The staff note lives in the audit log only.
  const offline = isOfflinePayment(payment) ? offlineDetailsFromSubmission(submission) : null;
  let recordedByName: string | null = null;
  let offlineNote: string | null = null;
  if (offline) {
    if (offline.recordedBy) {
      const { data: recorder } = await supabase.from("profiles").select("first_name,last_name,email").eq("id", offline.recordedBy).maybeSingle();
      recordedByName = recorder ? ([recorder.first_name, recorder.last_name].filter(Boolean).join(" ") || recorder.email || null) : null;
    }
    if (submission?.linked_record_id) {
      const { data: audit } = await supabase.from("admin_audit_log").select("details")
        .eq("action", "offline_payment_recorded").eq("target_id", submission.linked_record_id)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      const note = (audit?.details as { note?: unknown } | null | undefined)?.note;
      offlineNote = typeof note === "string" && note ? note : null;
    }
  }

  const amounts = paymentAmounts(payment);
  const record = linkedRecord(submission?.linked_record_type, submission?.linked_record_id, payment.member_id);
  const { data: member } = payment.member_id
    ? await supabase.from("profiles").select("first_name,last_name,email").eq("id", payment.member_id).maybeSingle()
    : { data: null };
  const memberName = member ? ([member.first_name, member.last_name].filter(Boolean).join(" ") || member.email || "Member") : null;

  const fields = submission ? [
    ["Form type", FORM_LABELS[submission.form_type] ?? String(submission.form_type ?? "").replace(/_/g, " ")],
    ["Payer", `${submission.payer_first_name} ${submission.payer_last_name}`],
    ["Email", submission.payer_email],
    ["Phone", submission.payer_phone],
    ["Credential level", submission.credential_level],
    ["Exam mode", submission.exam_mode],
    ["Reference number", submission.reference_number],
    ["Notes", submission.notes],
  ] : [];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/finance" className="text-sm font-semibold text-brand hover:underline">← Back to Finance</Link>
        <h1 className="mt-3 text-2xl font-bold">Payment details</h1>
        <p className="text-muted">{offline ? "Offline payment recorded by staff, and its attached processing form." : "Stripe payment and its attached processing form."}</p>
      </div>

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Amount</div><div className="mt-1 text-2xl font-bold text-brand">{money(payment.amount_cents, payment.currency)}</div></div>
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Product</div><div className="mt-1 font-bold">{payment.product_name || payment.slug || "Payment"}</div><div className="mt-1 text-sm text-muted">Recorded {formatBusinessDate(payment.created_at)} (Arizona time)</div></div>
        <div className="rounded-xl border border-line bg-surface p-5"><div className="text-xs uppercase text-muted">Status</div><div className="mt-1 font-bold">{paymentStatusLabel(laterPaid ? FAILED_LATER_PAID : payment.status)}</div>{(payment.refunded_cents ?? 0) > 0 && <div className="mt-1 text-sm text-muted">Refunded {money(payment.refunded_cents, payment.currency)} of {money(payment.amount_cents, payment.currency)}</div>}<div className="mt-1 text-sm text-muted">Counts as {money(amounts.collectedCents, payment.currency)} of revenue</div></div>
      </section>

      {(memberName || record) && (
        <section className="flex flex-wrap gap-x-6 gap-y-2 rounded-xl border border-line bg-surface p-5 text-sm">
          {memberName && payment.member_id && <div><span className="font-semibold">Member:</span> <Link href={`/admin/members/${payment.member_id}`} className="font-semibold text-brand hover:underline">{memberName} →</Link></div>}
          {record && <div><span className="font-semibold">Paid for:</span> <Link href={record.href} className="font-semibold text-brand hover:underline">{record.label} →</Link></div>}
        </section>
      )}

      {offline && (
        <section className="rounded-xl border border-line bg-surface p-5 sm:p-6">
          <h2 className="text-lg font-bold">Offline payment</h2>
          <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
            {([
              ["Method", offlineMethodLabel(offline.method)],
              ["Check / reference #", offline.reference],
              ["Date received", offline.receivedOn ? formatBusinessDate(offline.receivedOn) : null],
              ["Recorded by", recordedByName ?? offline.recordedBy],
              ["Staff note", offlineNote],
            ] as [string, string | null][]).map(([label, value]) => <div key={label}><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 whitespace-pre-wrap text-sm">{display(value)}</dd></div>)}
          </dl>
        </section>
      )}

      <section className="rounded-xl border border-line bg-surface p-5 sm:p-6">
        <h2 className="text-lg font-bold">Attached form</h2>
        {!submission ? <p className="mt-3 text-sm text-red-700">{offline ? "No form is linked to this offline payment." : "No payment form is linked to this older Stripe transaction."}</p> : (
          <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
            {fields.map(([label, value]) => <div key={String(label)}><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 whitespace-pre-wrap text-sm">{display(value)}</dd></div>)}
          </dl>
        )}
      </section>

      {submission && (
        <details className="rounded-xl border border-line bg-surface p-5 sm:p-6">
          <summary className="cursor-pointer text-lg font-bold">Everything saved with the form (technical)</summary>
          <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-lg bg-bg p-4 text-xs">{JSON.stringify(submission.form_payload ?? {}, null, 2)}</pre>
        </details>
      )}

      <section className="rounded-xl border border-line bg-surface p-5 text-sm">
        {offline ? (
          <div><span className="font-semibold">Not a card payment.</span> Staff recorded this payment by hand; nothing was charged through Stripe. Record key: {payment.stripe_event_id || "—"}</div>
        ) : (
          <>
            <div className="break-all"><span className="font-semibold">Stripe session:</span> {payment.stripe_session_id || "—"}</div>
            <div className="mt-2 break-all"><span className="font-semibold">Stripe event:</span> {payment.stripe_event_id || "—"}</div>
          </>
        )}
      </section>
    </div>
  );
}
