// ABCAC — settling the WORKFLOW record a paid Checkout session belongs to,
// written so that running it twice is the same as running it once.
//
// ── THE DEFECT THIS EXISTS FOR ───────────────────────────────────────────────
// `/api/stripe/webhook` records the money FIRST — `payments.stripe_event_id`
// is `TEXT UNIQUE`, and that insert IS the idempotency point — and then marks
// the record paid. A run that dies in between leaves the two disagreeing: the
// money is recorded, the exam request / application / invoice is not settled,
// and the redelivery used to stop at the duplicate insert, so the record was
// never flipped. The documented consequence is the worst kind: `examPaymentGate`
// refuses to pre-register a candidate WHO HAS PAID until staff intervene.
//
// The fix is not to make the insert and the update one transaction (the run
// also sends email, opens a staff task and pushes to ClickUp — none of which
// is transactional, and an RPC would have to re-implement all five record
// branches in SQL). It is to make the SECOND run finish the job: redelivery
// now re-runs the handler, and everything the handler does is either a
// compare-and-set or de-duplicated.
//
// ── COMPARE-AND-SET IS WHAT MAKES THAT SAFE ─────────────────────────────────
// Every update below is already guarded on the status the record should still
// be in (`status = 'awaiting_payment'`, `status = 'submitted'`, …). Adding
// `.select("id")` turns each guard into a compare-and-set whose RESULT answers
// the only question a second run needs answered: did *this* run perform the
// transition? The side effects that must happen exactly once per transition —
// the SMT staff task, the ClickUp card, the member notice — hang off that
// answer instead of off the branch being entered.
//
// That is not a nicety. Before it, a second delivery for one seat opened a
// SECOND "Pre-register … with SMT" task and a second ClickUp card (only the
// member notification was protected, by ensureNotification). Resuming a
// redelivery without this would have turned that from rare into routine.
//
// ── WHY THE SAME CODE RUNS FROM TWO PLACES ──────────────────────────────────
// The webhook calls this on every paid Checkout session, and
// src/lib/checkout-reconcile.ts calls it over recent paid `payments` rows to
// finish any record a dead run left behind after Stripe stopped retrying.
// Two copies of "what settling means" would drift, and the drift would be
// invisible until a member who paid could not sit an exam.
//
// Not here, deliberately: the `payments` insert, the `payment_submissions`
// intake row, the receipt emails and the session-id stamp. Those belong to the
// money path (the webhook), not to the record.

import type { SupabaseClient } from "@supabase/supabase-js";
import { pushTaskToClickUp } from "@/lib/clickup";
import { ensureNotification } from "@/lib/notification-events";
import { applicationFeeNotification, examPaymentNotification } from "@/lib/payment-notifications";
import { isNonPayableInvoiceStatus, isPaidInvoiceStatus } from "@/lib/invoice-payability";
import { describeError } from "@/lib/member-safe-error";

type Admin = SupabaseClient;

/** One state change this module is able to perform, named for the log. */
export type SettleTransition =
  | "reciprocity_paid"
  | "testing_paid"
  | "invoice_paid"
  | "application_under_review"
  | "sync_under_review";

/** Everything settling one record needs, resolved by the caller. */
export interface SettleTarget {
  /** Server-set form type. The authority on WHAT may be settled. */
  formType: string;
  /** Record table, which must agree with `formType` or nothing is settled. */
  linkedRecordType: string;
  /** Primary key of the record. */
  linkedRecordId: string;
  /** Paying member. Every write is scoped to them. */
  memberId: string | null;
  /** Checkout session id, written onto the record as the Stripe reference. */
  sessionId: string;
  /** Stripe PaymentIntent, for the invoice row. */
  paymentIntent?: string | null;
  /** Exam code, for the staff task title and the member's notice. */
  examCode?: string | null;
  /** Product name, for the member's application-fee notice. */
  productName?: string | null;
  /** Admin URL base for the ClickUp card. Defaults to NEXT_PUBLIC_SITE_URL. */
  siteUrl?: string | null;
  /**
   * Whether the member's notice is owed even when this call performed no
   * transition. Defaults to TRUE, which is what the webhook needs: a settled
   * payment always owes the member word that their money arrived, including on
   * a record a staff member had already advanced past the guarded status.
   *
   * The reconciliation sweep passes FALSE. It revisits the same recent
   * payments on every run, and with the default it would re-send the same
   * notice once the five-minute de-dupe window had passed — every run, for as
   * long as the payment stayed inside the sweep's window.
   */
  alwaysNotify?: boolean;
}

