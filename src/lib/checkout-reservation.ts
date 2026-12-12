// ABCAC — ONE payable Stripe Checkout session per workflow record.
//
// ── THE DEFECT ───────────────────────────────────────────────────────────────
// `/api/stripe/checkout` guards the four flows that settle one record exactly
// once (exam seat, IC&RC transfer, certification sync, application packet fee)
// by READING `payment_submissions` for a settled row and then creating the
// session. Read-then-create: two requests in the same instant both read
// "nothing paid yet" and both reach Stripe, and both can be paid. Migrations
// 056 and 074 only constrain `status = 'paid'`, so the DB rejects the second
// intake row AFTER the money has been taken — which is why `/admin/finance`
// showing a payment with no settled intake form is documented as the signal
// that a charge needs refunding.
//
// ── THE FIX, AND THE TRADE-OFF IT HAD TO AVOID ──────────────────────────────
// Migration 075 adds `checkout_reservations` with a UNIQUE index on
// (linked_record_type, linked_record_id). Taking the reservation happens BEFORE
// Stripe is called, so Postgres — not a read a moment earlier — decides which
// of two simultaneous requests may open a session.
//
// The obvious danger of any reservation is the opposite failure: a member who
// abandons Checkout becomes a member who CANNOT PAY AT ALL, which is worse than
// a rare double charge. Two things make that impossible here:
//
//   1. A live reservation does not refuse the member. It hands back the
//      Checkout URL it is already holding, so a second click, a second tab or
//      a reload lands in the SAME Stripe session. The member can always pay;
//      they just cannot open two sessions for one record.
//   2. It expires, and nothing has to run the expiry. `expires_at` is the
//      Stripe session's OWN expiry (30 minutes — Stripe's minimum), so a
//      reservation can never outlive the session it protects. A lapsed
//      reservation is taken over by the next attempt with a conditional
//      UPDATE, which is atomic, so no cron, sweep or background job is
//      involved. (`CRON_SECRET` is not even set in Vercel today.)
//
// Three paths release it early: the payment settles, Stripe expires or fails
// the session (both in the webhook), or `sessions.create` throws.
//
// ── IT FAILS OPEN, ON PURPOSE ───────────────────────────────────────────────
// If the table is not there yet (migration 075 is unapplied — the owner runs
// migrations) or the query fails for any other reason, this returns
// "unavailable" and the checkout proceeds exactly as it does today. A Supabase
// hiccup must not stop a member who has genuinely not paid: that is the same
// policy `hasPaidSubmissionForRecord` and `holdsAnyCertification` already
// follow in the checkout route, and it means 075 can be applied whenever the
// owner is ready with no coordinated deploy.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

type Admin = SupabaseClient;

/**
 * How long a Checkout session — and therefore its reservation — stays alive.
 *
 * 30 minutes is Stripe's MINIMUM for `expires_at` (the default is 24 hours).
 * The shortest allowed value is the right one: it is the longest a member can
 * be holding a record they have not paid for, and a card payment does not take
 * half an hour. Stripe emits `checkout.session.expired` when it lapses, which
 * the webhook already turns into a cancelled intake row — so the 24h wait that
 * made a reservation on `payment_submissions` unworkable becomes 30 minutes.
 */
export const CHECKOUT_SESSION_TTL_MINUTES = 30;

/**
 * How long a reservation holds the record before its Stripe session exists.
 *
 * Covers only the gap between taking the reservation and Stripe answering. If
 * the process dies in that gap the record is free again in two minutes rather
 * than thirty, because there is no session for anyone to pay.
 */
export const RESERVATION_PENDING_TTL_MS = 2 * 60 * 1000;

/** What the record the member is paying for, and who is paying. */
export interface ReservationInput {
  memberId: string;
  formType: string;
  linkedRecordType: string;
  linkedRecordId: string;
}

export type ReserveOutcome =
  /** This request holds the record. Create the session, then attach it. */
  | { kind: "reserved"; reservationId: string; expiresAt: string }
  /** Someone already holds it with a live session — send the member there. */
  | { kind: "held"; checkoutUrl: string }
  /**
   * Held, but there is no URL to hand back: the holder is between taking the
   * reservation and Stripe answering, i.e. the same-instant race itself.
   */
  | { kind: "busy" }
  /** The guard could not run (table absent, query failed). Proceed unguarded. */
  | { kind: "unavailable"; reason: string };

