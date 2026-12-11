import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { pushTaskToClickUp } from "@/lib/clickup";
import { sendEmail } from "@/lib/email";
import { paymentReceiptEmail, staffPaymentAlertEmail, staffPaymentReceivedEmail } from "@/lib/email-templates";
import { siteConfig } from "@/lib/site-config";
import { siteUrl } from "@/lib/site-url";
import { applicationTypeForProduct, productRequiresApplication } from "@/lib/portal-routing";

// Stripe requires the raw request body to verify the signature.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isStripeConfigured || !process.env.STRIPE_WEBHOOK_SECRET) {
    return NextResponse.json({ error: "payments_not_configured" }, { status: 500 });
  }

  const body = await req.text();
  const signature = req.headers.get("stripe-signature");

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature ?? "", process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return NextResponse.json({ error: `invalid signature: ${String(err)}` }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  // Idempotency: ignore an event id we've already recorded.
  try {
    const { data: seen } = await admin
      .from("payments")
      .select("id")
      .eq("stripe_event_id", event.id)
      .maybeSingle();
    if (seen) return NextResponse.json({ received: true, duplicate: true });
  } catch {
    // payments table not present — should not happen after migration 004.
  }

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const outcome = await handleCheckoutCompleted(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      await handleCheckoutClosed(admin, event);
    } else if (event.type === "invoice.paid") {
      const outcome = await handleInvoicePaid(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "charge.refunded") {
      await handleChargeRefunded(admin, event);
    } else if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") {
      await handleChargeDispute(admin, event);
    } else if (event.type === "customer.subscription.deleted") {
      const outcome = await handleSubscriptionDeleted(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "invoice.payment_failed") {
      const outcome = await handleInvoicePaymentFailed(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    }
  } catch (err) {
    if (err instanceof PaymentRecordError) {
      // The payment row IS the record. If we could not write it, tell Stripe so
      // it retries the delivery instead of silently losing the payment.
      console.error("payment record write failed — asking Stripe to retry:", err.message);
      return NextResponse.json({ error: "payment_record_failed" }, { status: 500 });
    }
    console.error("webhook side-effect error", err);
    // Still 200 so Stripe doesn't retry forever; the payment row is the record.
  }

  return NextResponse.json({ received: true });
}

type Admin = ReturnType<typeof createSupabaseAdminClient>;

/**
 * Thrown when the payment record could not be written (or the row it belongs to
 * could not be looked up) for a reason other than a duplicate. The route answers
 * 5xx so Stripe redelivers the event.
 */
class PaymentRecordError extends Error {}

async function handleCheckoutCompleted(admin: Admin, event: Stripe.Event): Promise<"recorded" | "duplicate" | "skipped"> {
  const session = event.data.object as Stripe.Checkout.Session;
  const meta = session.metadata ?? {};
  const memberId = session.client_reference_id || meta.member_id || null;
  // `form_type` is set exclusively by our checkout routes (never by the client),
  // so it is the authority on WHAT this session settles. Every branch below
  // requires the matching form_type — metadata ids alone are never enough.
  const formType = meta.form_type ?? "";

  // Delayed payment methods (ACH, bank debit) complete the session before the
  // money clears; Stripe follows up with async_payment_succeeded / _failed.
  if (session.payment_status === "unpaid") {
    console.warn("checkout session completed but unpaid — waiting for async payment", session.id);
    return "skipped";
  }

  // An application-fee session only has authority over its application when the
  // product paid for is one that requires an application (defence in depth: the
  // checkout route refuses anything else). A cheaper, unrelated product must
  // never mark an application's fee paid, so its payment row carries no
  // application_id either — that column is what "fee paid" is read from.
  const isApplicationFee = formType === "application_fee" && meta.payment_type === "application_fee" && Boolean(meta.application_id);
  const applicationFeeProductOk = productRequiresApplication(meta.slug ?? "");
  const paymentApplicationId = formType === "application_fee"
    ? (applicationFeeProductOk ? meta.application_id || null : null)
    : meta.application_id || meta.sync_application_id || null;

  // One payment per Checkout Session. UNIQUE(stripe_event_id) below stops a
  // redelivery of the SAME event; this stops a second, differently numbered
  // event for a session that is already recorded (a completion re-sent from the
  // Stripe dashboard, or completed + async_payment_succeeded both arriving
  // "paid") from counting the money twice. A failed lookup falls through: the
  // insert below is still the record.
  if (session.id) {
    try {
      const { data: existing, error } = await admin.from("payments").select("id").eq("stripe_session_id", session.id).limit(1);
      if (!error && Array.isArray(existing) && existing.length > 0) return "duplicate";
    } catch { /* fall through to the insert */ }
  }

  // Record the payment FIRST. The UNIQUE(stripe_event_id) constraint makes this
  // the idempotency point: a redelivered event stops here before any side effect
  // (emails, tasks, record updates) can run twice.
  const recorded = await writePayment(admin, {
    member_id: memberId,
    payment_submission_id: meta.payment_submission_id || null,
    stripe_session_id: session.id,
    stripe_event_id: event.id,
    slug: meta.slug ?? "",
    product_name: meta.product_name ?? "",
    amount_cents: session.amount_total ?? 0,
    currency: session.currency ?? "usd",
    mode: session.mode === "subscription" ? "subscription" : "payment",
    credential_level: meta.credential_level || null,
    exam_mode: meta.exam_mode || null,
    application_id: paymentApplicationId,
    status: "paid",
  });
  if (recorded === "duplicate") return "duplicate";

  // From here on the payment row exists, so a redelivery of this event stops at
  // the duplicate guard and NONE of the follow-ups below would run again:
  // answering 5xx for a failed follow-up cannot heal it. Every follow-up
  // therefore checks its own result (supabase-js reports failures as `{ error }`,
  // it does not throw) and, when the member's record did not actually change,
  // hands the payment to staff as a task instead of failing silently.
  const amountCents = session.amount_total ?? 0;
  const paidLabel = `${formatMoney(amountCents, session.currency)} for "${meta.product_name || "ABCAC payment"}" (Stripe reference ${session.id})`;
  const needsLinking = (what: string, why: string, adminPath: string) =>
    alertStaff(admin, {
      memberId,
      title: `Payment needs manual linking: ${what}`,
      detail: `ABCAC received ${paidLabel}, but ${why} The money was taken and the payment is recorded in Finance; the member's record still shows unpaid. Link the payment by hand or refund it.`,
      priority: "high",
      adminPath,
    });

  const paymentSubmission = await markPaymentSubmissionPaid(admin, meta.payment_submission_id, {
    stripeSessionId: session.id,
    amountCents,
    currency: session.currency ?? "usd",
  }, async () => {
    await needsLinking(
      "payment form",
      `the payment form ${meta.payment_submission_id} could not be marked paid.`,
      "/admin/finance",
    );
  });

  // Tell the member in the portal that the money arrived. The receipt email
  // says the same, but email can be switched off, filtered or delayed; the
  // portal notice is the one place a member can always check. Sent once: the
  // payment row above is the idempotency point.
  await notifyMemberBilling(
    admin,
    memberId,
    "Payment received",
    `ABCAC received your payment of ${formatMoney(amountCents, session.currency)} for ${meta.product_name || "your ABCAC payment"}. Your receipt is under Invoices & Receipts.`,
  );

  // The same fee paid twice (two checkout tabs completed, or a card payment
  // landing after staff recorded a check). The checkout routes refuse a record
  // that is already paid and reuse an open session, so this should be rare —
  // but when it happens a person has to refund one of the payments. An exam
  // registration has its own, more specific alert further down.
  if (formType !== "testing_preregistration") {
    const earlier = await earlierPaidSubmission(admin, paymentSubmission, memberId);
    if (earlier) {
      await alertStaff(admin, {
        memberId,
        title: `Possible duplicate payment: ${meta.product_name || "ABCAC payment"}`,
        detail: `ABCAC received ${paidLabel}, but the same ${paymentSubmission?.linked_record_type?.replace(/_/g, " ").replace(/s$/, "") ?? "record"} (${paymentSubmission?.linked_record_id}) already had a paid payment${earlier.stripe_session_id ? ` (reference ${earlier.stripe_session_id})` : ""}. Both payments are recorded in Finance. Check with the member and refund the one that is not owed.`,
        priority: "high",
        adminPath: "/admin/finance",
      });
    }
  }

  // If this checkout was paying an IC&RC reciprocity OUT transfer fee ($150),
  // flip the reciprocity_requests row to paid and record the session id. The
  // update is idempotent — re-running it just re-sets the same values, and the
  // event-level idempotency guard above already prevents duplicate processing.
  if (formType === "reciprocity_request" && meta.payment_type === "reciprocity" && meta.reciprocity_request_id && memberId) {
    const result = await followUp("reciprocity mark-paid", () =>
      admin.from("reciprocity_requests").update({
        payment_status: "paid",
        stripe_session_id: session.id,
      }).eq("id", meta.reciprocity_request_id).eq("member_id", memberId).select("id"));
    if (result !== "updated") {
      await needsLinking(
        "reciprocity request",
        result === "error"
          ? `reciprocity request ${meta.reciprocity_request_id} could not be marked paid (the update failed).`
          : `reciprocity request ${meta.reciprocity_request_id} was not found for this member, so nothing was marked paid.`,
        "/admin/requests",
      );
    }
  }

  if (formType === "testing_preregistration" && meta.payment_type === "testing" && meta.testing_request_id && memberId) {
    const result = await followUp("testing request mark-paid", () =>
      admin.from("testing_requests").update({
        payment_status: "paid",
        status: "paid",
        paid_at: new Date().toISOString(),
        stripe_session_id: session.id,
      }).eq("id", meta.testing_request_id).eq("member_id", memberId).eq("status", "awaiting_payment").select("id"));
    if (result === "updated") {
      // Only now is the request really in the staff queue.
      try {
        const { error: taskError } = await admin.from("member_tasks").insert({
          member_id: memberId,
          title: `Pre-register ${meta.exam_code || "IC&RC"} exam candidate with SMT`,
          detail: `Payment received. Review testing request ${meta.testing_request_id}, complete SMT pre-registration, then mark the request complete.`,
          status: "open",
          priority: "high",
          visible_to_member: false,
        });
        if (taskError) console.error("testing pre-registration task skipped:", taskError.message);
        void pushTaskToClickUp({
          title: `Pre-register ${meta.exam_code || "IC&RC"} exam candidate with SMT`,
          detail: `Payment received for testing request ${meta.testing_request_id}.`,
          priority: "high",
          adminUrl: siteUrl(`/admin/testing/${meta.testing_request_id}`),
        });
        const { error: noticeError } = await admin.from("notifications").insert({
          member_id: memberId,
          category: "application",
          title: "Exam registration payment received",
          body: "ABCAC received your payment and your request is ready for staff pre-registration with SMT.",
          link: "/account/testing",
        });
        if (noticeError) console.error("testing payment notification skipped:", noticeError.message);
      } catch (err) {
        console.error("testing request payment reconciliation skipped:", err);
      }
    } else if (result === "no_match") {
      // The request was no longer awaiting payment when the money arrived —
      // typically cancelled between opening checkout and paying. Do NOT tell the
      // member it is queued or ask staff to pre-register: a person must decide.
      const current = await currentRecordState(admin, "testing_requests", meta.testing_request_id, memberId);
      await alertStaff(admin, {
        memberId,
        title: `Paid exam request is not awaiting payment: refund or reinstate`,
        detail: `ABCAC received ${paidLabel} for ${meta.exam_code || "IC&RC"} testing request ${meta.testing_request_id}, but the request was ${current ? `"${current.status ?? "unknown"}"` : "not found for this member"} — not awaiting payment (for example, cancelled before the payment completed) — so it was NOT marked paid and no SMT pre-registration was queued. Refund the payment or reinstate the request and mark it paid.`,
        priority: "high",
        adminPath: `/admin/testing/${meta.testing_request_id}`,
      });
    } else {
      await needsLinking(
        "exam registration",
        `testing request ${meta.testing_request_id} could not be marked paid (the update failed).`,
        `/admin/testing/${meta.testing_request_id}`,
      );
    }
  }

  // If this checkout was paying an admin-issued invoice (only /api/stripe/invoice-checkout
  // sets form_type "invoice"), mark it paid — scoped to the paying member.
  if (formType === "invoice" && meta.invoice_id && memberId) {
    const result = await followUp("invoice mark-paid", () =>
      admin.from("invoices").update({
        status: "paid",
        paid_at: new Date().toISOString(),
        stripe_payment_intent: String(session.payment_intent ?? ""),
      }).eq("id", meta.invoice_id).eq("member_id", memberId).select("id"));
    if (result !== "updated") {
      await needsLinking(
        "invoice",
        result === "error"
          ? `invoice ${meta.invoice_id} could not be marked paid (the update failed).`
          : `invoice ${meta.invoice_id} was not found for this member, so nothing was marked paid.`,
        "/admin/invoices",
      );
    }
  }

  // Best-effort: a mail failure must not stop the record updates further down.
  try {
    await sendPaymentEmails(admin, {
      memberId,
      paymentSubmission,
      productName: meta.product_name || "ABCAC payment",
      amountCents,
      currency: session.currency ?? "usd",
      stripeReference: session.id,
    });
  } catch (err) {
    console.error("payment emails skipped:", err);
  }

  // Persist the Stripe customer id on the profile so future checkouts and portal
  // lookups can use it directly (avoids the email-based customer list search).
  if (session.customer && memberId) {
    try {
      const { error } = await admin
        .from("profiles")
        .update({ stripe_customer_id: String(session.customer) })
        .eq("id", memberId);
      if (error) console.error("stripe_customer_id persist skipped:", error.message);
    } catch (err) {
      console.error("stripe_customer_id persist skipped:", err);
    }
  }

  // Application-packet fee (initial cert, renewal, CEU workshop): advance the
  // linked application into the review queue so admin sees it as fee-paid.
  if (isApplicationFee && memberId) {
    const applicationPath = `/admin/applications/${meta.application_id}`;
    const expectedType = applicationTypeForProduct(meta.slug ?? "");
    if (!applicationFeeProductOk || !expectedType) {
      // Should be unreachable (checkout refuses it). Never advance on it.
      await alertStaff(admin, {
        memberId,
        title: "Payment does not match the application it names",
        detail: `ABCAC received ${paidLabel} with application ${meta.application_id} attached, but that product is not an application fee. The application was NOT marked fee-paid or moved into review. Check what the member meant to pay for; collect the real application fee or refund this payment.`,
        priority: "high",
        adminPath: applicationPath,
      });
    } else {
      const result = await followUp("application fee advance", () =>
        admin.from("applications").update({ status: "under_review" })
          .eq("id", meta.application_id)
          .eq("member_id", memberId)
          .eq("app_type", expectedType)
          .eq("status", "submitted")
          .select("id"));
      // Zero rows is fine when the packet is already in review (checkout allows
      // paying at that point); anything else means the fee did not land where
      // the member is told it did.
      const current = result === "no_match"
        ? await currentRecordState(admin, "applications", meta.application_id, memberId)
        : null;
      const inReview = result === "updated"
        || (current?.status === "under_review" && current.app_type === expectedType);
      if (inReview) {
        try {
          const { error } = await admin.from("notifications").insert({
            member_id: memberId,
            category: "application",
            title: "Application fee received",
            body: "ABCAC received your application fee. Your packet is now in the review queue.",
            link: "/account/applications",
          });
          if (error) console.error("application fee notification skipped:", error.message);
        } catch (err) {
          console.error("application fee notification skipped:", err);
        }
      } else if (result === "error") {
        await needsLinking(
          "application fee",
          `application ${meta.application_id} could not be moved into review (the update failed).`,
          applicationPath,
        );
      } else {
        await alertStaff(admin, {
          memberId,
          title: "Application fee paid but the application was not advanced",
          detail: `ABCAC received ${paidLabel} for application ${meta.application_id}, but the application ${current ? `is a "${current.app_type ?? "unknown"}" application with status "${current.status ?? "unknown"}"` : "was not found for this member"}, so it was NOT moved into review. Review the application and either continue it by hand or refund the payment.`,
          priority: "high",
          adminPath: applicationPath,
        });
      }
    }
  }

  // Certification Sync payment advances the linked request to the review queue.
  // It does NOT change credential dates or enable sync by itself; ABCAC staff (or
  // the guarded automation workflow, when explicitly enabled) completes review.
  if (formType === "certification_sync" && meta.slug === "certification-sync" && memberId && meta.sync_application_id) {
    const result = await followUp("sync request advance", () =>
      admin.from("applications").update({ status: "under_review" })
        .eq("id", meta.sync_application_id)
        .eq("member_id", memberId)
        .eq("app_type", "cert_sync")
        .eq("status", "submitted")
        .select("id"));
    const current = result === "no_match"
      ? await currentRecordState(admin, "applications", meta.sync_application_id, memberId)
      : null;
    const inReview = result === "updated"
      || (current?.status === "under_review" && current.app_type === "cert_sync");
    if (inReview) {
      try {
        const { error } = await admin.from("member_tasks").update({
          detail: `Certification Sync payment received. Application ${meta.sync_application_id}; Stripe session ${session.id}. Review credential dates before approval.`,
        }).eq("member_id", memberId).eq("title", "Review certification sync request").eq("status", "open");
        if (error) console.error("sync review task update skipped:", error.message);
      } catch (err) {
        console.error("sync request payment reconciliation skipped:", err);
      }
    } else if (result === "error") {
      await needsLinking(
        "Certification Sync request",
        `Certification Sync request ${meta.sync_application_id} could not be moved into review (the update failed).`,
        `/admin/applications/${meta.sync_application_id}`,
      );
    } else {
      await alertStaff(admin, {
        memberId,
        title: "Certification Sync paid but the request was not advanced",
        detail: `ABCAC received ${paidLabel} for Certification Sync request ${meta.sync_application_id}, but the request ${current ? `has status "${current.status ?? "unknown"}"` : "was not found for this member"}, so it was NOT moved into review. Review the request and either continue it by hand or refund the payment.`,
        priority: "high",
        adminPath: `/admin/applications/${meta.sync_application_id}`,
      });
    }
  }
  return "recorded";
}

/**
 * Another PAID payment form for the same record as this one (same member, same
 * linked application / invoice / request), if any. Best effort: a failed lookup
 * reads as "none" — it only decides whether staff get a duplicate-payment task.
 */
async function earlierPaidSubmission(
  admin: Admin,
  submission: PaymentSubmission | null,
  memberId: string | null,
): Promise<{ id: string; stripe_session_id: string | null } | null> {
  if (!submission?.linked_record_type || !submission.linked_record_id || !memberId) return null;
  try {
    const { data, error } = await admin.from("payment_submissions")
      .select("id,stripe_session_id")
      .eq("member_id", memberId)
      .eq("linked_record_type", submission.linked_record_type)
      .eq("linked_record_id", submission.linked_record_id)
      .eq("status", "paid")
      .neq("id", submission.id)
      .limit(1);
    if (error || !Array.isArray(data) || data.length === 0) return null;
    return data[0] as { id: string; stripe_session_id: string | null };
  } catch {
    return null;
  }
}

/** What a follow-up update did: changed a row, matched nothing, or failed. */
type FollowUpResult = "updated" | "no_match" | "error";

/**
 * Run a follow-up `update(...).select("id")` and say what really happened.
 * supabase-js resolves with `{ error }` instead of throwing, and an update whose
 * filters match no row "succeeds" with an empty list — both are reported here so
 * the caller never assumes the member's record changed.
 */
async function followUp(
  label: string,
  run: () => PromiseLike<{ data: unknown; error: { message?: string } | null }>,
): Promise<FollowUpResult> {
  try {
    const { data, error } = await run();
    if (error) {
      console.error(`${label} failed:`, error.message ?? error);
      return "error";
    }
    return Array.isArray(data) && data.length > 0 ? "updated" : "no_match";
  } catch (err) {
    console.error(`${label} failed:`, err);
    return "error";
  }
}

/** Best-effort read of a member-owned record's current state, for a staff task's wording. */
async function currentRecordState(
  admin: Admin,
  table: "applications" | "testing_requests",
  id: string,
  memberId: string,
): Promise<{ status?: string | null; app_type?: string | null } | null> {
  try {
    const { data, error } = await admin.from(table)
      .select(table === "applications" ? "id,status,app_type" : "id,status")
      .eq("id", id)
      .eq("member_id", memberId)
      .maybeSingle();
    if (error || !data || Array.isArray(data)) return null;
    return data as { status?: string | null; app_type?: string | null };
  } catch {
    return null;
  }
}

/**
 * A Checkout Session that expired (24h unpaid) or whose delayed payment failed.
 * Close the intake record so Admin → Finance does not show it as pending forever;
 * the member's workflow record (application / testing request) stays payable.
 */
async function handleCheckoutClosed(admin: Admin, event: Stripe.Event) {
  const session = event.data.object as Stripe.Checkout.Session;
  const submissionId = session.metadata?.payment_submission_id;
  if (!submissionId) return;
  let closed = false;
  try {
    const { data } = await admin.from("payment_submissions")
      .update({ status: "cancelled", stripe_session_id: session.id })
      .eq("id", submissionId)
      .in("status", ["draft", "checkout_created"])
      .select("id");
    closed = Array.isArray(data) && data.length > 0;
  } catch (err) {
    console.error("payment submission close skipped:", err);
  }

  // A delayed payment (bank debit) that did not clear: the member left checkout
  // believing they had paid, so say plainly that they have not. Only when this
  // delivery is the one that closed the form, so a redelivery does not repeat it.
  // An expired session needs no notice: the member never completed it.
  if (event.type === "checkout.session.async_payment_failed" && closed) {
    const memberId = session.client_reference_id || session.metadata?.member_id || null;
    const productName = session.metadata?.product_name || "your ABCAC payment";
    await notifyMemberBilling(
      admin,
      memberId,
      "Payment did not go through",
      `Your bank did not complete the payment of ${formatMoney(session.amount_total ?? 0, session.currency)} for ${productName}. Nothing was charged and it is still unpaid — please pay again from your member portal.`,
      safeReturnPath(session.metadata?.portal_return_path),
    );
  }
}

/** Only the portal paths our own checkout routes set; anything else falls back to Invoices & Receipts. */
function safeReturnPath(value: string | null | undefined): string {
  return typeof value === "string" && /^\/account\/[a-z-]+$/.test(value) ? value : "/account/invoices";
}

async function handleInvoicePaid(admin: Admin, event: Stripe.Event): Promise<"recorded" | "duplicate" | "skipped"> {
  // Recurring subscription renewal (for example, an annual provider fee).
  const invoice = event.data.object as Stripe.Invoice;
  if (invoice.billing_reason === "subscription_create") return "skipped"; // first invoice handled by checkout.session.completed

  // Attribute the renewal to a member by resolving the Stripe customer id back to
  // a profile (persisted on checkout.session.completed). If it can't be resolved,
  // fall back to null rather than crashing.
  let memberId: string | null = null;
  if (invoice.customer) {
    try {
      const { data: profile } = await admin
        .from("profiles")
        .select("id")
        .eq("stripe_customer_id", String(invoice.customer))
        .maybeSingle();
      memberId = profile?.id ?? null;
    } catch (err) {
      console.error("invoice member resolve skipped:", err);
    }
  }

  const invoiceWithMetadata = invoice as Stripe.Invoice & {
    subscription_details?: { metadata?: Record<string, string> | null } | null;
    parent?: { subscription_details?: { metadata?: Record<string, string> | null } | null } | null;
  };
  const meta = invoiceWithMetadata.subscription_details?.metadata
    ?? invoiceWithMetadata.parent?.subscription_details?.metadata
    ?? {};
  const paymentSubmission = meta.payment_submission_id
    ? await getPaymentSubmission(admin, meta.payment_submission_id)
    : null;
  const productName = meta.product_name || invoice.lines.data[0]?.description || "Subscription renewal";

  const recorded = await writePayment(admin, {
    member_id: memberId,
    payment_submission_id: meta.payment_submission_id || null,
    stripe_session_id: (invoice.id as string) ?? "",
    stripe_event_id: event.id,
    slug: "",
    product_name: productName,
    amount_cents: invoice.amount_paid ?? 0,
    currency: invoice.currency ?? "usd",
    mode: "subscription",
    credential_level: null,
    exam_mode: null,
    application_id: meta.application_id || meta.sync_application_id || null,
    status: "paid",
  });
  // A concurrent delivery of the same event already recorded this renewal and
  // sent its receipt — do not send the emails a second time.
  if (recorded === "duplicate") return "duplicate";
  await notifyMemberBilling(
    admin,
    memberId,
    "Renewal payment received",
    `ABCAC received your renewal payment of ${formatMoney(invoice.amount_paid ?? 0, invoice.currency)} for ${productName}. Your receipt is under Invoices & Receipts.`,
  );
  await sendPaymentEmails(admin, {
    memberId,
    paymentSubmission,
    productName,
    amountCents: invoice.amount_paid ?? 0,
    currency: invoice.currency ?? "usd",
    stripeReference: String(invoice.id),
  });
  return "recorded";
}

// ── Refunds and disputes ─────────────────────────────────────────────────────
//
// These events arrive long after checkout and describe a Stripe Charge, not a
// Checkout Session, so the first job is finding the `payments` row the charge
// settled. Nothing here revokes a credential, an application or an exam
// registration: the row is corrected so Admin → Finance shows the truth, and a
// staff task asks a person to decide what (if anything) follows.

/** Statuses of a row that represents money that actually arrived at some point. */
const SETTLED_PAYMENT_STATUSES = ["paid", "partially_refunded", "refunded", "disputed", "dispute_lost"];
const DISPUTE_STATUSES = ["disputed", "dispute_lost"];

interface SettledPayment {
  id: string;
  /** "offline:<target>:<id>" for a payment staff recorded by hand; a Stripe event id otherwise. */
  stripe_event_id?: string | null;
  member_id: string | null;
  payment_submission_id: string | null;
  stripe_session_id: string | null;
  product_name: string | null;
  amount_cents: number | null;
  currency: string | null;
  status: string | null;
  refunded_cents: number | null;
}

function stripeId(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return null;
}

/** The settled `payments` row recorded under a Checkout Session id or a Stripe Invoice id. */
async function findSettledPayment(admin: Admin, reference: string): Promise<SettledPayment | null> {
  const { data, error } = await admin.from("payments")
    .select("id,member_id,payment_submission_id,stripe_session_id,stripe_event_id,product_name,amount_cents,currency,status,refunded_cents")
    .eq("stripe_session_id", reference)
    .in("status", SETTLED_PAYMENT_STATUSES)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  // A failed read must not be mistaken for "not one of ours" — retry instead.
  if (error) throw new PaymentRecordError(`payments lookup failed: ${error.message ?? "unknown error"}`);
  return (data as SettledPayment | null) ?? null;
}

/**
 * Resolve a Stripe charge to the `payments` row it settled. `payments` stores
 * the Checkout Session id (one-time payments and the first subscription charge)
 * or the Stripe Invoice id (subscription renewals), so the charge's
 * payment_intent / invoice is walked back to one of those. Returns null when the
 * charge does not belong to any payment this portal recorded.
 */
async function findPaymentForCharge(
  admin: Admin,
  ref: { paymentIntentId: string | null; invoiceId: string | null },
): Promise<SettledPayment | null> {
  try {
    let invoiceId = ref.invoiceId;

    // Subscription renewal: recorded by invoice.paid under the invoice id.
    if (invoiceId) {
      const renewal = await findSettledPayment(admin, invoiceId);
      if (renewal) return renewal;
    }

    if (ref.paymentIntentId) {
      // One-time payment: the Checkout Session that created this payment intent.
      const sessions = await stripe.checkout.sessions.list({ payment_intent: ref.paymentIntentId, limit: 1 });
      const checkoutSession = sessions.data[0];
      if (checkoutSession?.id) {
        const settled = await findSettledPayment(admin, checkoutSession.id);
        if (settled) return settled;
        // One of OUR checkouts (it carries the payment form our routes attach)
        // that has no payment row yet: Stripe does not deliver events in order,
        // so the refund or dispute overtook checkout.session.completed. Ask for
        // a redelivery — answering 200 here would lose the refund for good.
        if (checkoutSession.metadata?.payment_submission_id && checkoutSession.payment_status === "paid") {
          throw new PaymentRecordError(`payment for checkout session ${checkoutSession.id} is not recorded yet`);
        }
        return null;
      }

      // No session and no invoice on the event (newer API versions drop
      // charge.invoice): ask Stripe which invoice the payment intent paid.
      if (!invoiceId) {
        const intent = await stripe.paymentIntents.retrieve(ref.paymentIntentId);
        invoiceId = stripeId((intent as unknown as { invoice?: unknown }).invoice);
        if (invoiceId) {
          const renewal = await findSettledPayment(admin, invoiceId);
          if (renewal) return renewal;
        }
      }
    }

    // First charge of a subscription: recorded under the subscription's Checkout Session.
    if (invoiceId) {
      const invoice = await stripe.invoices.retrieve(invoiceId) as unknown as {
        subscription?: unknown;
        parent?: { subscription_details?: { subscription?: unknown } | null } | null;
      };
      const subscriptionId = stripeId(invoice.subscription) ?? stripeId(invoice.parent?.subscription_details?.subscription);
      if (subscriptionId) {
        const sessions = await stripe.checkout.sessions.list({ subscription: subscriptionId, limit: 1 });
        const sessionId = sessions.data[0]?.id;
        if (sessionId) return await findSettledPayment(admin, sessionId);
      }
    }
    return null;
  } catch (err) {
    if (err instanceof PaymentRecordError) throw err;
    // Stripe lookup failed (network, rate limit): retry rather than drop the event.
    throw new PaymentRecordError(`charge lookup failed: ${String(err)}`);
  }
}

function formatMoney(cents: number, currency: string | null | undefined) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() }).format(cents / 100);
}

