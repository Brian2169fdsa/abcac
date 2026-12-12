// ABCAC — the two member notices a settled payment owes, and why their titles
// carry a record reference.
//
// The Stripe webhook told the member two things with a bare
// `notifications.insert`: "Exam registration payment received" and
// "Application fee received". A bare insert is how a member gets the same
// notice twice — Stripe can deliver checkout.session.completed AND
// checkout.session.async_payment_succeeded for one session, and a redelivery
// after a first run that failed PART way through is only stopped by the
// `payments` insert, which that first run had already written. Both now go
// through `ensureNotification` (src/lib/notification-events.ts).
//
// THE DEDUPE KEY IS THE TITLE. `ensureNotification` suppresses an insert when
// the same member already has a notification with the SAME TITLE inside
// NOTIFICATION_DEDUPE_WINDOW_MS (5 minutes). That is exactly right for a
// repeated event and exactly wrong for a constant title: a member who paid for
// two exam seats, or two application fees, inside five minutes would have been
// told about one of them and never about the other — a de-dupe that swallows a
// distinct event is worse than the duplicate it prevents.
//
// So each title carries a short reference to the record it is about. Two
// payments for two records can never collapse, a replay of the same payment
// always does, and the reference is something the member can quote back to
// ABCAC — which is also the thing staff ask for.
//
// Pure, so both the copy and the de-dupe key are unit-testable with no Stripe
// and no database (tests/payment-notifications.test.ts).

import type { MemberNotification } from "@/lib/notification-events";

/**
 * Short, member-quotable reference for a workflow record.
 *
 * The first 8 characters of the row's UUID: unique enough that two of a
 * member's own records never share one, short enough to read out on the phone.
 * Lower-cased and stripped of anything a UUID does not contain, so a title is
 * never shaped by whatever arrived in Stripe metadata.
 */
export function recordReference(recordId: string | null | undefined): string {
  return String(recordId ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
}

/**
 * "Your exam seat is paid for and queued for SMT pre-registration."
 *
 * Returns null without a member and a record to point at: a notification with
 * no record reference would re-introduce the constant title this module exists
 * to avoid.
 */
export function examPaymentNotification(target: {
  memberId: string | null | undefined;
  testingRequestId: string | null | undefined;
  examCode?: string | null;
}): MemberNotification | null {
  const memberId = String(target.memberId ?? "").trim();
  const reference = recordReference(target.testingRequestId);
  if (!memberId || !reference) return null;
  const exam = (target.examCode ?? "").trim();
  return {
    member_id: memberId,
    category: "application",
    title: `Exam registration payment received${exam ? ` — ${exam}` : ""} (ref ${reference})`,
    body: "ABCAC received your payment and your request is ready for staff pre-registration with SMT.",
    link: "/account/testing",
  };
}

/** "Your application fee arrived and the packet is in the review queue." */
export function applicationFeeNotification(target: {
  memberId: string | null | undefined;
  applicationId: string | null | undefined;
  productName?: string | null;
}): MemberNotification | null {
  const memberId = String(target.memberId ?? "").trim();
  const reference = recordReference(target.applicationId);
  if (!memberId || !reference) return null;
  const product = (target.productName ?? "").trim();
  return {
    member_id: memberId,
    category: "application",
    title: `Application fee received (ref ${reference})`,
    body: `ABCAC received your ${product || "application"} fee. Your packet is now in the review queue.`,
    link: "/account/applications",
  };
}
