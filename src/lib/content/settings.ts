// ABCAC — content engine settings + cadence readers (server-side).
//
// Follows the pattern of src/lib/automation/config.ts: policy lives in the
// database so staff can change it without a deploy, and the reader degrades to
// the documented defaults when a row is missing (e.g. before migrations 070/071
// have been applied to an environment).

import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_CADENCE } from "./cadence";
import { DEFAULT_SETTINGS, PLATFORMS } from "./types";
import type { CadenceRule, ContentSettings, Platform } from "./types";

interface SettingsRow {
  timezone: string | null;
  paused: boolean | null;
  auto_publish: boolean | null;
  min_topic_gap_days: number | null;
  planning_horizon_days: number | null;
  alert_email: string | null;
  image_style_guide: string | null;
}

interface CadenceRow {
  platform: string;
  enabled: boolean | null;
  frequency: string | null;
  days_of_week: number[] | null;
  nth_occurrences: number[] | null;
  weekday: number | null;
  time_of_day: string | null;
}

export async function getContentSettings(sb: SupabaseClient): Promise<ContentSettings> {
  const { data } = await sb
    .from("content_settings")
    .select(
      "timezone, paused, auto_publish, min_topic_gap_days, planning_horizon_days, alert_email, image_style_guide",
    )
    .eq("id", true)
    .maybeSingle();

  const row = data as SettingsRow | null;
  if (!row) return { ...DEFAULT_SETTINGS };

  return {
    timezone: row.timezone ?? DEFAULT_SETTINGS.timezone,
    paused: row.paused ?? DEFAULT_SETTINGS.paused,
    autoPublish: row.auto_publish ?? DEFAULT_SETTINGS.autoPublish,
    minTopicGapDays: row.min_topic_gap_days ?? DEFAULT_SETTINGS.minTopicGapDays,
    planningHorizonDays: row.planning_horizon_days ?? DEFAULT_SETTINGS.planningHorizonDays,
    alertEmail: row.alert_email ?? null,
    imageStyleGuide: row.image_style_guide ?? null,
  };
}

const isPlatform = (value: string): value is Platform =>
  (PLATFORMS as readonly string[]).includes(value);

/**
 * The live cadence. Rows are validated on the way out — a row with an
 * unrecognised platform or frequency is dropped rather than trusted, so a bad
 * hand-edit cannot make the planner emit slots for a platform that does not
 * exist. When the table is empty the spec defaults are used.
 */
export async function getCadence(sb: SupabaseClient): Promise<CadenceRule[]> {
  const { data } = await sb
    .from("content_cadence")
    .select("platform, enabled, frequency, days_of_week, nth_occurrences, weekday, time_of_day");

  const rows = (data as CadenceRow[] | null) ?? [];
  const rules: CadenceRule[] = [];

  for (const row of rows) {
    if (!isPlatform(row.platform)) continue;
    if (row.frequency !== "weekly" && row.frequency !== "monthly_nth_dow") continue;
    if (!row.time_of_day) continue;
    rules.push({
      platform: row.platform,
      enabled: row.enabled ?? true,
      frequency: row.frequency,
      daysOfWeek: row.days_of_week ?? [],
      nthOccurrences: row.nth_occurrences ?? [],
      weekday: row.weekday,
      timeOfDay: row.time_of_day,
    });
  }

  return rules.length > 0 ? rules : DEFAULT_CADENCE.map((rule) => ({ ...rule }));
}