/**
 * Staff-facing alert: an internal task (never shown to the member), the same
 * ClickUp push other staff tasks use, and an email to the ABCAC inbox. Every
 * step is best-effort — the corrected payment row is the record.
 */
async function alertStaff(
  admin: Admin,
  alert: { memberId: string | null; title: string; detail: string; priority: "normal" | "high"; adminPath: string },
) {
  try {
    const { error } = await admin.from("member_tasks").insert({
      member_id: alert.memberId,
      title: alert.title,
      detail: alert.detail,
      status: "open",
      priority: alert.priority,
      visible_to_member: false,
    });
    if (error) console.error("staff task for payment event skipped:", error.message);
    void pushTaskToClickUp({
      title: alert.title,
      detail: alert.detail,
      priority: alert.priority,
      adminUrl: siteUrl(alert.adminPath),
    });
    await sendEmail({
      to: siteConfig.contact.email,
      ...staffPaymentAlertEmail({ title: alert.title, detail: alert.detail, adminPath: alert.adminPath }),
    });
  } catch (err) {
    console.error("staff alert for payment event skipped:", err);
  }
}

async function notifyMemberBilling(admin: Admin, memberId: string | null, title: string, body: string, link = "/account/invoices") {
  if (!memberId) return;
  try {
    const { error } = await admin.from("notifications").insert({
      member_id: memberId,
      category: "billing",
      title,
      body,
      link,
    });
    if (error) console.error("billing notification skipped:", error.message);
  } catch (err) {
    console.error("billing notification skipped:", err);
  }
}

