// ABCAC — reminder runner (server-side delivery + dedupe)
//
// Wraps the pure `computeReminders` engine with data loading and delivery.
// Used by the daily Vercel-cron route (vercel.json: /api/cron/reminders at
// 14:00 UTC) and by the admin "send reminder now" action.
//
// Three safety rules govern every send, and all three are decided BEFORE
// anything is written or mailed (src/lib/reminder-policy.ts explains why —
// February 2026, 122 emails to ~25 people):
//
//   1. ONCE ONLY  — the row is claimed in `reminder_log` (UNIQUE dedupe_key)
//      before delivery, so a re-run, a second run the same day or a retry
//      claims nothing and delivers nothing.
//   2. MODE       — `dry_run` is the default and reaches no one; `test` reaches
//      only REMINDER_TEST_RECIPIENTS; only REMINDER_SEND_MODE=live reaches
//      members. A dry run still records what it WOULD have sent, under a
//      namespaced key so the real send remains possible.
//   3. DAILY CAP  — at most REMINDER_DAILY_CAP deliveries per rolling 24h
//      (default 25). When the cap is spent the run stops; nothing is claimed,
//      so the reminders it did not reach are still due on the next run.
//
// Email is sent via Resend (a no-op without RESEND_API_KEY). The in-portal
// message is written only for a real delivery — a dry run writes nothing a
// member can see.
//
// NOTE: migration 065 adds reminder_log.mode. Until it is applied the claim
// insert fails, so the runner delivers nothing at all. That is deliberate:
// the interlock fails closed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { computeReminders, type ReminderContext, type ReminderCertInput } from "@/lib/reminders";
import { computeCompliance, requirementsFromSchedule, type CeuLike } from "@/lib/ceu-compliance";
import { findScheduleFor, type CertSchedule } from "@/lib/schedules";
import { recordReminderRun } from "@/lib/automation/reminders-bridge";
import {
  planDelivery,
  reminderSendConfig,
  type ReminderSendConfig,
  type ReminderSendMode,
} from "@/lib/reminder-policy";
import { describeError } from "@/lib/member-safe-error";

export interface ReminderRunSummary {
  membersProcessed: number;
  /** Reminders actually delivered (portal message written, email attempted). */
  remindersSent: number;
  emailsSent: number;
  /** The mode this run used — "dry_run" unless someone switched it on. */
  mode: ReminderSendMode;
  /** Due reminders recorded without being delivered (dry run / not allowlisted). */
  recordedOnly: number;
  /** True when the run stopped on the daily cap with reminders still due. */
  capped: boolean;
}

/** Deliveries counted against the cap, per rolling 24 hours. */
const CAP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * How many reminders have actually been delivered inside the cap window.
 * Returns null when the count cannot be established — the caller then refuses
 * to deliver, because an unknown count is not a reason to send 288 emails.
 */
async function countDeliveredInWindow(admin: SupabaseClient, now: Date): Promise<number | null> {
  const since = new Date(now.getTime() - CAP_WINDOW_MS).toISOString();
  const { count, error } = await admin
    .from("reminder_log")
    .select("id", { count: "exact", head: true })
    .gte("sent_at", since)
    .neq("mode", "dry_run");
  if (error) {
    console.error(`[reminders:cap] ${describeError(error)} — refusing to deliver this run`);
    return null;
  }
  return count ?? 0;
}

function htmlFromText(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.trim() === "" ? "<br/>" : `<p style="margin:0 0 12px">${line}</p>`))
    .join("");
}

/** Collect every member who might be due for a reminder (cron entry point). */
async function collectMemberIds(admin: SupabaseClient): Promise<string[]> {
  const ids = new Set<string>();
  const [{ data: certs }, { data: reqs }, { data: tasks }] = await Promise.all([
    admin.from("certifications").select("member_id").eq("status", "active").not("expiration_date", "is", null),
    admin.from("document_requests").select("member_id").eq("status", "open"),
    admin.from("member_tasks").select("member_id").eq("visible_to_member", true).not("status", "in", '("done","cancelled")'),
  ]);
  for (const r of (certs as { member_id: string }[] | null) ?? []) ids.add(r.member_id);
  for (const r of (reqs as { member_id: string }[] | null) ?? []) ids.add(r.member_id);
  for (const r of (tasks as { member_id: string }[] | null) ?? []) ids.add(r.member_id);
  return Array.from(ids);
}

