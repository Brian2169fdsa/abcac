import { NextResponse } from "next/server";
import { paymentsEnabled } from "@/lib/feature-flags";
import { requestOrigin } from "@/lib/request-origin";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { getProductBySlug, getPriceId } from "@/lib/catalog";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { TESTING_PRODUCT_BY_MODE, isTestingMode } from "@/lib/testing-requests";
import { normalizePaymentIntake, type PaymentIntakeInput } from "@/lib/payment-submissions";
import {
  applicationTypeForProduct,
  productRequiresApplication,
  productRequiresDedicatedWorkflow,
  productRequiresHeldCertification,
} from "@/lib/portal-routing";
import { sessionStampTarget } from "@/lib/payment-linkage";
import { reportStampFailure } from "@/lib/checkout-stamp-log";
import {
  attachSessionToReservation,
  releaseCheckoutReservation,
  reservationExpiryFromStripe,
  reserveCheckoutRecord,
  stripeSessionExpiresAt,
} from "@/lib/checkout-reservation";

export const runtime = "nodejs";

/**
 * Metadata keys the Stripe webhook treats as authoritative. The server sets
 * these from verified, member-owned records; clients can never supply them.
 */
const RESERVED_METADATA_KEYS = new Set([
  "payment_type",
  "payment_submission_id",
  "form_type",
  "linked_record_type",
  "linked_record_id",
  "invoice_id",
  "reciprocity_request_id",
  "testing_request_id",
  "sync_application_id",
  "application_id",
  "exam_code",
  "member_id",
  "slug",
  "product_name",
  "credential_level",
  "exam_mode",
  "sync_months",
  "portal_return_path",
]);

/**
 * Has this member already PAID for this exact workflow record?
 *
 * Settled checkouts land in `payment_submissions` with status "paid" (the
 * Stripe webhook's markPaymentSubmissionPaid), keyed by the
 * linked_record_type / linked_record_id pair this route writes below. A paid
 * row for the same pair means a second Checkout session would be a second
 * charge for the same thing.
 *
 * Deliberately keyed on the LINKED RECORD, never on the product slug, so the
 * legitimately repeatable purchases stay repeatable: printed certificate copies
 * and other ad-hoc catalog items carry no linked record at all and never reach
 * this check, while a further CEU workshop endorsement or a renewal in a later
 * cycle is filed as a NEW applications row, i.e. a new linked_record_id. Only
 * the flows that settle one record exactly once — exam pre-registration,
 * reciprocity transfer, certification sync, application packet fee — call this.
 *
 * The exam seat was the one such flow that did NOT, relying only on the
 * request's `status = 'awaiting_payment'`. That status is written by the
 * webhook, so between paying and the webhook landing the request still reads
 * payable and a second Checkout session could be opened and paid — the most
 * expensive double charge in the catalog ($225-$425). Migration 074 is the
 * DB-level backstop for the same window.
 *
 * Fails OPEN on a query error: a Supabase hiccup must not block a member who
 * has genuinely not paid yet. The duplicate is a billing annoyance; a hard
 * block on the happy path is a support ticket.
 */
async function hasPaidSubmissionForRecord(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  memberId: string,
  linkedRecordType: string,
  linkedRecordId: string,
): Promise<boolean> {
  try {
    const { data } = await admin
      .from("payment_submissions")
      .select("id")
      .eq("member_id", memberId)
      .eq("linked_record_type", linkedRecordType)
      .eq("linked_record_id", linkedRecordId)
      .eq("status", "paid")
      .limit(1);
    if (Array.isArray(data)) return data.length > 0;
    return Boolean(data);
  } catch {
    return false;
  }
}

/**
 * Catalog items that only make sense for a member who already holds an ABCAC
 * credential, and so must be refused at the API when they do not.
 *
 * The portal page gates the printed-certificate fee server-side already, but
 * the page is not the only way in: a hand-crafted POST to this route could pay
 * the $25 printing fee with no certificate on file to print, leaving staff a
 * paid order they cannot fulfil and a refund to issue by hand.
 *
 * The rule itself is `productRequiresHeldCertification` in
 * src/lib/portal-routing.ts, which the portal Payments page reads to decide
 * whether to render the item at all. Both read that one function, so hiding a
 * product on the page and refusing it at Checkout can never disagree, and the
 * slug is named in exactly one place (PRINT_PRODUCT_SLUG).
 */

