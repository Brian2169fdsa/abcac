"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkoutErrorMessage } from "@/lib/checkout-error-copy";

export function TestingCheckoutButton({ requestId }: { requestId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function checkout() {
    setLoading(true); setError("");
    const response = await fetch("/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ testingRequestId: requestId }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.url) {
      // "already_paid" / "testing_request_not_payable" are the two answers a
      // member reaches by paying and then coming back to this page (or
      // double-submitting it). Telling them to "try again" would invite the
      // second charge the guard just refused.
      setError(
        checkoutErrorMessage(data.error, {
          alreadyPaid:
            "This exam registration has already been paid. Open Exam Registration to see its status.",
          fallback: "Payment could not start. Please try again.",
        }),
      );
      setLoading(false);
      return;
    }
    window.location.href = data.url;
  }
  return <><Button onClick={checkout} disabled={loading} size="lg" className="mt-8 w-full">{loading ? <Loader2 className="h-5 w-5 animate-spin" /> : "Continue to secure payment"}</Button>{error && <p className="mt-3 text-sm text-red-600">{error}</p>}</>;
}
