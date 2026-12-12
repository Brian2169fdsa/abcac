// ABCAC — pure helpers for the admin Renewals Pipeline page.
//
// Kept free of server-only imports (no next/headers, no supabase) so they can be
// unit-tested directly. The page (page.tsx) imports from here.

import {
  STAGE_META,
  type InvoiceInput,
  type RenewalPipeline,
  type RenewalRow,
  type RenewalStage,
} from "@/lib/renewals";
import { countsTowardRevenue, type PaymentFigureRow } from "@/lib/figures";

/** The actionable pipeline stages, in display order. "current" is excluded. */
export const ACTIONABLE_STAGES: RenewalStage[] = [
  "lapsed",
  "upcoming",
  "invoiced",
  "paid_processing",
  "renewed",
];

export type StageFilter = RenewalStage | "all";

/** Parse + clamp the `?stage=` param to a valid actionable stage or "all". */
export function parseStageFilter(raw: string | string[] | undefined): StageFilter {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value && (ACTIONABLE_STAGES as string[]).includes(value)) {
    return value as RenewalStage;
  }
  return "all";
}

/** Rows for the selected stage filter, preserving the lib's urgency ordering. */
export function rowsForStage(pipeline: RenewalPipeline, filter: StageFilter): RenewalRow[] {
  if (filter === "all") return pipeline.rows;
  return pipeline.byStage[filter];
}

/**
 * Tailwind text-color class for an expiration urgency:
 * - red (accent) when lapsed (negative) or within 14 days,
 * - amber when within 45 days,
 * - muted otherwise / unknown.
 */
export function urgencyColorClass(daysToExpiry: number | null): string {
  if (daysToExpiry == null) return "text-muted";
  if (daysToExpiry < 0 || daysToExpiry <= 14) return "text-accent";
  if (daysToExpiry <= 45) return "text-[#C8741F]";
  return "text-muted";
}

/** "in N days" / "N days ago" / "today" relative phrasing for an expiry delta. */
export function relativeDays(daysToExpiry: number | null): string {
  if (daysToExpiry == null) return "no date";
  if (daysToExpiry === 0) return "today";
  if (daysToExpiry > 0) {
    return daysToExpiry === 1 ? "in 1 day" : `in ${daysToExpiry} days`;
  }
  const past = Math.abs(daysToExpiry);
  return past === 1 ? "1 day ago" : `${past} days ago`;
}

/** Build the stage filter tab descriptors (key + label + count). */
export function stageTabs(
  pipeline: RenewalPipeline,
): { key: StageFilter; label: string; count: number }[] {
  return [
    { key: "all", label: "All", count: pipeline.rows.length },
    ...ACTIONABLE_STAGES.map((s) => ({
      key: s as StageFilter,
      label: STAGE_META[s].label,
      count: pipeline.counts[s],
    })),
  ];
}

// ── Self-serve renewal fees ──────────────────────────────────────────────────

/** A `payments` row as the renewals page selects it. */
export interface RenewalPaymentRow extends PaymentFigureRow {
  member_id?: string | null;
  product_name?: string | null;
}

/**
 * Turn paid portal renewal fees into pipeline "invoices", so a member who
 * renewed by paying online advances past `invoiced` without staff having issued
 * an invoice by hand.
 *
 * THE FILTER LIVES HERE. This was the one revenue read on the site still taking
 * `payments` at face value, so the seeded `cs_demo_*` fabrications were being
 * credited to "Collected renewal revenue" and fabricated members were showing
 * as paid-processing. It uses the one shared predicate (`countsTowardRevenue`
 * → `isRealPayment`, src/lib/figures.ts) that every other read site uses, and
 * it is a pure function in this file rather than inline in page.tsx so a test
 * can pin it — the page is a server component and cannot be rendered here.
 */
export function selfServeRenewalInvoices(payments: RenewalPaymentRow[]): InvoiceInput[] {
  return payments
    .filter((payment) => countsTowardRevenue(payment))
    .map((payment) => ({
      member_id: payment.member_id ?? null,
      invoice_number: "Stripe checkout",
      // `buildRenewalPipeline` recognises a renewal invoice by its description,
      // so the fallback must contain the word "renewal".
      description: payment.product_name ?? "Certification renewal fee",
      amount_cents: payment.amount_cents ?? null,
      status: "paid",
      created_at: payment.created_at ?? null,
    }));
}
