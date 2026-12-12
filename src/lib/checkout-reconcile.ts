// ABCAC — find money that arrived and paperwork that never caught up, and
// finish it.
//
// ── WHAT THIS IS FOR, GIVEN THE WEBHOOK NOW RESUMES ─────────────────────────
// A webhook run that dies between the `payments` insert and the record update
// is repaired by the redelivery, because that redelivery now RESUMES
// (src/app/api/stripe/webhook/route.ts) and a failed settlement answers 5xx so
// Stripe asks again. That covers everything Stripe is willing to retry — three
// days of attempts.
//
// It does not cover what is left after that: a failure that outlasted Stripe's
// retries, a delivery Stripe never made, or a record left behind by a deploy
// older than the resume fix. For those, the only thing that can notice is a
// pass over the money itself. That is this module.
//
// It is ALSO the first automatic detector of the OTHER defect: two Checkout
// sessions for one record both paid. Migrations 056 / 074 reject the second
// settled intake row, so the money sits in `payments` with an intake row stuck
// at 'checkout_created' — documented as "a payment with no settled intake form
// in /admin/finance", i.e. something a human had to spot. It is now counted and
// reported under `refundCandidates`.
//
// ── WHAT IT WILL NOT DO ─────────────────────────────────────────────────────
// It never writes `payments` and never writes `payment_submissions`. Settling
// an intake row here would make a DUPLICATE payment look like a settled one and
// erase the very signal staff refund against. It only finishes the WORKFLOW
// record — the thing that blocks a member who has paid (examPaymentGate refuses
// to pre-register a candidate whose request is not marked paid) — and reports
// the rest for a human.
//
// ── PROVENANCE IS NOT OPTIONAL HERE ─────────────────────────────────────────
// `public.payments` holds 183 real Stripe charges AND 63 seeded `cs_demo_*`
// fabrications the owner has decided to keep. A sweep that acted on those
// would advance applications and mark invoices paid on the strength of money
// nobody paid — exactly the defect #203 closed in the automation engine. So
// every row goes through `isRealPayment` from src/lib/figures.ts, and the
// select NAMES ALL FOUR id columns (`STRIPE_ID_FIELDS`): a column missing from
// the row object is indistinguishable from a null, so a row from a short select
// classifies "unidentified" and is dropped, and a column that does not exist
// makes PostgREST answer 400 and takes the WHOLE select down.
//
// The rule is used as it stands and NOT narrowed. A `cs_live_`/`cs_test_`-only
// filter would zero all 183 historical charges, because the history importer
// writes charge ids (`ch_…`) and the `invoice.paid` handler writes invoice ids
// (`in_…`).
//
// ── WHAT HAS TO RUN IT ──────────────────────────────────────────────────────
// `GET /api/stripe/reconcile`, which is `CRON_SECRET`-gated exactly like
// /api/cron/reminders and /api/cron/automation-sweep. **CRON_SECRET is not set
// in Vercel today**, so that route answers 503 and nothing calls this on a
// schedule yet — the owner has to set the secret and point a schedule at it.
// vercel.json deliberately holds its cron count at two (the automation sweep
// rides along inside the daily reminders cron for that reason), so the cheapest
// wiring is one line in /api/cron/reminders rather than a third entry.
//
// That is a backstop with an owner action in front of it, which is why the
// webhook's own resume — needing no migration, no secret and no scheduler — is
// the primary fix and this is the safety net.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isRealPayment, paymentProvenance, type PaymentFigureRow } from "@/lib/figures";
import { RECORD_TABLE_BY_FORM_TYPE } from "@/lib/payment-linkage";
import { settleWorkflowRecord, type SettleTransition } from "@/lib/checkout-settle";
import { describeError } from "@/lib/member-safe-error";

type Admin = SupabaseClient;

/**
 * How far back a pass looks. Two weeks: long enough to cover a webhook failure
 * that outlasted Stripe's three days of retries plus a weekend, short enough
 * that an old payment staff have already dealt with by hand is not revisited
 * forever.
 */
export const RECONCILE_WINDOW_DAYS = 14;

/** Most payments one pass will look at. Bounds the work and the runtime. */
export const RECONCILE_LIMIT = 100;

/**
 * THE `payments` columns a pass reads, as one literal string.
 *
 * All four Stripe id columns are here because `isRealPayment` reads all four
 * (see the module header). Kept as a single exported constant so
 * tests/stripe-reconcile.test.ts can check it against both the provenance rule
 * and the real schema in supabase/migrations/ rather than by eye.
 */
export const RECONCILE_PAYMENT_COLUMNS =
  "id,member_id,payment_submission_id,product_name,status,created_at,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id";

/** The intake columns a pass needs to know what a payment was for. */
export const RECONCILE_SUBMISSION_COLUMNS =
  "id,member_id,form_type,linked_record_type,linked_record_id,status,form_payload";

interface PaymentRow extends PaymentFigureRow {
  id?: string;
  member_id?: string | null;
  payment_submission_id?: string | null;
  product_name?: string | null;
}

interface SubmissionRow {
  id?: string;
  member_id?: string | null;
  form_type?: string | null;
  linked_record_type?: string | null;
  linked_record_id?: string | null;
  status?: string | null;
  form_payload?: Record<string, unknown> | null;
}