/**
 * Does this member have an ABCAC certification on file?
 *
 * Deliberately ANY certification row, not only an `active` one: reprinting the
 * certificate for a credential that has lapsed is a legitimate request, while a
 * member who has never been certified has nothing to print. Fails OPEN on a
 * query error for the same reason the duplicate guard does — a Supabase hiccup
 * must not block a member who is entitled to buy.
 */
async function holdsAnyCertification(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  memberId: string,
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from("certifications")
      .select("id")
      .eq("member_id", memberId)
      .limit(1);
    if (error) return true;
    if (Array.isArray(data)) return data.length > 0;
    return Boolean(data);
  } catch {
    return true;
  }
}

export async function POST(req: Request) {
  if (!paymentsEnabled) return NextResponse.json({ error: "payments_paused" }, { status: 503 });
  if (!isStripeConfigured) return NextResponse.json({ error: "payments_not_configured" }, { status: 503 });

  let parsed: {
    slug?: string;
    credentialLevel?: string;
    examMode?: string;
    quantity?: number;
    reciprocityRequestId?: string;
    testingRequestId?: string;
    syncApplicationId?: string;
    applicationId?: string;
    paymentForm?: PaymentIntakeInput;
    metadata?: Record<string, unknown>;
  };
  try { parsed = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const supabase = createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  let memberId: string | null = null;
  let authEmail: string | undefined;
  let existingStripeCustomerId: string | null = null;
  let profile: any = null;
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      memberId = user.id;
      authEmail = user.email ?? undefined;
      const { data } = await supabase.from("profiles").select("stripe_customer_id,first_name,last_name,email,phone").eq("id", user.id).maybeSingle();
      profile = data;
      existingStripeCustomerId = data?.stripe_customer_id ?? null;
    }
  } catch { /* fall through to the explicit authentication check below */ }

  // All payments happen inside the member portal — checkout requires a signed-in
  // member so every charge is attributed to an account they can manage it from.
  if (!memberId) return NextResponse.json({ error: "authentication_required" }, { status: 401 });

  let slug = parsed.slug;
  let credentialLevel = parsed.credentialLevel;
  let examMode = parsed.examMode;
  let formType = "general_payment";
  let linkedRecordType: string | null = null;
  let linkedRecordId: string | null = null;
  let formPayload: Record<string, unknown> = {};
  let testingRequest: any = null;
  let intake = normalizePaymentIntake(parsed.paymentForm);

  if (!parsed.testingRequestId && (typeof slug !== "string" || !slug)) {
    return NextResponse.json({ error: "missing_slug" }, { status: 400 });
  }

  if (parsed.testingRequestId) {
    if (!memberId) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
    const { data } = await supabase.from("testing_requests")
      .select("id,member_id,exam_code,testing_mode,seeks_abcac_credential,credential_level,status,purchaser_first_name,purchaser_last_name,purchaser_email,purchaser_phone,tester_first_name,tester_last_name,tester_email")
      .eq("id", parsed.testingRequestId).eq("member_id", memberId).maybeSingle();
    if (!data) return NextResponse.json({ error: "testing_request_not_found" }, { status: 404 });
    if (data.status !== "awaiting_payment") return NextResponse.json({ error: "testing_request_not_payable" }, { status: 409 });
    // One exam seat, one exam fee. The status check above is written by the
    // webhook; this reads the settled intake row, which is written in the same
    // transaction as the money, so a request already paid for cannot start a
    // second session even before the webhook has moved its status.
    if (await hasPaidSubmissionForRecord(admin, memberId, "testing_requests", data.id)) {
      return NextResponse.json({ error: "already_paid" }, { status: 409 });
    }
    if (!isTestingMode(data.testing_mode)) return NextResponse.json({ error: "invalid_testing_mode" }, { status: 400 });
    testingRequest = data;
    slug = TESTING_PRODUCT_BY_MODE[data.testing_mode];
    credentialLevel = data.credential_level ?? data.exam_code;
    examMode = data.testing_mode;
    formType = "testing_preregistration";
    linkedRecordType = "testing_requests";
    linkedRecordId = data.id;
    intake = normalizePaymentIntake({ firstName: data.purchaser_first_name, lastName: data.purchaser_last_name, email: data.purchaser_email, phone: data.purchaser_phone });
    formPayload = { examCode: data.exam_code, testerName: `${data.tester_first_name} ${data.tester_last_name}`, testerEmail: data.tester_email };
  } else if (parsed.reciprocityRequestId) {
    if (!memberId) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
    const { data } = await supabase.from("reciprocity_requests").select("id,member_id,direction,credential,destination,status,payment_status").eq("id", parsed.reciprocityRequestId).eq("member_id", memberId).maybeSingle();
    if (!data) return NextResponse.json({ error: "reciprocity_request_not_found" }, { status: 404 });
    // One IC&RC transfer request, one $150 fee. The request's own payment_status
    // (set by the webhook) and a settled payment_submission both mean paid.
    if (data.payment_status === "paid") {
      return NextResponse.json({ error: "already_paid" }, { status: 409 });
    }
    if (await hasPaidSubmissionForRecord(admin, memberId, "reciprocity_requests", data.id)) {
      return NextResponse.json({ error: "already_paid" }, { status: 409 });
    }
    slug = "icrc-reciprocity-transfer";
    formType = "reciprocity_request";
    linkedRecordType = "reciprocity_requests";
    linkedRecordId = data.id;
    intake = normalizePaymentIntake({
      firstName: profile?.first_name,
      lastName: profile?.last_name,
      email: profile?.email ?? authEmail,
      phone: profile?.phone,
    }) ?? intake;
    formPayload = { direction: data.direction, credential: data.credential, destination: data.destination };
  } else {
    const syncApplicationId = parsed.syncApplicationId || (typeof parsed.metadata?.sync_application_id === "string" ? parsed.metadata.sync_application_id : undefined);
    if (syncApplicationId && slug !== "certification-sync") {
      return NextResponse.json({ error: "invalid_sync_product" }, { status: 400 });
    }
    if (slug === "certification-sync" && syncApplicationId) {
      if (!memberId) return NextResponse.json({ error: "authentication_required" }, { status: 401 });
      const { data } = await supabase.from("applications").select("id,member_id,app_type,cert_type,status,member_notes").eq("id", syncApplicationId).eq("member_id", memberId).eq("app_type", "cert_sync").maybeSingle();
      if (!data) return NextResponse.json({ error: "sync_request_not_found" }, { status: 404 });
      // One cert-sync request, one sync purchase. A member who needs more
      // months files a new sync request rather than re-paying this one.
      if (await hasPaidSubmissionForRecord(admin, memberId, "applications", data.id)) {
        return NextResponse.json({ error: "already_paid" }, { status: 409 });
      }
      formType = "certification_sync";
      linkedRecordType = "applications";
      linkedRecordId = data.id;
      let details: Record<string, unknown> = {};
      try { details = JSON.parse(data.member_notes || "{}"); } catch { /* keep verified application summary only */ }
      const fullName = String(details.fullName || "").trim().split(/\s+/);
      intake = normalizePaymentIntake({
        firstName: profile?.first_name || fullName[0],
        lastName: profile?.last_name || fullName.slice(1).join(" "),
        email: profile?.email ?? authEmail,
        phone: profile?.phone || String(details.phone || ""),
      }) ?? intake;
      formPayload = { applicationId: data.id, certType: data.cert_type, request: details };
    } else if (parsed.applicationId) {
      // Application-packet fee (initial certification, renewal, CEU workshop):
      // link the charge to the member's application so admin review shows a
      // fee-paid indicator and the webhook can advance the application.
      const { data } = await supabase.from("applications").select("id,app_type,cert_type,status")
        .eq("id", parsed.applicationId).eq("member_id", memberId).maybeSingle();
      if (!data) return NextResponse.json({ error: "application_not_found" }, { status: 404 });
      // One application packet, one packet fee. A renewal in a later cycle or a
      // further CEU workshop is a NEW applications row, so it is not blocked
      // here — only re-paying the fee for THIS application is.
      if (await hasPaidSubmissionForRecord(admin, memberId, "applications", data.id)) {
        return NextResponse.json({ error: "already_paid" }, { status: 409 });
      }
      formType = "application_fee";
      linkedRecordType = "applications";
      linkedRecordId = data.id;
      formPayload = { applicationId: data.id, appType: data.app_type, certType: data.cert_type, status: data.status };
    }
  }

  // Members with a complete profile don't need to retype payer details.
  if (!intake && profile) {
    intake = normalizePaymentIntake({
      firstName: profile.first_name,
      lastName: profile.last_name,
      email: profile.email ?? authEmail,
      phone: profile.phone,
    });
  }
  if (!intake) return NextResponse.json({ error: "payment_form_required" }, { status: 400 });
  if (typeof slug !== "string" || !slug) return NextResponse.json({ error: "missing_slug" }, { status: 400 });
  const product = getProductBySlug(slug);
  if (!product) return NextResponse.json({ error: "product_not_found" }, { status: 404 });

  const dedicatedWorkflow = productRequiresDedicatedWorkflow(product.slug);
  const hasDedicatedRecord =
    (product.slug === "certification-sync" && formType === "certification_sync") ||
    (product.slug === "icrc-reciprocity-transfer" && formType === "reciprocity_request") ||
    (product.slug.startsWith("testing-for-licensure") && formType === "testing_preregistration");
  if (dedicatedWorkflow && !hasDedicatedRecord) {
    return NextResponse.json(
      { error: "workflow_required", workflow: dedicatedWorkflow },
      { status: 409 },
    );
  }

  // A credential-dependent item (the printed certificate copy) needs a
  // certificate to print. The portal page hides it; this refuses it.
  if (productRequiresHeldCertification(product.slug) && !(await holdsAnyCertification(admin, memberId))) {
    return NextResponse.json({ error: "certification_required" }, { status: 409 });
  }

  if (productRequiresApplication(product.slug)) {
    if (formType !== "application_fee" || linkedRecordType !== "applications" || !linkedRecordId) {
      return NextResponse.json({ error: "application_required" }, { status: 409 });
    }
    const expectedType = applicationTypeForProduct(product.slug);
    if (formPayload.appType !== expectedType) {
      return NextResponse.json({ error: "application_type_mismatch" }, { status: 409 });
    }
    if (!["submitted", "under_review"].includes(String(formPayload.status ?? ""))) {
      return NextResponse.json({ error: "application_not_payable" }, { status: 409 });
    }
  }

  const priceId = getPriceId(slug);
  if (!priceId) return NextResponse.json({ error: "price_not_found" }, { status: 503 });

  const checkoutQuantity = slug === "certification-sync"
    ? Number.isInteger(parsed.quantity) && parsed.quantity! >= 1 && parsed.quantity! <= 120 ? parsed.quantity! : 1
    : 1;
  const lineItems = [{ price: priceId, quantity: checkoutQuantity }];
  if (testingRequest?.seeks_abcac_credential) {
    const certificationPriceId = getPriceId("certification-certification-only-fee-already-passed-icrc-exam");
    if (!certificationPriceId) return NextResponse.json({ error: "certification_price_not_found" }, { status: 503 });
    lineItems.push({ price: certificationPriceId, quantity: 1 });
  }

  // ── One payable Checkout session per workflow record ──────────────────────
  //
  // `hasPaidSubmissionForRecord` above is read-then-create: two requests in the
  // same instant both read "nothing paid yet". Postgres decides instead — the
  // UNIQUE index in migration 075 — and it decides BEFORE Stripe is called, so
  // the second request never opens a session rather than being caught after
  // the money is taken (which is all 056 and 074 can do, since they only
  // constrain `status = 'paid'`).
  //
  // A member is never blocked by this: a live reservation hands back the
  // Checkout URL it is holding, so a double click or a second tab lands in the
  // SAME session. See src/lib/checkout-reservation.ts for the expiry, which
  // needs nothing to run it, and for why an unapplied 075 simply means
  // checkout behaves exactly as it does today.
  const reservable = Boolean(linkedRecordType && linkedRecordId);
  let reservationId: string | null = null;
  if (reservable) {
    const reservation = await reserveCheckoutRecord(admin, {
      memberId,
      formType,
      linkedRecordType: linkedRecordType!,
      linkedRecordId: linkedRecordId!,
    });
    if (reservation.kind === "held") {
      // Not an error: this is the session the member already has open.
      return NextResponse.json({ url: reservation.checkoutUrl });
    }
    if (reservation.kind === "busy") {
      return NextResponse.json({ error: "checkout_in_progress" }, { status: 409 });
    }
    if (reservation.kind === "reserved") reservationId = reservation.reservationId;
  }

  const { data: paymentSubmission, error: submissionError } = await admin.from("payment_submissions").insert({
    member_id: memberId,
    form_type: formType,
    linked_record_type: linkedRecordType,
    linked_record_id: linkedRecordId,
    product_slug: product.slug,
    product_name: testingRequest ? `IC&RC ${testingRequest.exam_code} exam pre-registration` : product.name,
    payer_first_name: intake.firstName,
    payer_last_name: intake.lastName,
    payer_email: intake.email,
    payer_phone: intake.phone,
    credential_level: credentialLevel || null,
    exam_mode: examMode || null,
    reference_number: intake.referenceNumber,
    notes: intake.notes,
    form_payload: formPayload,
  }).select("id").single();
  if (submissionError || !paymentSubmission?.id) {
    // Nothing was charged and no session exists: give the record straight back
    // rather than making the member wait out the reservation.
    await releaseCheckoutReservation(admin, { reservationId });
    return NextResponse.json({ error: "payment_form_save_failed" }, { status: 500 });
  }

  // Caller-supplied metadata is informational only. Any key the webhook uses to
  // decide WHAT a payment settles (invoice ids, request ids, payment_type…) is
  // reserved and set exclusively by the server below — otherwise a member could
  // buy a $25 item and have the webhook mark an unrelated record paid.
  const forwardedMetadata: Record<string, string> = {};
  if (parsed.metadata && typeof parsed.metadata === "object") {
    for (const [key, value] of Object.entries(parsed.metadata)) {
      if (value == null || RESERVED_METADATA_KEYS.has(key)) continue;
      forwardedMetadata[key] = String(value);
    }
  }
  forwardedMetadata.payment_type = "general";
  if (linkedRecordType === "reciprocity_requests") {
    forwardedMetadata.reciprocity_request_id = linkedRecordId!;
    forwardedMetadata.payment_type = "reciprocity";
  }
  if (testingRequest) {
    forwardedMetadata.testing_request_id = testingRequest.id;
    forwardedMetadata.payment_type = "testing";
    forwardedMetadata.exam_code = testingRequest.exam_code;
  }
  if (formType === "certification_sync") {
    forwardedMetadata.payment_type = "cert_sync";
    forwardedMetadata.sync_application_id = linkedRecordId!;
  }
  if (formType === "application_fee") {
    forwardedMetadata.payment_type = "application_fee";
    forwardedMetadata.application_id = linkedRecordId!;
  }

  const productName = testingRequest ? `IC&RC ${testingRequest.exam_code} exam pre-registration` : product.name;
  const checkoutMetadata: Record<string, string> = {
    ...forwardedMetadata,
    payment_submission_id: paymentSubmission.id,
    form_type: formType,
    linked_record_type: linkedRecordType ?? "",
    linked_record_id: linkedRecordId ?? "",
    slug: product.slug,
    product_name: productName,
    credential_level: credentialLevel ?? "",
    exam_mode: examMode ?? "",
    sync_months: slug === "certification-sync" ? String(checkoutQuantity) : "",
    member_id: memberId ?? "",
    ceu_note: product.category === "CEU Endorsement" ? "Submit materials to abcac@abcac.org (4-week review)" : "",
  };

  const siteUrl = requestOrigin(req);
  const portalReturnPath =
    formType === "testing_preregistration"
      ? "/account/testing"
      : formType === "certification_sync"
        ? "/account/certification-sync"
        : formType === "reciprocity_request"
          ? "/account/requests"
          : formType === "application_fee"
            ? "/account/applications"
            : "/account/payments";
  checkoutMetadata.portal_return_path = portalReturnPath;
  try {
    const session = await stripe.checkout.sessions.create({
      mode: product.mode,
      line_items: lineItems,
      success_url: `${siteUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}${portalReturnPath}`,
      ...(existingStripeCustomerId
        ? { customer: existingStripeCustomerId }
        // Guest one-time checkout does not create a Stripe Customer object by
        // default, which would leave stripe_customer_id permanently unset and
        // break the Billing Portal link (/api/stripe/portal) for a member
        // whose only charges were one-time payments. Subscription mode always
        // creates a customer on its own and rejects this param, so it's only
        // needed for "payment" mode.
        : { customer_email: intake.email, ...(product.mode === "payment" ? { customer_creation: "always" as const } : {}) }),
      ...(memberId ? { client_reference_id: memberId } : {}),
      metadata: checkoutMetadata,
      // A reserved record's session gets Stripe's MINIMUM lifetime (30
      // minutes), because the reservation lives exactly as long as the session
      // it protects: any longer and a member whose session is already dead
      // would still be holding the record. Unreserved purchases (printed
      // copies, the annual provider subscription) keep Stripe's 24h default —
      // there is no record for them to hold.
      ...(reservationId ? { expires_at: stripeSessionExpiresAt() } : {}),
      ...(product.mode === "subscription" ? { subscription_data: { metadata: checkoutMetadata } } : {}),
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
    // `await` alone threw this error away. A lost `checkout_created` leaves the
    // intake row looking as though the member never opened checkout, which is
    // what the reconcile sweep reads.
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
    // Stamp the Checkout session on the WORKFLOW record itself, not only on the
    // intake row, so the admin detail page for that record shows a session id
    // the moment checkout opens. Admin → Exam Pre-Registration used to read
    // "Stripe session: —" until the webhook landed; applications and invoices
    // had nowhere to show one at all, which is the manual payment-to-paperwork
    // matching the owner's operations review calls the biggest office task.
    //
    // Chunk 12 did this for the exam request; sessionStampTarget generalises
    // the same rule to every payment type and keeps the exam request's status
    // guard (`awaiting_payment`) exactly as it was.
    //
    // Best effort on purpose: a failed stamp must never stop the member paying,
    // and the webhook re-writes the same value when it marks the record paid.
    const stamp = sessionStampTarget(formType, linkedRecordType, linkedRecordId);
    if (stamp) {
      try {
        let update = admin.from(stamp.table)
          .update({ stripe_session_id: session.id })
          .eq("id", stamp.id);
        if (stamp.scopeToMember) update = update.eq("member_id", memberId);
        if (stamp.requireStatus) update = update.eq("status", stamp.requireStatus);
        // The `catch` below never fired: supabase-js RESOLVES a failed query.
        // Until migration 068 is applied, `applications` and `invoices` have no
        // `stripe_session_id` column at all, so every stamp on the two record
        // types that take the most money failed here and logged nothing.
        const { error: stampError } = await update;
        if (stampError) {
          reportStampFailure(
            { table: stamp.table, recordId: stamp.id, sessionId: session.id },
            stampError,
          );
        }
      } catch (stampThrown) {
        // Still reachable for a genuine transport failure, which does reject.
        reportStampFailure(
          { table: stamp.table, recordId: stamp.id, sessionId: session.id },
          stampThrown,
        );
      }
    }
    return NextResponse.json({ url: session.url });
  } catch (error) {
    console.error("checkout error", error);
    // Stripe never answered, so there is no session anyone could pay: release
    // the record immediately instead of holding it for the full 30 minutes.
    await releaseCheckoutReservation(admin, { reservationId });
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
}