export interface SettleResult {
  /** The transitions THIS run performed. Empty when there was nothing to do. */
  transitions: SettleTransition[];
  /**
   * A database failure the caller should ask Stripe to retry over, or null.
   *
   * Only the record updates themselves set this. A failed staff task, ClickUp
   * card or notification is logged and left: the record is already settled, and
   * retrying the whole delivery to re-open a task would be worse than the
   * missing task.
   */
  failure: string | null;
}

/**
 * Does this payment settle a record at all, and which one?
 *
 * `formType` and `linkedRecordType` must AGREE — both are reserved metadata
 * keys our own routes set from verified, member-owned rows, so a mismatched
 * pair is the shape a tampered or half-written session has and settles nothing.
 * This is the same rule `sessionStampTarget` applies, kept here as a guard
 * rather than an assumption because this module is also called from the
 * reconciliation sweep, whose input is a database row rather than a signed
 * Stripe event.
 */
function settles(target: SettleTarget, formType: string, table: string): boolean {
  return (
    target.formType === formType
    && target.linkedRecordType === table
    && Boolean(target.linkedRecordId)
    && Boolean(target.memberId)
  );
}

/**
 * Does the member get told? Always, unless the caller asked for notices only
 * on a real transition (the reconciliation sweep, which revisits the same
 * payments every run).
 */
function notifiable(target: SettleTarget, transitioned: boolean): boolean {
  return target.alwaysNotify === false ? transitioned : true;
}

/** A unique violation is not worth a retry; anything else is. */
function retryable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "23505") return false;
  return !/duplicate key|unique/i.test(error.message ?? "");
}

/**
 * Settle the workflow record this paid checkout belongs to, idempotently.
 *
 * Returns the transitions this call performed. Calling it again performs none
 * and changes nothing — which is exactly what a redelivered Stripe event and a
 * reconciliation sweep both need.
 */
