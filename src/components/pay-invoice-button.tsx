"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkoutErrorMessage } from "@/lib/checkout-error-copy";
import { PAYMENTS_PAUSED_TITLE, paymentsEnabled } from "@/lib/feature-flags";

/**
 * Pays one ABCAC invoice through Stripe Checkout.
 *
 * Failures are rendered next to the button rather than raised in a browser
 * `alert()`: an alert loses the member's place on the invoice table, cannot be
 * read by anyone using a screen reader after it is dismissed, and said
 * "Could not start checkout." for every cause — including an invoice ABCAC had
 * already closed, where trying again can only fail the same way. The copy for
 * each route answer lives in `src/lib/checkout-error-copy.ts`.
 */
export function PayInvoiceButton({ invoiceId }: { invoiceId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!paymentsEnabled) {
    return (
      <span
        className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800"
        title="Pay by check or money order until online payment opens."
      >
        {PAYMENTS_PAUSED_TITLE}
      </span>
    );
  }

  async function pay() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/invoice-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_id: invoiceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.url) {
        window.location.href = data.url as string;
        return;
      }
      setError(
        checkoutErrorMessage(data?.error, {
          alreadyPaid:
            "ABCAC has already settled or closed this invoice — refresh the page to see its status.",
          fallback: "Payment could not start. Please try again, or contact ABCAC.",
        }),
      );
    } catch {
      setError(checkoutErrorMessage(null));
    }
    setLoading(false);
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button size="sm" variant="accent" onClick={pay} disabled={loading}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Pay Now"}
      </Button>
      {error && (
        <span className="text-xs text-red-600" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
