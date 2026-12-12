// ABCAC — refund_void rule (PERMANENT HUMAN GATE — escalate-only).
//
// Moving money OUT (refunding a payment / voiding an invoice) is never
// automated. There is no sweep for this workflow; it is dispatched ad hoc when
// refund intent appears (member request, chargeback signal, admin tooling).
// This rule is registered so that even then, the deterministic pass is always
// decisive at tier "escalate" with NO staged action — the dispatcher records an
// escalated run and a human takes it from there. No refund executor exists in
// the registry, so an automated refund cannot run even by mistake.

import type { SupabaseClient } from "@supabase/supabase-js";
import { formatCents } from "@/lib/format";
import type { DispatchInput, RuleResult } from "../types";

export const REFUND_VOID_RULE_VERSION = "refund-1";
export const REFUND_VOID_WORKFLOW = "refund_void";

interface InvoiceRow {
  id: string;
  member_id: string | null;
  invoice_number: string | null;
  status: string | null;
  amount_cents: number | null;
  paid_at: string | null;
}

export async function refundVoidRule(
  admin: SupabaseClient,
  input: DispatchInput,
): Promise<RuleResult | null> {
  // Always decisive, always escalate — never an action, regardless of state.
  const base = {
    decisive: true as const,
    tier: "escalate" as const,
    ruleVersion: REFUND_VOID_RULE_VERSION,
  };

  if (!input.entityId) {
    return { ...base, anomalies: ["missing_entity"], summary: "Refund/void request with no invoice id — review manually." };
  }

  const { data } = await admin
    .from("invoices")
    .select("id,member_id,invoice_number,status,amount_cents,paid_at")
    .eq("id", input.entityId)
    .maybeSingle();
  const inv = data as InvoiceRow | null;
  if (!inv) {
    return { ...base, anomalies: ["not_found"], summary: "Refund/void requested for an invoice that does not exist — review manually." };
  }

  const num = inv.invoice_number ?? inv.id;
  const amount =
    typeof inv.amount_cents === "number" ? formatCents(inv.amount_cents) : "unknown amount";
  const paid = inv.paid_at ? `, paid ${inv.paid_at.slice(0, 10)}` : "";

  return {
    ...base,
    summary:
      `Refund/void intent on invoice ${num} (${amount}, status ${inv.status ?? "unknown"}${paid}). ` +
      `Refunds and voids are never automated — human decision required.`,
  };
}

// ── Ad-hoc human-gate records ────────────────────────────────────────────────
//
// There is no sweep and no registry executor for this workflow, so a refund is
// only ever issued by a human in the admin console. These two helpers give that
// human path the SAME run history and approval semantics the engine uses:
//
//   recordRefundVoidIntent()  → an `escalated` run, tier "escalate" (what the
//                               rule above always returns), written BEFORE the
//                               money moves, so a crash mid-refund still leaves
//                               a visible escalation in the console.
//   resolveRefundVoidRun()    → closes that run "approved" (with resolved_by =
//                               the admin who signed off) or "failed".
//
// They write automation_runs directly — NOT through dispatch() — because this is
// an ad-hoc, human-initiated record: the workflow's `enabled` kill switch and the
// global pause exist to stop the engine acting on its own, and must never block
// or silently swallow a staff member's refund decision.

export interface RefundVoidIntent {
  entityType: "payment" | "invoice";
  entityId: string;
  memberId?: string | null;
  summary: string;
  anomalies?: string[];
}

/**
 * Record an escalated refund/void run. Best-effort: returns the run id, or null
 * when the insert fails — the audit record must never block the human decision.
 */
export async function recordRefundVoidIntent(
  admin: SupabaseClient,
  intent: RefundVoidIntent,
): Promise<string | null> {
  try {
    const { data, error } = await admin
      .from("automation_runs")
      .insert({
        workflow: REFUND_VOID_WORKFLOW,
        entity_type: intent.entityType,
        entity_id: intent.entityId,
        member_id: intent.memberId ?? null,
        tier: "escalate",
        rule_version: REFUND_VOID_RULE_VERSION,
        staged_action: null, // never an action — no refund executor exists
        anomaly_flags: intent.anomalies ?? [],
        summary: intent.summary,
        status: "escalated",
      })
      .select("id")
      .maybeSingle();
    if (error) {
      // supabase-js RESOLVES a failed insert, so without reading `error` this
      // returns null indistinguishably from a write that simply came back
      // empty. The caller refuses the refund either way; log it so the cause is
      // recoverable instead of a silent null.
      console.error("[refund-void] could not record the refund/void intent:", error.message);
      return null;
    }
    return (data as { id?: string } | null)?.id ?? null;
  } catch (err) {
    console.error(
      "[refund-void] could not record the refund/void intent:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/**
 * The error code `issueRefund` returns when the escalated run that records the
 * human decision could not be written. Kept next to the rule so the server
 * action and the panel's copy cannot drift, matching
 * REFUND_REFUSED_FABRICATED in src/lib/admin-payment-provenance.ts.
 */
export const REFUND_GATE_UNRECORDED = "refund_gate_unrecorded";

/** Staff-facing copy for that code, rendered by the refund panel. */
export const REFUND_GATE_UNRECORDED_TEXT =
  "No refund was issued. The decision could not be written to the run history first, " +
  "and a refund is never sent to Stripe without that record. Nothing has moved — try again.";

/** Close an escalated refund/void run once the human has acted. Best-effort. */
export async function resolveRefundVoidRun(
  admin: SupabaseClient,
  runId: string | null,
  resolvedBy: string,
  outcome: "approved" | "failed",
  summary?: string,
): Promise<void> {
  if (!runId) return;
  try {
    await admin
      .from("automation_runs")
      .update({
        status: outcome,
        resolved_by: resolvedBy,
        resolved_at: new Date().toISOString(),
        ...(summary ? { summary } : {}),
      })
      .eq("id", runId);
  } catch {
    /* best-effort */
  }
}