/** `payments.stripe_event_id` of an offline payment recorded against an invoice (src/lib/offline-payments.ts). */
const OFFLINE_INVOICE_EVENT_PREFIX = "offline:invoice:";

/**
 * The invoice(s) a payment settled — always within the paying member's own
 * invoices, never anyone else's. An invoice is tied to a payment in one of
 * these ways, depending on who marked it paid:
 *
 *   1. Paid online from the invoice itself: this webhook stamped the Stripe
 *      payment intent (`pi_…`) into `invoices.stripe_payment_intent`.
 *   2. Matched afterwards by the payment-reconciliation automation
 *      (`mark_invoice_paid`, src/lib/automation/registry.ts): the PAYMENT ROW's
 *      reference (`payments.stripe_session_id`, a `cs_…` id) was stamped into
 *      the same column.
 *   3. Through the payment's attached form: `payment_submissions.linked_record_*`
 *      names the invoice the checkout was created for (covers a paid invoice
 *      whose reference stamp is missing).
 *   4. Recorded offline against the invoice: the payment row's
 *      `stripe_event_id` is `offline:invoice:<invoice id>`.
 *
 * Every lookup is filtered by `member_id = payment.member_id`; a payment with
 * no member links to nothing.
 */
async function linkedInvoiceIds(admin: Admin, payment: SettledPayment, paymentIntentId: string | null): Promise<string[]> {
  const memberId = payment.member_id;
  if (!memberId) return [];
  const ids = new Set<string>();

  // 1 + 2: the reference stamped on the invoice.
  const references = Array.from(new Set([paymentIntentId, payment.stripe_session_id].filter((v): v is string => Boolean(v))));
  if (references.length) {
    const { data, error } = await admin.from("invoices")
      .select("id")
      .eq("member_id", memberId)
      .in("stripe_payment_intent", references);
    if (error) throw new PaymentRecordError(`invoice lookup failed: ${error.message ?? "unknown error"}`);
    for (const row of (Array.isArray(data) ? data : []) as { id?: unknown }[]) {
      if (typeof row.id === "string" && row.id) ids.add(row.id);
    }
  }

  // 3 + 4: an invoice named by the payment itself. Only a candidate id here —
  // the member filter below decides whether it may be touched.
  const named = new Set<string>();
  if (payment.payment_submission_id) {
    const { data, error } = await admin.from("payment_submissions")
      .select("linked_record_type,linked_record_id")
      .eq("id", payment.payment_submission_id)
      .maybeSingle();
    if (error) throw new PaymentRecordError(`payment form lookup failed: ${error.message ?? "unknown error"}`);
    const form = data as { linked_record_type?: string | null; linked_record_id?: string | null } | null;
    if (form?.linked_record_type === "invoices" && form.linked_record_id) named.add(form.linked_record_id);
  }
  const eventKey = String(payment.stripe_event_id ?? "");
  if (eventKey.startsWith(OFFLINE_INVOICE_EVENT_PREFIX)) {
    const invoiceId = eventKey.slice(OFFLINE_INVOICE_EVENT_PREFIX.length);
    if (invoiceId) named.add(invoiceId);
  }
  const unconfirmed = Array.from(named).filter((id) => !ids.has(id));
  if (unconfirmed.length) {
    const { data, error } = await admin.from("invoices")
      .select("id")
      .eq("member_id", memberId)
      .in("id", unconfirmed);
    if (error) throw new PaymentRecordError(`invoice lookup failed: ${error.message ?? "unknown error"}`);
    for (const row of (Array.isArray(data) ? data : []) as { id?: unknown }[]) {
      if (typeof row.id === "string" && row.id) ids.add(row.id);
    }
  }
  return Array.from(ids);
}

