"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPrice, getProductBySlug } from "@/lib/catalog";
import { checkoutErrorMessage } from "@/lib/checkout-error-copy";
import { PAYMENTS_PAUSED_TITLE, paymentsEnabled } from "@/lib/feature-flags";

/** Flow-specific wording; everything else comes from checkoutErrorMessage. */
const RECIPROCITY_COPY = {
  alreadyPaid: "This fee is already paid — refresh the page.",
  fallback: "Payment could not start. Contact ABCAC and we will invoice this fee.",
};

/** Catalog slug for the IC&RC transfer fee, as src/lib/portal-routing.ts names it. */
const RECIPROCITY_SLUG = "icrc-reciprocity-transfer";

/**
 * Resume payment of the IC&RC transfer fee on an existing reciprocity request.
 *
 * ReciprocityForm (src/components/portal-forms.tsx) saves the request FIRST and
 * then starts Checkout, and on any failure — a transient error, payments
 * paused, an unseeded price — it falls back to a note that the request is saved
 * and refreshes the page. Cancelling at Stripe lands the member back on
 * /account/requests the same way. In both cases the request sat in the history
 * list reading "Awaiting payment" with NO way to pay it: unlike
 * /account/testing ("Complete payment") and /account/certification-sync ("Pay …
 * securely"), the reciprocity fee had no resume path anywhere in the portal, so
 * a member who got that far could only wait for staff to invoice them by hand.
 * That form now points at this button by name through
 * RECIPROCITY_CHECKOUT_COPY.fallback, and translates the route's code through
 * the same checkoutErrorMessage map this file does.
 *
 * The amount is read from the catalog — the same source of truth Stripe prices
 * off — rather than typed here, so the button can never quote a stale fee.
 */
export function ReciprocityPayButton({ requestId }: { requestId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const product = getProductBySlug(RECIPROCITY_SLUG);
  const label = product ? `Pay ${formatPrice(product)} fee` : "Pay transfer fee";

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
      const response = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: RECIPROCITY_SLUG, reciprocityRequestId: requestId }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data?.url) {
        window.location.href = data.url as string;
        return;
      }
      setError(checkoutErrorMessage(data?.error, RECIPROCITY_COPY));
    } catch {
      setError(checkoutErrorMessage(null, RECIPROCITY_COPY));
    }
    setLoading(false);
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button size="sm" variant="accent" onClick={pay} disabled={loading}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : label}
      </Button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
