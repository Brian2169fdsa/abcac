// ABCAC — the member notifications staff decisions owe, and the one-write rule.
//
// Migration 034 fans out a notification for the events that are rows in their
// own right (a new invoice, a document request, a member task, an inbound
// message). The events in this file are not rows — they are a STATUS CHANGE on
// a row that already exists, so nothing fans them out:
//
//   • application status      (submitted → under_review / approved / rejected)
//   • CEU decision            (pending → approved / rejected)
//   • exam pre-registration   (testing_requests.status)
//
// Migration 005 put AFTER UPDATE triggers on applications / ceu_records /
// documents, but those call notify_events(), which posts to an Edge Function
// and no-ops while the Vault secrets are unset — it has never written an
// in-app notification. The member therefore saw the new status only if they
// happened to reload the page.
//
// `ensureNotification` below is the ONE implementation of the rule: look for
// the row this event would have written inside a short window, and insert it
// only if it is missing. That makes every one of these call sites safe to run
// twice — a double-clicked Approve, a retried server action, or a trigger that
// is already installed produces exactly one notification, never two.
//
// The fourth kind, document decisions (src/lib/document-decision.ts, which
// additionally has migration 048's trigger behind it), calls this function
// too. It used to carry its own copy of the window; two copies of a dedupe
// window drift, and drift here means a member notified twice.
//
// Pure builders are separate from the write so the "what does the member get
// told" rules are unit-testable without a database (tests/notification-events.test.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

/** A row for public.notifications. `category` is constrained by migration 034. */
export interface MemberNotification {
  member_id: string;
  category: "billing" | "documents" | "application" | "certification" | "message" | "announcement" | "general";
  title: string;
  body: string | null;
  link: string;
}

/** How long before "now" an existing notification still counts as this event's. */
export const NOTIFICATION_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

// ── Application status ───────────────────────────────────────────────────────

/** Member-facing copy per application status. `null` = the member is not told. */
export function applicationStatusNotification(
  status: string | null | undefined,
  target: { member_id?: string | null; app_type?: string | null },
): MemberNotification | null {
  const memberId = (target.member_id ?? "").trim();
  if (!memberId) return null;
  const label = target.app_type?.trim() || "certification";
  const base = { member_id: memberId, category: "application" as const, link: "/account/applications" };
  switch ((status ?? "").trim()) {
    case "approved":
      return {
        ...base,
        title: `Application approved: ${label}`,
        body: "ABCAC approved your application. Your certification record will show the new credential once it is issued.",
      };
    case "rejected":
      return {
        ...base,
        title: `Application not approved: ${label}`,
        body: "ABCAC reviewed your application and could not approve it. Open your application to see the reviewer's notes, or message ABCAC with questions.",
      };
    case "under_review":
      return {
        ...base,
        title: `Application under review: ${label}`,
        body: "ABCAC has started reviewing your application. We will let you know as soon as there is a decision.",
      };
    // 'submitted' is the state the member themselves created — no notification.
    default:
      return null;
  }
}

// ── CEU decisions ────────────────────────────────────────────────────────────

/** Short label for a CEU row: the course, with its hours when both are known. */
export function ceuLabel(target: { course_name?: string | null; hours?: number | string | null }): string {
  const course = target.course_name?.trim();
  const hours = target.hours === null || target.hours === undefined || target.hours === "" ? null : Number(target.hours);
  const hasHours = hours !== null && Number.isFinite(hours);
  if (course && hasHours) return `${course} (${hours} hrs)`;
  if (course) return course;
  if (hasHours) return `${hours} CEU hours`;
  return "CEU record";
}

/** Member-facing copy for a CEU decision. Reopen ('pending') tells no one. */
export function ceuDecisionNotification(
  decision: string | null | undefined,
  target: { member_id?: string | null; course_name?: string | null; hours?: number | string | null },
  reason?: string | null,
): MemberNotification | null {
  const memberId = (target.member_id ?? "").trim();
  if (!memberId) return null;
  const label = ceuLabel(target);
  const base = { member_id: memberId, category: "certification" as const, link: "/account/ceus" };
  switch ((decision ?? "").trim()) {
    case "approved":
      return {
        ...base,
        title: `CEUs approved: ${label}`,
        body: "ABCAC approved these continuing-education hours and they now count toward your renewal.",
      };
    case "rejected":
      return {
        ...base,
        title: `CEUs not accepted: ${label}`,
        body: reason?.trim() || "ABCAC could not accept these continuing-education hours. Open your CEU record for the reviewer's notes.",
      };
    default:
      return null;
  }
}

// ── Exam pre-registration (testing_requests) ─────────────────────────────────

/**
 * Member-facing copy for an exam-registration status. The titles match the
 * strings the testing action already used, so a notification written by the
 * old code path inside the window is recognized rather than doubled.
 */