/**
 * Mirror a refund / dispute onto the admin-issued invoice this charge paid, if
 * any (see `linkedInvoiceIds` for how the invoice is found). The write repeats
 * the member filter, so even a wrong id could never reach another member's
 * invoice.
 */
async function updateLinkedInvoice(
  admin: Admin,
  payment: SettledPayment,
  paymentIntentId: string | null,
  patch: { status: string; refunded_cents?: number },
) {
  if (!payment.member_id) return;
  const invoiceIds = await linkedInvoiceIds(admin, payment, paymentIntentId);
  if (!invoiceIds.length) return;
  let query = admin.from("invoices").update(patch)
    .in("id", invoiceIds)
    .eq("member_id", payment.member_id);
  // Stripe reports refunds cumulatively; never let a late event lower the figure.
  if (typeof patch.refunded_cents === "number") query = query.lt("refunded_cents", patch.refunded_cents);
  const { error } = await query;
  if (error) throw new PaymentRecordError(`invoice update failed: ${error.message ?? "unknown error"}`);
}

/**
 * charge.refunded — full or partial. `amount_refunded` is the running total for
 * the charge, so the handler is idempotent by value: a redelivered (or older)
 * event carries a total the row already has and changes nothing.
 */
async function handleChargeRefunded(admin: Admin, event: Stripe.Event) {
  const charge = event.data.object as Stripe.Charge;
  const paymentIntentId = stripeId(charge.payment_intent);
  const payment = await findPaymentForCharge(admin, {
    paymentIntentId,
    invoiceId: stripeId((charge as unknown as { invoice?: unknown }).invoice),
  });
  if (!payment) {
    console.warn("charge.refunded for a charge with no recorded payment — ignored", charge.id);
    return;
  }

  const refundedCents = charge.amount_refunded ?? 0;
  if (refundedCents <= (payment.refunded_cents ?? 0)) return; // already recorded

  const chargedCents = charge.amount ?? payment.amount_cents ?? 0;
  const fullyRefunded = charge.refunded === true || refundedCents >= chargedCents;
  const refundStatus = fullyRefunded ? "refunded" : "partially_refunded";
  // A dispute outranks a refund: keep the dispute status, still record the amount.
  const status = DISPUTE_STATUSES.includes(payment.status ?? "") ? String(payment.status) : refundStatus;

  // Invoice first (re-runnable), then the payment row, which is the idempotency
  // point: if anything before it fails the retry starts again from the top.
  await updateLinkedInvoice(admin, payment, paymentIntentId, { status, refunded_cents: refundedCents });

  const { data: changed, error } = await admin.from("payments")
    .update({ status, refunded_cents: refundedCents })
    .eq("id", payment.id)
    .lt("refunded_cents", refundedCents)
    .select("id");
  if (error) throw new PaymentRecordError(`payment refund update failed: ${error.message ?? "unknown error"}`);
  if (!changed || changed.length === 0) return; // a concurrent delivery got there first

  if (fullyRefunded && payment.payment_submission_id) {
    try {
      await admin.from("payment_submissions").update({ status: "refunded" }).eq("id", payment.payment_submission_id);
    } catch (err) {
      console.error("payment submission refund mark skipped:", err);
    }
  }

  const productName = payment.product_name || "ABCAC payment";
  const refunded = formatMoney(refundedCents, payment.currency ?? charge.currency);
  const charged = formatMoney(chargedCents, payment.currency ?? charge.currency);
  await alertStaff(admin, {
    memberId: payment.member_id,
    title: `${fullyRefunded ? "Refund" : "Partial refund"} recorded: ${productName}`,
    detail: `Stripe refunded ${refunded} of ${charged} for "${productName}" (Stripe reference ${payment.stripe_session_id ?? charge.id}). The payment now shows as ${status.replace(/_/g, " ")} in Finance. Nothing else was changed: review whether the related application, credential or registration needs follow-up.`,
    priority: "normal",
    adminPath: `/admin/finance/payments/${payment.id}`,
  });
  await notifyMemberBilling(
    admin,
    payment.member_id,
    fullyRefunded ? "Refund issued" : "Partial refund issued",
    `ABCAC refunded ${refunded} for ${productName}. It can take 5 to 10 business days to appear on your statement.`,
  );
}

