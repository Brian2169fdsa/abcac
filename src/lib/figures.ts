// ABCAC — THE headline figures: one definition of "active members" and one of
// "revenue", used by the Dashboard, the AI Agent, Reports and Finance.
//
// Why this module exists
// ──────────────────────
// Four surfaces each grew their own arithmetic and they disagreed:
//
//   • "members" meant all profile rows on the Dashboard / AI Agent
//     (`count(profiles)`), approved-only in Reports (`account_status =
//     'approved'`), and "holds an active certification" in admin-analytics
//     (`goodStanding`). Three numbers, one word.
//   • "revenue" meant paid payments + paid invoices in admin-analytics and on
//     the Finance page, but paid payments ONLY in Reports.
//
// Everything below is pure compute over plain rows so it is unit-testable with
// no database, and every surface imports the SAME function. If a figure needs
// to change, it changes here once.
//
// ── THE MEMBER DEFINITIONS ───────────────────────────────────────────────────
// `profiles.account_status` is `NOT NULL DEFAULT 'approved'` (migration 007)
// and the legacy import stamps 'approved' explicitly, so it is reliably
// populated on every row. Public signups land on 'pending' until staff approve.
//
//   activeMembers     — account_status = 'approved'. THE member count. This is
//                       what "members" means on every surface.
//   pendingApproval   — submitted and awaiting staff approval. Not yet members.
//   totalProfiles     — every row in `profiles`, approved or not. A table size,
//                       NOT a member count; only ever shown under its own label.
//   credentialHolders — distinct members holding >= 1 'active' certification.
//                       A CREDENTIAL figure, not a membership figure. This is
//                       what admin-analytics used to call `goodStanding`.
//
// ── THE REVENUE DEFINITION ───────────────────────────────────────────────────
// SOURCE: the `payments` table, and ONLY the `payments` table.
//
// `payments` is the money-in ledger — the Stripe webhook inserts a row there
// for every completed charge. `invoices` is the billing/AR ledger: an
// admin-issued bill. When a member pays an invoice through the portal the
// webhook BOTH inserts a `payments` row AND marks the invoice paid
// (src/app/api/stripe/webhook/route.ts), so adding paid invoices to paid
// payments DOUBLE-COUNTS every portal-settled invoice. That is exactly the bug
// admin-analytics and the Finance page shipped. Revenue therefore reads
// `payments`; `invoices` answers "what is billed / outstanding", never "what
// did we earn".
//
// KNOWN GAP (reported, not silently absorbed): an invoice an admin marks paid
// by hand — an office check, a payment taken off-platform — has no `payments`
// row, so it is NOT in revenue. An invoice row alone cannot say whether it was
// settled through Stripe or by hand (both stamp `paid_at`), so these cannot be
// added without double-counting the portal ones. `invoicesMarkedPaidCents`
// carries that total separately, under its own label, so the money is visible
// without being folded into revenue.
//
// GROSS vs NET: a full refund moves `status` to 'refunded'; a PARTIAL refund
// leaves `status` at 'paid' and records `amount_refunded_cents` (migration
// 057). No previous surface subtracted refunds at all, so every revenue figure
// on the site was gross-with-partial-refunds-ignored. `net = gross - refunded`.
//
// FABRICATED ROWS: the `payments` table still holds seeded demo rows whose
// `stripe_session_id` begins `cs_demo_`. They are not money. They are excluded
// here by predicate and counted under `excludedFabricated*` so the exclusion is
// visible and auditable. The rows themselves are left in the table untouched —
// whether to delete them is the board's call, not this module's.

// ── Row shapes (structural; any superset of these fields works) ──────────────

/** A `profiles` row, as far as the member figures are concerned. */
export interface ProfileFigureRow {
  account_status?: string | null;
  account_submitted_at?: string | null;
}

/** A `certifications` row, as far as the credential figures are concerned. */
export interface CertFigureRow {
  member_id?: string | null;
  status?: string | null;
}

/** A `payments` row, as far as the revenue figures are concerned. */
export interface PaymentFigureRow {
  amount_cents?: number | null;
  amount_refunded_cents?: number | null;
  status?: string | null;
  stripe_session_id?: string | null;
  created_at?: string | null;
}

/** An `invoices` row — billing only; never revenue. */
export interface InvoiceFigureRow {
  amount_cents?: number | null;
  status?: string | null;
}

// ── Small guards ─────────────────────────────────────────────────────────────

const cents = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;

const normalized = (v: unknown): string =>
  typeof v === "string" ? v.trim().toLowerCase() : "";

/** Prefix stamped on the seeded demo checkout sessions that are not real money. */
export const FABRICATED_SESSION_PREFIX = "cs_demo_";

/**
 * True for a seeded demo `payments` row — fabricated money that must never
 * reach a revenue figure. Identified by the `cs_demo_` session prefix.
 */
export function isFabricatedPayment(row: PaymentFigureRow): boolean {
  return normalized(row.stripe_session_id).startsWith(FABRICATED_SESSION_PREFIX);
}

// ── Member figures ───────────────────────────────────────────────────────────

/** THE member test: an approved portal account. */
export function isActiveMember(row: ProfileFigureRow): boolean {
  return normalized(row.account_status) === "approved";
}

/** Submitted their account and waiting on staff. Not yet a member. */
export function isPendingApproval(row: ProfileFigureRow): boolean {
  return normalized(row.account_status) === "pending" && Boolean(row.account_submitted_at);
}