export async function settleWorkflowRecord(
  admin: Admin,
  target: SettleTarget,
): Promise<SettleResult> {
  const transitions: SettleTransition[] = [];
  const failures: string[] = [];
  const memberId = String(target.memberId ?? "");
  const recordId = target.linkedRecordId;
  const note = (what: string, detail: unknown) => {
    const text = describeError(detail);
    console.error(`[settle:${what}] ${text}`);
    return text;
  };

  // ── IC&RC reciprocity transfer fee ($150) ─────────────────────────────────
  // Guarded on a payment_status that is not already 'paid', so a second run
  // reports no transition instead of re-stamping the row.
  if (settles(target, "reciprocity_request", "reciprocity_requests")) {
    try {
      const { data, error } = await admin
        .from("reciprocity_requests")
        .update({ payment_status: "paid", stripe_session_id: target.sessionId })
        .eq("id", recordId)
        .eq("member_id", memberId)
        // Not 'paid' (already settled) and not 'refunded' — a refunded fee is
        // not 'paid', so without the second guard a resumed delivery or a
        // reconciliation pass would mark money ABCAC gave back as paid again.
        // `payment_status` is NOT NULL DEFAULT 'none' (migration 017), so
        // `neq` can never be defeated by a null here.
        .neq("payment_status", "paid")
        .neq("payment_status", "refunded")
        .select("id");
      if (error) {
        const text = note("reciprocity", error);
        if (retryable(error)) failures.push(text);
      } else if (rowCount(data) > 0) {
        transitions.push("reciprocity_paid");
      }
    } catch (err) {
      failures.push(note("reciprocity", err));
    }
  }

  // ── Exam seat ($225–$425, the most expensive charge in the catalog) ───────
  if (settles(target, "testing_preregistration", "testing_requests")) {
    try {
      const now = new Date().toISOString();
      const { data, error } = await admin
        .from("testing_requests")
        .update({
          payment_status: "paid",
          status: "paid",
          paid_at: now,
          stripe_session_id: target.sessionId,
        })
        .eq("id", recordId)
        .eq("member_id", memberId)
        .eq("status", "awaiting_payment")
        .select("id");
      if (error) {
        const text = note("testing", error);
        if (retryable(error)) failures.push(text);
      } else if (rowCount(data) > 0) {
        transitions.push("testing_paid");
        // ONLY on a real transition: the staff task and the ClickUp card are
        // work items, and a second copy is a second person pre-registering the
        // same candidate.
        await openTestingStaffTask(admin, target, memberId, recordId);
      }
      // By default the member's notice is NOT gated on the transition, so a
      // seat a staff member had already moved on still tells the member their
      // money arrived. ensureNotification is what stops a repeat.
      if (notifiable(target, transitions.includes("testing_paid"))) {
        await ensureNotification(
          admin,
          examPaymentNotification({ memberId, testingRequestId: recordId, examCode: target.examCode }),
          "settle:testing-payment",
        );
      }
    } catch (err) {
      failures.push(note("testing", err));
    }
  }

  // ── Staff-raised invoice ──────────────────────────────────────────────────
  //
  // `invoices.status` is free-text and NULLABLE (001_initial_schema), and the
  // spellings that mean "closed out" live in src/lib/invoice-payability.ts —
  // which is why this reads the row and decides in TypeScript rather than
  // encoding that list a second time in a PostgREST filter. The write is still
  // a compare-and-set, on the exact status just observed, so two runs cannot
  // both settle it.
  //
  // The status guard is not optional, and `status <> 'paid'` alone would not
  // do: a REFUNDED invoice is not 'paid', so a resumed delivery or a
  // reconciliation pass would mark a bill ABCAC had already given the money
  // back for as paid again.
  if (settles(target, "invoice", "invoices")) {
    try {
      const { data: current, error: readError } = await admin
        .from("invoices")
        .select("id,status")
        .eq("id", recordId)
        .eq("member_id", memberId)
        .maybeSingle();
      if (readError) {
        const text = note("invoice-read", readError);
        if (retryable(readError)) failures.push(text);
      } else {
        const row = current as { id?: string; status?: string | null } | null;
        const status = row?.status ?? null;
        if (!row?.id) {
          note("invoice", "no invoice matched this payment");
        } else if (isPaidInvoiceStatus(status)) {
          // Already settled — nothing to do and nothing to report.
        } else if (isNonPayableInvoiceStatus(status)) {
          // Staff voided, cancelled or refunded this bill. Money arriving
          // against it is a refund question for a human, never a reason to
          // re-open it as paid.
          note("invoice", `invoice ${recordId} is closed out (${String(status)}) — not marking it paid`);
        } else {
          // `String(target.paymentIntent ?? "")` wrote the EMPTY STRING into
          // `stripe_payment_intent` whenever the session carried no payment
          // intent — a zero-amount Checkout session, or a subscription-mode
          // one where the charge hangs off an invoice rather than an intent.
          // An empty string is not a Stripe reference and is not "unknown"
          // either; it is a fabricated value in the column that is supposed to
          // name the payment. Absent is the truthful record, so the column is
          // only written when there is something to write.
          //
          // MEASURED, so nobody re-escalates this: it is data hygiene, not a
          // live defect. Provenance survived the empty string because this
          // same update stamps `stripe_session_id` with a real session id, and
          // `invoiceSettledThroughStripe` (lib/figures) is an OR over the two
          // columns — so the invoice still read as settled through Stripe, and
          // no receipt or revenue figure was ever wrong because of this. The
          // one reader of the column alone, /admin/invoices' reference cell,
          // uses `||` and so skipped the empty string too. The fix matters for
          // what comes next: the column cannot be made authoritative on its
          // own while a settled invoice may carry "" in it.
          //
          // NOT validated through `isRealStripeReference`, unlike the staged
          // reference in `mark_invoice_paid`. The difference is the source:
          // this value comes straight back from the Stripe API in the session
          // object, so it is real by construction, and a grammar check here
          // would only refuse a prefix Stripe introduces later. The registry's
          // value arrives on a staged action that a dispatcher executes later
          // without re-running the rule that staged it, which is why that one
          // is re-checked.
          const invoicePatch: Record<string, unknown> = {
            status: "paid",
            paid_at: new Date().toISOString(),
            stripe_session_id: target.sessionId,
          };
          const settledIntent =
            typeof target.paymentIntent === "string" ? target.paymentIntent.trim() : "";
          if (settledIntent) invoicePatch.stripe_payment_intent = settledIntent;
          let update = admin
            .from("invoices")
            .update(invoicePatch)
            .eq("id", recordId)
            .eq("member_id", memberId);
          // CAS on what we just read. `.is` for null, because PostgREST
          // cannot compare a null with `eq`.
          update = status === null ? update.is("status", null) : update.eq("status", status);
          const { data, error } = await update.select("id");
          if (error) {
            const text = note("invoice", error);
            if (retryable(error)) failures.push(text);
          } else if (rowCount(data) > 0) {
            transitions.push("invoice_paid");
          }
        }
      }
    } catch (err) {
      failures.push(note("invoice", err));
    }
  }

  // ── Application packet fee (initial cert, renewal, CEU workshop) ──────────
  if (settles(target, "application_fee", "applications")) {
    try {
      const { data, error } = await admin
        .from("applications")
        .update({ status: "under_review" })
        .eq("id", recordId)
        .eq("member_id", memberId)
        .eq("status", "submitted")
        .select("id");
      if (error) {
        const text = note("application-fee", error);
        if (retryable(error)) failures.push(text);
      } else if (rowCount(data) > 0) {
        transitions.push("application_under_review");
      }
      // The member's notice goes through ensureNotification whether or not the
      // status moved: a packet a staff member had already advanced still owes
      // the member word that their fee arrived, and the helper's own de-dupe
      // stops a redelivery saying it twice.
      if (notifiable(target, transitions.includes("application_under_review"))) {
        await ensureNotification(
          admin,
          applicationFeeNotification({
            memberId,
            applicationId: recordId,
            productName: target.productName,
          }),
          "settle:application-fee",
        );
      }
    } catch (err) {
      failures.push(note("application-fee", err));
    }
  }

  // ── Certification Sync ────────────────────────────────────────────────────
  // Payment moves the request into the review queue only. It does NOT change
  // credential dates or enable sync: ABCAC staff (or the guarded automation
  // workflow, when explicitly enabled) completes that review.
  if (settles(target, "certification_sync", "applications")) {
    try {
      const { data, error } = await admin
        .from("applications")
        .update({ status: "under_review" })
        .eq("id", recordId)
        .eq("member_id", memberId)
        .eq("app_type", "cert_sync")
        .eq("status", "submitted")
        .select("id");
      if (error) {
        const text = note("cert-sync", error);
        if (retryable(error)) failures.push(text);
      } else if (rowCount(data) > 0) {
        transitions.push("sync_under_review");
        try {
          await admin
            .from("member_tasks")
            .update({
              detail: `Certification Sync payment received. Application ${recordId}; Stripe session ${target.sessionId}. Review credential dates before approval.`,
            })
            .eq("member_id", memberId)
            .eq("title", "Review certification sync request")
            .eq("status", "open");
        } catch (err) {
          note("cert-sync-task", err);
        }
      }
    } catch (err) {
      failures.push(note("cert-sync", err));
    }
  }

  return { transitions, failure: failures.length ? failures.join("; ") : null };
}

