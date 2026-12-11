// ABCAC — who the daily reminders cron runs for.
//
// The reminder ENGINE (src/lib/reminders.ts + reminders-runner.ts) decides what
// each member is due and delivers it once (reminder_log). This module only
// builds the list of members the cron hands to it:
//   - every scan pages past PostgREST's 1,000-row cap, so members beyond the
//     first 1,000 active certifications still get their reminders;
//   - deactivated accounts (profiles.account_status = 'deactivated') are left
//     out — a member staff switched off is never emailed by the cron.

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "./paging";
import { deactivatedMemberIds } from "./member-status";

type MemberRow = { member_id: string | null };

/** Every member who might be due a reminder today, minus deactivated accounts. */
export async function collectReminderMemberIds(admin: SupabaseClient): Promise<string[]> {
  const [certs, requests, tasks] = await Promise.all([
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
      admin
        .from("document_requests")
        .select("id, member_id")
        .eq("status", "open")
        .order("id", { ascending: true })
        .range(from, to),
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
  for (const r of [...certs, ...requests, ...tasks]) if (r.member_id) ids.add(r.member_id);

  const deactivated = await deactivatedMemberIds(admin, Array.from(ids));
  return Array.from(ids).filter((id) => !deactivated.has(id));
}