const TABLE = "checkout_reservations";

/** True when the error means the table is not in this database yet. */
function missingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "42P01"
    || error.code === "PGRST205"
    || /does not exist|schema cache/i.test(error.message ?? "")
  );
}

/** True for the UNIQUE violation that means someone else holds the record. */
function alreadyHeld(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "23505" || /duplicate key|unique/i.test(error.message ?? "");
}

function stillLive(expiresAt: unknown, now: number): boolean {
  const at = Date.parse(String(expiresAt ?? ""));
  return Number.isFinite(at) && at > now;
}

interface HolderRow {
  id?: string;
  member_id?: string | null;
  checkout_url?: string | null;
  expires_at?: string | null;
}

const HOLDER_COLUMNS = "id,member_id,checkout_url,expires_at";

/**
 * Reserve the record this checkout will settle, or report who holds it.
 *
 * Call this AFTER every validation the route performs and BEFORE the
 * `payment_submissions` insert, so a refused checkout never leaves a
 * reservation or an orphan intake row behind.
 */
export async function reserveCheckoutRecord(
  admin: Admin,
  input: ReservationInput,
  now: Date = new Date(),
): Promise<ReserveOutcome> {
  if (!input.memberId || !input.linkedRecordType || !input.linkedRecordId) {
    return { kind: "unavailable", reason: "nothing to reserve" };
  }
  const pendingExpiry = new Date(now.getTime() + RESERVATION_PENDING_TTL_MS).toISOString();

  try {
    const { data, error } = await admin
      .from(TABLE)
      .insert({
        member_id: input.memberId,
        form_type: input.formType,
        linked_record_type: input.linkedRecordType,
        linked_record_id: input.linkedRecordId,
        expires_at: pendingExpiry,
      })
      .select("id")
      .single();
    if (!error) {
      const id = String((data as { id?: string } | null)?.id ?? "");
      if (id) return { kind: "reserved", reservationId: id, expiresAt: pendingExpiry };
      return { kind: "unavailable", reason: "reservation insert returned no id" };
    }
    if (missingTable(error)) {
      console.warn(
        `[checkout-reservation] ${TABLE} is not in this database yet (migration 075 unapplied) — checkout proceeding without the one-session guard`,
      );
      return { kind: "unavailable", reason: "table absent" };
    }
    if (!alreadyHeld(error)) {
      // Fails OPEN: a member who has not paid must not be blocked by a hiccup.
      console.error(`[checkout-reservation] reserve failed: ${describeError(error)}`);
      return { kind: "unavailable", reason: "reserve failed" };
    }
  } catch (err) {
    console.error(`[checkout-reservation] reserve threw: ${describeError(err)}`);
    return { kind: "unavailable", reason: "reserve threw" };
  }

  // Someone holds it. Either hand the member the session it is holding, or
  // take it over because it has lapsed.
  return takeOverOrPointAtHolder(admin, input, now, pendingExpiry);
}