/**
 * The staff work a newly paid exam seat creates, run ONLY when this call
 * performed the transition.
 *
 * Both used to run unconditionally inside the webhook's branch, so a second
 * delivery for one seat opened a second SMT task and pushed a second ClickUp
 * card. Best-effort: the seat is already paid and queued, and a failed task
 * must not cost the member their settled record.
 */
async function openTestingStaffTask(
  admin: Admin,
  target: SettleTarget,
  memberId: string,
  testingRequestId: string,
): Promise<void> {
  const exam = target.examCode || "IC&RC";
  const title = `Pre-register ${exam} exam candidate with SMT`;
  try {
    await admin.from("member_tasks").insert({
      member_id: memberId,
      title,
      detail: `Payment received. Review testing request ${testingRequestId}, complete SMT pre-registration, then mark the request complete.`,
      status: "open",
      priority: "high",
      visible_to_member: false,
    });
  } catch (err) {
    console.error("[settle:testing-task]", describeError(err));
  }
  const base = (target.siteUrl ?? process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  void pushTaskToClickUp({
    title,
    detail: `Payment received for testing request ${testingRequestId}.`,
    priority: "high",
    adminUrl: `${base}/admin/testing/${testingRequestId}`,
  });
}

/**
 * How many rows a compare-and-set changed.
 *
 * PostgREST answers `update(...).select()` with an ARRAY of the rows it
 * changed, so in production this is exact: `[]` means the status guard did not
 * match and there was no transition to react to.
 *
 * Anything that is not an array is read as ONE row, on purpose. If a client or
 * a deploy ever stopped returning the representation, the two readings fail in
 * opposite directions: "nothing changed" would skip the SMT staff task for a
 * seat that really was just paid for — which is the very defect this module
 * exists to close — while "something changed" at worst opens a duplicate task
 * that a human can close. The harmless failure is the one to choose.
 */
function rowCount(data: unknown): number {
  if (Array.isArray(data)) return data.length;
  return 1;
}