/**
 * charge.dispute.created / charge.dispute.closed — a cardholder chargeback.
 * Opened: the payment reads "disputed". Closed and lost: "dispute_lost". Closed
 * in ABCAC's favour: back to what it was (paid, or its refund status).
 */
async function handleChargeDispute(admin: Admin, event: Stripe.Event) {
  const dispute = event.data.object as Stripe.Dispute;
  let paymentIntentId = stripeId(dispute.payment_intent);
  let invoiceId: string | null = null;
  const chargeId = stripeId(dispute.charge);
  if (!paymentIntentId && chargeId) {
    try {
      const charge = await stripe.charges.retrieve(chargeId);
      paymentIntentId = stripeId(charge.payment_intent);
      invoiceId = stripeId((charge as unknown as { invoice?: unknown }).invoice);
    } catch (err) {
      throw new PaymentRecordError(`dispute charge lookup failed: ${String(err)}`);
    }
  }
  const payment = await findPaymentForCharge(admin, { paymentIntentId, invoiceId });
  if (!payment) {
    console.warn(`${event.type} for a charge with no recorded payment — ignored`, dispute.id);
    return;
  }

  const current = payment.status ?? "";
  let next: string;
  if (event.type === "charge.dispute.created") {
    if (current === "dispute_lost") return; // the close already arrived
    next = "disputed";
  } else if (dispute.status === "lost") {
    next = "dispute_lost";
  } else if (dispute.status === "won" || dispute.status === "warning_closed") {
    if (current !== "disputed") return; // nothing to restore
    const refundedCents = payment.refunded_cents ?? 0;
    next = refundedCents <= 0 ? "paid" : refundedCents >= (payment.amount_cents ?? 0) ? "refunded" : "partially_refunded";
  } else {
    return; // closed with a status that does not settle the dispute
  }
  if (next === current) return; // already recorded

  await updateLinkedInvoice(admin, payment, paymentIntentId, { status: next });

  // Compare-and-set on the status we read, so a redelivery cannot alert twice.
  const { data: changed, error } = await admin.from("payments")
    .update({ status: next })
    .eq("id", payment.id)
    .eq("status", current)
    .select("id");
  if (error) throw new PaymentRecordError(`payment dispute update failed: ${error.message ?? "unknown error"}`);
  if (!changed || changed.length === 0) return;

  const productName = payment.product_name || "ABCAC payment";
  const amount = formatMoney(dispute.amount ?? payment.amount_cents ?? 0, payment.currency ?? dispute.currency);
  const reference = `Stripe dispute ${dispute.id}, payment reference ${payment.stripe_session_id ?? chargeId ?? "unknown"}`;
  if (next === "disputed") {
    const dueBy = dispute.evidence_details?.due_by
      ? new Date(dispute.evidence_details.due_by * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })
      : null;
    await alertStaff(admin, {
      memberId: payment.member_id,
      title: `Payment disputed: ${productName}`,
      detail: `The cardholder's bank opened a dispute (chargeback) for ${amount} on "${productName}". Reason given: ${dispute.reason || "not stated"}. ${dueBy ? `Evidence is due in the Stripe dashboard by ${dueBy}. ` : "Respond in the Stripe dashboard before the evidence deadline. "}${reference}. Nothing was changed on the member's record.`,
      priority: "high",
      adminPath: `/admin/finance/payments/${payment.id}`,
    });
  } else {
    await alertStaff(admin, {
      memberId: payment.member_id,
      title: `Dispute ${next === "dispute_lost" ? "lost" : "closed in ABCAC's favour"}: ${productName}`,
      detail: next === "dispute_lost"
        ? `The dispute for ${amount} on "${productName}" was decided for the cardholder and the funds were returned to them. ${reference}. Nothing was changed on the member's record: review whether the related application, credential or registration needs follow-up.`
        : `The dispute for ${amount} on "${productName}" was closed in ABCAC's favour. The payment shows as ${next.replace(/_/g, " ")} again. ${reference}.`,
      priority: next === "dispute_lost" ? "high" : "normal",
      adminPath: `/admin/finance/payments/${payment.id}`,
    });
  }
}

