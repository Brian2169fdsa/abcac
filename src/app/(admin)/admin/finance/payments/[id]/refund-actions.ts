"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import {
  recordRefundVoidIntent,
  resolveRefundVoidRun,
  REFUND_VOID_RULE_VERSION,
  REFUND_VOID_WORKFLOW,
  REFUND_GATE_UNRECORDED,
} from "@/lib/automation/workflows/refund-void";
import { adminRefundRefusal } from "@/lib/admin-payment-provenance";

// Admin-facing refund action for Admin → Finance → payment detail.
//
// This is the ONLY path that moves money out of ABCAC's Stripe account, and it
// deliberately reuses the refund_void human gate rather than inventing a second
// one: refund_void has no registry executor and its rule always escalates, so a
// refund can only ever be issued by a human. That human decision is recorded as
// an escalated automation run BEFORE the Stripe call and closed "approved"
// (resolved_by = the admin) after it, so the console shows the same run history
// an engine decision would have.
//
// Security follows the (admin) server-action pattern exactly:
// requireCaller() re-reads portal_role from the cookie-bound session →
// isAdminRole gate → createSupabaseAdminClient() (service role) write →
// admin_audit_log → revalidatePath. The client never carries authorization.

export type RefundResult =
  | {
      ok: true;
      refundId: string;
      amountCents: number;
      full: boolean;
      /**
       * Whether OUR `payments` row was updated to match the refund Stripe
       * accepted. False means the money moved but this database did not
       * record it, so Finance still shows the old figure until Stripe's
       * `charge.refunded` webhook lands. The refund is real either way, which
       * is why this is a successful result and not an error — but staff are
       * told, because an unqualified "Full refund issued" next to an unchanged
       * Finance total is the kind of disagreement nobody chases until it is a
       * reconciliation problem.
       */
      recorded: boolean;
    }
  | { ok: false; error: string };

const PAYMENT_PAGE = (id: string) => `/admin/finance/payments/${id}`;
const FINANCE_PAGE = "/admin/finance";

/** Stripe's accepted refund reasons. Anything else is rejected. */
const REFUND_REASONS = ["requested_by_customer", "duplicate", "fraudulent"] as const;
type RefundReason = (typeof REFUND_REASONS)[number];

interface PaymentRow {
  id: string;
  member_id: string | null;
  product_name: string | null;
  amount_cents: number | null;
  amount_refunded_cents: number | null;
  currency: string | null;
  status: string | null;
  // All four id columns the provenance rule reads, not just the two the Stripe
  // call needs — see src/lib/admin-payment-provenance.ts.
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  stripe_charge_id: string | null;
  stripe_event_id: string | null;
}

/** Re-read the caller from the cookie session. Returns the user id + role. */
async function requireCaller(): Promise<
  | { ok: true; userId: string; role: string | null }
  | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  return { ok: true, userId: user.id, role: profile?.portal_role ?? null };
}

/**
 * Issue a Stripe refund against a recorded payment. ADMIN-GATED.
 *
 * `amount` is dollars; omit it (or pass null) to refund the full remaining
 * amount. A partial refund is never recorded as a full one: the row keeps
 * status "paid" with refund_status "partial", and only a refund that takes the
 * refunded total to the charge amount moves it to status "refunded" — the same
 * rule the `charge.refunded` webhook applies when Stripe confirms.
 */
