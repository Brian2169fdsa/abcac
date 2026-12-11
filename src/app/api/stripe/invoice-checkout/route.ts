import { NextResponse } from "next/server";
import { paymentsEnabled } from "@/lib/feature-flags";
import { requestOrigin } from "@/lib/request-origin";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { stripeMetadata, stripeProductName } from "@/lib/stripe-metadata";
import { PAYMENT_IN_PROGRESS_BODY, resolveOpenCheckout } from "@/lib/stripe-open-checkout";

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
  // Voided / cancelled invoices are closed by staff and must never be charged.
  if (["void", "voided", "canceled", "cancelled"].includes(String(invoice.status ?? ""))) {
    return NextResponse.json({ error: "invoice_not_payable" }, { status: 409 });
  }
  // Already settled once and then refunded or disputed (set by the Stripe
  // webhook). Charging it again is a staff decision — they issue a new invoice.
  if (["refunded", "partially_refunded", "disputed", "dispute_lost"].includes(String(invoice.status ?? ""))) {
    return NextResponse.json({ error: "invoice_not_payable" }, { status: 409 });
  }

  const firstName = String(user.user_metadata?.first_name || user.user_metadata?.given_name || "Member").trim();
  const lastName = String(user.user_metadata?.last_name || user.user_metadata?.family_name || "Account holder").trim();
  const payerEmail = user.email || String(user.user_metadata?.email || "").trim();
  const payerPhone = String(user.phone || user.user_metadata?.phone || "Not provided").trim();
  if (!payerEmail) return NextResponse.json({ error: "payment_profile_incomplete" }, { status: 400 });

  // One open Checkout Session per invoice: a second tab or a retry goes back to
  // the session that is already open, and a payment still being confirmed is
  // never charged a second time (lib/stripe-open-checkout.ts).
  const open = await resolveOpenCheckout(admin, stripe, {
    memberId: user.id,
    linkedRecordType: "invoices",
    linkedRecordId: invoice.id,
    productSlug: "invoice",
    amountCents: invoice.amount_cents,
  });
  if (open.kind === "in_progress") return NextResponse.json(PAYMENT_IN_PROGRESS_BODY, { status: 409 });
  if (open.kind === "reuse") return NextResponse.json({ url: open.url });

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

  // Reuse the member's Stripe customer when one is on file; otherwise have
  // Checkout create one. A one-time payment creates no Customer by default,
  // which would leave profiles.stripe_customer_id unset (the webhook stores it
  // from the completed session) and the Billing Portal link with nothing to open.
  let existingStripeCustomerId: string | null = null;
  try {
    const { data: profile } = await admin.from("profiles").select("stripe_customer_id").eq("id", user.id).maybeSingle();
    existingStripeCustomerId = profile?.stripe_customer_id ?? null;
  } catch { /* no stored customer — Checkout creates one */ }

  const siteUrl = requestOrigin(req);
  const createSession = (customer: string | null) =>
    stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: invoice.currency ?? "usd",
          unit_amount: invoice.amount_cents,
          // Stripe limits a product name to 250 characters and refuses an empty one.
          product_data: { name: stripeProductName(invoice.description, `Invoice ${invoice.invoice_number}`), description: `Invoice ${invoice.invoice_number}` },
        },
      }],
      ...(customer
        ? { customer }
        : { customer_email: payerEmail, customer_creation: "always" as const }),
      client_reference_id: user.id,
      // Metadata values are limited to 500 characters; a long description is shortened.
      metadata: stripeMetadata({
        invoice_id: invoice.id,
        member_id: user.id,
        product_name: invoice.description,
        slug: "invoice",
        payment_submission_id: paymentSubmission.id,
        form_type: "invoice",
        linked_record_type: "invoices",
        linked_record_id: invoice.id,
      }),
      success_url: `${siteUrl}/account/invoices?paid=1`,
      cancel_url: `${siteUrl}/account/invoices`,
    });
  try {
    let session;
    try {
      session = await createSession(existingStripeCustomerId);
    } catch (err) {
      // A stored customer id from Stripe test mode (or one deleted in Stripe)
      // does not exist for the current key. Fall back to a fresh customer.
      if (!existingStripeCustomerId || !isMissingCustomerError(err)) throw err;
      session = await createSession(null);
    }
    await admin.from("payment_submissions").update({ status: "checkout_created", stripe_session_id: session.id }).eq("id", paymentSubmission.id);
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("invoice checkout error", err);
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
}

function isMissingCustomerError(err: unknown) {
  const e = err as { code?: string; param?: string } | null;
  return e?.code === "resource_missing" && e?.param === "customer";
}
