import { adminPaymentFlag, type AdminPaymentRowLike } from "@/lib/admin-payment-provenance";

// The badge every per-row admin list of `payments` prints. THE rule it renders
// is stated once in src/lib/admin-payment-provenance.ts — this file only
// decides what it looks like.
//
// No "use client": it renders in the admin server components directly.

/**
 * The provenance badge for one `payments` row, or nothing at all when Stripe
 * can account for the row (the common case — a badge on every real charge
 * would make the exceptional ones invisible again).
 */
export function PaymentProvenanceBadge({ row }: { row: AdminPaymentRowLike }) {
  const flag = adminPaymentFlag(row);
  if (!flag) return null;
  const tone =
    flag.provenance === "fabricated"
      ? "border-accent bg-accent/10 text-accent"
      : "border-[#C8741F] bg-[#C8741F]/10 text-[#C8741F]";
  return (
    <span
      title={flag.detail}
      className={`inline-flex whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${tone}`}
    >
      {flag.label}
    </span>
  );
}

/**
 * The same flag as a full-width explanation, for a detail page where there is
 * one row and room to say what staff should do about it.
 */
export function PaymentProvenanceNotice({ row }: { row: AdminPaymentRowLike }) {
  const flag = adminPaymentFlag(row);
  if (!flag) return null;
  return (
    <section className="rounded-xl border border-accent/40 bg-accent/[0.06] p-5">
      <h2 className="text-sm font-bold uppercase tracking-wide text-accent">{flag.label}</h2>
      <p className="mt-2 text-sm leading-6 text-ink">{flag.detail}</p>
    </section>
  );
}