export async function issueRefund(
  paymentId: string,
  input: { amount?: number | string | null; reason?: string | null; note?: string | null } = {},
): Promise<RefundResult> {
  if (!paymentId) return { ok: false, error: "bad_request" };

  const reason: RefundReason = REFUND_REASONS.includes((input.reason ?? "") as RefundReason)
    ? (input.reason as RefundReason)
    : "requested_by_customer";
  const note = (input.note ?? "").trim() || null;

  // Requested amount in cents; null means "all that is left".
  let requestedCents: number | null = null;
  if (input.amount !== undefined && input.amount !== null && String(input.amount).trim() !== "") {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "bad_request" };
    requestedCents = Math.round(amount * 100);
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  if (!isStripeConfigured) return { ok: false, error: "payments_not_configured" };

  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("payments")
    // `stripe_session_id` and `stripe_event_id` are selected for the
    // provenance refusal below, not for the Stripe call. `paymentProvenance`
    // reads four id columns and a column absent from a PostgREST row object is
    // indistinguishable from one that is null, so without them a seeded row
    // whose marker sits in `stripe_session_id` would read as "unidentified"
    // and sail past the refusal.
    .select(
      "id,member_id,product_name,amount_cents,amount_refunded_cents,currency,status,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id",
    )
    .eq("id", paymentId)
    .maybeSingle();
  const payment = data as PaymentRow | null;
  if (!payment) return { ok: false, error: "payment_not_found" };

  // PROVENANCE REFUSAL — before the amount arithmetic, before the escalated
  // automation run is recorded and long before `stripe.refunds.create`.
  //
  // `public.payments` holds 63 seeded rows that are not money (see
  // src/lib/admin-payment-provenance.ts, where this rule is stated once). There
  // is no Stripe object behind one, so a refund attempt could only end in a
  // Stripe API error — raw, in staff-facing UI, after an escalated run had
  // already been written claiming a refund was being issued. The `ch_…` /
  // `in_…` / `pi_…` grammar of a real id is what is checked, NOT a `cs_demo_`
  // blocklist, so a fake id in any of the four columns is caught and all 183
  // historical charges still refund exactly as they did.
  //
  // Real rows take no new branch: this returns null for every row Stripe can
  // account for.
  const provenanceRefusal = adminRefundRefusal(payment);
  if (provenanceRefusal) return { ok: false, error: provenanceRefusal };

  const chargeAmount = payment.amount_cents ?? 0;
  const alreadyRefunded = payment.amount_refunded_cents ?? 0;
  const remaining = chargeAmount - alreadyRefunded;
  if (chargeAmount <= 0) return { ok: false, error: "nothing_to_refund" };
  if (remaining <= 0 || payment.status === "refunded") return { ok: false, error: "already_refunded" };

  const amountCents = requestedCents ?? remaining;
  if (amountCents > remaining) return { ok: false, error: "amount_exceeds_remaining" };

  // Without a Stripe reference there is nothing to refund against — older rows
  // predate the reference columns (migration 056) and must be refunded in the
  // Stripe dashboard instead.
  if (!payment.stripe_payment_intent && !payment.stripe_charge_id) {
    return { ok: false, error: "no_stripe_reference" };
  }

  const full = amountCents >= remaining;
  const currency = payment.currency ?? "usd";

  // Human gate: record the escalated refund_void run BEFORE the money moves.
  const runId = await recordRefundVoidIntent(admin, {
    entityType: "payment",
    entityId: payment.id,
    memberId: payment.member_id,
    summary:
      `Admin refund of ${(amountCents / 100).toFixed(2)} ${currency.toUpperCase()} on payment ` +
      `${payment.product_name ?? payment.id} (${full ? "full" : "partial"}, reason ${reason})` +
      `${note ? ` — ${note}` : ""}. Refunds are never automated; issued by staff.`,
    anomalies: full ? [] : ["partial_refund"],
  });

  // The gate is only a gate if it was actually written. `recordRefundVoidIntent`
  // returns null when that insert failed, and this is the one code path that
  // moves money out of ABCAC's Stripe account — so it stops here rather than
  // refunding with `automation_run_id: null` in the audit log and an empty
  // `abcac_automation_run_id` in Stripe's own metadata. The header above and
  // the panel's own sentence to staff ("the decision is recorded in the
  // automation run history and the audit log") both promise this ordering;
  // before this check they were promises the code did not keep.
  //
  // Refusing costs a retry. Proceeding costs a refund nobody can account for.
  if (!runId) return { ok: false, error: REFUND_GATE_UNRECORDED };

  let refundId: string;
  try {
    const refund = await stripe.refunds.create(
      {
        ...(payment.stripe_payment_intent
          ? { payment_intent: payment.stripe_payment_intent }
          : { charge: payment.stripe_charge_id as string }),
        amount: amountCents,
        reason,
        metadata: {
          abcac_payment_id: payment.id,
          abcac_admin_id: caller.userId,
          abcac_automation_run_id: runId ?? "",
          ...(note ? { abcac_note: note.slice(0, 450) } : {}),
        },
      },
      {
        // A double-submit with the same amount returns the SAME refund instead
        // of refunding twice. `alreadyRefunded` keeps the key distinct from a
        // legitimate later refund of the same size.
        idempotencyKey: `abcac-refund:${payment.id}:${alreadyRefunded}:${amountCents}`,
      },
    );
    refundId = refund.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : "refund_failed";
    await resolveRefundVoidRun(admin, runId, caller.userId, "failed", `Stripe refund failed: ${message}`);
    try {
      await admin.from("admin_audit_log").insert({
        admin_id: caller.userId,
        action: "payment_refund_failed",
        target_table: "payments",
        target_id: payment.id,
        details: { amount_cents: amountCents, reason, note, error: message },
        decision_tier: "escalate",
        rule_version: REFUND_VOID_RULE_VERSION,
        automation_run_id: runId,
      });
    } catch {
      /* best-effort */
    }
    return { ok: false, error: message };
  }

  // Optimistic state write so Finance reflects the refund immediately; the
  // `charge.refunded` webhook writes the same shape when Stripe confirms, so
  // whichever lands second is a no-op repeat of the same values.
  const refundedTotal = alreadyRefunded + amountCents;
  const { error: updateError } = await admin
    .from("payments")
    .update({
      amount_refunded_cents: refundedTotal,
      refund_status: full ? "full" : "partial",
      refunded_at: new Date().toISOString(),
      refund_reason: reason,
      ...(full ? { status: "refunded" } : {}),
    })
    .eq("id", payment.id);
  const recorded = !updateError;
  if (updateError) {
    // The refund DID go through — never report failure, but make it loud, and
    // carry the fact back to the caller so staff see it too. Logging alone put
    // this only where no admin looks.
    console.error("refund recorded at Stripe but payments update failed:", updateError.message);
  }

  await resolveRefundVoidRun(admin, runId, caller.userId, "approved");

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      approved_by: caller.userId,
      action: "payment_refunded",
      target_table: "payments",
      target_id: payment.id,
      details: {
        workflow: REFUND_VOID_WORKFLOW,
        member_id: payment.member_id,
        amount_cents: amountCents,
        full,
        reason,
        note,
        stripe_refund_id: refundId,
        // Our own row did not take the update, so the entry says so rather
        // than leaving payload_after asserting a state nothing wrote.
        ...(recorded ? {} : { payments_row_updated: false }),
      },
      decision_tier: "escalate",
      rule_version: REFUND_VOID_RULE_VERSION,
      automation_run_id: runId,
      payload_before: { status: payment.status, amount_refunded_cents: alreadyRefunded },
      // The state the row is actually in now. When the update above failed the
      // row still holds the "before" values, and an audit trail that claims a
      // change nothing made is worse than no entry at all.
      payload_after: recorded
        ? { status: full ? "refunded" : payment.status, amount_refunded_cents: refundedTotal }
        : { status: payment.status, amount_refunded_cents: alreadyRefunded },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(PAYMENT_PAGE(payment.id));
  revalidatePath(FINANCE_PAGE);
  if (payment.member_id) revalidatePath(`/admin/members/${payment.member_id}`);
  return { ok: true, refundId, amountCents, full, recorded };
}
