// ABCAC — admin Reports dashboard data shaping (pure, testable).
//
// The Reports server page fetches raw certification / payment rows plus queue
// counts, and this module turns them into the chart series and insight strings
// the ReportsDashboard client component renders. No Supabase imports here —
// every function is pure compute over plain rows, mirroring
// src/lib/admin-analytics.ts, so the aggregation is unit-testable.

import type { Product } from "@/lib/catalog";
import { formatUsd } from "@/lib/format";
import { invoicesNotOnPayments, paymentAmounts } from "@/lib/payment-amounts";

// ── Row + output types ───────────────────────────────────────────────────────

export interface CertRow {
  issued_date: string | null;
  cert_type: string | null;
  status: string | null;
}

export interface PaymentRow {
  created_at: string | null;
  amount_cents: number | null;
  slug: string | null;
  product_name: string | null;
  status: string | null;
  /** Cumulative refunded amount (migration 057); absent on older databases. */
  refunded_cents?: number | null;
}

/**
 * Invoices that count as revenue on top of the payments table, shaped like
 * payment rows so the same charts can add them in: only invoices whose money is
 * NOT already on a payments row (staff marked them paid by hand). Dated by when
 * they were paid. Finance and the AI Agent analytics use the same rule
 * (invoicesNotOnPayments), so revenue is the same number on every screen.
 */
export function invoicesAsPaymentRows(
  invoices: readonly Record<string, unknown>[],
  payments: readonly { stripe_event_id?: unknown }[],
): PaymentRow[] {
  const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  return invoicesNotOnPayments(invoices, payments).map((inv) => ({
    created_at: text(inv.paid_at) ?? text(inv.created_at),
    amount_cents: typeof inv.amount_cents === "number" ? inv.amount_cents : null,
    slug: null,
    product_name: text(inv.description),
    status: text(inv.status),
    refunded_cents: typeof inv.refunded_cents === "number" ? inv.refunded_cents : null,
  }));
}

/** One bar / legend entry (same shape the charts kit consumes). */
export interface ReportsPoint {
  label: string;
  value: number;
  note?: string;
}

export interface ReportsCounts {
  totalMembers: number;
  /** Profiles with an approved account. */
  approvedMembers: number;
  /** Submitted accounts awaiting admin approval. */
  pendingApprovals: number;
  /** CEU submissions awaiting review. */
  pendingCeus: number;
}

export interface ReportsInsights {
  certifications: string;
  certMix: string;
  revenue: string;
  revenueMix: string;
}

export interface ReportsData {
  /** Certs issued per month, last 12 months, oldest → newest, zero-filled. */
  certsByMonth: ReportsPoint[];
  /** Active credentials by cert_type, largest first. */
  certsByType: ReportsPoint[];
  /** Revenue net of refunds (dollars) per month, last 12 months, zero-filled. */
  revenueByMonth: ReportsPoint[];
  /** Revenue net of refunds (dollars) by product category over the same 12 months, largest first. */
  revenueByStream: ReportsPoint[];
  /** Certifications currently in "active" status. */
  activeCerts: number;
  counts: ReportsCounts;
  insights: ReportsInsights;
}

// ── Small pure helpers ───────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ── Arizona time ─────────────────────────────────────────────────────────────
//
// ABCAC works in Arizona time (America/Phoenix, UTC−7 all year). Timestamps are
// stored in UTC, so a payment taken at 6 pm on the 31st in Phoenix is stored as
// 1 am on the 1st. Every report, export and "today" on the admin money screens
// goes through these helpers so a row lands in the same day and month on every
// screen.

export const BUSINESS_TIME_ZONE = "America/Phoenix";

const businessDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The Arizona calendar date (YYYY-MM-DD) of a stored value. A date-only value
 * ("2026-06-07", a Postgres `date` column) has no time of day and is returned
 * as it is; a timestamp is converted. Null for a missing or unreadable value.
 */
export function businessDate(value: string | Date | null | undefined): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return businessDateFormat.format(d);
}

/** The Arizona month ("YYYY-MM") of a stored value, or null. */
export function businessMonth(value: string | Date | null | undefined): string | null {
  const date = businessDate(value);
  return date ? date.slice(0, 7) : null;
}

/** Today's date (YYYY-MM-DD) in Arizona. */
export function businessToday(now: Date = new Date()): string {
  return businessDateFormat.format(now);
}

