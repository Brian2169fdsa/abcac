import { NextResponse } from "next/server";
import { paymentsEnabled } from "@/lib/feature-flags";
import { requestOrigin } from "@/lib/request-origin";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/**
 * Invoice statuses that staff have closed out — these must NEVER be charged.
 * `public.invoices.status` is free-text TEXT (001_initial_schema, default
 * 'unpaid'), so every spelling this codebase recognises is covered: the admin
 * member-detail control writes "void" (billing-actions.ts), the member-facing
 * status chip and /account/invoices also tolerate voided/canceled/cancelled,
 * and "refunded" is a documented invoice state (see src/lib/renewals.ts).
 */
const NON_PAYABLE_INVOICE_STATUSES = new Set([
  "void",
  "voided",
  "canceled",
  "cancelled",
  "refunded",
]);

/** True when the invoice is closed out and can never be paid online. */
function isNonPayableInvoiceStatus(status: unknown): boolean {
  return NON_PAYABLE_INVOICE_STATUSES.has(String(status ?? "").trim().toLowerCase());
}

// Creates a Stripe Checkout Session to pay an admin-issued invoice.
export async function POST(req: Request) {
  if (!paymentsEnabled) return NextResponse.json({ error: "payments_paused" }, { status: 503 });
  if (!isStripeConfigured) return NextResponse.json({ error: "payments_not_configured" }, { status: 503 });

  let parsed: { invoice_id?: string };
  try {
    parsed = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const { invoice_id } = parsed;
  if (!invoice_id || typeof invoice_id !== "string") {
    return NextResponse.json({ error: "missing invoice_id" }, { status: 400 });
  }

  const supabase = createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // Read the invoice with the service role and confirm ownership server-side.
  const admin = createSupabaseAdminClient();
  const { data: invoice } = await admin.from("invoices").select("*").eq("id", invoice_id).single();
  if (!invoice) return NextResponse.json({ error: "invoice_not_found" }, { status: 404 });
  if (invoice.member_id !== user.id) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (invoice.status === "paid") return NextResponse.json({ error: "already_paid" }, { status: 409 });
  // A voided / cancelled / refunded invoice has been closed out by staff: it is
  // not owed (/account/invoices excludes it from "amount due") and must never
  // produce a working Checkout session.
  if (isNonPayableInvoiceStatus(invoice.status)) {
    return NextResponse.json({ error: "invoice_not_payable" }, { status: 409 });
  }

  const firstName = String(user.user_metadata?.first_name || user.user_metadata?.given_name || "Member").trim();
  const lastName = String(user.user_metadata?.last_name || user.user_metadata?.family_name || "Account holder").trim();
  const payerEmail = user.email || String(user.user_metadata?.email || "").trim();
  const payerPhone = String(user.phone || user.user_metadata?.phone || "Not provided").trim();
  if (!payerEmail) return NextResponse.json({ error: "payment_profile_incomplete" }, { status: 400 });

  const { data: paymentSubmission, error: submissionError } = await admin.from("payment_submissions").insert({
    member_id: user.id,
    form_type: "invoice",
    linked_record_type: "invoices",
    linked_record_id: invoice.id,
    product_slug: "invoice",
    product_name: invoice.description,
    payer_first_name: firstName,
    payer_last_name: lastName,
    payer_email: payerEmail,
    payer_phone: payerPhone,
    reference_number: invoice.invoice_number,
    form_payload: { invoiceNumber: invoice.invoice_number, description: invoice.description },
  }).select("id").single();
  if (submissionError || !paymentSubmission?.id) {
    return NextResponse.json({ error: "payment_form_save_failed" }, { status: 500 });
  }

  const siteUrl = requestOrigin(req);
  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: invoice.currency ?? "usd",
          unit_amount: invoice.amount_cents,
          product_data: { name: invoice.description, description: `Invoice ${invoice.invoice_number}` },
        },
      }],
      customer_email: payerEmail,
      client_reference_id: user.id,
      metadata: {
        invoice_id: invoice.id,
        member_id: user.id,
        product_name: invoice.description,
        slug: "invoice",
        payment_submission_id: paymentSubmission.id,
        form_type: "invoice",
        linked_record_type: "invoices",
        linked_record_id: invoice.id,
      },
      success_url: `${siteUrl}/account/invoices?paid=1`,
      cancel_url: `${siteUrl}/account/invoices`,
    });
    await admin.from("payment_submissions").update({ status: "checkout_created", stripe_session_id: session.id }).eq("id", paymentSubmission.id);
    // Stamp the Checkout session on the invoice itself (migration 068) so
    // Admin → Invoices can show staff which Stripe session a member opened for
    // it, from the moment they click Pay rather than only once the money lands.
    // Best effort: a failed stamp must never stop the member paying, and the
    // webhook re-writes the same value when it marks the invoice paid.
    //
    // Scoped by member_id and restricted to a still-payable status, so it can
    // never touch an invoice staff have voided or closed out in the meantime.
    try {
      await admin.from("invoices")
        .update({ stripe_session_id: session.id })
        .eq("id", invoice.id)
        .eq("member_id", user.id)
        .eq("status", invoice.status);
    } catch (stampError) {
      console.error("invoice session stamp skipped", stampError);
    }
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("invoice checkout error", err);
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
}
