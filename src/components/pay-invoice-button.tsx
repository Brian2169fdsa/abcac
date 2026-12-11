"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";
import { paymentsEnabled } from "@/lib/feature-flags";

const CHECKOUT_ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Please sign in again.",
  already_paid: "This invoice is already paid. Refresh the page to see its status.",
  invoice_not_payable: "This invoice cannot be paid online. Message ABCAC if you believe it is still due.",
  payment_in_progress: "A payment for this invoice was just submitted and is still being confirmed. You do not need to pay again — refresh in a minute.",
  payment_profile_incomplete: "Add your email and contact details in your profile, then try again.",
};

export function PayInvoiceButton({ invoiceId }: { invoiceId: string }) {
  const [loading, setLoading] = useState(false);
  // Set when the server says card payment is off even though this build thinks it is on.
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Online payment is off: the shared offline-payment message replaces the button.
  if (!paymentsEnabled || paused) {
    return (
      <div className="min-w-[16rem] max-w-md text-left">
        <OfflinePaymentNotice compact />
      </div>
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
      if (data.url) { window.location.href = data.url; return; }
      if (data.error === "payments_not_configured" || data.error === "payments_paused") { setPaused(true); return; }
      setError(CHECKOUT_ERRORS[String(data.error)] ?? "Could not start checkout. Please try again.");
    } catch {
      setError("Could not start checkout. Please check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <Button size="sm" variant="accent" onClick={pay} disabled={loading}>{loading ? "…" : "Pay Now"}</Button>
      {error && <p role="alert" className="mt-1 max-w-xs text-xs text-red-600">{error}</p>}
    </div>
  );
}