// ── Subscription lifecycle (annual CEU-provider fee) ─────────────────────────
//
// There is no subscriptions table: a subscription is the `payments` rows its
// charges produced. Its end, and a declined renewal, are recorded the same way
// — a row keyed by stripe_event_id, so UNIQUE(stripe_event_id) is the
// idempotency point exactly as it is for a payment. Neither status is "paid",
// so revenue totals and the paid-payment automations never count these rows.

/** Member who owns a Stripe customer: the stored customer id, else our own subscription metadata. */
async function resolveSubscriptionMember(admin: Admin, customer: unknown, metadataMemberId?: string | null): Promise<string | null> {
  const customerId = stripeId(customer);
  if (customerId) {
    const { data, error } = await admin.from("profiles").select("id").eq("stripe_customer_id", customerId).maybeSingle();
    if (error) throw new PaymentRecordError(`profile lookup failed: ${error.message ?? "unknown error"}`);
    if (data?.id) return data.id as string;
  }
  if (metadataMemberId) {
    const { data, error } = await admin.from("profiles").select("id").eq("id", metadataMemberId).maybeSingle();
    if (error) throw new PaymentRecordError(`profile lookup failed: ${error.message ?? "unknown error"}`);
    if (data?.id) return data.id as string;
  }
  return null;
}