/** Build the reminder context for one member from the DB. */
async function loadContext(
  admin: SupabaseClient,
  memberId: string,
  schedules: CertSchedule[],
  today: Date,
): Promise<ReminderContext | null> {
  const [{ data: profile }, { data: prefs }, { data: certs }, { data: ceus }, { data: docReqs }, { data: tasks }] =
    await Promise.all([
      admin.from("profiles").select("email, first_name").eq("id", memberId).maybeSingle(),
      admin.from("notification_preferences").select("renewal_reminders, ceu_deadline_alerts").eq("member_id", memberId).maybeSingle(),
      admin.from("certifications").select("id, cert_type, expiration_date, status").eq("member_id", memberId),
      admin.from("ceu_records").select("hours, category, status").eq("member_id", memberId),
      admin.from("document_requests").select("id, document_type, created_at").eq("member_id", memberId).eq("status", "open"),
      admin.from("member_tasks").select("id, title, due_date, status, visible_to_member").eq("member_id", memberId).eq("visible_to_member", true),
    ]);

  if (!profile) return null;

  const certRows = (certs as { id: string; cert_type: string | null; expiration_date: string | null; status: string | null }[] | null) ?? [];
  // CEU pool is member-wide; gauge it against the soonest-expiring active cert's schedule.
  const active = certRows.filter((c) => c.status === "active" && c.expiration_date);
  const primary = active.slice().sort((a, b) =>
    new Date(a.expiration_date!).getTime() - new Date(b.expiration_date!).getTime(),
  )[0];
  const requirements = requirementsFromSchedule(findScheduleFor(schedules, primary?.cert_type));
  const compliance = computeCompliance((ceus as CeuLike[] | null) ?? [], requirements);

  // "Behind on hours" and "ABCAC has never published a number for this
  // credential" are different things, and only the first is worth an email.
  // The chunk-14 work (migration 066) adds `status` to ComplianceResult, where
  // "unknown" means the second; until that lands the field is absent, which
  // reads as known and keeps today's behaviour. When 066 is merged, also widen
  // the cert_schedules select below to schedules.ts's CERT_SCHEDULE_SELECT so
  // the unpublished-requirement columns are actually fetched.
  const ceuRequirementKnown = (compliance as { status?: string }).status !== "unknown";

  const certInputs: ReminderCertInput[] = certRows.map((c) => ({
    id: c.id,
    certType: c.cert_type,
    expiration: c.expiration_date,
    status: c.status,
    ceuMet: compliance.compliant,
    ceuRequirementKnown,
  }));

  return {
    today,
    firstName: (profile as { first_name: string | null }).first_name,
    certs: certInputs,
    openDocRequests: ((docReqs as { id: string; document_type: string | null; created_at: string | null }[] | null) ?? []).map((r) => ({
      id: r.id,
      documentType: r.document_type,
      createdAt: r.created_at,
    })),
    tasks: ((tasks as { id: string; title: string; due_date: string | null; status: string | null; visible_to_member: boolean }[] | null) ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      dueDate: t.due_date,
      status: t.status,
      visibleToMember: t.visible_to_member,
    })),
    prefs: {
      renewalReminders: (prefs as { renewal_reminders: boolean | null } | null)?.renewal_reminders !== false,
      ceuDeadlineAlerts: (prefs as { ceu_deadline_alerts: boolean | null } | null)?.ceu_deadline_alerts !== false,
    },
  };
}

/**
 * Deliver all currently-due reminders for the given members, under the send
 * policy. `config` is read from the environment unless a caller passes one
 * (the tests do).
 */
