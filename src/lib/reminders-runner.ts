// ABCAC — reminder runner (server-side delivery + dedupe)
//
// Wraps the pure `computeReminders` engine with data loading and delivery.
// Used by the daily Vercel-cron route and by the admin "send reminder now"
// action. Every reminder is recorded in `reminder_log` (UNIQUE dedupe_key)
// BEFORE it is sent, so a reminder is delivered at most once. Email is sent via
// Resend (a no-op without RESEND_API_KEY) and an in-portal message is always
// written, so reminders work in-platform even before email is configured.
//
// Scale: members are loaded in batches of MEMBER_CHUNK (six paged queries per
// batch, not seven per member), reminders already in `reminder_log` are found
// with one lookup per batch, and a time budget stops the run cleanly before the
// 60-second function limit — whatever was not claimed goes out on the next run.
// Accounts that are deactivated, rejected or pending approval get nothing.

import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { reminderEmail } from "@/lib/email-templates";
import { computeReminders, type ReminderContext, type ReminderCertInput } from "@/lib/reminders";
import { computeCompliance, requirementsFromSchedule, type CeuLike } from "@/lib/ceu-compliance";
import { findScheduleFor, type CertSchedule } from "@/lib/schedules";
import { recordReminderRun } from "@/lib/automation/reminders-bridge";
import { fetchAllRows } from "@/lib/automation/paging";

export interface ReminderRunSummary {
  /** Members whose reminders were evaluated. */
  membersProcessed: number;
  remindersSent: number;
  emailsSent: number;
  /**
   * Members left out: no profile, or an account that is deactivated, rejected
   * or still pending approval. Nothing is logged for them, so reminders resume
   * by themselves once the account is approved / reactivated.
   */
  membersSkipped: number;
  /**
   * True when the time budget ran out before every due reminder was delivered.
   * Nothing is lost: an undelivered reminder was never claimed in
   * `reminder_log`, so the next run sends it.
   */
  stoppedEarly: boolean;
}

