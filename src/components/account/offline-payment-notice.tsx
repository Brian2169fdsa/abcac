import { PaymentsPausedNotice } from "@/components/payments-paused-notice";
import { PAYMENTS_PAUSED_FOLLOW_UP } from "@/lib/feature-flags";

/**
 * The one message every pay surface in the member portal shows while online
 * payment is switched off (`paymentsEnabled` false in src/lib/feature-flags.ts).
 *
 * It is the shared <PaymentsPausedNotice>, whose wording lives in feature-flags:
 * "your request is saved", how to pay by check or money order, and what happens
 * after the member pays offline (staff record the check / money order against
 * the exact request, invoice or application — src/lib/offline-payments.ts —
 * which is what marks it paid). That last sentence used to be printed here as a
 * second paragraph; it is now part of the shared body, so it appears once.
 *
 * Use this instead of a pay button, never next to one.
 */
export const OFFLINE_PAYMENT_FOLLOW_UP = PAYMENTS_PAUSED_FOLLOW_UP;

export function OfflinePaymentNotice({ compact = false }: { compact?: boolean }) {
  return <PaymentsPausedNotice compact={compact} />;
}
