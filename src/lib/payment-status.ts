// ABCAC — one label + colour mapping for payment and invoice statuses, shared
// by the member chips, the admin chips and the Finance tables. Statuses are
// stored lower snake_case ("partially_refunded"); nothing should print them raw.

import { normalizePaymentStatus } from "@/lib/payment-amounts";

export interface PaymentStatusDisplay {
  label: string;
  /** Tailwind classes for a pill (background + text). */
  tone: string;
}

const GREEN = "bg-green-100 text-green-800";
const AMBER = "bg-amber-100 text-amber-800";
const RED = "bg-red-100 text-red-700";
const ORANGE = "bg-orange-100 text-orange-800";
const PURPLE = "bg-purple-100 text-purple-800";
const INFO = "bg-info/10 text-info";
const GREY = "bg-line text-muted";

/** Pseudo-status for a failed renewal row whose Stripe invoice was paid later. */
export const FAILED_LATER_PAID = "failed_later_paid";

const DISPLAY: Record<string, PaymentStatusDisplay> = {
  paid: { label: "Paid", tone: GREEN },
  succeeded: { label: "Paid", tone: GREEN },
  complete: { label: "Paid", tone: GREEN },
  completed: { label: "Paid", tone: GREEN },
  open: { label: "Open", tone: AMBER },
  unpaid: { label: "Unpaid", tone: AMBER },
  pending: { label: "Pending", tone: AMBER },
  pending_payment: { label: "Pending payment", tone: AMBER },
  processing: { label: "Processing", tone: INFO },
  overdue: { label: "Overdue", tone: RED },
  failed: { label: "Failed", tone: RED },
  [FAILED_LATER_PAID]: { label: "Failed — later paid", tone: GREY },
  partially_refunded: { label: "Partially refunded", tone: PURPLE },
  refunded: { label: "Refunded", tone: PURPLE },
  disputed: { label: "In dispute", tone: ORANGE },
  dispute_lost: { label: "Dispute lost", tone: RED },
  subscription_cancelled: { label: "Subscription cancelled", tone: GREY },
  void: { label: "Void", tone: GREY },
  voided: { label: "Void", tone: GREY },
  canceled: { label: "Cancelled", tone: GREY },
  cancelled: { label: "Cancelled", tone: GREY },
};

/** Label + colour for a payment or invoice status. Unknown values read as words, in grey. */
export function paymentStatusDisplay(status: string | null | undefined, fallback = "unknown"): PaymentStatusDisplay {
  const key = normalizePaymentStatus(status) || normalizePaymentStatus(fallback);
  const known = DISPLAY[key];
  if (known) return known;
  const words = key.replace(/_/g, " ");
  return { label: words ? words.charAt(0).toUpperCase() + words.slice(1) : "Unknown", tone: GREY };
}

export function paymentStatusLabel(status: string | null | undefined, fallback = "unknown"): string {
  return paymentStatusDisplay(status, fallback).label;
}
