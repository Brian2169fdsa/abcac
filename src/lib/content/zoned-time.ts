// ABCAC — civil-date / IANA-zone helpers for the content engine.
//
// Every cadence time in the build spec is a wall-clock time in America/Phoenix
// ("Tuesday 8:00 AM"). Arizona does not observe DST, so that zone sits at -07:00
// all year — but nothing here assumes that. The offset is resolved through the
// IANA database for the specific instant, so the planner keeps producing the
// right UTC timestamps if staff switch content_settings.timezone to a zone that
// does shift, and keeps working across a tzdata update.
//
// No dependencies: the project ships no date library, and Intl is enough.

/** One day in milliseconds. */
export const DAY_MS = 86_400_000;

/** A calendar date with no time and no zone. */
export interface CivilDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

const partsFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

// Intl.DateTimeFormat construction is comparatively slow and the planner calls
// these helpers a few hundred times per run, so cache per zone.
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let cached = formatterCache.get(timeZone);
  if (!cached) {
    cached = partsFormatter(timeZone);
    formatterCache.set(timeZone, cached);
  }
  return cached;
}

function zonedParts(instant: Date, timeZone: string) {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    // "24" appears instead of "00" in some ICU versions under hour12:false.
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

/** The zone's UTC offset, in milliseconds, at a given instant. */
export function zoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Drop sub-second precision on both sides so the difference is a clean offset.
  return asIfUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * Turn a wall-clock time in `timeZone` into the UTC instant it names.
 *
 * Two passes: guess by treating the civil time as UTC, correct by the offset in
 * force at that guess, then re-check — the second pass matters only near a DST
 * transition, where the first guess can land on the wrong side of the jump.
 */
export function zonedTimeToUtc(
  date: CivilDate,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const asUtc = Date.UTC(date.year, date.month - 1, date.day, hour, minute, 0);
  const firstOffset = zoneOffsetMs(new Date(asUtc), timeZone);
  const firstGuess = asUtc - firstOffset;
  const secondOffset = zoneOffsetMs(new Date(firstGuess), timeZone);
  return new Date(secondOffset === firstOffset ? firstGuess : asUtc - secondOffset);
}

/** The civil date an instant falls on, in `timeZone`. */
export function civilDateIn(instant: Date, timeZone: string): CivilDate {
  const p = zonedParts(instant, timeZone);
  return { year: p.year, month: p.month, day: p.day };
}

/** "YYYY-MM-DD" for a civil date. */
export function formatCivilDate(date: CivilDate): string {
  const mm = String(date.month).padStart(2, "0");
  const dd = String(date.day).padStart(2, "0");
  return `${date.year}-${mm}-${dd}`;
}

/** "YYYY-MM-DD" for an instant, as seen in `timeZone`. */
export function localDateString(instant: Date, timeZone: string): string {
  return formatCivilDate(civilDateIn(instant, timeZone));
}

/**
 * Day of week for a civil date: 0 = Sunday … 6 = Saturday.
 * Pure calendar arithmetic — no zone involved, because a civil date has a
 * weekday regardless of where you stand.
 */
export function civilDayOfWeek(date: CivilDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

/** Move a civil date by whole days, rolling months and years correctly. */
export function addCivilDays(date: CivilDate, days: number): CivilDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** Whole days from `a` to `b` (negative when `b` precedes `a`). */
export function civilDaysBetween(a: CivilDate, b: CivilDate): number {
  const ms =
    Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day);
  return Math.round(ms / DAY_MS);
}

/**
 * Which occurrence of its weekday a civil date is within its month.
 * The 1st-8th of a month hold the 1st and 2nd Thursday respectively, and so on,
 * so this is just the day number in weeks.
 */
export function nthWeekdayOfMonth(date: CivilDate): number {
  return Math.floor((date.day - 1) / 7) + 1;
}

/** Parse "HH:MM" or "HH:MM:SS" into hour and minute. Throws on nonsense. */
export function parseTimeOfDay(value: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) throw new Error(`Invalid time_of_day: ${value}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error(`Invalid time_of_day: ${value}`);
  return { hour, minute };
}