/** "Jun 7, 2026" for a stored date or timestamp, read in Arizona time. "—" when missing. */
export function formatBusinessDate(value: string | Date | null | undefined): string {
  const date = businessDate(value);
  if (!date) return "—";
  const [y, m, d] = date.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** Whole days from one calendar date to another (YYYY-MM-DD); positive when `to` is later. */
export function calendarDaysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ── Reading whole tables ─────────────────────────────────────────────────────

const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

/**
 * Read every row of a query, 1,000 at a time. The database API returns at most
 * 1,000 rows per request whatever `.limit()` asks for, so a single select
 * silently drops the rest — totals and exports would then be short. `build`
 * must apply a stable `.order(...)` and end with `.range(from, to)`.
 * Stops at 50,000 rows; `error` is set when a page failed (rows so far are kept).
 */
export async function fetchAllPages<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>,
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    let result: { data: unknown; error: { message?: string } | null };
    try {
      result = await build(from, from + PAGE_SIZE - 1);
    } catch (err) {
      return { rows, error: err instanceof Error ? err.message : "The data could not be read." };
    }
    if (result.error) return { rows, error: result.error.message ?? "The data could not be read." };
    const batch = Array.isArray(result.data) ? (result.data as T[]) : [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return { rows, error: null };
}

/** Revenue a payment row contributes, in cents: net of refunds, 0 when disputed or failed. */
const revenueCents = (p: PaymentRow): number => paymentAmounts(p).collectedCents;

/** Whole-percent share, guarded against zero/empty totals. */
export function pctOf(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/** Trailing `n` Arizona-time month buckets (oldest → newest) as {key:"YYYY-MM", label:"Jun"}. */
export function lastMonths(n: number, now: Date = new Date()): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  // "This month" is the month it is in Arizona, not in UTC.
  const [year, month] = businessToday(now).split("-").map(Number);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(year, month - 1 - i, 1));
    out.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: MONTHS[d.getUTCMonth()],
    });
  }
  return out;
}

/** Zero-filled monthly series: sums `value(row)` into the Arizona-time month of `when(row)`. */
export function bucketByMonth<T>(
  rows: T[],
  when: (row: T) => string | null,
  value: (row: T) => number,
  months: { key: string; label: string }[],
): ReportsPoint[] {
  const index = new Map<string, ReportsPoint>();
  const series = months.map((m) => {
    const point: ReportsPoint = { label: m.label, value: 0 };
    index.set(m.key, point);
    return point;
  });
  for (const row of rows) {
    const iso = when(row);
    if (!iso) continue;
    const key = businessMonth(iso);
    const point = key ? index.get(key) : undefined;
    if (point) point.value += value(row);
  }
  return series;
}