async function takeOverOrPointAtHolder(
  admin: Admin,
  input: ReservationInput,
  now: Date,
  pendingExpiry: string,
): Promise<ReserveOutcome> {
  let holder: HolderRow | null = null;
  try {
    const { data, error } = await admin
      .from(TABLE)
      .select(HOLDER_COLUMNS)
      .eq("linked_record_type", input.linkedRecordType)
      .eq("linked_record_id", input.linkedRecordId)
      .maybeSingle();
    if (error) {
      console.error(`[checkout-reservation] holder read failed: ${describeError(error)}`);
      return { kind: "unavailable", reason: "holder read failed" };
    }
    holder = (data as HolderRow | null) ?? null;
  } catch (err) {
    console.error(`[checkout-reservation] holder read threw: ${describeError(err)}`);
    return { kind: "unavailable", reason: "holder read threw" };
  }

  // Released between the failed insert and this read. Treat as busy rather
  // than looping: the member's next click reserves it cleanly.
  if (!holder?.id) return { kind: "busy" };

  if (stillLive(holder.expires_at, now.getTime())) {
    const url = String(holder.checkout_url ?? "");
    // Only ever back to the member who owns the session. A record belongs to
    // one member, so a mismatch should be impossible — if it ever happens,
    // refusing is the only safe answer.
    if (url && String(holder.member_id ?? "") === input.memberId) {
      return { kind: "held", checkoutUrl: url };
    }
    return { kind: "busy" };
  }

  // Lapsed. Take it over with a conditional UPDATE: `expires_at < now` makes
  // this a compare-and-set, so of two requests arriving at a lapsed
  // reservation exactly one wins.
  try {
    const { data, error } = await admin
      .from(TABLE)
      .update({
        member_id: input.memberId,
        form_type: input.formType,
        payment_submission_id: null,
        stripe_session_id: null,
        checkout_url: null,
        expires_at: pendingExpiry,
      })
      .eq("id", holder.id)
      .lt("expires_at", now.toISOString())
      .select("id");
    if (error) {
      console.error(`[checkout-reservation] takeover failed: ${describeError(error)}`);
      return { kind: "unavailable", reason: "takeover failed" };
    }
    if (Array.isArray(data) && data.length === 0) return { kind: "busy" };
    return { kind: "reserved", reservationId: String(holder.id), expiresAt: pendingExpiry };
  } catch (err) {
    console.error(`[checkout-reservation] takeover threw: ${describeError(err)}`);
    return { kind: "unavailable", reason: "takeover threw" };
  }
}

/**
 * Record the session the reservation is now holding, and move its expiry to
 * the session's own.
 *
 * Best-effort: a failure here leaves the short pending expiry in place, so the
 * record frees itself in two minutes while the session stays payable for
 * thirty. That re-opens the narrow window this guard closes rather than
 * stranding the member, which is the right direction to fail in.
 */
export async function attachSessionToReservation(
  admin: Admin,
  reservationId: string,
  session: {
    sessionId: string;
    checkoutUrl: string | null;
    paymentSubmissionId: string | null;
    expiresAt: string;
  },
): Promise<void> {
  if (!reservationId) return;
  try {
    const { error } = await admin
      .from(TABLE)
      .update({
        stripe_session_id: session.sessionId,
        checkout_url: session.checkoutUrl,
        payment_submission_id: session.paymentSubmissionId,
        expires_at: session.expiresAt,
      })
      .eq("id", reservationId);
    if (error) console.error(`[checkout-reservation] attach failed: ${describeError(error)}`);
  } catch (err) {
    console.error(`[checkout-reservation] attach threw: ${describeError(err)}`);
  }
}

/**
 * Release a reservation, by its own id or by the Stripe session holding it.
 *
 * Called when the payment settles, when Stripe expires or fails the session,
 * and when `sessions.create` throws. None of those is required for
 * correctness — `expires_at` releases it on its own — but each one frees the
 * record immediately, which is what a member who cancelled at Stripe and came
 * straight back needs. Never throws.
 */
export async function releaseCheckoutReservation(
  admin: Admin,
  by: { reservationId?: string | null; sessionId?: string | null },
): Promise<void> {
  const reservationId = String(by.reservationId ?? "");
  const sessionId = String(by.sessionId ?? "");
  if (!reservationId && !sessionId) return;
  try {
    const query = admin.from(TABLE).delete();
    const { error } = reservationId
      ? await query.eq("id", reservationId)
      : await query.eq("stripe_session_id", sessionId);
    if (error && !missingTable(error)) {
      console.error(`[checkout-reservation] release failed: ${describeError(error)}`);
    }
  } catch (err) {
    console.error(`[checkout-reservation] release threw: ${describeError(err)}`);
  }
}

/**
 * The Stripe `expires_at` (unix seconds) a reserved session is created with.
 * Stripe's own minimum, so it is also the shortest a reservation can live.
 */
export function stripeSessionExpiresAt(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 1000) + CHECKOUT_SESSION_TTL_MINUTES * 60;
}

/** The same instant as an ISO string, for the reservation row. */
export function reservationExpiryFromStripe(
  stripeExpiresAt: number | null | undefined,
  now: Date = new Date(),
): string {
  const seconds = typeof stripeExpiresAt === "number" && Number.isFinite(stripeExpiresAt)
    ? stripeExpiresAt
    : stripeSessionExpiresAt(now);
  return new Date(seconds * 1000).toISOString();
}
