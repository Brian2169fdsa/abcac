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
// row, so it is NOT in the organisation-wide revenue figure.
// `invoicesMarkedPaidCents` carries that total separately, under its own label,
// so the money is visible without being folded into revenue.
//
// (That gap is narrower than it was. This module used to say an invoice row
// alone could not reveal whether it was settled through Stripe or by hand.
// Migration 068 added `invoices.stripe_session_id`, and the webhook stamps
// `invoices.stripe_payment_intent`, so the overlap IS now identifiable — see
// `invoiceSettledThroughStripe` and `memberTotalPaidCents`, which use it to add
// the hand-marked invoices to ONE member's total without double-counting the
// portal-settled ones. It is deliberately not done for the board-wide revenue
// figure: that number should mean "money Stripe collected", one source, one
// definition, and an office cheque belongs under its own label.)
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
//
// ── WHY THE DEMO TEST IS POSITIVE, NOT A `cs_demo_` BLOCKLIST ────────────────
// `cs_demo_` is the marker on the fabrications we know about. A rule that only
// excludes what we have already seen is wrong the moment someone seeds a new
// flavour of fake (`cs_sample_`, `seed-1`, `TEST`), and nobody finds out from a
// revenue number that merely got bigger. So the test is inverted:
// `isRealPayment` asks whether the row carries an identifier that matches the
// grammar of a REAL Stripe object, and anything else is held out of revenue.
//
// That is only safe because every code path that records real money stamps such
// an identifier, and they are not all Checkout sessions — a filter that
// demanded `cs_live_`/`cs_test_` would itself delete real history:
//
//   • /api/stripe/webhook `checkout.session.completed` → stripe_session_id
//     `cs_live_…` / `cs_test_…` (test mode while the portal runs on test keys),
//     plus stripe_event_id `evt_…`.
//   • /api/stripe/webhook `invoice.paid` (Certification Sync subscription
//     renewals) → stripe_session_id is the INVOICE id, `in_…`.
//   • scripts/import-stripe-history.ts, which backfills the pre-portal Stripe
//     charges → stripe_session_id and stripe_charge_id are the CHARGE id
//     `ch_…`, and stripe_event_id is the synthetic `stripe_history:ch_…`.
//
// A row carrying NO identifier at all cannot be attributed to Stripe, so it is
// held out of revenue too — but under its own `excludedUnidentified*` counter,
// never silently. That is the failure direction we want: an unrecognised row
// shows up as a number an admin can see and chase, instead of quietly adding
// itself to what the board is told the organisation earned.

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

/**
 * A `payments` row, as far as the revenue figures are concerned.
 *
 * The four `stripe_*` id columns are all optional because most queries select
 * only `stripe_session_id` — every real write path stamps that one, so it is
 * enough on its own. The others are read when a query happens to include them
 * (the Finance detail page and the CSV export use `select("*")`-shaped rows).
 */
export interface PaymentFigureRow {
  amount_cents?: number | null;
  amount_refunded_cents?: number | null;
  status?: string | null;
  stripe_session_id?: string | null;
  stripe_payment_intent?: string | null;
  stripe_charge_id?: string | null;
  stripe_event_id?: string | null;
  created_at?: string | null;
}

/**
 * An `invoices` row — billing only; never revenue.
 *
 * `stripe_session_id` / `stripe_payment_intent` are the discriminator between
 * an invoice a member settled through the portal (which therefore ALSO has a
 * `payments` row) and one an admin marked paid by hand. See
 * `memberTotalPaidCents`.
 */
export interface InvoiceFigureRow {
  amount_cents?: number | null;
  status?: string | null;
  stripe_session_id?: string | null;
  stripe_payment_intent?: string | null;
}

// ── Small guards ─────────────────────────────────────────────────────────────

const cents = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;

const normalized = (v: unknown): string =>
  typeof v === "string" ? v.trim().toLowerCase() : "";

/**
 * Prefix stamped on the seeded demo checkout sessions that are not real money.
 *
 * Kept for the label on the Finance / AI Agent surfaces ("seeded demo rows")
 * and because it is the marker the owner's launch runbook names. It is NOT the
 * test — `isRealPayment` is. A fabrication with any other prefix is caught too.
 */
export const FABRICATED_SESSION_PREFIX = "cs_demo_";

/**
 * The id prefixes a REAL Stripe reference can start with, across every path
 * that writes a `payments` row. Each entry is load-bearing — see the module
 * header for which writer produces which. Removing one deletes real revenue.
 */