export interface ReconcileReport {
  /** Paid `payments` rows inside the window that this pass looked at. */
  scanned: number;
  /** Of those, the ones Stripe can account for (`isRealPayment`). */
  real: number;
  /** Rows carrying ids Stripe could not have issued — the seeded demo money. */
  fabricated: number;
  /** Rows carrying no id at all: not attributable either way, never acted on. */
  unidentified: number;
  /** Real payments that settle no workflow record (ad-hoc catalog purchases). */
  noRecord: number;
  /** Records this pass finished, with the transitions it performed. */
  repaired: Array<{ paymentId: string; record: string; transitions: SettleTransition[] }>;
  /**
   * Real money whose intake row is not settled — the shape a second payment
   * for an already-paid record leaves behind (056 / 074 reject its 'paid'
   * write). A refund decision for a human; this never touches it.
   */
  refundCandidates: Array<{ paymentId: string; submissionStatus: string }>;
  /** Anything that went wrong, so a pass is never silently useless. */
  failures: string[];
}

function emptyReport(): ReconcileReport {
  return {
    scanned: 0,
    real: 0,
    fabricated: 0,
    unidentified: 0,
    noRecord: 0,
    repaired: [],
    refundCandidates: [],
    failures: [],
  };
}

/**
 * Finish the workflow records that recent real payments should have settled.
 *
 * Idempotent and cheap to repeat: `settleWorkflowRecord` is a compare-and-set
 * per record, so a pass over payments that are already settled performs no
 * transitions, sends no notices and opens no tasks. `alwaysNotify: false` is
 * what makes that true of the member notices too.
 */
export async function reconcileSettledPayments(
  admin: Admin,
  options: { windowDays?: number; limit?: number; now?: Date } = {},
): Promise<ReconcileReport> {
  const report = emptyReport();
  const now = options.now ?? new Date();
  const windowDays = options.windowDays ?? RECONCILE_WINDOW_DAYS;
  const limit = options.limit ?? RECONCILE_LIMIT;
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000).toISOString();

  let payments: PaymentRow[] = [];
  try {
    const { data, error } = await admin
      .from("payments")
      .select(RECONCILE_PAYMENT_COLUMNS)
      .eq("status", "paid")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) {
      report.failures.push(`payments read failed: ${describeError(error)}`);
      return report;
    }
    payments = Array.isArray(data) ? (data as PaymentRow[]) : [];
  } catch (err) {
    report.failures.push(`payments read threw: ${describeError(err)}`);
    return report;
  }

  report.scanned = payments.length;

  const real: PaymentRow[] = [];
  for (const row of payments) {
    if (isRealPayment(row)) {
      real.push(row);
      continue;
    }
    // Counted under its own name rather than quietly dropped, the way
    // src/lib/figures.ts reports its exclusions.
    if (paymentProvenance(row) === "fabricated") report.fabricated += 1;
    else report.unidentified += 1;
  }
  report.real = real.length;

  const submissionIds = Array.from(
    new Set(real.map((row) => String(row.payment_submission_id ?? "")).filter(Boolean)),
  );
  if (submissionIds.length === 0) {
    report.noRecord = real.length;
    return report;
  }

  const submissions = new Map<string, SubmissionRow>();
  try {
    const { data, error } = await admin
      .from("payment_submissions")
      .select(RECONCILE_SUBMISSION_COLUMNS)
      .in("id", submissionIds);
    if (error) {
      report.failures.push(`payment_submissions read failed: ${describeError(error)}`);
      return report;
    }
    for (const row of (Array.isArray(data) ? data : []) as SubmissionRow[]) {
      if (row?.id) submissions.set(String(row.id), row);
    }
  } catch (err) {
    report.failures.push(`payment_submissions read threw: ${describeError(err)}`);
    return report;
  }

  for (const payment of real) {
    const paymentId = String(payment.id ?? "");
    const submission = submissions.get(String(payment.payment_submission_id ?? ""));
    if (!submission) {
      report.noRecord += 1;
      continue;
    }

    const intakeStatus = String(submission.status ?? "").trim().toLowerCase();
    if (intakeStatus !== "paid" && intakeStatus !== "refunded") {
      // Money recorded, intake row never settled. Either the run died before
      // it, or 056 / 074 refused it because a second session for this record
      // was already paid. Reported, never written: settling it here would
      // erase the signal staff refund against.
      report.refundCandidates.push({ paymentId, submissionStatus: intakeStatus || "unknown" });
    }

    const formType = String(submission.form_type ?? "");
    const table = RECORD_TABLE_BY_FORM_TYPE[formType] ?? "";
    const recordType = String(submission.linked_record_type ?? "");
    const recordId = String(submission.linked_record_id ?? "");
    const memberId = String(submission.member_id ?? payment.member_id ?? "");
    // A form type that settles no record (an ad-hoc catalog purchase), or a
    // pair that disagrees — the same rule the webhook applies, because a
    // mismatched pair settles nothing anywhere.
    if (!table || table !== recordType || !recordId || !memberId) {
      report.noRecord += 1;
      continue;
    }

    const examCode = typeof submission.form_payload?.examCode === "string"
      ? submission.form_payload.examCode
      : null;

    const settlement = await settleWorkflowRecord(admin, {
      formType,
      linkedRecordType: recordType,
      linkedRecordId: recordId,
      memberId,
      sessionId: String(payment.stripe_session_id ?? ""),
      paymentIntent: payment.stripe_payment_intent ?? null,
      examCode,
      productName: payment.product_name ?? null,
      // Only tell the member when something actually moved: this pass sees the
      // same payments again tomorrow.
      alwaysNotify: false,
    });
    if (settlement.failure) {
      report.failures.push(`payment ${paymentId}: ${settlement.failure}`);
    }
    if (settlement.transitions.length > 0) {
      report.repaired.push({
        paymentId,
        record: `${recordType}:${recordId}`,
        transitions: settlement.transitions,
      });
      console.warn(
        `[checkout-reconcile] finished ${recordType} ${recordId} for payment ${paymentId}: ${settlement.transitions.join(", ")}`,
      );
    }
  }

  return report;
}
