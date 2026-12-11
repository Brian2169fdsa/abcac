// ABCAC — daily reminders cron (Vercel Cron → this route)
//
// Scheduled in vercel.json ("0 14 * * *" = 14:00 UTC ≈ 7am MST). Sends renewal
// reminders (90/60/30 days), CEU-deadline alerts, document-request nudges, and
// task-due reminders — each delivered once (deduped via reminder_log) as both an
// in-portal message and an email (email no-op until RESEND_API_KEY is set).
// Deactivated accounts are never sent reminders. The same run also deletes
// expired rate-limit counters (public.rate_limit_purge(), migration 067).
//
// Auth: Vercel attaches `Authorization: Bearer $CRON_SECRET` to cron requests.
// We require it, so the endpoint can't be triggered anonymously. Returns 503
// until CRON_SECRET is configured (fail closed).

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { runRemindersForMembers } from "@/lib/reminders-runner";
import { collectReminderMemberIds } from "@/lib/automation/reminder-recipients";
import { runAutomationSweep } from "@/lib/automation/sweep";
import { purgeRateLimitHits } from "@/lib/durable-rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ error: "cron_not_configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const admin = createSupabaseAdminClient();
    // Recipients are collected here (paged past 1,000 rows, deactivated
    // accounts left out); delivery, notification preferences and the
    // reminder_log once-only guard stay with the reminder engine.
    const memberIds = await collectReminderMemberIds(admin);
    const summary = await runRemindersForMembers(admin, memberIds, null);
    // Also run the automation scan-sweep here so it shares this daily schedule
    // (no extra Vercel cron entry). Best-effort: never fail reminders over it.
    let sweep: Record<string, unknown> | { error: string };
    try {
      sweep = await runAutomationSweep();
    } catch (err) {
      sweep = { error: err instanceof Error ? err.message : "sweep_failed" };
    }
    // Daily clean-up of expired rate-limit counters (migration 067). Best-effort:
    // null when the purge could not run (e.g. 067 not applied yet).
    const rateLimitRowsPurged = await purgeRateLimitHits(admin);
    return Response.json({ ok: true, ...summary, sweep, rateLimitRowsPurged });
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : "reminder_run_failed" },
      { status: 500 },
    );
  }
}