export const REAL_STRIPE_ID_PREFIXES = [
  "cs_live_", // Checkout Session, live mode
  "cs_test_", // Checkout Session, test mode (the portal's current Stripe mode)
  "in_", // Invoice — subscription renewals arrive as `invoice.paid`
  "pi_", // PaymentIntent
  "ch_", // Charge — the pre-portal history import stores charge ids
  "py_", // Charge (non-card / legacy)
  "evt_", // Event — `stripe_event_id` on every webhook-written row
  "stripe_history:", // synthetic UNIQUE event id from the history import
] as const;

/**
 * Markers a seeder stamps into an id. These are a VETO, not the test: the
 * positive grammar above already rejects `cs_demo_…`, but a seeder that wrote
 * `evt_demo_…` into `stripe_event_id` would otherwise pass the grammar on the
 * strength of its `evt_` prefix. A real Stripe id is its prefix followed by
 * alphanumerics, so it can never contain one of these delimited tokens.
 */
const FABRICATION_MARKER_TOKENS = ["demo", "sample", "seed", "fake", "dummy", "example"] as const;

/** True when an id carries a seeder's marker in any `_`/`-` delimited position. */
function hasFabricationMarker(id: string): boolean {
  return id
    .split(/[_\-:]+/)
    .some((segment) => (FABRICATION_MARKER_TOKENS as readonly string[]).includes(segment));
}

