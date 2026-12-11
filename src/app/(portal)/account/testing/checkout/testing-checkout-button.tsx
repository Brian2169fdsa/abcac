"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";

/** Checkout errors that mean "card payment is not available", not "try again". */
const PAYMENT_UNAVAILABLE = ["payments_paused", "payments_not_configured", "price_not_found"];

export function TestingCheckoutButton({ requestId }: { requestId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Set when the server says online payment is off (e.g. the flag was switched
  // after this page rendered): swap the button for the offline instructions
  // instead of leaving a button that can only fail.
  const [unavailable, setUnavailable] = useState(false);

  async function checkout() {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ testingRequestId: requestId }) });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) { window.location.href = data.url; return; }
      if (PAYMENT_UNAVAILABLE.includes(data.error)) setUnavailable(true);
      // Refusals with their own plain sentence: already paid, or a payment still being confirmed.
      else if (["already_paid", "payment_in_progress", "testing_request_not_payable"].includes(data.error) && typeof data.message === "string") setError(data.message);
      else setError("Payment could not start. Your request is still saved — please try again.");
    } catch {
      setError("Payment could not start. Your request is still saved — check your connection and try again.");
    }
    setLoading(false);
  }

  if (unavailable) return <div className="mt-8 text-left"><OfflinePaymentNotice /></div>;
  return <><Button onClick={checkout} disabled={loading} size="lg" className="mt-8 w-full">{loading ? <Loader2 className="h-5 w-5 animate-spin" /> : "Continue to secure payment"}</Button>{error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}</>;
}
