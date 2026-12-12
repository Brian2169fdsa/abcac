// ABCAC — when the money and the paperwork disagree, TELL A HUMAN.
//
// ── THE GAP THIS CLOSES ──────────────────────────────────────────────────────
// `/api/stripe/webhook` records the payment first and settles the record it
// paid for second. Before #207, a failed settlement was caught, logged and
// answered 200 — so Stripe never retried, and the pair stayed broken for good.
// #207 made that path throw and answer 500, which asks Stripe to redeliver;
// the delivery resumes from the settlement step, so the retry IS the repair.
//
// What #207 did not add is anyone being told. The failure went to
// `console.error` in a Vercel function log and nowhere else. Stripe retries a
// 500 for about three days and then stops. `/api/stripe/reconcile` — the sweep
// written in the same PR, which would find a stranded pair afterwards — is not
// scheduled: `CRON_SECRET` is unset in Vercel and `vercel.json` holds at two
// cron entries, both of which are the owner's to change. Until it is
// scheduled, nothing after those three days looks for the stranded record.
//
// So an exam candidate who HAD PAID could sit unregistered and the only trace
// would be a log line nobody reads.
//
// ── WHAT IT DOES ─────────────────────────────────────────────────────────────
// One function, called on the settlement-failure path before it throws, which
// never throws itself: an escalation that failed must not be the thing that
// stops Stripe from retrying, because the retry is the repair.
//
// It is kept out of the route module on purpose. A Next.js route module may
// not export anything but its route fields (`next build` rejects the rest),
// so a helper that lives there cannot be unit-tested at all — only asserted
// about as source text. The dedupe below is exactly the kind of logic that
// needs real tests.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

type Admin = SupabaseClient;

/** What a settlement failure has to tell a human about. */
export interface SettlementFailure {
  memberId: string | null | undefined;
  /** The database/settlement detail. Staff-facing only — never shown to a member. */
  failure: string;
  productName: string;
  amountCents: number;
  currency: string;
  sessionId: string;
  recordType: string | null;
  recordId: string | null;
}

/** A staff alert, in the shape the webhook's own sender takes. */
export interface StaffAlert {
  subject: string;
  heading: string;
  rows: Array<[string, string]>;
  linkPath: string;
}

/** Injected so the dedupe can be tested without an email sender anywhere near it. */
export type StaffAlertSender = (alert: StaffAlert) => Promise<void>;

function money(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}

/**
 * The title that identifies this failure's staff task, and therefore the
 * dedupe key. It carries the Checkout session id, so one stranded payment is
 * one task however many times Stripe redelivers it.
 *
 * Exported for the tests, and because `/admin` surfaces that want to recognise
 * these tasks must not re-spell the title by hand.
 */
export function settlementFailureTaskTitle(sessionId: string): string {
  return `Payment settled but its record did not: ${sessionId}`;
}

/**
 * The one webhook outcome where ABCAC's money and ABCAC's paperwork disagree:
 * the payment is recorded, the record it paid for is not settled.
 *
 * Answering 500 so Stripe redelivers is the repair, and it is not a closed
 * loop. Stripe gives up after about three days. `/api/stripe/reconcile`, the
 * sweep that would find the stranded pair afterwards, is not scheduled yet —
 * `CRON_SECRET` is unset and `vercel.json` holds at two cron entries — so
 * until the owner schedules it, this function is the only thing that reaches
 * a human. Before it existed the failure went to `console.error` and nowhere
 * else, which is to say: an exam candidate who HAD PAID could sit unregistered
 * and nobody would be told.
 *
 * Two channels on purpose:
 *
 *   • A staff task (`member_tasks`, `visible_to_member: false`). Durable, and
 *     it shows in the Admin -> Agent open-task queue and on the member's own
 *     admin record, so it survives an unread mailbox. It is ALSO the dedupe
 *     key: Stripe retries a 500 several times across those three days, and the
 *     staff mailbox must not get one message per attempt.
 *   • One email, sent only when the task was newly opened. So a retry storm is
 *     one email, and a genuinely new failure is never silent.
 *
 * The dedupe is read-then-insert on a title that carries the Checkout session
 * id, because `member_tasks` has no unique constraint to upsert against. Two
 * redeliveries racing each other could therefore open two tasks and send two
 * emails. That is the right way round: Stripe does not normally deliver one
 * event concurrently, and a duplicate alert about real stranded money costs a
 * staff member a second glance, where a missed one costs a member their exam.
 *
 * `member_tasks.member_id` is NOT NULL (migration 027), so a failure whose
 * member could not be resolved cannot be keyed to a task at all. Those email
 * every attempt rather than going quiet — an unattributable payment that did
 * not settle is the worst version of this bug, not the one to be quiet about.
 *
 * Never throws. An escalation that failed must not be what stops Stripe from
 * retrying.
 */
export async function escalateSettlementFailure(
  admin: Admin,
  input: SettlementFailure,
  notify: StaffAlertSender,
): Promise<void> {
  const amount = money(input.amountCents, input.currency);
  const record = `${input.recordType || "\u2014"} ${input.recordId || "\u2014"}`;
  const title = settlementFailureTaskTitle(input.sessionId);
  const detail =
    `${amount} for ${input.productName} is recorded as paid, but the record it pays for `
    + `(${record}) could not be moved: ${input.failure}. `
    + `Stripe is retrying the delivery, which resumes the settlement, for about three days. `
    + `Check the record before then; if it is still unsettled, settle it by hand and keep this task.`;

  const memberId = String(input.memberId ?? "").trim();
  let alreadyOpen = false;

  if (memberId) {
    try {
      const { data: existing, error } = await admin
        .from("member_tasks")
        .select("id")
        .eq("member_id", memberId)
        .eq("title", title)
        .in("status", ["open", "in_progress"])
        .limit(1);
      // A failed READ must not swallow the alert: fall through and open the
      // task. A duplicate task is recoverable; a silent stranded payment is the
      // bug this whole function exists to end.
      if (!error) alreadyOpen = (existing ?? []).length > 0;
    } catch (err) {
      console.error("[settle:escalate] open-task lookup skipped:", describeError(err));
    }

    if (!alreadyOpen) {
      try {
        const { error } = await admin.from("member_tasks").insert({
          member_id: memberId,
          title,
          detail,
          status: "open",
          priority: "high",
          visible_to_member: false,
        });
        if (error) console.error("[settle:escalate] staff task insert failed:", error.message);
      } catch (err) {
        console.error("[settle:escalate] staff task insert failed:", describeError(err));
      }
    }
  }

  // No task was opened for this attempt because one is already open: the human
  // has been told. Stay quiet.
  if (alreadyOpen) return;

  try {
    await notify({
      subject: `Payment did not settle its record: ${amount}`,
      heading: "Money is recorded but the record it pays for is not settled",
      rows: [
        ["Product", input.productName],
        ["Amount", amount],
        ["Record", record],
        ["Stripe session", input.sessionId],
        ["Member", memberId || "Unresolved"],
        ["Failure", input.failure],
        ["Stripe retries", "about three days, then stops"],
      ],
      linkPath: "/admin/finance",
    });
  } catch (err) {
    console.error("[settle:escalate] staff alert skipped:", describeError(err));
  }
}