export function examRegistrationNotification(
  status: string | null | undefined,
  target: { member_id?: string | null; exam_code?: string | null },
  note?: string | null,
): MemberNotification | null {
  const memberId = (target.member_id ?? "").trim();
  if (!memberId) return null;
  const base = { member_id: memberId, category: "application" as const, link: "/account/testing" };
  const exam = target.exam_code?.trim();
  switch ((status ?? "").trim()) {
    case "pre_registered":
      return {
        ...base,
        title: "Your exam pre-registration is complete",
        body: `ABCAC completed your${exam ? ` ${exam}` : ""} pre-registration with Schroeder Measurement Technologies (SMT). Watch for an SMT email with instructions to continue registration and schedule your exam.`,
      };
    case "processing":
      return {
        ...base,
        title: "ABCAC started your exam pre-registration",
        body: "Your paid request is now being processed by the ABCAC testing team.",
      };
    case "on_hold":
      return {
        ...base,
        title: "Your exam registration needs more information",
        body: note?.trim() || "ABCAC needs additional information before completing your SMT pre-registration.",
      };
    case "cancelled":
      return {
        ...base,
        title: "Your exam registration was cancelled",
        body: note?.trim() || "Your ABCAC exam registration request was cancelled.",
      };
    default:
      return null;
  }
}

// ── The one-write rule ───────────────────────────────────────────────────────

export interface EnsureNotificationResult {
  /** True when the member has (or already had) a notification for this event. */
  notified: boolean;
  /** Staff-facing detail of a failed INSERT; these call sites run in the admin panel. */
  error?: string;
  /**
   * Whether the dedupe read actually answered.
   *
   * ALWAYS present, never optional — the whole point of this field is that a
   * caller cannot read it as "probably fine" by forgetting to look. `false`
   * means the one-write rule was NOT enforced for this call: either there was
   * nothing to do (a null notification), or the `notifications` read failed
   * and nobody knows whether the member already had this message.
   */
  dedupeChecked: boolean;
  /** Staff-facing detail of a failed dedupe read. Distinct from `error`. */
  dedupeError?: string;
}

/**
 * Make sure `notification` exists for the member exactly once.
 *
 * Looks for a row with the same member and title written in the last
 * NOTIFICATION_DEDUPE_WINDOW_MS; inserts only when there is none. Never
 * throws: a decision that has already been written to its own table must not
 * fail because the notification could not be. The real error goes to the
 * server log under `context`.
 */
export async function ensureNotification(
  sb: SupabaseClient,
  notification: MemberNotification | null,
  context = "notify",
  now: Date = new Date(),
): Promise<EnsureNotificationResult> {
  if (!notification) return { notified: false, dedupeChecked: false };
  const since = new Date(now.getTime() - NOTIFICATION_DEDUPE_WINDOW_MS).toISOString();
  try {
    // The dedupe read's error used to be DISCARDED here (`const { data: existing }`).
    // supabase-js resolves a failed query rather than throwing — postgrest-js
    // only throws under `throwOnError`, which this repo never sets — so the
    // enclosing try/catch never saw it either, and a failed read arrived as
    // `data: null`: the same shape as "no such notification". The function then
    // inserted, and the member got the same message twice. That is precisely
    // the outcome this file exists to prevent, produced by the check meant to
    // prevent it.
    const { data: existing, error: existingError } = await sb
      .from("notifications")
      .select("id")
      .eq("member_id", notification.member_id)
      .eq("title", notification.title)
      .gte("created_at", since)
      .limit(1)
      .maybeSingle();

    if (existingError) {
      // Still insert. The two ways to be wrong here are not equal: a member
      // told twice is an annoyance, a member never told that their application
      // was approved is the portal failing at its job, and the decision itself
      // has already been written to its own table by the time we get here. So
      // the member is told — and the result says plainly that the one-write
      // rule was not enforced, instead of implying it was.
      const dedupeError = logDetail(`${context}:dedupe-read`, existingError);
      const { error } = await sb.from("notifications").insert(notification);
      if (error) return { notified: false, dedupeChecked: false, dedupeError, error: logDetail(context, error) };
      return { notified: true, dedupeChecked: false, dedupeError };
    }

    if (existing) return { notified: true, dedupeChecked: true };

    const { error } = await sb.from("notifications").insert(notification);
    if (error) return { notified: false, dedupeChecked: true, error: logDetail(context, error) };
    return { notified: true, dedupeChecked: true };
  } catch (err) {
    return { notified: false, dedupeChecked: false, error: logDetail(context, err) };
  }
}

function logDetail(context: string, detail: unknown): string {
  const text = describeError(detail);
  console.error(`[${context}] ${text}`);
  return text;
}