export async function runRemindersForMembers(
  admin: SupabaseClient,
  memberIds: string[],
  sentBy: string | null = null,
  config: ReminderSendConfig = reminderSendConfig(),
): Promise<ReminderRunSummary> {
  const today = new Date();
  const { data: scheds } = await admin
    .from("cert_schedules")
    .select("credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days, notes");
  const schedules = (scheds as CertSchedule[] | null) ?? [];

  let remindersSent = 0;
  let emailsSent = 0;
  let recordedOnly = 0;
  let capped = false;

  // A mode that delivers needs the cap count up front. A dry run reaches no
  // one, so it neither needs nor consumes the cap.
  let deliveredInWindow = 0;
  if (config.mode !== "dry_run") {
    const counted = await countDeliveredInWindow(admin, today);
    if (counted === null) {
      // Unknown count → deliver nothing this run (fail closed).
      return { membersProcessed: 0, remindersSent: 0, emailsSent: 0, mode: config.mode, recordedOnly: 0, capped: true };
    }
    deliveredInWindow = counted;
  }

  let membersProcessed = 0;
  for (const memberId of memberIds) {
    if (capped) break;
    const ctx = await loadContext(admin, memberId, schedules, today);
    if (!ctx) continue;
    membersProcessed += 1;
    const email = (await admin.from("profiles").select("email").eq("id", memberId).maybeSingle()).data?.email as string | undefined;

    for (const reminder of computeReminders(ctx)) {
      const plan = planDelivery({
        config,
        email: email ?? null,
        dedupeKey: reminder.dedupeKey,
        deliveredInWindow,
      });
      if (plan.action === "stop") {
        // Cap spent. Nothing is claimed, so these reminders are still due.
        console.warn(`[reminders:cap] stopping run — ${config.dailyCap} deliveries already made in the last 24h`);
        capped = true;
        break;
      }

      // Claim the reminder BEFORE delivering — UNIQUE dedupe_key makes this
      // idempotent, and a dry run claims its own namespaced key so the real
      // send stays available.
      const { error: claimErr } = await admin.from("reminder_log").insert({
        member_id: memberId,
        reminder_type: reminder.type,
        dedupe_key: plan.dedupeKey,
        channel: plan.action === "send" ? "both" : "none",
        mode: plan.logMode,
        sent_by: sentBy,
        detail: { subject: reminder.subject, reason: plan.reason, would_email: plan.emailTo ?? null },
      });
      if (claimErr) continue; // 23505 (already sent) or any error → skip delivery

      if (plan.action === "record_only") {
        recordedOnly += 1;
        continue; // nothing is written where a member can see it, nothing is mailed
      }

      // In-portal message — reminders work in-platform even before email is set up.
      if (plan.portal) {
        await admin.from("messages").insert({
          member_id: memberId,
          from_name: "ABCAC",
          subject: reminder.subject,
          body: reminder.body,
          is_read: false,
        });
      }

      // Email (best-effort; no-op without RESEND_API_KEY). `plan.emailTo` is
      // the only address this may ever use.
      if (plan.emailTo) {
        const ok = await sendEmail({ to: plan.emailTo, subject: reminder.subject, html: htmlFromText(reminder.body) });
        if (ok) emailsSent += 1;
      }
      remindersSent += 1;
      deliveredInWindow += 1;

      // Automation-engine visibility (observational): when the `reminders`
      // workflow is enabled in automation_config, mirror this send into
      // automation_runs so it shows in the admin run history. No-op while
      // disabled or globally paused; never throws (delivery already happened).
      await recordReminderRun(admin, {
        memberId,
        type: reminder.type,
        dedupeKey: reminder.dedupeKey,
        subject: reminder.subject,
      });
    }
  }

  return { membersProcessed, remindersSent, emailsSent, mode: config.mode, recordedOnly, capped };
}

/** Cron entry point: run reminders for every member who might be due. */
export async function runRemindersForAll(admin: SupabaseClient): Promise<ReminderRunSummary> {
  const memberIds = await collectMemberIds(admin);
  return runRemindersForMembers(admin, memberIds, null);
}