export interface MemberFigures {
  /** THE member count: profiles with an approved account. */
  activeMembers: number;
  /** Submitted accounts awaiting staff approval. */
  pendingApproval: number;
  /** Every profile row, approved or not. A table size, not a member count. */
  totalProfiles: number;
  /** Distinct members holding at least one 'active' certification. */
  credentialHolders: number;
}

/** Count distinct members holding at least one active certification. */
export function countCredentialHolders(certs: CertFigureRow[]): number {
  const holders = new Set<string>();
  for (const cert of certs) {
    if (normalized(cert.status) !== "active") continue;
    const id = typeof cert.member_id === "string" ? cert.member_id : null;
    if (id) holders.add(id);
  }
  return holders.size;
}

/** The one set of member figures every surface renders. */
export function computeMemberFigures(args: {
  profiles: ProfileFigureRow[];
  certs?: CertFigureRow[];
}): MemberFigures {
  let activeMembers = 0;
  let pendingApproval = 0;
  for (const profile of args.profiles) {
    if (isActiveMember(profile)) activeMembers += 1;
    else if (isPendingApproval(profile)) pendingApproval += 1;
  }
  return {
    activeMembers,
    pendingApproval,
    totalProfiles: args.profiles.length,
    credentialHolders: countCredentialHolders(args.certs ?? []),
  };
}

// ── Revenue figures ──────────────────────────────────────────────────────────

/**
 * True when a `payments` row represents money actually collected.
 *
 * 'paid' is the only status that counts. A fully refunded row carries status
 * 'refunded' and contributes nothing; a PARTIALLY refunded row stays 'paid' and
 * is netted down by `amount_refunded_cents`. Fabricated demo rows never count.
 */
export function countsTowardRevenue(row: PaymentFigureRow): boolean {
  return normalized(row.status) === "paid" && !isFabricatedPayment(row);
}

export interface RevenueFigures {
  /** Money collected, before refunds, in cents. */
  grossCents: number;
  /** Refunds recorded against counted rows, in cents. */
  refundedCents: number;
  /** grossCents - refundedCents. THE revenue figure. */
  netCents: number;
  /** How many `payments` rows were counted. */
  transactions: number;
  /** Fabricated demo rows skipped — visible so the exclusion is auditable. */
  excludedFabricatedCount: number;
  /** Cents those fabricated rows would have added had they been counted. */
  excludedFabricatedCents: number;
}

const EMPTY_REVENUE: RevenueFigures = {
  grossCents: 0,
  refundedCents: 0,
  netCents: 0,
  transactions: 0,
  excludedFabricatedCount: 0,
  excludedFabricatedCents: 0,
};

/**
 * THE revenue figure, over `payments` rows.
 *
 * Pass `within` to restrict to a period (month-to-date, a trend bucket). It
 * receives the row's `created_at`; a row with no timestamp is excluded whenever
 * a window is given, because it cannot be placed in one.
 */
export function computeRevenue(
  payments: PaymentFigureRow[],
  within?: (createdAt: string | null) => boolean,
): RevenueFigures {
  const out: RevenueFigures = { ...EMPTY_REVENUE };
  for (const row of payments) {
    const createdAt = typeof row.created_at === "string" ? row.created_at : null;
    if (within && !within(createdAt)) continue;

    if (isFabricatedPayment(row)) {
      // Only tally what a real 'paid' demo row would have contributed, so the
      // excluded total is directly comparable with grossCents.
      if (normalized(row.status) === "paid") {
        out.excludedFabricatedCount += 1;
        out.excludedFabricatedCents += cents(row.amount_cents);
      }
      continue;
    }
    if (!countsTowardRevenue(row)) continue;

    out.transactions += 1;
    out.grossCents += cents(row.amount_cents);
    out.refundedCents += cents(row.amount_refunded_cents);
  }
  out.netCents = out.grossCents - out.refundedCents;
  return out;
}

/**
 * Paid invoices, in cents. BILLING, NOT REVENUE — see the header note. This
 * total overlaps the portal-settled payments already inside `computeRevenue`
 * and must never be added to a revenue figure. Render it under its own label.
 */
export function invoicesMarkedPaidCents(invoices: InvoiceFigureRow[]): number {
  let total = 0;
  for (const invoice of invoices) {
    if (normalized(invoice.status) === "paid") total += cents(invoice.amount_cents);
  }
  return total;
}

/** Unpaid invoices, in cents — what the board is still owed. */
export function invoicesOutstandingCents(invoices: InvoiceFigureRow[]): number {
  let total = 0;
  for (const invoice of invoices) {
    if (normalized(invoice.status) === "unpaid") total += cents(invoice.amount_cents);
  }
  return total;
}

// ── Period helpers (shared so every surface slices time identically) ─────────

/** "YYYY-MM" for an ISO timestamp. */
export const monthKeyOf = (iso: string): string => iso.slice(0, 7);

/** A `within` predicate for one "YYYY-MM" bucket. */
export function inMonth(monthKey: string): (createdAt: string | null) => boolean {
  return (createdAt) => Boolean(createdAt) && monthKeyOf(createdAt as string) === monthKey;
}

/** A `within` predicate for one calendar year. */
export function inYear(year: number): (createdAt: string | null) => boolean {
  const prefix = String(year);
  return (createdAt) => Boolean(createdAt) && (createdAt as string).slice(0, 4) === prefix;
}
