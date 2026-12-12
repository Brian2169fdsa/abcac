// ABCAC — presentation helpers for the content engine dashboard.
//
// TIME ZONE. @/lib/format is the project's date module and the only place the
// display zone is named (workstream J); nothing here names a zone literal or
// calls toLocale*, and the `timeZone` argument defaults to that module's
// DISPLAY_TIME_ZONE. The content engine threads content_settings.timezone
// through instead of hard-coding it, because the PLANNER has to compute slots
// in that zone — the two agree, since the column defaults to DISPLAY_TIME_ZONE.
//
// These exist alongside @/lib/format rather than duplicating it, for three
// things it does not cover:
//   • weekday-prefixed labels ("Tue, Dec 15"), which a calendar grid needs and
//     formatDateShort ("Dec 15") does not give;
//   • the "YYYY-MM-DDTHH:mm" value a datetime-local input requires, which is a
//     machine format rather than a rendered date;
//   • the zone's short abbreviation, for labelling a time field.
// If these would rather live in @/lib/format itself, moving them is small.

import { DISPLAY_LOCALE, DISPLAY_TIME_ZONE } from "@/lib/format";
import { PLATFORMS, STATUSES } from "./types";
import type { ContentStatus, Platform } from "./types";

export const PLATFORM_LABEL: Record<Platform, string> = {
  blog: "Blog article",
  facebook: "Facebook post",
  linkedin_post: "LinkedIn post",
  linkedin_article: "LinkedIn article",
};

/** Compact label for a dense calendar cell. */
export const PLATFORM_SHORT: Record<Platform, string> = {
  blog: "Blog",
  facebook: "FB",
  linkedin_post: "LI",
  linkedin_article: "LI article",
};

export const PLATFORM_TONE: Record<Platform, string> = {
  blog: "bg-brand/10 text-brand",
  facebook: "bg-info/10 text-info",
  linkedin_post: "bg-emerald-100 text-emerald-800",
  linkedin_article: "bg-emerald-50 text-emerald-900",
};

export const STATUS_LABEL: Record<ContentStatus, string> = {
  planned: "Planned",
  drafting: "Drafting",
  needs_review: "Needs review",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published",
  failed: "Failed",
  skipped: "Skipped",
};

export const STATUS_TONE: Record<ContentStatus, string> = {
  planned: "bg-bg text-muted",
  drafting: "bg-amber-100 text-amber-800",
  needs_review: "bg-amber-100 text-amber-800",
  approved: "bg-brand/10 text-brand",
  scheduled: "bg-info/10 text-info",
  published: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-700",
  skipped: "bg-bg text-muted line-through",
};

export const platformLabel = (p: string): string =>
  PLATFORM_LABEL[p as Platform] ?? p;
export const platformShort = (p: string): string =>
  PLATFORM_SHORT[p as Platform] ?? p;
export const platformTone = (p: string): string =>
  PLATFORM_TONE[p as Platform] ?? "bg-bg text-muted";
export const statusLabel = (s: string): string =>
  STATUS_LABEL[s as ContentStatus] ?? s;
export const statusTone = (s: string): string =>
  STATUS_TONE[s as ContentStatus] ?? "bg-bg text-muted";

/** Options a filter dropdown offers, in display order. */
export const PLATFORM_OPTIONS = PLATFORMS.map((value) => ({
  value,
  label: PLATFORM_LABEL[value],
}));
export const STATUS_OPTIONS = STATUSES.map((value) => ({
  value,
  label: STATUS_LABEL[value],
}));

const cache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string, options: Intl.DateTimeFormatOptions, key: string) {
  const cacheKey = `${key}|${timeZone}`;
  let f = cache.get(cacheKey);
  if (!f) {
    f = new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone, ...options });
    cache.set(cacheKey, f);
  }
  return f;
}

const asDate = (value: string | Date | null): Date | null => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "8:00 AM" in the engine's zone. */
export function zonedTime(value: string | Date | null, timeZone: string = DISPLAY_TIME_ZONE): string {
  const d = asDate(value);
  if (!d) return "—";
  return formatter(timeZone, { hour: "numeric", minute: "2-digit" }, "time").format(d);
}

/** "Tue, Dec 15" in the engine's zone. */
export function zonedDate(value: string | Date | null, timeZone: string = DISPLAY_TIME_ZONE): string {
  const d = asDate(value);
  if (!d) return "—";
  return formatter(
    timeZone,
    { weekday: "short", month: "short", day: "numeric" },
    "date",
  ).format(d);
}

/** "Tue, Dec 15, 8:00 AM" in the engine's zone. */
export function zonedDateTime(value: string | Date | null, timeZone: string = DISPLAY_TIME_ZONE): string {
  const d = asDate(value);
  if (!d) return "—";
  return formatter(
    timeZone,
    { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    "datetime",
  ).format(d);
}

/** "December 2026" — a calendar month heading. */
export function zonedMonthLabel(value: string | Date | null, timeZone: string = DISPLAY_TIME_ZONE): string {
  const d = asDate(value);
  if (!d) return "—";
  return formatter(timeZone, { month: "long", year: "numeric" }, "month").format(d);
}

/**
 * The value a datetime-local input needs ("YYYY-MM-DDTHH:mm") for an instant,
 * expressed in the engine's zone — so the reschedule form opens showing the
 * Phoenix time staff actually see on the calendar, not a UTC one.
 */
export function toLocalInputValue(value: string | Date | null, timeZone: string = DISPLAY_TIME_ZONE): string {
  const d = asDate(value);
  if (!d) return "";
  const parts = formatter(
    timeZone,
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
    "input",
  ).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  // hour12:false can render midnight as "24" in some ICU builds.
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/** Short abbreviation of the zone, e.g. "MST", for labelling a time input. */
export function zoneAbbreviation(
  timeZone: string = DISPLAY_TIME_ZONE,
  at: Date = new Date(),
): string {
  const parts = formatter(timeZone, { timeZoneName: "short" }, "zone").formatToParts(at);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}