export interface ReminderRunOptions {
  /** Stop starting new deliveries after this many ms (default 40 s; the cron function is capped at 60 s). */
  budgetMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

/** Account states that must never receive a reminder. */
const NO_REMINDER_STATUSES: ReadonlySet<string> = new Set(["deactivated", "rejected", "pending"]);

/** Members loaded per batch. `.in()` lists travel in the URL — keep them short. */
const MEMBER_CHUNK = 100;
/** dedupe keys checked per `reminder_log` lookup (keys are ~50 chars). */
const DEDUPE_KEY_CHUNK = 100;
/** Leaves room inside the 60-second cron function for the response (and the sweep that follows). */
const DEFAULT_BUDGET_MS = 40_000;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Collect every member who might be due for a reminder. Each scan pages past
 * PostgREST's 1,000-row cap, so members beyond the first 1,000 active
 * certifications are not silently dropped.
 */
async function collectMemberIds(admin: SupabaseClient): Promise<string[]> {
  type MemberRow = { member_id: string | null };
  const [certs, reqs, tasks] = await Promise.all([
    fetchAllRows<MemberRow>((from, to) =>
      admin
        .from("certifications")
        .select("id, member_id")
        .eq("status", "active")
        .not("expiration_date", "is", null)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<MemberRow>((from, to) =>
      admin.from("document_requests").select("id, member_id").eq("status", "open").order("id", { ascending: true }).range(from, to),
    ),
    fetchAllRows<MemberRow>((from, to) =>
      admin
        .from("member_tasks")
        .select("id, member_id")
        .eq("visible_to_member", true)
        .not("status", "in", '("done","cancelled")')
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  const ids = new Set<string>();
  for (const r of [...certs, ...reqs, ...tasks]) if (r.member_id) ids.add(r.member_id);
  return Array.from(ids);
}

interface ProfileRow { id: string; email: string | null; first_name: string | null; account_status?: string | null }
interface PrefsRow { member_id: string; renewal_reminders: boolean | null; ceu_deadline_alerts: boolean | null }
interface CertRow { id: string; member_id: string; cert_type: string | null; expiration_date: string | null; status: string | null }
interface CeuRow extends CeuLike { member_id: string }
interface DocRequestRow { id: string; member_id: string; document_type: string | null; created_at: string | null }
interface TaskRow { id: string; member_id: string; title: string; due_date: string | null; status: string | null; visible_to_member: boolean }

function groupByMember<T extends { member_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.member_id);
    if (list) list.push(row);
    else out.set(row.member_id, [row]);
  }
  return out;
}

interface MemberBatchEntry {
  memberId: string;
  email: string | null;
  ctx: ReminderContext;
}

/**
 * Load everything the reminder engine needs for ONE BATCH of members: six
 * queries per batch (each paged) instead of seven per member. Members with no
 * profile, or whose account must not be reminded, are left out and counted.
 */
async function loadBatch(
  admin: SupabaseClient,
  memberIds: string[],
  schedules: CertSchedule[],
  today: Date,
): Promise<{ entries: MemberBatchEntry[]; skipped: number }> {
  const [profiles, prefs, certs, ceus, docReqs, tasks] = await Promise.all([
    fetchAllRows<ProfileRow>((from, to) =>
      admin.from("profiles").select("id, email, first_name, account_status").in("id", memberIds).order("id", { ascending: true }).range(from, to),
    ),
    fetchAllRows<PrefsRow>((from, to) =>
      admin
        .from("notification_preferences")
        .select("member_id, renewal_reminders, ceu_deadline_alerts")
        .in("member_id", memberIds)
        .order("member_id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<CertRow>((from, to) =>
      admin
        .from("certifications")
        .select("id, member_id, cert_type, expiration_date, status")
        .in("member_id", memberIds)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<CeuRow>((from, to) =>
      admin.from("ceu_records").select("id, member_id, hours, category, status").in("member_id", memberIds).order("id", { ascending: true }).range(from, to),
    ),
    fetchAllRows<DocRequestRow>((from, to) =>
      admin
        .from("document_requests")
        .select("id, member_id, document_type, created_at")
        .in("member_id", memberIds)
        .eq("status", "open")
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<TaskRow>((from, to) =>
      admin
        .from("member_tasks")
        .select("id, member_id, title, due_date, status, visible_to_member")
        .in("member_id", memberIds)
        .eq("visible_to_member", true)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  // Every row is re-attributed by its own member_id / id below — a result is
  // never assumed to belong to a member just because a filter asked for it.
  const wanted = new Set(memberIds);
  const profileById = new Map(profiles.filter((row) => row && wanted.has(row.id)).map((row) => [row.id, row]));
  const prefsByMember = new Map(prefs.filter((row) => row?.member_id).map((row) => [row.member_id, row]));
  const certsByMember = groupByMember(certs.filter((row) => row?.member_id));
  const ceusByMember = groupByMember(ceus.filter((row) => row?.member_id));
  const docReqsByMember = groupByMember(docReqs.filter((row) => row?.member_id));
  const tasksByMember = groupByMember(tasks.filter((row) => row?.member_id));

  const entries: MemberBatchEntry[] = [];
  let skipped = 0;
  for (const memberId of memberIds) {
    const profile = profileById.get(memberId);
    if (!profile || NO_REMINDER_STATUSES.has(String(profile.account_status ?? ""))) {
      skipped += 1;
      continue;
    }

    const certRows = certsByMember.get(memberId) ?? [];
    // CEU pool is member-wide; gauge it against the soonest-expiring active cert's schedule.
    const active = certRows.filter((c) => c.status === "active" && c.expiration_date);
    const primary = active.slice().sort((a, b) =>
      new Date(a.expiration_date!).getTime() - new Date(b.expiration_date!).getTime(),
    )[0];
    const requirements = requirementsFromSchedule(findScheduleFor(schedules, primary?.cert_type));
    const compliance = computeCompliance(ceusByMember.get(memberId) ?? [], requirements);

    const certInputs: ReminderCertInput[] = certRows.map((c) => ({
      id: c.id,
      certType: c.cert_type,
      expiration: c.expiration_date,
      status: c.status,
      ceuMet: compliance.compliant,
    }));

    const memberPrefs = prefsByMember.get(memberId);
    entries.push({
      memberId,
      email: profile.email || null,
      ctx: {
        today,
        firstName: profile.first_name,
        certs: certInputs,
        openDocRequests: (docReqsByMember.get(memberId) ?? []).map((r) => ({
          id: r.id,
          documentType: r.document_type,
          createdAt: r.created_at,
        })),
        tasks: (tasksByMember.get(memberId) ?? []).map((t) => ({
          id: t.id,
          title: t.title,
          dueDate: t.due_date,
          status: t.status,
          visibleToMember: t.visible_to_member,
        })),
        // notification_preferences has exactly two reminder switches (migration
        // 001: renewal_reminders, ceu_deadline_alerts). There is NO column for
        // document-request or to-do reminders, so those two kinds cannot be
        // opted out of here; they are always sent (they answer a specific
        // staff request). Adding a switch needs a migration + a settings toggle.
        prefs: {
          renewalReminders: memberPrefs?.renewal_reminders !== false,
          ceuDeadlineAlerts: memberPrefs?.ceu_deadline_alerts !== false,
        },
      },
    });
  }
  return { entries, skipped };
}

/**
 * Which of these dedupe keys are already in `reminder_log`? One lookup per
 * chunk of keys, so a reminder that went out on an earlier day costs no write
 * attempt at all. This is only a shortcut: the UNIQUE(dedupe_key) insert below
 * remains the guard that makes delivery at-most-once.
 */
async function alreadyLoggedKeys(admin: SupabaseClient, keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(Array.from(new Set(keys)), DEDUPE_KEY_CHUNK)) {
    try {
      const { data, error } = await admin.from("reminder_log").select("dedupe_key").in("dedupe_key", part);
      if (error) continue; // fall back to the insert guard for this chunk
      for (const row of (Array.isArray(data) ? data : []) as { dedupe_key?: string | null }[]) {
        // Only trust a key we actually asked about.
        if (row?.dedupe_key && part.includes(row.dedupe_key)) out.add(row.dedupe_key);
      }
    } catch {
      /* fall back to the insert guard */
    }
  }
  return out;
}

/** Deliver all currently-due reminders for the given members. */
export async function runRemindersForMembers(
  admin: SupabaseClient,
  memberIds: string[],
  sentBy: string | null = null,
  options: ReminderRunOptions = {},
): Promise<ReminderRunSummary> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? DEFAULT_BUDGET_MS);
  const today = new Date();
  const { data: scheds } = await admin
    .from("cert_schedules")
    .select("credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days, notes");
  const schedules = (scheds as CertSchedule[] | null) ?? [];

  let membersProcessed = 0;
  let membersSkipped = 0;
  let remindersSent = 0;
  let emailsSent = 0;
  let stoppedEarly = false;

  const uniqueIds = Array.from(new Set(memberIds.filter((id): id is string => typeof id === "string" && id !== "")));

  batches: for (const batchIds of chunks(uniqueIds, MEMBER_CHUNK)) {
    if (now() >= deadline) {
      stoppedEarly = true;
      break;
    }
    const { entries, skipped } = await loadBatch(admin, batchIds, schedules, today);
    membersSkipped += skipped;

    const due = entries.map((entry) => ({ entry, reminders: computeReminders(entry.ctx) }));
    const logged = await alreadyLoggedKeys(
      admin,
      due.flatMap(({ reminders }) => reminders.map((reminder) => reminder.dedupeKey)),
    );

    for (const { entry, reminders } of due) {
      membersProcessed += 1;
      const { memberId, email } = entry;

      for (const reminder of reminders) {
        if (logged.has(reminder.dedupeKey)) continue; // already delivered on an earlier run
        if (now() >= deadline) {
          // Not claimed → the next run picks it up.
          stoppedEarly = true;
          break batches;
        }

        // Claim the reminder first — UNIQUE dedupe_key makes this idempotent.
        const { error: claimErr } = await admin.from("reminder_log").insert({
          member_id: memberId,
          reminder_type: reminder.type,
          dedupe_key: reminder.dedupeKey,
          channel: "both",
          sent_by: sentBy,
          detail: { subject: reminder.subject },
        });
        if (claimErr) continue; // 23505 (already sent) or any error → skip delivery

        // In-portal message (always) — reminders work even before email is set up.
        await admin.from("messages").insert({
          member_id: memberId,
          from_name: "ABCAC",
          subject: reminder.subject,
          body: reminder.body,
          is_read: false,
        });

        // Email (best-effort; no-op without RESEND_API_KEY).
        if (email) {
          // Template escapes the body (task titles / document types are free text)
          // and adds the portal link the plain-text body only alludes to.
          const ok = await sendEmail({ to: email, ...reminderEmail({ type: reminder.type, subject: reminder.subject, body: reminder.body }) });
          if (ok) emailsSent += 1;
        }
        remindersSent += 1;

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
  }

  return { membersProcessed, remindersSent, emailsSent, membersSkipped, stoppedEarly };
}

/** Cron entry point: run reminders for every member who might be due. */
export async function runRemindersForAll(admin: SupabaseClient): Promise<ReminderRunSummary> {
  const memberIds = await collectMemberIds(admin);
  return runRemindersForMembers(admin, memberIds, null);
}
