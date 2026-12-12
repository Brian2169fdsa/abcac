"use client";

import { useState, useTransition } from "react";
import { voidInvoice } from "./invoice-actions";
import { ReadOnlyNotice, useCanWrite } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

// Staff-facing void control on Admin → Invoices & Receipts.
//
// Two clicks on purpose: the first arms it, the second does it. Voiding is not
// destructive (a mistaken void is reopened to "unpaid" from the member's detail
// page) but it does stop the member paying, so it should not happen on a
// mis-click. Authorization is re-checked server-side in voidInvoice — this
// component is UI only.

const ERROR_TEXT: Record<string, string> = {
  bad_request: "That invoice reference is not valid.",
  unauthorized: "Your session expired — sign in again.",
  forbidden: "Only ABCAC staff can void an invoice.",
  invoice_not_found: "This invoice no longer exists.",
  invoice_paid: "This invoice is paid. Refund it from Finance → the payment instead.",
  invoice_already_closed: "This invoice is already closed out.",
};

function VoidInvoiceButtonControl({ invoiceId }: { invoiceId: string }) {
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();

  if (done) {
    return <span className="text-xs font-semibold text-muted">Voided — reload to refresh</span>;
  }

  if (!armed) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => { setError(null); setArmed(true); }}
          className="text-xs font-semibold text-accent hover:underline"
        >
          Void
        </button>
        {error ? <span className="text-xs font-semibold text-accent">{error}</span> : null}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await voidInvoice(invoiceId);
            if (res.ok) {
              setDone(true);
            } else {
              setError(ERROR_TEXT[res.error] ?? adminActionMessage(res.error));
              setArmed(false);
            }
          })
        }
        className="rounded-full bg-accent px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Voiding…" : "Confirm void"}
      </button>
      <button
        type="button"
        onClick={() => setArmed(false)}
        className="text-xs font-semibold text-muted hover:underline"
      >
        Cancel
      </button>
      {error ? <span className="text-xs font-semibold text-accent">{error}</span> : null}
    </span>
  );
}

/** Write gate — branch 1 (a bare action button; see admin-capabilities.tsx). */
export function VoidInvoiceButton(props: { invoiceId: string }) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Voiding an invoice" />;
  return <VoidInvoiceButtonControl {...props} />;
}
