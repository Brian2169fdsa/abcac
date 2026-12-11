// ABCAC — admin analytics (real data for the AI Agent workspace + data chat).
//
// Replaces the demo mock dataset behind the AI Agent tab with live aggregations
// over certifications, payments, invoices, members, CEUs, and the open-work
// queues. Pure compute over fetched rows (board-scale volumes are small) + a
// thin fetch assembler, mirroring src/lib/automation/analytics.ts. Used by BOTH
// the Trends UI and the assistant's data tools, so the chat and the charts
// always agree.

import type { SupabaseClient } from "@supabase/supabase-js";
import { businessMonth, businessToday, fetchAllPages } from "@/lib/admin-reports";
import { invoicesNotOnPayments, paymentAmounts } from "@/lib/payment-amounts";

export interface AdminKpis {
  /** Certifications issued so far this calendar year. */
  certsYtd: number;
  /** Distinct credential types issued YTD. */
  certTypeCount: number;
  totalMembers: number;
  /** Members holding at least one active certification. */
  goodStanding: number;
  revenueMtdCents: number;
  revenueYtdCents: number;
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
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

// Months and years are Arizona time (America/Phoenix) — see admin-reports.ts.
const monthKey = (iso: string): string => businessMonth(iso) ?? "";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Revenue rows: every payment, plus the invoices whose money is not already on
 * a payments row (invoices staff marked paid by hand, with no Stripe checkout
 * and no offline payment recorded against them). What each row is worth — net of
 * refunds, nothing for disputed / failed rows — is decided by paymentAmounts.
 */
function revenueEntries(invoices: Row[], payments: Row[]): { cents: number; when: string | null }[] {
  const entries: { cents: number; when: string | null }[] = [];
  for (const inv of invoicesNotOnPayments(invoices, payments)) {
    const cents = paymentAmounts(inv).collectedCents;
    if (cents > 0) entries.push({ cents, when: str(inv.paid_at) ?? str(inv.created_at) });
  }
  for (const p of payments) {
    const cents = paymentAmounts(p).collectedCents;
    if (cents > 0) entries.push({ cents, when: str(p.created_at) });
  }
  return entries;
}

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
  const today = businessToday(now);
  const year = Number(today.slice(0, 4));
  const ym = today.slice(0, 7);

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

  const activeMembers = new Set<string>();
  for (const c of args.certs) {
    if (str(c.status) === "active") {
      const m = str(c.member_id);
      if (m) activeMembers.add(m);
    }
  }

  // Revenue, net of refunds: invoices (by paid_at|created_at) + payments (by created_at).
  let revenueMtdCents = 0;
  let revenueYtdCents = 0;
  for (const { cents, when } of revenueEntries(args.invoices, args.payments)) {
    if (!when) continue;
    const month = monthKey(when);
    if (month.slice(0, 4) === String(year)) revenueYtdCents += cents;
    if (month === ym) revenueMtdCents += cents;
  }

  return {
    certsYtd,
    certTypeCount: ytdTypes.size,
    totalMembers: args.profiles.length,
    goodStanding: activeMembers.size,
    revenueMtdCents,
    revenueYtdCents,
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
  const [anchorYear, anchorMonth] = businessToday(now).split("-").map(Number);
  const anchor = new Date(Date.UTC(anchorYear, anchorMonth - 1, 1));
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
  for (const { cents, when } of revenueEntries(args.invoices, args.payments)) bump(when, (p) => (p.revenueCents += cents));
  for (const c of args.certs) bump(str(c.issued_date), (p) => (p.certsIssued += 1));
  for (const m of args.profiles) bump(str(m.created_at), (p) => (p.newMembers += 1));
  for (const e of args.ceus) bump(str(e.completion_date) ?? str(e.submitted_at) ?? str(e.created_at), (p) => (p.ceusLogged += 1));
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
  const todayIso = businessToday();
  const in60 = new Date(Date.parse(`${todayIso}T00:00:00Z`) + 60 * 86_400_000).toISOString().slice(0, 10);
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
  // Read whole tables in pages: one request returns at most 1,000 rows, which
  // would silently shorten every total once a table grows past that.
  const all = (table: string, columns: string) =>
    fetchAllPages<Row>((from, to) => admin.from(table).select(columns).order("id", { ascending: true }).range(from, to));
  const [certsRes, invoicesRes, paymentsRes, profilesRes, ceusRes, needsAttention] = await Promise.all([
    all("certifications", "id,member_id,cert_type,status,issued_date,expiration_date"),
    // select("*") on the two money tables: refunded_cents arrives with migration
    // 057, and naming it would fail the whole query on a database without it.
    all("invoices", "*"),
    all("payments", "*"),
    all("profiles", "id,created_at,cert_status,account_status"),
    // ceu_records has no created_at column (migration 001): it is submitted_at.
    all("ceu_records", "id,status,submitted_at,completion_date"),
    getNeedsAttention(admin),
  ]);
  const certs = certsRes.rows;
  const invoices = invoicesRes.rows;
  const payments = paymentsRes.rows;
  const profiles = profilesRes.rows;
  const ceus = ceusRes.rows;

  return {
    kpis: computeKpis({ certs, invoices, payments, profiles, needsAttention }),
    trends: computeTrends({ certs, invoices, payments, profiles, ceus }, months),
    certsByType: computeCertsByType(certs),
    needsAttention,
    generatedAt: new Date().toISOString(),
  };
}
