// ABCAC — admin analytics (real data for the AI Agent workspace + data chat).
//
// Replaces the demo mock dataset behind the AI Agent tab with live aggregations
// over certifications, payments, invoices, members, CEUs, and the open-work
// queues. Pure compute over fetched rows (board-scale volumes are small) + a
// thin fetch assembler, mirroring src/lib/automation/analytics.ts. Used by BOTH
// the Trends UI and the assistant's data tools, so the chat and the charts
// always agree.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeMemberFigures,
  computeRevenue,
  inMonth,
  inYear,
  invoicesMarkedPaidCents,
  type PaymentFigureRow,
} from "@/lib/figures";

export interface AdminKpis {
  /** Certifications issued so far this calendar year. */
  certsYtd: number;
  /** Distinct credential types issued YTD. */
  certTypeCount: number;
  /** THE member count — profiles with an approved account (src/lib/figures.ts). */
  activeMembers: number;
  /** Every profile row, approved or not. A table size, not a member count. */
  totalProfiles: number;
  /** Members holding at least one active certification. A credential figure. */
  credentialHolders: number;
  /** Net revenue month-to-date, in cents. Payments ledger, refunds subtracted. */
  revenueMtdCents: number;
  /** Net revenue this calendar year, in cents. */
  revenueYtdCents: number;
  /** Paid invoices. BILLING, NOT REVENUE — overlaps the payments above. */
  invoicesPaidCents: number;
  /**
   * ALL-TIME cents of fabricated `cs_demo_` rows kept out of every revenue
   * figure. Deliberately not year-scoped: it answers "how much phantom money is
   * in the table?", which has one answer, and the Finance page reports the same
   * all-time total. A year-scoped value here would have made the AI Agent and
   * Finance disagree about a single named quantity.
   */
  excludedFabricatedCents: number;
  /** How many fabricated rows that total covers, all-time. */
  excludedFabricatedCount: number;
  /**
   * ALL-TIME cents of paid rows carrying NO Stripe reference in any of the four
   * id columns, also kept out of every revenue figure — reported beside the
   * fabricated total rather than folded into either. Same reasoning and same
   * window as the pair above, so the AI Agent and the Finance page agree. This
   * is the number that makes the admin/member asymmetry visible: an
   * unidentified row IS shown on the member's own /account/invoices while
   * contributing nothing to revenue, and this is where the admin side says so.
   */
  excludedUnidentifiedCents: number;
  /** How many such rows that total covers, all-time. */
  excludedUnidentifiedCount: number;
  /** Total open items needing staff attention. */
  openItems: number;
}

export interface TrendPoint {
  /** "YYYY-MM" month key. */
  month: string;
  /** Human label, e.g. "Jun". */
  label: string;
  revenueCents: number;
  certsIssued: number;
  newMembers: number;
  ceusLogged: number;
}

export interface CertTypeSlice {
  certType: string;
  count: number;
}

export interface NeedsAttention {
  pendingApprovals: number;
  pendingCeus: number;
  openDocRequests: number;
  pendingApplications: number;
  openRequests: number;
  escalations: number;
  expiringSoon: number;
  total: number;
}