async function handleSubscriptionDeleted(admin: Admin, event: Stripe.Event): Promise<"recorded" | "duplicate" | "ignored"> {
  const subscription = event.data.object as Stripe.Subscription;
  const meta = subscription.metadata ?? {};
  const memberId = await resolveSubscriptionMember(admin, subscription.customer, meta.member_id);
  if (!memberId) {
    console.warn("customer.subscription.deleted for an unknown customer — ignored", subscription.id);
    return "ignored";
  }

  const productName = meta.product_name || "Subscription";
  const recorded = await writePayment(admin, {
    member_id: memberId,
    payment_submission_id: meta.payment_submission_id || null,
    stripe_session_id: subscription.id,
    stripe_event_id: event.id,
    slug: meta.slug ?? "",
    product_name: productName,
    amount_cents: 0,
    currency: subscription.currency ?? "usd",
    mode: "subscription",
    credential_level: null,
    exam_mode: null,
    status: "subscription_cancelled",
  });
  if (recorded === "duplicate") return "duplicate";

  const reason = subscription.cancellation_details?.reason;
  const why = reason === "payment_failed"
    ? "Stripe ended it after the renewal charge kept failing."
    : reason === "payment_disputed"
      ? "Stripe ended it because a payment was disputed."
      : "It was cancelled by the member in the billing portal or by staff in Stripe.";
  await alertStaff(admin, {
    memberId,
    title: `Subscription ended: ${productName}`,
    detail: `The recurring subscription for "${productName}" has ended and will not renew (Stripe subscription ${subscription.id}). ${why} Nothing was changed on the member's record: review their approved-provider standing.`,
    priority: "high",
    adminPath: `/admin/members/${memberId}`,
  });
  await notifyMemberBilling(
    admin,
    memberId,
    "Subscription ended",
    `Your recurring payment for ${productName} has ended and will not renew. Contact ABCAC if this was not intended.`,
  );
  return "recorded";
}

/**
 * invoice.payment_failed — a subscription renewal charge was declined. Stripe
 * retries the same invoice several times; the first failure is recorded and the
 * later attempts are skipped so staff get one task per missed renewal.
 */
