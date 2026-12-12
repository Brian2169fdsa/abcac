// ABCAC — turns cadence rules into dated calendar slots.
//
// Pure: no database, no clock of its own. Hand it rules, a zone and a window
// and it returns every slot in that window, sorted.

import type { CadenceRule, Platform, Slot } from "./types";
import {
  addCivilDays,
  civilDateIn,
  civilDayOfWeek,
  civilDaysBetween,
  formatCivilDate,
  nthWeekdayOfMonth,
  parseTimeOfDay,
  zonedTimeToUtc,
  type CivilDate,
} from "./zoned-time";

/**
 * The default cadence from the build spec, all times America/Phoenix.
 * The live values come from public.content_cadence (seeded in migration 071);
 * this constant is the fallback when that table has not been seeded yet, and
 * the fixture the tests assert against.
 */
export const DEFAULT_CADENCE: CadenceRule[] = [
  // 1/week, Tuesday 8:00 AM
  { platform: "blog", enabled: true, frequency: "weekly", daysOfWeek: [2], nthOccurrences: [], weekday: null, timeOfDay: "08:00" },
  // 3/week, Mon/Wed/Fri 11:30 AM
  { platform: "facebook", enabled: true, frequency: "weekly", daysOfWeek: [1, 3, 5], nthOccurrences: [], weekday: null, timeOfDay: "11:30" },
  // 3/week, Tue/Thu/Sat 9:00 AM
  { platform: "linkedin_post", enabled: true, frequency: "weekly", daysOfWeek: [2, 4, 6], nthOccurrences: [], weekday: null, timeOfDay: "09:00" },
  // 2/month, 1st + 3rd Thursday 9:00 AM
  { platform: "linkedin_article", enabled: true, frequency: "monthly_nth_dow", daysOfWeek: [], nthOccurrences: [1, 3], weekday: 4, timeOfDay: "09:00" },
];

/** Does `rule` place a slot on this civil date? */
function ruleMatchesDate(rule: CadenceRule, date: CivilDate): boolean {
  const dow = civilDayOfWeek(date);
  if (rule.frequency === "weekly") {
    return rule.daysOfWeek.includes(dow);
  }
  // monthly_nth_dow
  if (rule.weekday === null || dow !== rule.weekday) return false;
  return rule.nthOccurrences.includes(nthWeekdayOfMonth(date));
}

export interface SlotWindow {
  /** Slots at or before this instant are skipped — the past is not plannable. */
  from: Date;
  /** How many days of calendar to lay out, counted in civil days from `from`. */
  horizonDays: number;
  timeZone: string;
}

/**
 * Every slot the enabled rules place inside the window, sorted by time then
 * platform. Disabled rules contribute nothing.
 *
 * The window is walked as civil dates in `timeZone`, so "90 days" means 90
 * local days rather than 90 × 24 hours — which is what staff mean by it, and
 * what keeps a cadence time from drifting across a DST boundary.
 */
export function generateSlots(rules: CadenceRule[], window: SlotWindow): Slot[] {
  const { from, horizonDays, timeZone } = window;
  const active = rules.filter((rule) => rule.enabled);
  if (active.length === 0 || horizonDays < 1) return [];

  // Pre-parse the times so a malformed row fails loudly once, not per day.
  const parsed = active.map((rule) => ({ rule, time: parseTimeOfDay(rule.timeOfDay) }));

  const startDate = civilDateIn(from, timeZone);
  const slots: Slot[] = [];

  for (let offset = 0; offset <= horizonDays; offset += 1) {
    const date = addCivilDays(startDate, offset);
    const localDate = formatCivilDate(date);

    for (const { rule, time } of parsed) {
      if (!ruleMatchesDate(rule, date)) continue;
      const scheduledAt = zonedTimeToUtc(date, time.hour, time.minute, timeZone);
      // The horizon is inclusive of `horizonDays` civil days ahead, but a slot
      // must still be in the future and inside the window measured in real time.
      if (scheduledAt.getTime() <= from.getTime()) continue;
      if (civilDaysBetween(startDate, date) > horizonDays) continue;
      slots.push({ platform: rule.platform, scheduledAt, localDate });
    }
  }

  slots.sort(
    (a, b) =>
      a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
      a.platform.localeCompare(b.platform),
  );
  return slots;
}

/** Narrow a slot list to one platform, preserving order. */
export function slotsFor(slots: Slot[], platform: Platform): Slot[] {
  return slots.filter((slot) => slot.platform === platform);
}