/** True when a single id value matches the grammar of a real Stripe object id. */
export function isRealStripeReference(value: unknown): boolean {
  const id = normalized(value);
  if (!id) return false;
  if (hasFabricationMarker(id)) return false;
  return REAL_STRIPE_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/** Where a `payments` row came from, as far as any money figure may trust it. */
export type PaymentProvenance =
  /** Carries at least one real Stripe reference. Real money. */
  | "stripe"
  /** Carries id(s), none of which Stripe could have issued. Fabricated. */
  | "fabricated"
  /** Carries no id at all, so it cannot be attributed either way. */
  | "unidentified";

/**
 * THE id columns `paymentProvenance` reads, in the order it reads them.
 *
 * Exported so a query that must classify provenance can be checked against the
 * rule mechanically instead of by eye: any `select()` on `payments` whose rows
 * are passed to `isRealPayment` has to name every one of these, because a
 * column absent from the row object is indistinguishable from a column that is
 * null — the row classifies "unidentified" and is dropped. The automation
 * engine's selects are checked against this list in
 * tests/automation-payment-provenance.test.ts, so adding a fifth id column to
 * the rule fails that test until the queries are updated rather than quietly
 * weakening them.
 *
 * All four exist on `public.payments`: `stripe_session_id` and
 * `stripe_event_id` since migration 004, `stripe_payment_intent` and
 * `stripe_charge_id` since migration 057 (both applied in production —
 * APPLY-PENDING-MIGRATIONS.sql starts at 058). This matters because PostgREST
 * answers a 400 for an unknown column and that failure takes down the WHOLE
 * select, not just the bad field.
 */
export const STRIPE_ID_FIELDS = [
  "stripe_session_id",
  "stripe_payment_intent",
  "stripe_charge_id",
  "stripe_event_id",
] as const;

/**
 * Classify a `payments` row by whether Stripe can account for it.
 *
 * ONE row of evidence is enough to call it real: queries select different id
 * columns, and a row whose `stripe_session_id` is the invoice id (`in_…`) is
 * just as real as one whose session id is `cs_live_…`.
 */
export function paymentProvenance(row: PaymentFigureRow): PaymentProvenance {
  let sawAnId = false;
  let sawRealReference = false;
  for (const field of STRIPE_ID_FIELDS) {
    const value = normalized((row as Record<string, unknown>)[field]);
    if (!value) continue;
    sawAnId = true;
    // A seeder's marker ANYWHERE on the row condemns the whole row: a real
    // charge has no reason to carry one in any of its four id columns.
    if (hasFabricationMarker(value)) return "fabricated";
    if (isRealStripeReference(value)) sawRealReference = true;
  }
  if (sawRealReference) return "stripe";
  return sawAnId ? "fabricated" : "unidentified";
}

/**
 * THE predicate. True when Stripe can account for this row, so the money on it
 * may appear in a figure someone reads as revenue.
 *
 * Every read site that sums, counts, averages or exports `payments` goes
 * through this (directly, or via `countsTowardRevenue` / `computeRevenue`)
 * rather than writing its own `.not.like("%cs_demo%")`, because a rule copied
 * into a dozen queries drifts and the next person to add a revenue tile will
 * not know it exists.
 */
export function isRealPayment(row: PaymentFigureRow): boolean {
  return paymentProvenance(row) === "stripe";
}

/**
 * True for a fabricated `payments` row — money that was never collected and
 * must never reach a revenue figure. The seeded rows carry `cs_demo_`; this
 * also catches any later flavour of fake, because the test is "Stripe cannot
 * account for this id", not "this id is on a blocklist".
 */
export function isFabricatedPayment(row: PaymentFigureRow): boolean {
  return paymentProvenance(row) === "fabricated";
}

/**
 * True for a row with no Stripe reference of any kind. Not called fabricated —
 * there is no evidence either way — but not counted as revenue either. Every
 * figure reports these separately so they get investigated.
 */
export function isUnidentifiedPayment(row: PaymentFigureRow): boolean {
  return paymentProvenance(row) === "unidentified";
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
 * is netted down by `amount_refunded_cents`. A row Stripe cannot account for
 * never counts, whatever its status says.
 */
export function countsTowardRevenue(row: PaymentFigureRow): boolean {
  return normalized(row.status) === "paid" && isRealPayment(row);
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
  /**
   * Paid rows with no Stripe reference at all, held out of revenue because
   * nothing attributes them to a charge. Surfaced, never hidden: if this is
   * ever non-zero on a real surface it is a data question for an admin, not a
   * number to fold into what the board is told was earned.
   */
  excludedUnidentifiedCount: number;
  /** Cents those unidentified rows would have added had they been counted. */
  excludedUnidentifiedCents: number;
}

const EMPTY_REVENUE: RevenueFigures = {
  grossCents: 0,
  refundedCents: 0,
  netCents: 0,
  transactions: 0,
  excludedFabricatedCount: 0,
  excludedFabricatedCents: 0,
  excludedUnidentifiedCount: 0,
  excludedUnidentifiedCents: 0,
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

    const provenance = paymentProvenance(row);
    if (provenance !== "stripe") {
      // Only tally what a 'paid' excluded row would have contributed, so each
      // excluded total is directly comparable with grossCents.
      if (normalized(row.status) === "paid") {
        if (provenance === "fabricated") {
          out.excludedFabricatedCount += 1;
          out.excludedFabricatedCents += cents(row.amount_cents);
        } else {
          out.excludedUnidentifiedCount += 1;
          out.excludedUnidentifiedCents += cents(row.amount_cents);
        }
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

/**
 * True when an invoice was settled through the portal, i.e. Stripe took the
 * money and the webhook therefore ALSO wrote a `payments` row for it.
 *
 * /api/stripe/invoice-checkout stamps `stripe_session_id` the moment the member
 * clicks "Pay invoice" (migration 068) and the webhook stamps
 * `stripe_payment_intent` when the money lands, so a PAID invoice with neither
 * was marked paid by hand — an office cheque with no `payments` row behind it.
 *
 * BOTH columns are checked on purpose. `invoices.stripe_payment_intent` has
 * existed since migration 001 and is live; `invoices.stripe_session_id` arrives
 * with migration 068, which production has NOT run yet
 * (APPLY-PENDING-MIGRATIONS.sql). Reading whichever is present means this is
 * correct before and after that migration: `select("*")` simply does not return
 * a column that does not exist, and the payment-intent half carries it today.
 *
 * KNOWN EDGE (flagged, not papered over): the webhook writes
 * `String(session.payment_intent ?? "")`, so a Checkout session that carries no
 * payment intent — a zero-amount or subscription-mode session — stamps an empty
 * string. Until 068 is applied such an invoice reads as hand-marked and would
 * be added on top of its own payment row. Applying 068 closes it.
 */
export function invoiceSettledThroughStripe(invoice: InvoiceFigureRow): boolean {
  return (
    isRealStripeReference(invoice.stripe_session_id) ||
    isRealStripeReference(invoice.stripe_payment_intent)
  );
}

/**
 * A paid invoice `memberTotalPaidCents` holds OUT of the total: one whose
 * Stripe reference is a value no payment provider could have issued.
 *
 * ── Why this case is neither of the other two ────────────────────────────────
 * The total has exactly two inputs and this row belongs to neither:
 *
 *   • `invoiceSettledThroughStripe` is false for it, because that predicate
 *     asks "is there a `payments` row behind this invoice, so adding it would
 *     double-count?" and a fabricated reference answers no;
 *   • the hand-marked branch is for an invoice with NO reference at all — the
 *     office cheque staff recorded by hand, real money with no `payments` row.
 *
 * Without this guard the fabricated row fell through to the SECOND branch and
 * was added as though it were that cheque: money we cannot show arrived,
 * counted as cash that came in the door, under a tile labelled "money
 * received". So it is excluded from both branches instead.
 *
 * ── The rule is the existing one, not a new prefix list ──────────────────────
 * `isFabricatedPayment` → `paymentProvenance`, read off whichever of the
 * `STRIPE_ID_FIELDS` the row carries (`invoices` carries two of the four:
 * `stripe_payment_intent` since migration 001, `stripe_session_id` since 068).
 * It is the SAME rule `memberInvoiceReceiptRefused`
 * (src/lib/member-invoice-receipt.ts) and `adminInvoiceReceiptRefusal`
 * (src/lib/admin-payment-provenance.ts) already apply to an invoice, so one
 * invoice cannot be refused a receipt on one half of a page and counted as
 * received money on the other.
 *
 * A hand-rolled `cs_demo_`/`cs_live_` test here would be the mistake those
 * modules document: an allowlist short of `REAL_STRIPE_ID_PREFIXES` refuses
 * REAL money (the 183 imported charges are `ch_…`, subscription renewals are
 * `in_…`), and that is the failure direction nobody notices.
 *
 * ── REACHABILITY, stated rather than dressed up ──────────────────────────────
 * This is a GUARD, not a live correction. The 63 fabricated `cs_demo_…` rows
 * the owner keeps are in `payments`, not `invoices`, and no write path stamps a
 * reference onto an invoice that is not Stripe's own: /api/stripe/invoice-
 * checkout writes `session.id`, src/lib/checkout-settle.ts writes the session
 * id and payment intent, and the automation engine's `mark_invoice_paid`
 * (src/lib/automation/registry.ts) copies a session id only from a row that
 * passed `isRealPayment` first. Nothing today produces the state this refuses.
 */
function invoiceReferenceCannotBeReal(invoice: InvoiceFigureRow): boolean {
  return isFabricatedPayment(invoice);
}

/**
 * The paid invoices `memberTotalPaidCents` held back, so a surface can SAY it
 * left money out instead of printing a total that merely got smaller.
 *
 * Derived from the same predicate and the same `status` test as the total
 * itself, so the words beside the number and the number cannot drift.
 */
export function memberInvoicesHeldBack(invoices: InvoiceFigureRow[]): {
  count: number;
  cents: number;
} {
  let count = 0;
  let total = 0;
  for (const invoice of invoices) {
    if (normalized(invoice.status) !== "paid") continue;
    if (!invoiceReferenceCannotBeReal(invoice)) continue;
    count += 1;
    total += cents(invoice.amount_cents);
  }
  return { count, cents: total };
}

/**
 * ONE member's "total paid", in cents: the figure the member sees on
 * /account/invoices and staff see on the member-detail page.
 *
 * This is the one place invoices and payments may legitimately be added, and
 * only because migration 068 made the overlap identifiable. Both surfaces used
 * to do `paid invoices + paid payments`, which counted every invoice settled
 * through the portal TWICE (the webhook writes both rows) and included the
 * seeded demo money. So:
 *
 *   • payments contribute net of refunds, real rows only (`computeRevenue`);
 *   • invoices contribute ONLY when marked paid with NO Stripe reference —
 *     the hand-marked ones, which have no `payments` row to double-count;
 *   • a paid invoice whose reference no provider could have issued contributes
 *     NOTHING — see `invoiceReferenceCannotBeReal`. It is not Stripe-settled
 *     and it is not an office cheque; it is money we cannot show happened.
 *
 * An invoice paid off-platform and never recorded anywhere still cannot
 * appear; nothing in the data knows about it.
 */
export function memberTotalPaidCents(args: {
  payments: PaymentFigureRow[];
  invoices: InvoiceFigureRow[];
}): number {
  const fromPayments = computeRevenue(args.payments).netCents;
  let fromHandMarkedInvoices = 0;
  for (const invoice of args.invoices) {
    if (normalized(invoice.status) !== "paid") continue;
    // Counted as cash in the door only when there is no reference to doubt and
    // no `payments` row to double-count. Both other shapes fall out here.
    if (invoiceReferenceCannotBeReal(invoice)) continue;
    if (invoiceSettledThroughStripe(invoice)) continue;
    fromHandMarkedInvoices += cents(invoice.amount_cents);
  }
  return fromPayments + fromHandMarkedInvoices;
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