async function handleInvoicePaymentFailed(admin: Admin, event: Stripe.Event): Promise<"recorded" | "duplicate" | "ignored"> {
  const invoice = event.data.object as Stripe.Invoice;
  const billingReason = String(invoice.billing_reason ?? "");
  // Only renewals. The first invoice of a subscription fails inside Checkout,
  // where the member sees the decline and no payment was ever recorded.
  if (!billingReason.startsWith("subscription") || billingReason === "subscription_create") return "ignored";
  if (!invoice.id) return "ignored";

  const invoiceWithMetadata = invoice as Stripe.Invoice & {
    subscription_details?: { metadata?: Record<string, string> | null } | null;
    parent?: { subscription_details?: { metadata?: Record<string, string> | null } | null } | null;
  };
  const meta = invoiceWithMetadata.subscription_details?.metadata
    ?? invoiceWithMetadata.parent?.subscription_details?.metadata
    ?? {};
  const memberId = await resolveSubscriptionMember(admin, invoice.customer, meta.member_id);
  if (!memberId) {
    console.warn("invoice.payment_failed for an unknown customer — ignored", invoice.id);
    return "ignored";
  }

  const { data: earlier, error: earlierError } = await admin.from("payments")
    .select("id")
    .eq("stripe_session_id", invoice.id)
    .eq("status", "failed")
    .limit(1)
    .maybeSingle();
  if (earlierError) throw new PaymentRecordError(`payments lookup failed: ${earlierError.message ?? "unknown error"}`);
  if (earlier) return "duplicate";

  const productName = meta.product_name || invoice.lines?.data?.[0]?.description || "Subscription renewal";
  const amountCents = invoice.amount_due ?? 0;
  const recorded = await writePayment(admin, {
    member_id: memberId,
    payment_submission_id: meta.payment_submission_id || null,
    stripe_session_id: invoice.id,
    stripe_event_id: event.id,
    slug: meta.slug ?? "",
    product_name: productName,
    amount_cents: amountCents,
    currency: invoice.currency ?? "usd",
    mode: "subscription",
    credential_level: null,
    exam_mode: null,
    status: "failed",
  });
  if (recorded === "duplicate") return "duplicate";

  const amount = formatMoney(amountCents, invoice.currency);
  await alertStaff(admin, {
    memberId,
    title: `Renewal payment failed: ${productName}`,
    detail: `The renewal charge of ${amount} for "${productName}" was declined (Stripe invoice ${invoice.id}). Stripe will retry automatically and the member has been asked to update their card. Nothing was changed on the member's record.`,
    priority: "normal",
    adminPath: `/admin/members/${memberId}`,
  });
  await notifyMemberBilling(
    admin,
    memberId,
    "Renewal payment failed",
    `We could not charge your card ${amount} for ${productName}. Open Invoices & Receipts and choose "Manage billing" to update your card.`,
  );
  return "recorded";
}

interface PaymentRow {
  member_id: string | null;
  payment_submission_id: string | null;
  stripe_session_id: string;
  stripe_event_id: string;
  slug: string;
  product_name: string;
  amount_cents: number;
  currency: string;
  mode: "payment" | "subscription";
  credential_level: string | null;
  exam_mode: string | null;
  application_id?: string | null;
  status: string;
}

/**
 * Insert the payment row. Returns "duplicate" when UNIQUE(stripe_event_id)
 * rejects a redelivered event; throws PaymentRecordError on any other failure so
 * the route can answer 5xx and Stripe retries.
 */
async function writePayment(admin: Admin, row: PaymentRow): Promise<"ok" | "duplicate"> {
  const { error } = await admin.from("payments").insert(row);
  if (!error) return "ok";
  const code = (error as { code?: string }).code;
  if (code === "23505" || /duplicate key|unique/i.test(error.message ?? "")) return "duplicate";
  throw new PaymentRecordError(error.message ?? "payments insert failed");
}

interface PaymentSubmission {
  id: string;
  form_type: string;
  linked_record_type: string | null;
  linked_record_id: string | null;
  payer_first_name: string;
  payer_last_name: string;
  payer_email: string;
  payer_phone: string;
  reference_number: string | null;
  notes: string | null;
}

async function getPaymentSubmission(admin: Admin, id?: string | null): Promise<PaymentSubmission | null> {
  if (!id) return null;
  try {
    const { data } = await admin.from("payment_submissions")
      .select("id,form_type,linked_record_type,linked_record_id,payer_first_name,payer_last_name,payer_email,payer_phone,reference_number,notes")
      .eq("id", id)
      .maybeSingle();
    return (data as PaymentSubmission | null) ?? null;
  } catch (err) {
    console.error("payment submission lookup skipped:", err);
    return null;
  }
}

async function markPaymentSubmissionPaid(
  admin: Admin,
  id: string | undefined,
  payment: { stripeSessionId: string; amountCents: number; currency: string },
  onNotMarked?: () => Promise<void>,
): Promise<PaymentSubmission | null> {
  if (!id) return null;
  const result = await followUp("payment submission mark-paid", () =>
    admin.from("payment_submissions").update({
      status: "paid",
      stripe_session_id: payment.stripeSessionId,
      amount_cents: payment.amountCents,
      currency: payment.currency,
      paid_at: new Date().toISOString(),
    }).eq("id", id).select("id"));
  if (result !== "updated" && onNotMarked) await onNotMarked();
  return getPaymentSubmission(admin, id);
}

async function sendPaymentEmails(
  admin: Admin,
  payment: {
    memberId: string | null;
    paymentSubmission: PaymentSubmission | null;
    productName: string;
    amountCents: number;
    currency: string;
    stripeReference: string;
  },
) {
  let member: { email?: string | null; first_name?: string | null } | null = null;
  if (payment.memberId) {
    try {
      const { data } = await admin.from("profiles").select("email,first_name").eq("id", payment.memberId).maybeSingle();
      member = data;
    } catch (err) {
      console.error("payment member lookup skipped:", err);
    }
  }

  const payerEmail = payment.paymentSubmission?.payer_email || member?.email || null;
  const payerFirstName = payment.paymentSubmission?.payer_first_name || member?.first_name || "";
  const amount = formatMoney(payment.amountCents, payment.currency);

  // Receipt to the payer. No portal link: the payer may not have an account.
  if (payerEmail) {
    await sendEmail({
      to: payerEmail,
      ...paymentReceiptEmail({ firstName: payerFirstName, productName: payment.productName, amount }),
    });
  }

  const submission = payment.paymentSubmission;
  await sendEmail({
    to: siteConfig.contact.email,
    ...staffPaymentReceivedEmail({
      payer: (submission ? `${submission.payer_first_name} ${submission.payer_last_name}`.trim() : "") || payerEmail || "Unknown",
      productName: payment.productName,
      amount,
      formType: submission?.form_type ?? null,
      processorReference: payment.stripeReference,
      hasForm: Boolean(submission),
    }),
  });
}
