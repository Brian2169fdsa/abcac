"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { recordOfflinePaymentAction } from "@/app/(admin)/admin/finance/offline-payment-actions";

const field =
  "h-9 w-full rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Keep in step with OFFLINE_PAYMENT_METHODS in src/lib/offline-payments.ts
// (the server action validates the value; this list is only the menu).
const METHODS = [
  { value: "check", label: "Check" },
  { value: "money_order", label: "Money order" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
] as const;

type TargetType = "testing_request" | "invoice" | "application" | "reciprocity_request";

/** Today's date (YYYY-MM-DD) in the staff member's own timezone, for the date input. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Staff-only "Record offline payment" control: a button that opens a small
 * inline form (amount, method, reference, received date, note). The server
 * action re-checks the admin role and validates everything again — nothing
 * here is trusted. Used on the exam request, invoice, application and
 * reciprocity admin screens for items that are still unpaid.
 */
export function RecordOfflinePayment({
  targetType,
  targetId,
  memberId,
  defaultAmountCents,
  amountLocked = false,
  compact = false,
}: {
  targetType: TargetType;
  targetId: string;
  memberId: string;
  /** Prefills the amount (catalog price / invoice total). */
  defaultAmountCents?: number | null;
  /** Invoices: the amount must equal the invoice total, so the field is read-only. */
  amountLocked?: boolean;
  /** Smaller trigger button for table rows. */
  compact?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(defaultAmountCents ? (defaultAmountCents / 100).toFixed(2) : "");
  const [method, setMethod] = useState<string>("check");
  const [reference, setReference] = useState("");
  const [receivedOn, setReceivedOn] = useState(localToday);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [warning, setWarning] = useState("");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending || done) return;
    setError("");
    const dollars = Number(amount);
    const amountCents = Math.round(dollars * 100);
    if (!Number.isFinite(dollars) || amountCents <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }
    if (!receivedOn) {
      setError("Enter the date the payment was received.");
      return;
    }
    startTransition(async () => {
      const result = await recordOfflinePaymentAction({
        targetType,
        targetId,
        memberId,
        amountCents,
        method,
        reference,
        receivedOn,
        note,
      });
      if (!result.ok) {
        setError(
          result.error === "forbidden" || result.error === "unauthorized"
            ? "You are not authorized to record payments."
            : result.error,
        );
        return;
      }
      setWarning(result.warning ?? "");
      setDone(true);
      setOpen(false);
      router.refresh();
    });
  }

  if (done) {
    return (
      <span className="block text-sm">
        <span className="font-semibold text-success">Offline payment recorded.</span>
        {warning && (
          <span role="alert" className="mt-1 block text-amber-700">
            {warning}
          </span>
        )}
      </span>
    );
  }

  if (!open) {
    return (
      <Button type="button" size={compact ? "sm" : undefined} variant="outline" onClick={() => setOpen(true)}>
        Record offline payment
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="min-w-[16rem] max-w-md space-y-3 rounded-xl border border-line bg-bg p-4 text-left">
      <div className="text-sm font-semibold text-ink">Record offline payment</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Amount (USD)</span>
          <input
            className={field}
            type="number"
            min="0.01"
            step="0.01"
            required
            value={amount}
            readOnly={amountLocked}
            onChange={(e) => setAmount(e.target.value)}
            disabled={pending}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Method</span>
          <select className={field} value={method} onChange={(e) => setMethod(e.target.value)} disabled={pending}>
            {METHODS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Check / reference # (optional)</span>
          <input className={field} maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} disabled={pending} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Date received</span>
          <input
            className={field}
            type="date"
            required
            max={localToday()}
            value={receivedOn}
            onChange={(e) => setReceivedOn(e.target.value)}
            disabled={pending}
          />
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-muted">Staff note (optional, kept in the audit log)</span>
        <input className={field} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} disabled={pending} />
      </label>
      <p className="text-xs text-muted">
        Marks this item paid, notifies the member, and adds the payment to Finance. This cannot be undone from here.
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Recording…" : "Record payment"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => { setOpen(false); setError(""); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
