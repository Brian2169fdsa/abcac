import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email";
import { siteConfig } from "@/lib/site-config";
import { RECORD_TABLE_BY_FORM_TYPE, isStampableTable } from "@/lib/payment-linkage";
import { settleWorkflowRecord } from "@/lib/checkout-settle";
import { releaseCheckoutReservation } from "@/lib/checkout-reservation";
import { escalateSettlementFailure } from "@/lib/settlement-escalation";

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
  //
  // NOT for the paid-checkout events. `payments.stripe_event_id` being UNIQUE
  // makes the insert the idempotency point, and stopping the whole delivery
  // there is what left money recorded against an unsettled record when a run
  // died in between: the redelivery never reached the record update, so an
  // exam candidate WHO HAD PAID could not be pre-registered until staff
  // intervened. Those two events now RE-RUN and finish the job — every step
  // they take is a compare-and-set or de-duplicated, so a redelivery after a
  // complete run changes nothing. See handleCheckoutCompleted.
  if (!isResumableCheckoutEvent(event.type)) {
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
  }
  // Money-out / failed events don't insert a payments row (they UPDATE one), so
  // their idempotency point is the payment_events ledger (migration 056).
  try {
    const { data: seenEvent } = await admin
      .from("payment_events")
      .select("id")
      .eq("stripe_event_id", event.id)
      .maybeSingle();
    if (seenEvent) return NextResponse.json({ received: true, duplicate: true });
  } catch {
    // payment_events table not present — should not happen after migration 056.
  }

  try {
    if (isResumableCheckoutEvent(event.type)) {
      const outcome = await handleCheckoutCompleted(admin, event);
      // "resumed": the money was already recorded by an earlier delivery, and
      // this run re-applied the record settlement. Reported so a Stripe
      // delivery log says which runs were repairs.
      if (outcome === "resumed") {
        return NextResponse.json({ received: true, duplicate: true, resumed: true });
      }
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      await handleCheckoutClosed(admin, event);
    } else if (event.type === "invoice.paid") {
      await handleInvoicePaid(admin, event);
    } else if (event.type === "charge.refunded") {
      const outcome = await handleChargeRefunded(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "charge.refund.updated") {
      const outcome = await handleRefundUpdated(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") {
      const outcome = await handleDispute(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    } else if (event.type === "invoice.payment_failed" || event.type === "payment_intent.payment_failed") {
      const outcome = await handlePaymentFailed(admin, event);
      if (outcome === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    }
  } catch (err) {
    if (err instanceof PaymentRecordError) {
      // The payments row (money in) / payment_events row (refund, dispute,
      // failure) IS the record. If we could not write it, tell Stripe so it
      // retries the delivery instead of silently losing the money event.
      console.error("money record write failed — asking Stripe to retry:", err.message);
      return NextResponse.json({ error: "payment_record_failed" }, { status: 500 });
    }
    if (err instanceof RecordSettlementError) {
      // The money IS recorded; what failed is the record it settles. A 200
      // here is how that pair stayed broken for good — Stripe never tried
      // again. The redelivery resumes, so asking for one is now a repair and
      // not a duplicate.
      console.error("record settlement failed — asking Stripe to retry:", err.message);
      return NextResponse.json({ error: "record_settlement_failed" }, { status: 500 });
    }
    console.error("webhook side-effect error", err);
    // Still 200 so Stripe doesn't retry forever; the payment row is the record.
  }

  return NextResponse.json({ received: true });
}

type Admin = ReturnType<typeof createSupabaseAdminClient>;

/** Thrown when the `payments` insert fails for a reason other than a duplicate. */
class PaymentRecordError extends Error {}

/**
 * Thrown when the money is recorded but the record it settles could not be
 * updated. The route answers 5xx so Stripe redelivers, and the redelivery
 * RESUMES (see handleCheckoutCompleted) instead of stopping at the duplicate
 * `payments` insert.
 *
 * Before this, such a failure was caught, logged and acknowledged with 200:
 * Stripe never tried again, and the money and the record stayed disagreeing
 * for good. Nothing but a human noticing could fix it.
 */
class RecordSettlementError extends Error {}

/**
 * The paid-checkout events whose handler is safe to run again, and must be.
 *
 * `checkout.session.completed` and `checkout.session.async_payment_succeeded`
 * are the only two events that record money AND settle a workflow record, so
 * they are the only two with two writes that can come apart. The money-out
 * events (refund, dispute, failure) write the `payment_events` ledger first and
 * keep that ledger as their idempotency point, unchanged.
 */
function isResumableCheckoutEvent(type: string): boolean {
  return type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded";
}

/**
 * What a Checkout session settles: the form type, the record, the intake row
 * and the member — all four resolved from the server-set metadata, with the
 * Checkout SESSION ID as the fallback.
 *
 * Metadata is Stripe-side state. It is set exclusively by our own checkout
 * routes and a client can never supply a reserved key, but it is still a copy
 * living outside our database: if a session is ever created by an older deploy,
 * truncated, or rebuilt by hand in the Stripe dashboard, the money arrives with
 * no paperwork attached to it and staff are back to matching it by hand.
 *
 * Since migration 068 the Checkout session id is stamped on the record itself
 * (and has always been stamped on `payment_submissions`) at the moment checkout
 * opens, so the session id alone is enough to find the paperwork. That lookup is
 * at least as trustworthy as metadata — it reads a row OUR server wrote, keyed
 * by the id Stripe signed into this event — and it is only consulted when
 * metadata is not already decisive, so the normal path costs no extra query.
 */
interface CheckoutLink {
  formType: string;
  linkedRecordType: string;
  linkedRecordId: string;
  submissionId: string;
  memberId: string | null;
  /** True when some part of this link came from the session-id lookup. */
  recovered: boolean;
}

/** The metadata key each record table's id was historically written under. */
const LEGACY_ID_KEY_BY_TABLE: Record<string, string> = {
  testing_requests: "testing_request_id",
  reciprocity_requests: "reciprocity_request_id",
  invoices: "invoice_id",
};

async function resolveCheckoutLink(admin: Admin, session: Stripe.Checkout.Session): Promise<CheckoutLink> {
  const meta = session.metadata ?? {};
  const formType = meta.form_type ?? "";
  const table: string = RECORD_TABLE_BY_FORM_TYPE[formType] ?? "";

  // The record id, from whichever key this session carries it under: the
  // uniform linked_record_id, or the per-type key older sessions used.
  // `applications` deliberately has two legacy keys (a packet fee and a
  // certification sync are both applications rows).
  let linkedRecordId = "";
  if (table) {
    const fromLinked = (meta.linked_record_type ?? "") === table ? (meta.linked_record_id ?? "") : "";
    const legacy = table === "applications"
      ? meta.application_id || meta.sync_application_id || ""
      : meta[LEGACY_ID_KEY_BY_TABLE[table]] || "";
    linkedRecordId = String(fromLinked || legacy || "").trim();
  }

  const link: CheckoutLink = {
    formType,
    linkedRecordType: linkedRecordId ? table : "",
    linkedRecordId,
    submissionId: meta.payment_submission_id ?? "",
    memberId: session.client_reference_id || meta.member_id || null,
    recovered: false,
  };

  // Decisive already: a form type that settles a record AND the record's id,
  // or a form type that settles no record at all (an ad-hoc purchase).
  const decisive = formType !== "" && (table === "" || linkedRecordId !== "");
  if (decisive && link.submissionId) return link;

  // Not decisive — recover the link from the intake row this session created.
  try {
    const { data } = await admin
      .from("payment_submissions")
      .select("id,form_type,linked_record_type,linked_record_id,member_id")
      .eq("stripe_session_id", session.id)
      .maybeSingle();
    const row = data as {
      id?: string; form_type?: string | null; linked_record_type?: string | null;
      linked_record_id?: string | null; member_id?: string | null;
    } | null;
    if (!row?.id) return link;

    if (!link.submissionId) {
      link.submissionId = row.id;
      link.recovered = true;
    }
    if (!link.formType && row.form_type) {
      link.formType = row.form_type;
      link.recovered = true;
    }
    if (!link.linkedRecordId && row.linked_record_id) {
      const recoveredTable = RECORD_TABLE_BY_FORM_TYPE[link.formType] ?? "";
      // Only trust the pair when it agrees with the form type, exactly as the
      // metadata path does — a mismatched row settles nothing.
      if (recoveredTable && String(row.linked_record_type ?? "") === recoveredTable) {
        link.linkedRecordType = recoveredTable;
        link.linkedRecordId = String(row.linked_record_id);
        link.recovered = true;
      }
    }
    if (!link.memberId && row.member_id) {
      link.memberId = row.member_id;
      link.recovered = true;
    }
    if (link.recovered) {
      console.warn(
        "checkout session metadata incomplete — recovered the paid record by session id:",
        session.id,
      );
    }
  } catch (err) {
    console.error("checkout link recovery skipped:", err);
  }
  return link;
}

/**
 * Stamp the Checkout session id on the record this session paid for. The
 * checkout routes stamp the same value when the session opens, so this is a
 * re-write of an identical value on the happy path and the repair for a record
 * whose opening stamp failed. Never throws — the payment is already recorded.
 */
async function stampRecordSession(
  admin: Admin,
  link: CheckoutLink,
  sessionId: string,
): Promise<void> {
  if (!link.linkedRecordId || !isStampableTable(link.linkedRecordType)) return;
  // testing_requests, reciprocity_requests and invoices already get the session
  // id written inside their own mark-paid update below; only `applications` has
  // no other write that carries it.
  if (link.linkedRecordType !== "applications") return;
  try {
    let update = admin.from("applications")
      .update({ stripe_session_id: sessionId })
      .eq("id", link.linkedRecordId);
    if (link.memberId) update = update.eq("member_id", link.memberId);
    await update;
  } catch (err) {
    console.error("application session stamp skipped:", err);
  }
}

/**
 * A paid Checkout session: record the money, then settle what it paid for.
 *
 * ── WHY THIS IS SAFE TO RUN TWICE, AND WHY IT HAS TO BE ─────────────────────
 * The `payments` insert is FIRST and is the idempotency point (its
 * `stripe_event_id` is UNIQUE). That ordering is deliberate and stays: the
 * money record must exist before anything else can fail. What changed is what
 * happens on the second delivery. It used to return immediately, so a run that
 * died between the insert and the record update left the money recorded and
 * the record unsettled FOREVER — `examPaymentGate` then refuses to pre-register
 * a candidate who has paid.
 *
 * Now a duplicate insert means "an earlier delivery recorded this money" and
 * the run CARRIES ON, because every step after the insert is idempotent:
 *
 *   • stampPaymentReferences — writes the same values again.
 *   • markPaymentSubmissionPaid — compare-and-set on `status <> 'paid'`; its
 *     result is what gates the receipt emails, so a replay sends none and a
 *     resume after a death before the intake update still sends them.
 *   • settleWorkflowRecord — compare-and-set per record, with the staff task
 *     and ClickUp card hanging off the result (src/lib/checkout-settle.ts).
 *   • the member notices — ensureNotification, keyed per record.
 *   • the profile customer id and the session stamp — same values again.
 *
 * And if the settlement itself FAILS, this throws so the route answers 5xx and
 * Stripe redelivers, which now resumes. A swallowed failure here is what made
 * the defect permanent.
 */
async function handleCheckoutCompleted(admin: Admin, event: Stripe.Event): Promise<"recorded" | "resumed" | "skipped"> {
  const session = event.data.object as Stripe.Checkout.Session;
  const meta = session.metadata ?? {};

  // Delayed payment methods (ACH, bank debit) complete the session before the
  // money clears; Stripe follows up with async_payment_succeeded / _failed.
  if (session.payment_status === "unpaid") {
    console.warn("checkout session completed but unpaid — waiting for async payment", session.id);
    return "skipped";
  }

  // WHAT this session settles. `form_type` is set exclusively by our checkout
  // routes (never by the client), so it stays the authority on what gets marked
  // paid — a metadata id alone is never enough. The session id is the fallback
  // when that metadata is incomplete; see resolveCheckoutLink.
  const link = await resolveCheckoutLink(admin, session);
  const formType = link.formType;
  const memberId = link.memberId;

  // Record the payment FIRST. The UNIQUE(stripe_event_id) constraint makes this
  // the idempotency point: a redelivered event stops here before any side effect
  // (emails, tasks, record updates) can run twice.
  const recorded = await writePayment(admin, {
    member_id: memberId,
    payment_submission_id: link.submissionId || null,
    stripe_session_id: session.id,
    stripe_event_id: event.id,
    slug: meta.slug ?? "",
    product_name: meta.product_name ?? "",
    amount_cents: session.amount_total ?? 0,
    currency: session.currency ?? "usd",
    mode: session.mode === "subscription" ? "subscription" : "payment",
    credential_level: meta.credential_level || null,
    exam_mode: meta.exam_mode || null,
    application_id:
      meta.application_id
      || meta.sync_application_id
      || (link.linkedRecordType === "applications" ? link.linkedRecordId : null),
    status: "paid",
  });
  // A duplicate insert is NOT the end of the delivery any more — it means an
  // earlier run already recorded this money, and this one is here to finish
  // whatever that run did not.
  const resumed = recorded === "duplicate";
  if (resumed) {
    console.warn(
      "checkout event already recorded — resuming its record settlement:",
      event.id,
      session.id,
    );
  }

  // Stamp the Stripe references the refund/dispute handlers use to resolve a
  // charge-shaped event back to this row. Kept OUT of the insert above so a
  // deploy whose migration 056 has not run yet still records the payment — the
  // payments insert is the money record and must never fail on a new column.
  await stampPaymentReferences(admin, event.id, { paymentIntent: stripeId(session.payment_intent) });

  const intake = await markPaymentSubmissionPaid(admin, link.submissionId, {
    stripeSessionId: session.id,
    amountCents: session.amount_total ?? 0,
    currency: session.currency ?? "usd",
  });

  // Settle the ONE record this session paid for. settleWorkflowRecord applies
  // the same rule the branches here used to: the form type and the linked
  // record type must AGREE, so a session whose form_type says "general
  // purchase" can never mark someone else's application, invoice or exam
  // request paid — the property the hardening tests pin down.
  const settlement = await settleWorkflowRecord(admin, {
    formType,
    linkedRecordType: link.linkedRecordType,
    linkedRecordId: link.linkedRecordId,
    memberId,
    sessionId: session.id,
    paymentIntent: session.payment_intent ? String(session.payment_intent) : "",
    examCode: meta.exam_code,
    productName: meta.product_name,
  });

  // The receipt to the member and the "payment received" notice to staff are
  // sent when THIS run settled the intake row — which is a compare-and-set, so
  // a redelivery after a complete run sends neither, and a resume after a run
  // that died before the intake update sends both. A purchase with no intake
  // row at all (there is always one in practice) falls back to "this is the
  // first delivery".
  if (intake.settled || (!link.submissionId && !resumed)) {
    await sendPaymentEmails(admin, {
      memberId,
      paymentSubmission: intake.submission,
      productName: meta.product_name || "ABCAC payment",
      amountCents: session.amount_total ?? 0,
      currency: session.currency ?? "usd",
      stripeReference: session.id,
    });
  }

  // A rejected intake update means migrations 056 / 074 just refused a SECOND
  // settled intake row for this record: two Checkout sessions for one record
  // were both paid. That was silent — the error was returned, not thrown, and
  // nothing read it — leaving "a payment with no settled intake form in
  // /admin/finance" as a signal somebody had to notice. Now it emails staff
  // the refund they have to issue.
  if (intake.duplicate) {
    await sendStaffAlert(
      `Duplicate payment — refund needed: ${money(session.amount_total ?? 0, session.currency ?? "usd")}`,
      "A second payment settled for a record that was already paid",
      [
        ["Product", meta.product_name || "Unknown"],
        ["Amount", money(session.amount_total ?? 0, session.currency ?? "usd")],
        ["Record", `${link.linkedRecordType || "—"} ${link.linkedRecordId || "—"}`],
        ["Stripe session", session.id],
        ["Member", memberId || "Unresolved"],
      ],
      "/admin/finance",
    );
  }

  // Persist the Stripe customer id on the profile so future checkouts and portal
  // lookups can use it directly (avoids the email-based customer list search).
  if (session.customer && memberId) {
    try {
      await admin
        .from("profiles")
        .update({ stripe_customer_id: String(session.customer) })
        .eq("id", memberId);
    } catch (err) {
      console.error("stripe_customer_id persist skipped:", err);
    }
  }

  // Stamp the session id on the record. Deliberately LAST and in a write of its
  // own: the mark-paid updates are guarded on the status the record should still
  // be in, so an application a staff member has already advanced would otherwise
  // end up with no Stripe reference at all — exactly the payment nobody can
  // match to its paperwork.
  await stampRecordSession(admin, link, session.id);

  // The record is paid for, so nothing is holding a Checkout session open for
  // it any more (migration 075). Best-effort: the reservation expires on its
  // own, and a paid record cannot be paid again anyway.
  await releaseCheckoutReservation(admin, { sessionId: session.id });

  // The money is recorded but the record is not settled: ask Stripe to try
  // again. The retry resumes from here, which is the whole point. Tell a human
  // as well — the redelivery is the repair, but it is not a closed loop.
  if (settlement.failure) {
    await escalateSettlementFailure(
      admin,
      {
        memberId,
        failure: settlement.failure,
        productName: meta.product_name || "ABCAC payment",
        amountCents: session.amount_total ?? 0,
        currency: session.currency ?? "usd",
        sessionId: session.id,
        recordType: link.linkedRecordType || null,
        recordId: link.linkedRecordId || null,
      },
      (alert) => sendStaffAlert(alert.subject, alert.heading, alert.rows, alert.linkPath),
    );
    throw new RecordSettlementError(settlement.failure);
  }

  return resumed ? "resumed" : "recorded";
}

/**
 * A Checkout Session that expired (24h unpaid) or whose delayed payment failed.
 * Close the intake record so Admin → Finance does not show it as pending forever;
 * the member's workflow record (application / testing request) stays payable.
 */
async function handleCheckoutClosed(admin: Admin, event: Stripe.Event) {
  const session = event.data.object as Stripe.Checkout.Session;
  // Release the one-session reservation (migration 075) first and
  // unconditionally: this session can never be paid now, so whatever record it
  // was holding must be payable again at once. It would lapse on its own
  // within the session's own lifetime, but a member who cancelled at Stripe
  // and came straight back should not have to wait for that.
  await releaseCheckoutReservation(admin, { sessionId: session.id });
  const submissionId = session.metadata?.payment_submission_id;
  if (!submissionId) return;
  try {
    await admin.from("payment_submissions")
      .update({ status: "cancelled", stripe_session_id: session.id })
      .eq("id", submissionId)
      .in("status", ["draft", "checkout_created"]);
  } catch (err) {
    console.error("payment submission close skipped:", err);
  }
}

async function handleInvoicePaid(admin: Admin, event: Stripe.Event) {
  // Recurring subscription renewal (for example, an annual provider fee).
  const invoice = event.data.object as Stripe.Invoice;
  if (invoice.billing_reason === "subscription_create") return; // first invoice handled by checkout.session.completed

  // Attribute the renewal to a member by resolving the Stripe customer id back to
  // a profile (persisted on checkout.session.completed). If it can't be resolved,
  // fall back to null rather than crashing.
  const memberId = await resolveMemberByCustomer(admin, invoice.customer);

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

  await writePayment(admin, {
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
  await stampPaymentReferences(admin, event.id, {
    paymentIntent: stripeId((invoice as Stripe.Invoice & { payment_intent?: unknown }).payment_intent),
  });
  await sendPaymentEmails(admin, {
    memberId,
    paymentSubmission,
    productName,
    amountCents: invoice.amount_paid ?? 0,
    currency: invoice.currency ?? "usd",
    stripeReference: String(invoice.id),
  });
}

// ── Money-out / money-never-arrived events ─────────────────────────────────────
//
// Same shape as the paid handlers: write the LEDGER row first — its
// UNIQUE(stripe_event_id) is the idempotency point, exactly as
// payments.stripe_event_id is for the paid path — then apply the state change
// and alert staff. A redelivered event stops at the ledger insert, so a refund
// is never recorded twice and staff are never alerted twice.
//
// A permanently bad event (no Stripe object id, no matching payment row) is
// LOGGED and acknowledged with 200: only an infrastructure failure writing the
// ledger throws PaymentRecordError and asks Stripe to retry.

type MoneyEventOutcome = "recorded" | "duplicate" | "skipped";

/** `string | { id } | null` (expanded or not) → the Stripe object id, or null. */
function stripeId(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id || null;
  }
  return null;
}

/** Resolve a Stripe customer back to a profile id (best-effort, never throws). */
async function resolveMemberByCustomer(admin: Admin, customer: unknown): Promise<string | null> {
  const customerId = stripeId(customer);
  if (!customerId) return null;
  try {
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    return (profile as { id?: string } | null)?.id ?? null;
  } catch (err) {
    console.error("invoice member resolve skipped:", err);
    return null;
  }
}

interface MoneyEventRow {
  payment_id: string | null;
  member_id: string | null;
  stripe_event_id: string;
  event_type: string;
  stripe_object_id: string | null;
  amount_cents: number;
  currency: string;
  detail: Record<string, unknown>;
}

/**
 * Insert the money-event ledger row. Returns "duplicate" for a redelivered
 * event, "unavailable" when the table isn't there yet (migration 056 not
 * applied — logged once, never retried forever), and throws PaymentRecordError
 * on any other failure so the route answers 5xx and Stripe retries.
 */
async function writeMoneyEvent(admin: Admin, row: MoneyEventRow): Promise<"ok" | "duplicate" | "unavailable"> {
  const { error } = await admin.from("payment_events").insert(row);
  if (!error) return "ok";
  const code = (error as { code?: string }).code;
  const message = error.message ?? "";
  if (code === "23505" || /duplicate key|unique/i.test(message)) return "duplicate";
  if (code === "42P01" || code === "PGRST205" || /does not exist|schema cache/i.test(message)) {
    console.error("payment_events unavailable — money event not recorded:", message);
    return "unavailable";
  }
  throw new PaymentRecordError(message || "payment_events insert failed");
}

interface PaymentLookup {
  id: string;
  member_id: string | null;
  payment_submission_id: string | null;
  product_name: string | null;
  amount_cents: number | null;
  currency: string | null;
  status: string | null;
}

const PAYMENT_LOOKUP_COLUMNS =
  "id,member_id,payment_submission_id,product_name,amount_cents,currency,status";

/**
 * Resolve a charge-shaped event back to its `payments` row. Tries the charge id
 * and payment intent stamped by stampPaymentReferences, then the session column
 * (invoice.paid stores the invoice id there). Returns null — never throws — when
 * nothing matches; the ledger row still records the event for staff.
 */
async function findPayment(
  admin: Admin,
  refs: { charge?: string | null; paymentIntent?: string | null; invoice?: string | null },
): Promise<PaymentLookup | null> {
  const attempts: Array<[string, string]> = [];
  if (refs.charge) attempts.push(["stripe_charge_id", refs.charge]);
  if (refs.paymentIntent) attempts.push(["stripe_payment_intent", refs.paymentIntent]);
  if (refs.invoice) attempts.push(["stripe_session_id", refs.invoice]);
  for (const [column, value] of attempts) {
    try {
      const { data } = await admin
        .from("payments")
        .select(PAYMENT_LOOKUP_COLUMNS)
        .eq(column, value)
        .maybeSingle();
      if (data) return data as PaymentLookup;
    } catch (err) {
      console.error("payment lookup skipped:", err);
    }
  }
  return null;
}

/**
 * Best-effort: record the Stripe object references on the payment row just
 * written (matched on its own event id). A missing column never fails the
 * webhook — the payment itself is already recorded.
 */
async function stampPaymentReferences(
  admin: Admin,
  eventId: string,
  refs: { paymentIntent?: string | null; charge?: string | null },
): Promise<void> {
  const patch: Record<string, string> = {};
  if (refs.paymentIntent) patch.stripe_payment_intent = refs.paymentIntent;
  if (refs.charge) patch.stripe_charge_id = refs.charge;
  if (Object.keys(patch).length === 0) return;
  try {
    await admin.from("payments").update(patch).eq("stripe_event_id", eventId);
  } catch (err) {
    console.error("payment reference stamp skipped:", err);
  }
}

/**
 * Carry a FULL refund through to the workflow record the payment settled.
 *
 * Without this the refund stopped at the money records. `examPaymentGate` in
 * src/lib/testing-requests.ts already refuses to pre-register a request whose
 * `payment_status` is "refunded" — but nothing ever wrote that value, so a
 * refunded exam request still read as paid and staff could hand SMT a candidate
 * ABCAC had given the money back for. The same applied to a refunded IC&RC
 * transfer request.
 *
 * The record is found through the intake row (`payments.payment_submission_id`
 * → `payment_submissions.linked_record_type` / `linked_record_id`), which is
 * the same link the paid path writes, so a refund lands on exactly the record
 * the charge paid for and never on a neighbouring one.
 *
 * Full refunds only. A partial refund means part of the service is still paid
 * for, and what that should mean for an exam seat is an ABCAC policy question,
 * not something to decide inside a webhook. Best-effort throughout: the ledger
 * row and the `payments` patch are the record of the refund.
 */
async function markLinkedRecordRefunded(
  admin: Admin,
  submissionId: string | null,
): Promise<void> {
  if (!submissionId) return;
  try {
    const { data } = await admin
      .from("payment_submissions")
      .select("linked_record_type,linked_record_id,member_id")
      .eq("id", submissionId)
      .maybeSingle();
    const row = data as {
      linked_record_type?: string | null;
      linked_record_id?: string | null;
      member_id?: string | null;
    } | null;
    const table = String(row?.linked_record_type ?? "");
    const id = String(row?.linked_record_id ?? "");
    if (!id) return;
    // Only the two request tables carry their own payment_status. An
    // `applications` fee and an `invoices` row are read from the intake row's
    // status and the invoice's own status, both already moved to "refunded".
    if (table !== "testing_requests" && table !== "reciprocity_requests") return;
    let update = admin.from(table).update({ payment_status: "refunded" }).eq("id", id);
    if (row?.member_id) update = update.eq("member_id", row.member_id);
    await update;
  } catch (err) {
    console.error("linked record refund mark skipped:", err);
  }
}

/** Best-effort state patch on a payment row — a failure is logged, never thrown. */
async function patchPayment(admin: Admin, id: string, patch: Record<string, unknown>): Promise<void> {
  try {
    await admin.from("payments").update(patch).eq("id", id);
  } catch (err) {
    console.error("payment state update skipped:", err);
  }
}

/** Email ABCAC staff about a money event that needs a human. Never throws. */
async function sendStaffAlert(
  subject: string,
  heading: string,
  rows: Array<[string, string]>,
  linkPath: string,
): Promise<void> {
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">${escapeHtml(label)}</td><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  const base = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");
  const html = `
<div style="font-family:sans-serif;max-width:620px;margin:0 auto;color:#111">
  <h2 style="color:#861f24">${escapeHtml(heading)}</h2>
  <table style="border-collapse:collapse;width:100%;margin:16px 0">${body}</table>
  <p><a href="${escapeHtml(base + linkPath)}">Open the Finance dashboard</a></p>
</div>`.trim();
  try {
    await sendEmail({ to: siteConfig.contact.email, subject, html });
  } catch (err) {
    console.error("staff alert email skipped:", err);
  }
}

function money(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}

/**
 * `charge.refunded` — a refund (full OR partial) settled on a charge.
 *
 * Stripe reports the running total in `amount_refunded`, so the full/partial
 * decision is `amount_refunded >= amount`: a partial refund is recorded with
 * refund_status "partial" and the refunded amount, and KEEPS status "paid" so
 * revenue reporting (which sums status = 'paid') never silently loses it. Only
 * a full refund moves the row to status "refunded".
 */
async function handleChargeRefunded(admin: Admin, event: Stripe.Event): Promise<MoneyEventOutcome> {
  const charge = event.data.object as Stripe.Charge;
  if (!charge?.id) {
    console.error("charge.refunded with no charge id — ignoring", event.id);
    return "skipped";
  }

  const paymentIntent = stripeId(charge.payment_intent);
  const invoiceId = stripeId((charge as Stripe.Charge & { invoice?: unknown }).invoice);
  const amount = charge.amount ?? 0;
  const refunded = charge.amount_refunded ?? 0;
  const full = amount > 0 && refunded >= amount;
  const currency = charge.currency ?? "usd";
  const reason = charge.refunds?.data?.[0]?.reason ?? null;

  const payment = await findPayment(admin, { charge: charge.id, paymentIntent, invoice: invoiceId });

  const recorded = await writeMoneyEvent(admin, {
    payment_id: payment?.id ?? null,
    member_id: payment?.member_id ?? null,
    stripe_event_id: event.id,
    event_type: event.type,
    stripe_object_id: charge.id,
    amount_cents: refunded,
    currency,
    detail: {
      charge_amount_cents: amount,
      amount_refunded_cents: refunded,
      full,
      reason,
      payment_intent: paymentIntent,
      invoice: invoiceId,
    },
  });
  if (recorded === "duplicate") return "duplicate";

  const now = new Date().toISOString();
  if (payment) {
    await patchPayment(admin, payment.id, {
      amount_refunded_cents: refunded,
      refund_status: full ? "full" : "partial",
      refunded_at: now,
      refund_reason: reason,
      stripe_charge_id: charge.id,
      ...(paymentIntent ? { stripe_payment_intent: paymentIntent } : {}),
      // ONLY a full refund takes the row out of "paid".
      ...(full ? { status: "refunded" } : {}),
    });

    if (full && payment.payment_submission_id) {
      // Read the link BEFORE the intake row is moved to "refunded" — the
      // linked_record columns are not touched by that update, but reading
      // first keeps the two steps independent of each other's ordering.
      await markLinkedRecordRefunded(admin, payment.payment_submission_id);
      try {
        await admin
          .from("payment_submissions")
          .update({ status: "refunded" })
          .eq("id", payment.payment_submission_id);
      } catch (err) {
        console.error("payment submission refund mark skipped:", err);
      }
    }
  } else {
    console.warn("charge.refunded could not be matched to a payment row:", charge.id);
  }

  // An admin-issued invoice settled by this charge is refunded too (full only).
  // Guarded on status 'paid' so it can never flip an unpaid or voided invoice.
  if (full && paymentIntent) {
    try {
      await admin
        .from("invoices")
        .update({ status: "refunded" })
        .eq("stripe_payment_intent", paymentIntent)
        .eq("status", "paid");
    } catch (err) {
      console.error("invoice refund mark skipped:", err);
    }
  }

  await sendStaffAlert(
    `${full ? "Refund" : "Partial refund"} issued: ${money(refunded, currency)}`,
    `ABCAC payment ${full ? "refunded" : "partially refunded"}`,
    [
      ["Product", payment?.product_name || "Unknown"],
      ["Charge amount", money(amount, currency)],
      ["Refunded", money(refunded, currency)],
      ["Refund type", full ? "Full" : "Partial"],
      ["Reason", reason || "—"],
      ["Stripe charge", charge.id],
    ],
    payment ? `/admin/finance/payments/${payment.id}` : "/admin/finance",
  );
  return "recorded";
}

/**
 * `charge.refund.updated` — a refund object changed state. The amounts live on
 * the charge, so this handler deliberately does NOT touch
 * amount_refunded_cents (charge.refunded owns that). It exists for the case the
 * money-out path otherwise loses silently: a refund that FAILED or was CANCELED
 * after it was issued.
 */
async function handleRefundUpdated(admin: Admin, event: Stripe.Event): Promise<MoneyEventOutcome> {
  const refund = event.data.object as Stripe.Refund;
  if (!refund?.id) {
    console.error("charge.refund.updated with no refund id — ignoring", event.id);
    return "skipped";
  }

  const chargeId = stripeId(refund.charge);
  const paymentIntent = stripeId(refund.payment_intent);
  const status = refund.status ?? "unknown";
  const failed = status === "failed" || status === "canceled";
  const currency = refund.currency ?? "usd";
  const amount = refund.amount ?? 0;
  const reason = refund.failure_reason ?? refund.reason ?? null;

  const payment = await findPayment(admin, { charge: chargeId, paymentIntent });

  const recorded = await writeMoneyEvent(admin, {
    payment_id: payment?.id ?? null,
    member_id: payment?.member_id ?? null,
    stripe_event_id: event.id,
    event_type: event.type,
    stripe_object_id: refund.id,
    amount_cents: amount,
    currency,
    detail: { status, reason, charge: chargeId, payment_intent: paymentIntent },
  });
  if (recorded === "duplicate") return "duplicate";

  if (!failed) return "recorded"; // a succeeded/pending refund is already covered by charge.refunded

  if (payment) {
    await patchPayment(admin, payment.id, { refund_status: status, refund_reason: reason });
  }
  await sendStaffAlert(
    `Refund ${status}: ${money(amount, currency)}`,
    `A refund did not complete (${status})`,
    [
      ["Product", payment?.product_name || "Unknown"],
      ["Refund amount", money(amount, currency)],
      ["Refund status", status],
      ["Reason", reason || "—"],
      ["Stripe refund", refund.id],
    ],
    payment ? `/admin/finance/payments/${payment.id}` : "/admin/finance",
  );
  return "recorded";
}

/**
 * `charge.dispute.created` / `charge.dispute.closed` — a chargeback and its
 * outcome. A created dispute does NOT change `status` (the money has not moved
 * yet); a dispute CLOSED as "lost" does, because Stripe has already withdrawn
 * the funds. Won / warning_closed therefore need no restore step.
 */
async function handleDispute(admin: Admin, event: Stripe.Event): Promise<MoneyEventOutcome> {
  const dispute = event.data.object as Stripe.Dispute;
  if (!dispute?.id) {
    console.error("charge.dispute event with no dispute id — ignoring", event.id);
    return "skipped";
  }

  const closed = event.type === "charge.dispute.closed";
  const chargeId = stripeId(dispute.charge);
  const paymentIntent = stripeId(dispute.payment_intent);
  const status = dispute.status ?? "unknown";
  const lost = closed && status === "lost";
  const currency = dispute.currency ?? "usd";
  const amount = dispute.amount ?? 0;

  const payment = await findPayment(admin, { charge: chargeId, paymentIntent });

  const recorded = await writeMoneyEvent(admin, {
    payment_id: payment?.id ?? null,
    member_id: payment?.member_id ?? null,
    stripe_event_id: event.id,
    event_type: event.type,
    stripe_object_id: dispute.id,
    amount_cents: amount,
    currency,
    detail: { status, closed, reason: dispute.reason ?? null, charge: chargeId, payment_intent: paymentIntent },
  });
  if (recorded === "duplicate") return "duplicate";

  const now = new Date().toISOString();
  if (payment) {
    await patchPayment(admin, payment.id, {
      stripe_dispute_id: dispute.id,
      dispute_status: status,
      dispute_amount_cents: amount,
      ...(closed ? { dispute_closed_at: now } : { disputed_at: now }),
      // A LOST dispute means the funds are already gone.
      ...(lost ? { status: "disputed" } : {}),
    });
  } else {
    console.warn("dispute could not be matched to a payment row:", dispute.id);
  }

  await sendStaffAlert(
    closed ? `Dispute closed (${status}): ${money(amount, currency)}` : `Payment disputed: ${money(amount, currency)}`,
    closed ? `A chargeback was closed — ${status}` : "A chargeback was opened",
    [
      ["Product", payment?.product_name || "Unknown"],
      ["Disputed amount", money(amount, currency)],
      ["Dispute status", status],
      ["Reason", dispute.reason || "—"],
      ["Stripe dispute", dispute.id],
    ],
    payment ? `/admin/finance/payments/${payment.id}` : "/admin/finance",
  );
  return "recorded";
}

/**
 * `invoice.payment_failed` / `payment_intent.payment_failed` — the money never
 * arrived. Before this handler the delivery was acknowledged and dropped, so a
 * failed renewal or failed bank debit looked exactly like a payment that simply
 * never happened. Now it lands in the payment_events ledger, stamps the failure
 * on a matching payment row, opens a staff task on the member, and emails staff.
 */
async function handlePaymentFailed(admin: Admin, event: Stripe.Event): Promise<MoneyEventOutcome> {
  const isInvoice = event.type === "invoice.payment_failed";

  let objectId: string | null = null;
  let paymentIntent: string | null = null;
  let invoiceId: string | null = null;
  let amount = 0;
  let currency = "usd";
  let failureCode: string | null = null;
  let failureMessage: string | null = null;
  let memberId: string | null = null;
  let productName = "ABCAC payment";
  let submissionId: string | null = null;

  if (isInvoice) {
    const invoice = event.data.object as Stripe.Invoice;
    const withIntent = invoice as Stripe.Invoice & { payment_intent?: unknown; attempt_count?: number | null };
    objectId = invoice.id ?? null;
    invoiceId = invoice.id ?? null;
    paymentIntent = stripeId(withIntent.payment_intent);
    amount = invoice.amount_due ?? 0;
    currency = invoice.currency ?? "usd";
    failureCode = "invoice_payment_failed";
    failureMessage = `Invoice payment attempt ${withIntent.attempt_count ?? 1} failed`;
    memberId = await resolveMemberByCustomer(admin, invoice.customer);
    productName = invoice.lines?.data?.[0]?.description || "Subscription renewal";
  } else {
    const intent = event.data.object as Stripe.PaymentIntent;
    const meta = intent.metadata ?? {};
    objectId = intent.id ?? null;
    paymentIntent = intent.id ?? null;
    amount = intent.amount ?? 0;
    currency = intent.currency ?? "usd";
    failureCode = intent.last_payment_error?.code ?? "payment_intent_payment_failed";
    failureMessage = intent.last_payment_error?.message ?? "Payment intent failed";
    memberId = meta.member_id || (await resolveMemberByCustomer(admin, intent.customer));
    productName = meta.product_name || "ABCAC payment";
    submissionId = meta.payment_submission_id || null;
  }

  if (!objectId) {
    console.error("payment failure event with no object id — ignoring", event.id);
    return "skipped";
  }

  const payment = await findPayment(admin, { paymentIntent, invoice: invoiceId });

  const recorded = await writeMoneyEvent(admin, {
    payment_id: payment?.id ?? null,
    member_id: payment?.member_id ?? memberId,
    stripe_event_id: event.id,
    event_type: event.type,
    stripe_object_id: objectId,
    amount_cents: amount,
    currency,
    detail: {
      failure_code: failureCode,
      failure_message: failureMessage,
      product_name: productName,
      payment_intent: paymentIntent,
      invoice: invoiceId,
      payment_submission_id: submissionId,
    },
  });
  if (recorded === "duplicate") return "duplicate";

  const now = new Date().toISOString();
  // A matching row means money DID arrive earlier (a later attempt failed), so
  // the failure is stamped for staff without flipping a settled payment.
  if (payment) {
    await patchPayment(admin, payment.id, {
      failure_code: failureCode,
      failure_message: failureMessage,
      failed_at: now,
    });
  }

  const resolvedMemberId = payment?.member_id ?? memberId;
  if (resolvedMemberId) {
    try {
      await admin.from("member_tasks").insert({
        member_id: resolvedMemberId,
        title: "Failed payment needs follow-up",
        detail: `${productName} — ${money(amount, currency)} failed (${failureMessage ?? failureCode ?? "unknown reason"}). Stripe reference ${objectId}.`,
        status: "open",
        priority: "high",
        visible_to_member: false,
      });
    } catch (err) {
      console.error("failed payment task skipped:", err);
    }
  }

  await sendStaffAlert(
    `Payment failed: ${productName} — ${money(amount, currency)}`,
    "A Stripe payment failed",
    [
      ["Product", productName],
      ["Amount", money(amount, currency)],
      ["Reason", failureMessage || failureCode || "—"],
      ["Stripe reference", objectId],
      ["Member", resolvedMemberId || "Unresolved"],
    ],
    payment ? `/admin/finance/payments/${payment.id}` : "/admin/finance",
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

/** What settling the intake row did, and what it means for the emails. */
interface IntakeSettlement {
  /** THIS run moved the intake row to "paid". Gates the receipt emails. */
  settled: boolean;
  /**
   * Migration 056 / 074 refused the write because another intake row for the
   * same record is already settled — i.e. two sessions for one record were
   * both paid, and staff have a refund to issue.
   */
  duplicate: boolean;
  submission: PaymentSubmission | null;
}

/**
 * Mark the intake row settled, as a COMPARE-AND-SET.
 *
 * `status <> 'paid'` makes this answer "did this delivery settle it?", which is
 * what decides whether the receipt and the staff notification go out: a
 * redelivery after a complete run settles nothing and sends nothing, while a
 * resume after a run that died before this point settles it and sends both.
 *
 * The unique-violation case was previously invisible. Supabase RETURNS the
 * error rather than throwing it, so the `try` never fired and nothing read
 * `error` — the second payment for one record left no trace beyond the
 * unsettled intake row itself.
 */
async function markPaymentSubmissionPaid(
  admin: Admin,
  id: string | undefined,
  payment: { stripeSessionId: string; amountCents: number; currency: string },
): Promise<IntakeSettlement> {
  if (!id) return { settled: false, duplicate: false, submission: null };
  let settled = false;
  let duplicate = false;
  try {
    const { data, error } = await admin.from("payment_submissions").update({
      status: "paid",
      stripe_session_id: payment.stripeSessionId,
      amount_cents: payment.amountCents,
      currency: payment.currency,
      paid_at: new Date().toISOString(),
    }).eq("id", id).neq("status", "paid").select("id");
    if (error) {
      const code = (error as { code?: string }).code;
      duplicate = code === "23505" || /duplicate key|unique/i.test(error.message ?? "");
      console.error("payment submission reconciliation failed:", error.message ?? code);
    } else {
      settled = !Array.isArray(data) || data.length > 0;
    }
  } catch (err) {
    console.error("payment submission reconciliation skipped:", err);
  }
  return { settled, duplicate, submission: await getPaymentSubmission(admin, id) };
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
  const productName = escapeHtml(payment.productName);
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: payment.currency.toUpperCase() }).format(payment.amountCents / 100);

  if (payerEmail) {
    const receiptHtml = `
<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#111">
  <h2 style="color:#861f24">ABCAC Payment Receipt</h2>
  <p>${payerFirstName ? `Hi ${escapeHtml(payerFirstName)},` : "Hi,"}</p>
  <p>We received your payment for <strong>${productName}</strong>. Your submitted payment form is attached to this transaction for ABCAC staff processing.</p>
  <table style="border-collapse:collapse;width:100%;margin:16px 0">
    <tr><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">Product</td><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:right">${productName}</td></tr>
    <tr><td style="padding:8px 0;color:#6b7280">Amount paid</td><td style="padding:8px 0;text-align:right"><strong>${escapeHtml(amount)}</strong></td></tr>
  </table>
  <p style="color:#6b7280;font-size:14px">Questions? Contact <a href="${siteConfig.contact.emailHref}">${siteConfig.contact.email}</a> or ${siteConfig.contact.phone}.</p>
  <p style="color:#6b7280;font-size:12px;margin-top:24px">${siteConfig.shortName} &mdash; ${siteConfig.name}</p>
</div>`.trim();
    await sendEmail({ to: payerEmail, subject: "Your ABCAC payment receipt", html: receiptHtml });
  }

  const submission = payment.paymentSubmission;
  const adminHtml = `
<div style="font-family:sans-serif;max-width:620px;margin:0 auto;color:#111">
  <h2 style="color:#861f24">ABCAC payment received</h2>
  <p>A Stripe payment was completed and ${submission ? "its form is ready in the Finance dashboard" : "no attached form record was found"}.</p>
  <table style="border-collapse:collapse;width:100%;margin:16px 0">
    <tr><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">Payer</td><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(submission ? `${submission.payer_first_name} ${submission.payer_last_name}` : payerEmail || "Unknown")}</td></tr>
    <tr><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">Product</td><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;text-align:right">${productName}</td></tr>
    <tr><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">Amount</td><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;text-align:right"><strong>${escapeHtml(amount)}</strong></td></tr>
    <tr><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">Form type</td><td style="padding:7px 0;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(submission?.form_type || "Missing")}</td></tr>
    <tr><td style="padding:7px 0;color:#6b7280">Stripe reference</td><td style="padding:7px 0;text-align:right">${escapeHtml(payment.stripeReference)}</td></tr>
  </table>
  <p><a href="${escapeHtml(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000")}/admin/finance">Open the Finance dashboard</a></p>
</div>`.trim();
  await sendEmail({
    to: siteConfig.contact.email,
    subject: `Payment received: ${payment.productName} — ${amount}`,
    html: adminHtml,
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
