import { NextResponse } from "next/server";
import { paymentsEnabled } from "@/lib/feature-flags";
import { reportStampFailure } from "@/lib/checkout-stamp-log";
import { requestOrigin } from "@/lib/request-origin";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
// The statuses that may never be charged live in one place, because
// /account/invoices has to decide from the SAME list whether to offer a Pay Now
// button at all — otherwise the page offers a payment this route refuses.
import { isNonPayableInvoiceStatus } from "@/lib/invoice-payability";
// One payable Checkout session per invoice. `invoice.status === 'paid'` above is
// written by the webhook, so between a member paying and the webhook landing
// this route would happily open a second session for the same bill — the same
// read-then-create race migration 075 closes for the other four flows.
import {
  attachSessionToReservation,
  releaseCheckoutReservation,
  reservationExpiryFromStripe,
  reserveCheckoutRecord,
  stripeSessionExpiresAt,
} from "@/lib/checkout-reservation";

export const runtime = "nodejs";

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

  const reservation = await reserveCheckoutRecord(admin, {
    memberId: user.id,
    formType: "invoice",
    linkedRecordType: "invoices",
    linkedRecordId: invoice.id,
  });
  // A live reservation is the session this member already has open for this
  // invoice — send them back to it rather than opening a second one.
  if (reservation.kind === "held") return NextResponse.json({ url: reservation.checkoutUrl });
  if (reservation.kind === "busy") {
    return NextResponse.json({ error: "checkout_in_progress" }, { status: 409 });
  }
  const reservationId = reservation.kind === "reserved" ? reservation.reservationId : null;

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
    await releaseCheckoutReservation(admin, { reservationId });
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
      // Stripe's minimum session lifetime, so the reservation can never
      // outlive the session it is protecting. See checkout-reservation.ts.
      ...(reservationId ? { expires_at: stripeSessionExpiresAt() } : {}),
    });
    if (reservationId) {
      await attachSessionToReservation(admin, reservationId, {
        sessionId: session.id,
        checkoutUrl: session.url ?? null,
        paymentSubmissionId: paymentSubmission.id,
        expiresAt: reservationExpiryFromStripe(session.expires_at),
      });
    }
    // Destructured, not discarded: supabase-js resolves a failed update, so
    // `await` alone threw this error away and a lost `checkout_created` left the
    // intake row looking as though the member never opened checkout.
    const { error: submissionStampError } = await admin
      .from("payment_submissions")
      .update({ status: "checkout_created", stripe_session_id: session.id })
      .eq("id", paymentSubmission.id);
    if (submissionStampError) {
      reportStampFailure(
        { table: "payment_submissions", recordId: paymentSubmission.id, sessionId: session.id },
        submissionStampError,
      );
    }
    // Stamp the Checkout session on the invoice itself (migration 068) so
    // Admin → Invoices can show staff which Stripe session a member opened for
    // it, from the moment they click Pay rather than only once the money lands.
    // Best effort: a failed stamp must never stop the member paying, and the
    // webhook re-writes the same value when it marks the invoice paid.
    //
    // Scoped by member_id and restricted to a still-payable status, so it can
    // never touch an invoice staff have voided or closed out in the meantime.
    try {
      // The `catch` below never fired: supabase-js RESOLVES a failed query.
      // `invoices.stripe_session_id` is added by migration 068, so until that
      // is applied EVERY invoice stamp fails here — and logged nothing, on the
      // one record type staff raise by hand and chase by hand.
      const { error: stampError } = await admin.from("invoices")
        .update({ stripe_session_id: session.id })
        .eq("id", invoice.id)
        .eq("member_id", user.id)
        .eq("status", invoice.status);
      if (stampError) {
        reportStampFailure(
          { table: "invoices", recordId: invoice.id, sessionId: session.id },
          stampError,
        );
      }
    } catch (stampThrown) {
      // Still reachable for a genuine transport failure, which does reject.
      reportStampFailure(
        { table: "invoices", recordId: invoice.id, sessionId: session.id },
        stampThrown,
      );
    }
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("invoice checkout error", err);
    await releaseCheckoutReservation(admin, { reservationId });
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
}
