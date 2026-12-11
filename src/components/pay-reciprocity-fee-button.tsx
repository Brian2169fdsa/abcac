"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * "Pay fee" on an outbound IC&RC reciprocity request whose transfer fee is
 * still unpaid. The request form sends the member to checkout right after it
 * saves the request; if they cancel there (or close the tab) the request stays
 * on file unpaid, and without this button the only way to reach checkout again
 * was to submit a duplicate request.
 */
export function PayReciprocityFeeButton({ requestId, feeLabel }: { requestId: string; feeLabel: string | null }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "icrc-reciprocity-transfer", reciprocityRequestId: requestId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) { window.location.href = data.url as string; return; }
      setError(
        typeof data.message === "string" && data.message
          ? data.message
          : ["payments_paused", "payments_not_configured", "price_not_found"].includes(String(data.error))
            ? 'Card payment is not available right now. You can pay by check or money order payable to "ABCAC".'
            : "Could not start checkout. Your request is still saved — please try again.",
      );
    } catch {
      setError("Could not start checkout. Please check your connection and try again.");
    }
    setLoading(false);
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant="accent" onClick={pay} disabled={loading}>
        {loading ? "…" : `Pay ${feeLabel ? `${feeLabel} ` : ""}fee`}
      </Button>
      {error && <span role="alert" className="max-w-xs text-right text-xs text-red-600">{error}</span>}
    </span>
  );
}