/** Active credentials grouped by cert_type, largest first. */
export function certsByType(certs: CertRow[]): ReportsPoint[] {
  const counts = new Map<string, number>();
  for (const c of certs) {
    if (c.status !== "active") continue;
    const type = c.cert_type || "Other";
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
}

/**
 * Revenue net of refunds (dollars) grouped into streams by the catalog category
 * of each payment's slug. Slugs missing from the catalog fall into "Other".
 * Payments that contribute nothing (fully refunded, disputed, failed) are left
 * out, so a stream never appears with $0.
 */
export function revenueByStream(payments: PaymentRow[], products: Product[]): ReportsPoint[] {
  const categoryBySlug = new Map(products.map((p) => [p.slug, p.category]));
  const totals = new Map<string, number>();
  for (const p of payments) {
    const cents = revenueCents(p);
    if (cents <= 0) continue;
    const category = (p.slug && categoryBySlug.get(p.slug)) || "Other";
    totals.set(category, (totals.get(category) ?? 0) + cents / 100);
  }
  return Array.from(totals.entries())
    .map(([label, value]) => ({ label, value: Math.round(value) }))
    .sort((a, b) => b.value - a.value);
}

/** The largest entry in a series (or a zero placeholder for empty data). */
export function peakOf(rows: ReportsPoint[]): ReportsPoint {
  return rows.reduce((a, b) => (b.value > a.value ? b : a), { label: "—", value: 0 });
}

// ── Insights (real-number takeaway lines) ────────────────────────────────────

export function buildInsights(args: {
  certsByMonth: ReportsPoint[];
  certsByType: ReportsPoint[];
  revenueByMonth: ReportsPoint[];
  revenueByStream: ReportsPoint[];
  activeCerts: number;
  counts: ReportsCounts;
}): ReportsInsights {
  const { certsByMonth, certsByType: mix, revenueByMonth, revenueByStream: streams, activeCerts, counts } = args;

  const certTotal = certsByMonth.reduce((s, p) => s + p.value, 0);
  const certPeak = peakOf(certsByMonth);
  const certifications =
    certTotal > 0
      ? `${certTotal.toLocaleString("en-US")} certification${certTotal === 1 ? "" : "s"} issued over the last 12 months, peaking at ${certPeak.value} in ${certPeak.label}. ${counts.pendingApprovals.toLocaleString("en-US")} account${counts.pendingApprovals === 1 ? "" : "s"} awaiting approval and ${counts.pendingCeus.toLocaleString("en-US")} CEU submission${counts.pendingCeus === 1 ? "" : "s"} pending review.`
      : "No certifications issued in the last 12 months yet — issuance will chart here as credentials go live.";

  const topTwo = mix.slice(0, 2);
  const topTwoShare = pctOf(
    topTwo.reduce((s, t) => s + t.value, 0),
    mix.reduce((s, t) => s + t.value, 0),
  );
  const certMix =
    mix.length > 0
      ? `${topTwo.map((t) => t.label).join(" and ")} account${topTwo.length === 1 ? "s" : ""} for ${topTwoShare}% of the ${activeCerts.toLocaleString("en-US")} active credentials, spread across ${mix.length} credential type${mix.length === 1 ? "" : "s"}.`
      : "No active credentials on record yet — the mix will populate as certifications are issued.";

  const thisMonth = revenueByMonth[revenueByMonth.length - 1]?.value ?? 0;
  const lastMonth = revenueByMonth[revenueByMonth.length - 2]?.value ?? 0;
  const revTotal = revenueByMonth.reduce((s, p) => s + p.value, 0);
  const momPhrase =
    lastMonth > 0
      ? `${thisMonth >= lastMonth ? "up" : "down"} ${Math.abs(pctOf(thisMonth - lastMonth, lastMonth))}% vs ${formatUsd(lastMonth)} last month`
      : "with no revenue recorded last month";
  const revenue =
    revTotal > 0
      ? `Revenue this month is ${formatUsd(thisMonth)}, ${momPhrase}. Payments net of refunds total ${formatUsd(revTotal)} over the trailing 12 months.`
      : "No paid payments recorded in the last 12 months — revenue will chart here as transactions land.";

  const topStream = streams[0];
  const streamTotal = streams.reduce((s, p) => s + p.value, 0);
  const revenueMix = topStream
    ? `${topStream.label} leads revenue at ${pctOf(topStream.value, streamTotal)}% of the last 12 months (${formatUsd(topStream.value)} of ${formatUsd(streamTotal)}) across ${streams.length} stream${streams.length === 1 ? "" : "s"}.`
    : "No paid payments to break into streams yet — categories appear as products sell.";

  return { certifications, certMix, revenue, revenueMix };
}

// ── Assembler ────────────────────────────────────────────────────────────────

/** Shape raw rows + counts into everything the Reports dashboard renders. */
export function buildReportsData(args: {
  certs: CertRow[];
  payments: PaymentRow[];
  products: Product[];
  counts: ReportsCounts;
  now?: Date;
}): ReportsData {
  const months = lastMonths(12, args.now ?? new Date());

  const certsByMonth = bucketByMonth(args.certs, (c) => c.issued_date, () => 1, months);
  const revenueByMonthSeries = bucketByMonth(
    args.payments,
    (p) => p.created_at,
    (p) => revenueCents(p) / 100,
    months,
  ).map((p) => ({ ...p, value: Math.round(p.value) }));
  const mix = certsByType(args.certs);
  // The dashboard labels the stream chart "last 12 months", so it covers the
  // same months as the monthly chart (it used to add up all time).
  const windowMonths = new Set(months.map((m) => m.key));
  const streams = revenueByStream(
    args.payments.filter((p) => {
      const month = businessMonth(p.created_at);
      return month != null && windowMonths.has(month);
    }),
    args.products,
  );
  const activeCerts = args.certs.filter((c) => c.status === "active").length;

  return {
    certsByMonth,
    certsByType: mix,
    revenueByMonth: revenueByMonthSeries,
    revenueByStream: streams,
    activeCerts,
    counts: args.counts,
    insights: buildInsights({
      certsByMonth,
      certsByType: mix,
      revenueByMonth: revenueByMonthSeries,
      revenueByStream: streams,
      activeCerts,
      counts: args.counts,
    }),
  };
}
