import { paymentStatusDisplay } from "@/lib/payment-status";

/**
 * Status pill for invoice/payment states, used by the member Invoices page and
 * the admin member views. Labels and colours come from the shared mapping in
 * src/lib/payment-status.ts, so refunded / disputed / failed rows read as words
 * ("Partially refunded") in the same colour everywhere.
 */
export function InvoicesStatusChip({ status }: { status: string | null | undefined }) {
  const { label, tone } = paymentStatusDisplay(status, "open");
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone}`}
    >
      {label}
    </span>
  );
}
