import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { paymentAmounts } from "@/lib/payment-amounts";
import { isOfflinePayment, offlineDetailsFromSubmission, offlinePaymentSummary } from "@/lib/offline-payments";

export const runtime = "nodejs";

function escCsv(val: string | null | undefined): string {
  let s = val ?? "";
  // Neutralize spreadsheet formula injection: a leading =, +, -, @, tab, or CR
  // can be interpreted as a formula by Excel/Sheets when the admin opens the CSV.
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(escCsv).join(",")).join("\n");
}

export async function GET() {
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return new Response("Forbidden", { status: 403 });

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile || !isAdminRole(profile.portal_role)) {
    return new Response("Forbidden", { status: 403 });
  }

  const { data } = await sb
    .from("payments")
    // select("*"): refunded_cents arrives with migration 057; naming it would
    // empty the export on a database that does not have the column yet.
    .select("*")
    .order("created_at", { ascending: false });

  const rows = (data ?? []) as Array<{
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
  }>;

  // Offline payments (check / money order / cash) keep their method and
  // reference on the attached form (payment_submissions.form_payload).
  const submissionIds = Array.from(
    new Set(rows.filter((p) => isOfflinePayment(p) && p.payment_submission_id).map((p) => p.payment_submission_id as string)),
  );
  const submissionById = new Map<string, { form_payload?: unknown; reference_number?: string | null }>();
  if (submissionIds.length > 0) {
    const { data: submissions } = await sb
      .from("payment_submissions")
      .select("id,form_payload,reference_number")
      .in("id", submissionIds);
    for (const sub of (submissions ?? []) as Array<{ id: string; form_payload?: unknown; reference_number?: string | null }>) {
      submissionById.set(sub.id, sub);
    }
  }
  const paidBy = (p: (typeof rows)[number]): string => {
    if (!isOfflinePayment(p)) return "Stripe";
    const submission = p.payment_submission_id ? submissionById.get(p.payment_submission_id) : undefined;
    if (!submission) return "Offline";
    const details = offlineDetailsFromSubmission(submission);
    if (!details.method && !details.reference) return "Offline";
    return `Offline (${offlinePaymentSummary(details.method, details.reference)})`;
  };

  // Amount is what was charged. Refunded is the cumulative amount sent back.
  // Net is what counts as revenue under src/lib/payment-amounts.ts: amount minus
  // refunds for paid / partially refunded rows, 0.00 for refunded, disputed,
  // dispute-lost, failed and subscription-cancelled rows. New columns are
  // appended so existing spreadsheets keep their column positions. "Paid by" is
  // "Stripe", or "Offline (Check #1042)" for a payment staff recorded by hand.
  const header = ["Date", "Product", "Amount", "Currency", "Status", "Slug", "Refunded", "Net", "Paid by"];
  const body = rows.map((p) => {
    const dollars = p.amount_cents != null ? (p.amount_cents / 100).toFixed(2) : "";
    const amounts = paymentAmounts(p);
    return [
      p.created_at ? p.created_at.slice(0, 10) : "",
      p.product_name ?? "",
      dollars,
      p.currency ?? "",
      p.status ?? "",
      p.slug ?? "",
      (amounts.refundedCents / 100).toFixed(2),
      (amounts.collectedCents / 100).toFixed(2),
      paidBy(p),
    ];
  });

  const csv = toCsv([header, ...body]);
  const today = new Date().toISOString().slice(0, 10);

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="abcac-payments-${today}.csv"`,
    },
  });
}
