"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { issueRefund } from "./refund-actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import {
  REFUND_REFUSED_FABRICATED,
  REFUND_REFUSED_FABRICATED_TEXT,
} from "@/lib/admin-payment-provenance";
import {
  REFUND_GATE_UNRECORDED,
  REFUND_GATE_UNRECORDED_TEXT,
} from "@/lib/automation/workflows/refund-void";
import { adminActionMessage } from "@/lib/admin-action-error";

// Staff-facing refund control on the payment detail page. The amount box is
// optional: left blank it refunds everything still outstanding on the charge,
// and a smaller amount issues a partial refund. Authorization is re-checked
// server-side in issueRefund — this component is UI only.

const REASONS = [
  { value: "requested_by_customer", label: "Requested by customer" },
  { value: "duplicate", label: "Duplicate charge" },
  { value: "fraudulent", label: "Fraudulent" },
];

const ERROR_TEXT: Record<string, string> = {
  bad_request: "Enter a valid refund amount.",
  unauthorized: "Your session expired — sign in again.",
  forbidden: "Only ABCAC staff can issue refunds.",
  payments_not_configured: "Stripe is not configured on this deployment.",
  payment_not_found: "This payment record no longer exists.",
  nothing_to_refund: "This payment has no amount to refund.",
  already_refunded: "This payment is already fully refunded.",
  amount_exceeds_remaining: "That is more than the amount still refundable.",
  no_stripe_reference:
    "This older record has no Stripe charge reference — refund it from the Stripe dashboard.",
  // The server action refuses a seeded row before it ever reaches Stripe. The
  // page normally blocks the whole panel for such a row, so this is the belt
  // for the braces: a row re-classified between render and submit still reads
  // as staff-facing copy rather than a Stripe API message.
  [REFUND_REFUSED_FABRICATED]: REFUND_REFUSED_FABRICATED_TEXT,
  // The run that records the human decision could not be written, so the
  // action stopped before Stripe. Staff need to know nothing moved.
  [REFUND_GATE_UNRECORDED]: REFUND_GATE_UNRECORDED_TEXT,
};

function dollars(cents: number) {
  return (cents / 100).toFixed(2);
}

export function RefundPanel({
  paymentId,
  remainingCents,
  currency,
  blockedReason,
}: {
  paymentId: string;
  remainingCents: number;
  currency: string;
  blockedReason?: string | null;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState(REASONS[0].value);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ amountCents: number; full: boolean; recorded: boolean } | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  function submit() {
    setError(null);
    startTransition(async () => {
      const res = await issueRefund(paymentId, { amount: amount.trim() || null, reason, note });
      if (res.ok) {
        setDone({ amountCents: res.amountCents, full: res.full, recorded: res.recorded });
        setConfirmed(false);
        setAmount("");
        setNote("");
      } else {
        setError(ERROR_TEXT[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  return (
    <section className="rounded-xl border border-accent/30 bg-surface p-5 sm:p-6">
      <h2 className="text-lg font-bold">Issue a refund</h2>
      <p className="mt-1 text-sm text-muted">
        Refunds are never automated — a staff member decides each one, and the decision is recorded in
        the automation run history and the audit log. {dollars(remainingCents)} {currency.toUpperCase()}{" "}
        is still refundable on this charge.
      </p>

      {blockedReason ? (
        <p className="mt-4 text-sm font-semibold text-accent">{blockedReason}</p>
      ) : (
        // Write gate — branch 2 (admin-capabilities.tsx). The panel says how
        // much is still refundable; a dead Refund button still tells the reader
        // a refund is possible, where hiding it would not.
        <ReadOnlyFieldset action="Issuing a refund">
          <>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <label className="text-sm">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Amount ({currency.toUpperCase()})
                </span>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder={`${dollars(remainingCents)} (full)`}
                  className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2"
                />
              </label>
              <label className="text-sm">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted">Reason</span>
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2"
                >
                  {REASONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Internal note
                </span>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2"
                />
              </label>
            </div>

            <label className="mt-4 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-1"
              />
              <span>
                I confirm this refund should be sent to the payer now. Money leaves ABCAC&apos;s Stripe
                account immediately.
              </span>
            </label>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button size="sm" disabled={pending || !confirmed} onClick={submit}>
                {pending ? "Refunding…" : amount.trim() ? "Refund this amount" : "Refund in full"}
              </Button>
              {error ? <span className="text-sm font-semibold text-accent">{error}</span> : null}
            </div>
          </>
        </ReadOnlyFieldset>
      )}

      {done ? (
        <>
          <p className="mt-4 text-sm font-semibold text-brand">
            {done.full ? "Full refund" : "Partial refund"} of {dollars(done.amountCents)}{" "}
            {currency.toUpperCase()} sent to Stripe. Reload to see the confirmed state.
          </p>
          {done.recorded ? null : (
            // The refund is real; our own row is not yet. Saying so here is the
            // difference between staff reconciling now and someone finding the
            // disagreement in Finance much later.
            <p className="mt-2 text-sm font-semibold text-accent">
              Stripe accepted the refund, but this payment record could not be updated, so Finance
              still shows the earlier refunded total. It should correct itself when Stripe&apos;s
              confirmation arrives — if it has not, reconcile this payment by hand.
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