export interface AdminAnalytics {
  kpis: AdminKpis;
  trends: TrendPoint[];
  certsByType: CertTypeSlice[];
  needsAttention: NeedsAttention;
  generatedAt: string;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

const monthKey = (iso: string): string => iso.slice(0, 7);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ── pure compute ─────────────────────────────────────────────────────────────

export function computeKpis(args: {
  certs: Row[];
  invoices: Row[];
  payments: Row[];
  profiles: Row[];
  needsAttention: NeedsAttention;
  now?: Date;
}): AdminKpis {
  const now = args.now ?? new Date();
  const year = now.getUTCFullYear();
  const ym = `${year}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  let certsYtd = 0;
  const ytdTypes = new Set<string>();
  for (const c of args.certs) {
    const issued = str(c.issued_date);
    if (issued && issued.slice(0, 4) === String(year)) {
      certsYtd += 1;
      const t = str(c.cert_type);
      if (t) ytdTypes.add(t);
    }
  }

  const members = computeMemberFigures({ profiles: args.profiles, certs: args.certs });

  // Revenue comes from THE shared definition: the payments ledger only, net of
  // refunds, fabricated `cs_demo_` rows excluded. This used to add paid invoices
  // on top of paid payments, which double-counted every invoice a member
  // settled through the portal (the Stripe webhook writes both rows).
  const payments = args.payments as PaymentFigureRow[];
  const mtd = computeRevenue(payments, inMonth(ym));
  const ytd = computeRevenue(payments, inYear(year));
  // No window: the fabricated-row total is an all-time property of the table,
  // and must match what the Finance page shows for it.
  const allTime = computeRevenue(payments);

  return {
    certsYtd,
    certTypeCount: ytdTypes.size,
    activeMembers: members.activeMembers,
    totalProfiles: members.totalProfiles,
    credentialHolders: members.credentialHolders,
    revenueMtdCents: mtd.netCents,
    revenueYtdCents: ytd.netCents,
    invoicesPaidCents: invoicesMarkedPaidCents(args.invoices),
    excludedFabricatedCents: allTime.excludedFabricatedCents,
    excludedFabricatedCount: allTime.excludedFabricatedCount,
    excludedUnidentifiedCents: allTime.excludedUnidentifiedCents,
    excludedUnidentifiedCount: allTime.excludedUnidentifiedCount,
    openItems: args.needsAttention.total,
  };
}

/** Monthly trend series for the trailing `months` (oldest → newest), zero-filled. */
export function computeTrends(
  args: { certs: Row[]; invoices: Row[]; payments: Row[]; profiles: Row[]; ceus: Row[] },
  months = 12,
  now: Date = new Date(),
): TrendPoint[] {
  const series: TrendPoint[] = [];
  const index = new Map<string, TrendPoint>();
  const anchor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const point: TrendPoint = { month: key, label: MONTHS[d.getUTCMonth()], revenueCents: 0, certsIssued: 0, newMembers: 0, ceusLogged: 0 };
    series.push(point);
    index.set(key, point);
  }
  const bump = (when: string | null, apply: (p: TrendPoint) => void) => {
    if (!when) return;
    const p = index.get(monthKey(when));
    if (p) apply(p);
  };
  // Revenue per month uses the shared definition: payments ledger only, net of
  // refunds, fabricated rows skipped. Invoices are deliberately absent — adding
  // them double-counted every portal-settled invoice.
  for (const pay of args.payments as PaymentFigureRow[]) {
    const month = str(pay.created_at);
    if (!month) continue;
    const net = computeRevenue([pay]).netCents;
    if (net !== 0) bump(month, (p) => (p.revenueCents += net));
  }
  for (const c of args.certs) bump(str(c.issued_date), (p) => (p.certsIssued += 1));
  for (const m of args.profiles) bump(str(m.created_at), (p) => (p.newMembers += 1));
  // completion_date is NOT NULL on ceu_records, so it carries essentially every
  // row; submitted_at is the fallback for a row that somehow has none.
  for (const e of args.ceus) bump(str(e.completion_date) ?? str(e.submitted_at), (p) => (p.ceusLogged += 1));
  return series;
}

export function computeCertsByType(certs: Row[]): CertTypeSlice[] {
  const counts = new Map<string, number>();
  for (const c of certs) {
    if (str(c.status) !== "active") continue;
    const t = str(c.cert_type) ?? "Other";
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([certType, count]) => ({ certType, count }))
    .sort((a, b) => b.count - a.count);
}

// ── fetch + assemble ─────────────────────────────────────────────────────────

async function count(admin: SupabaseClient, table: string, build?: (q: any) => any): Promise<number> {
  try {
    let q = admin.from(table).select("*", { count: "exact", head: true });
    if (build) q = build(q);
    const { count: c } = await q;
    return c ?? 0;
  } catch {
    return 0;
  }
}

/** Tally the open-work queues that feed "needs attention". */
export async function getNeedsAttention(admin: SupabaseClient): Promise<NeedsAttention> {
  const todayIso = new Date().toISOString().slice(0, 10);
  const in60 = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const [pendingApprovals, pendingCeus, openDocRequests, pendingApplications, ncReq, recReq, verReq, escalations, expiringSoon] =
    await Promise.all([
      count(admin, "profiles", (q) => q.eq("account_status", "pending").not("account_submitted_at", "is", null)),
      count(admin, "ceu_records", (q) => q.eq("status", "pending")),
      count(admin, "document_requests", (q) => q.eq("status", "open")),
      count(admin, "applications", (q) => q.in("status", ["submitted", "under_review"])),
      count(admin, "name_change_requests", (q) => q.eq("status", "pending")),
      count(admin, "reciprocity_requests", (q) => q.eq("status", "pending")),
      count(admin, "verification_requests", (q) => q.eq("status", "pending")),
      count(admin, "automation_runs", (q) => q.in("status", ["escalated", "pending_approval"])),
      count(admin, "certifications", (q) => q.eq("status", "active").gte("expiration_date", todayIso).lte("expiration_date", in60)),
    ]);
  const openRequests = ncReq + recReq + verReq;
  const total = pendingApprovals + pendingCeus + openDocRequests + pendingApplications + openRequests + escalations + expiringSoon;
  return { pendingApprovals, pendingCeus, openDocRequests, pendingApplications, openRequests, escalations, expiringSoon, total };
}

/** One-call real analytics for the AI Agent workspace + data tools. */
export async function getAdminAnalytics(admin: SupabaseClient, opts: { months?: number } = {}): Promise<AdminAnalytics> {
  const months = opts.months ?? 12;
  const [certsRes, invoicesRes, paymentsRes, profilesRes, ceusRes, needsAttention] = await Promise.all([
    admin.from("certifications").select("member_id,cert_type,status,issued_date,expiration_date").limit(20000),
    admin.from("invoices").select("amount_cents,status,created_at,paid_at").limit(20000),
    // All four STRIPE_ID_FIELDS: `computeRevenue` classifies every row by
    // `paymentProvenance`, which reads four id columns, and a column absent
    // from a PostgREST row object is indistinguishable from one that is null.
    // This select named `stripe_session_id` alone, so a genuine charge
    // identified only by `stripe_charge_id` read as "unidentified" and was left
    // out of MTD revenue, YTD revenue and every point on the trend chart — and
    // out of the figures the AI Agent quotes from them. See
    // src/lib/admin-payment-provenance.ts.
    admin.from("payments").select("amount_cents,amount_refunded_cents,status,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id,created_at").limit(20000),
    admin.from("profiles").select("id,created_at,cert_status,account_status").limit(20000),
    // ceu_records has NO created_at: migration 001 names the insert timestamp
    // `submitted_at` (DEFAULT NOW()) and has never added one. PostgREST answers
    // 400 for a column that does not exist and fails the WHOLE select, so this
    // query returned null and every CEU trend read zero. `submitted_at` is the
    // column `created_at` meant — NOT `reviewed_at`, which is the admin's
    // decision date and would count a CEU in the month it was approved.
    admin.from("ceu_records").select("status,submitted_at,completion_date").limit(20000),
    getNeedsAttention(admin),
  ]);
  const certs = (certsRes.data as Row[] | null) ?? [];
  const invoices = (invoicesRes.data as Row[] | null) ?? [];
  const payments = (paymentsRes.data as Row[] | null) ?? [];
  const profiles = (profilesRes.data as Row[] | null) ?? [];
  const ceus = (ceusRes.data as Row[] | null) ?? [];

  return {
    kpis: computeKpis({ certs, invoices, payments, profiles, needsAttention }),
    trends: computeTrends({ certs, invoices, payments, profiles, ceus }, months),
    certsByType: computeCertsByType(certs),
    needsAttention,
    generatedAt: new Date().toISOString(),
  };
}
