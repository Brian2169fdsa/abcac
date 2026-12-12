// ABCAC — WHICH `payments` rows a member may be shown, one rule, one place.
//
// ── The defect ───────────────────────────────────────────────────────────────
// `public.payments` is not a clean ledger. It holds 183 real Stripe charges AND
// 63 fabricated seeded rows whose ids look like `cs_demo_…` (~$8,825, about 60
// of them orphaned with no `member_id`). The owner has decided the fabrications
// STAY in the table, so every consumer has to filter them itself.
//
// The member's *totals* were taught that in #200 — /account/invoices runs its
// "Total paid" through `memberTotalPaidCents`, which goes through
// `computeRevenue` → `isRealPayment`. The member's *per-row lists* were not:
// the dashboard's payment history, the unified activity timeline and the
// account data export each read `payments` with no provenance check, so a
// seeded row against a real member's id renders as an ordinary line in that
// member's own payment history — money they never paid, on their own screen.
//
// ── THE RULE ─────────────────────────────────────────────────────────────────
// A member sees every `payments` row of theirs EXCEPT the ones
// `paymentProvenance` calls "fabricated". `"unidentified"` rows are KEPT.
//
// That asymmetry is deliberate, and it is not the same rule as revenue's.
// `isRealPayment` (revenue) admits only `"stripe"`; this admits `"stripe"` and
// `"unidentified"`. The two questions are different:
//
//   • Revenue asks "may this money be added to what the board is told ABCAC
//     earned?" A row nothing attributes to Stripe must not be, so revenue
//     excludes "unidentified" and reports it under its own counter.
//   • A member's history asks "is this a record of this member's money?" The
//     costs are not symmetric. Showing a stray row is confusing. OMITTING a
//     genuine row takes the member's own receipt away from them and leaves no
//     trace that anything is missing — strictly worse, because the member
//     cannot chase what they cannot see.
//
// "fabricated" is the unambiguous case, so it is the one we act on: the row
// carries an id that Stripe could not have issued (`cs_demo_…`, or any later
// flavour of fake — see the marker veto in src/lib/figures.ts). That is
// positive evidence the row is seed data, not a record of anyone's money.
//
// "unidentified" means NO id in any of the four columns, i.e. no evidence
// either way. The writers say that is not a shape ABCAC's code can produce:
//
//   • /api/stripe/webhook `checkout.session.completed` → `writePayment` stamps
//     `stripe_session_id` = `cs_live_…`/`cs_test_…` AND `stripe_event_id` =
//     `evt_…` (route.ts, the `writePayment` call in the checkout handler).
//   • /api/stripe/webhook `invoice.paid` (subscription renewals) → stamps
//     `stripe_session_id` = the invoice id `in_…` AND `stripe_event_id` =
//     `evt_…`. Its session id is `invoice.id ?? ""`, so that one CAN be empty —
//     the event id cannot.
//   • scripts/import-stripe-history.ts (all 183 historical charges) → stamps
//     `stripe_session_id` = `ch_…`, `stripe_event_id` = `stripe_history:ch_…`,
//     plus `stripe_charge_id` / `stripe_payment_intent` where 057 added them.
//   • Nothing else inserts. No admin action writes `payments`; the refund
//     actions and the webhook's reference-stamping only UPDATE existing rows.
//     `payments.stripe_event_id` is UNIQUE (migration 004) and is the webhook's
//     idempotency key, which is why every insert path has to carry one.
//
// So an unidentified row cannot have come from the portal at all. It would have
// to have been inserted by hand against the database — and a human doing that
// is far more likely recording real money (an office cheque) than seeding a
// fake, because the known seeder stamped `cs_demo_` on everything it wrote.
// Keeping it is therefore both the safer failure direction AND the one the
// evidence favours. If that ever stops being true, the fix is to make the
// seeder stamp a marker, not to start hiding money from members.
//
// KNOWN CONSEQUENCE, stated rather than papered over: because revenue excludes
// "unidentified" and this does not, an unidentified row would appear as a line
// on /account/invoices while contributing nothing to the "Total paid" tile
// above it. That divergence is visible to the member and chaseable by an admin,
// which is the point; the alternative hides the row and the money both. It is
// unreachable from any current write path (see above), so it is a guard, not a
// live state. Reconciling the two definitions is a figures.ts decision, and
// deliberately not taken here.

import { isFabricatedPayment, type PaymentFigureRow } from "@/lib/figures";

/**
 * What the callers actually hold. Two of the four read sites type their rows
 * (`Payment` on the dashboard and on /account/invoices) and two carry untyped
 * `select("*")` rows (the activity feed's `Record<string, unknown>`, the export
 * payload). `paymentProvenance` reads its four id columns off the row
 * dynamically either way, so both shapes are accepted here instead of forcing
 * a cast at each call site.
 */
type PaymentRowLike = PaymentFigureRow | Record<string, unknown>;

/**
 * True when a `payments` row may be shown to the member it belongs to.
 *
 * Reads the SAME `paymentProvenance` rule every revenue figure uses — see
 * src/lib/figures.ts — rather than matching `cs_demo_` itself. A
 * `cs_live_`/`cs_test_`-only filter would omit all 183 historical charges,
 * whose ids are `ch_…`, and every subscription renewal, whose id is `in_…`.
 *
 * The row must carry the four `stripe_*` id columns the rule reads. A column
 * missing from the row object is indistinguishable from a column that is null,
 * so a row from a select that forgot them reads as "unidentified" — which this
 * predicate keeps, so the failure direction is "shows everything" rather than
 * "silently hides the member's history".
 */
export function isMemberVisiblePayment(row: PaymentRowLike): boolean {
  return !isFabricatedPayment(row as PaymentFigureRow);
}

/**
 * THE filter for every member-facing list of `payments` rows: the dashboard's
 * payment history, the activity timeline, /account/invoices and the account
 * data export all go through this one function rather than each writing its
 * own test, because a rule copied into four read sites drifts.
 *
 * Generic so each caller keeps its own row type; `null`/`undefined` (a failed
 * Supabase read) normalizes to `[]`, matching what the callers already did.
 */
export function memberVisiblePayments<T extends PaymentRowLike>(
  rows: T[] | null | undefined,
): T[] {
  return (rows ?? []).filter((row) => isMemberVisiblePayment(row));
}

/**
 * How many of a member's rows this rule holds back — so a surface that must
 * account for what it omitted (the data export) can say so instead of simply
 * dropping them.
 */
export function countHiddenMemberPayments(rows: PaymentRowLike[] | null | undefined): number {
  return (rows ?? []).filter((row) => !isMemberVisiblePayment(row)).length;
}
