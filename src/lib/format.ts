// ABCAC — shared display formatting helpers.
//
// TIME ZONE (workstream J). ABCAC operates in Arizona, which does not observe
// daylight saving, so every date and time the app renders is formatted in the
// fixed IANA zone America/Phoenix — never in the ambient zone of whatever
// machine happens to be rendering. That matters for two reasons:
//
//   1. Correctness. Staff and members read one clock: the association's. A
//      renewal that lapses at 11pm Phoenix must not read as the next day to a
//      member in Maine.
//   2. Hydration. A Next.js server component renders on a server whose TZ is
//      UTC and then re-renders in a browser whose TZ is the viewer's. A
//      timestamp formatted in the *ambient* zone therefore produces two
//      different strings for the same node — React minified errors #418/#422
//      ("text content does not match") and #425. Formatting to a fixed zone on
//      both sides makes the two renders agree, which is the actual fix; a mount
//      gate only hides the value until after hydration.
//
// Never hand-roll the offset ("-07:00"). Arizona's standing exemption from DST
// is a property of the zone, not of a number, and `Intl` already knows it.
//
// CALENDAR DATES vs INSTANTS. A Postgres `date` column ("2026-01-31") has no
// time and no zone: it is the same day everywhere, and converting it to any
// zone walks it backwards or forwards by a day. A `timestamptz` ("2026-01-31
// T06:15:00Z") is an instant and must be projected onto the Phoenix clock.
// Every formatter below tells the two apart by shape — a bare YYYY-MM-DD is
// rendered exactly as written, anything else is projected — so a call site that
// reads a mix of both columns (most of them do) cannot shift a date by a day.

/** ABCAC's operating time zone. Arizona — no daylight saving, ever. */
export const DISPLAY_TIME_ZONE = "America/Phoenix";

/** The single locale every date, time and number is rendered in. */
export const DISPLAY_LOCALE = "en-US";

/** Shown in place of a date that is missing or unparseable. */
const DASH = "\u2014";

/** A bare Postgres `date` value — no time, therefore no zone. */
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type DateInput = string | number | Date | null | undefined;

/**
 * Resolve any accepted input to the instant to format and the zone to format it
 * in. A calendar date is anchored at UTC midnight and rendered in UTC, which is
 * the only way to print "2026-01-31" as Jan 31 in every viewer's browser.
 */
function resolve(d: DateInput): { date: Date; timeZone: string } | null {
  if (d === null || d === undefined || d === "") return null;

  if (typeof d === "string") {
    const m = CALENDAR_DATE.exec(d.trim());
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      const date = new Date(Date.UTC(year, month - 1, day));
      // Date.UTC silently rolls over ("2026-13-99" → Apr 2027), so reject
      // anything that did not survive the round trip rather than invent a date.
      if (
        Number.isNaN(date.getTime()) ||
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      ) {
        return null;
      }
      return { date, timeZone: "UTC" };
    }
  }

  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  return { date, timeZone: DISPLAY_TIME_ZONE };
}

function format(d: DateInput, options: Intl.DateTimeFormatOptions, fallback: string): string {
  const r = resolve(d);
  if (!r) return fallback;
  return r.date.toLocaleString(DISPLAY_LOCALE, { ...options, timeZone: r.timeZone });
}

/** True when `d` renders to something; use it instead of re-parsing by hand. */
export function isRenderableDate(d: DateInput): boolean {
  return resolve(d) !== null;
}

// ── Dates ──────────────────────────────────────────────────────────────────

/** "Jan 5, 2026". The workhorse: safe for both `date` and `timestamptz` values. */
export function formatDate(d: DateInput, fallback = DASH): string {
  return format(d, { year: "numeric", month: "short", day: "numeric" }, fallback);
}

/** "January 5, 2026" — long month, for certificates, letters and receipts. */
export function formatDateLong(d: DateInput, fallback = DASH): string {
  return format(d, { year: "numeric", month: "long", day: "numeric" }, fallback);
}

/** "Jan 5" — no year, for dense tables and chart axes. */
export function formatDateShort(d: DateInput, fallback = DASH): string {
  return format(d, { month: "short", day: "numeric" }, fallback);
}

/** "1/5/2026" — numeric, for a stamp written into a PDF field. */
export function formatDateNumeric(d: DateInput, fallback = DASH): string {
  return format(d, { year: "numeric", month: "numeric", day: "numeric" }, fallback);
}

/** "Jan 2026" — month and year only. */
export function formatMonthYear(d: DateInput, fallback = DASH): string {
  return format(d, { month: "short", year: "numeric" }, fallback);
}

// ── Times and timestamps ───────────────────────────────────────────────────

/** "3:42 PM" on the Phoenix clock. */
export function formatTime(d: DateInput, fallback = DASH): string {
  return format(d, { hour: "numeric", minute: "2-digit" }, fallback);
}

/** "Jan 5, 3:42 PM" style timestamp, or an em dash when missing. */
export function formatDateTime(d: DateInput, fallback = DASH): string {
  return format(
    d,
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    fallback,
  );
}

/** "Jan 5, 2026, 3:42 PM" style timestamp (with year), or an em dash when missing. */
export function formatDateTimeWithYear(d: DateInput, fallback = DASH): string {
  return format(
    d,
    { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    fallback,
  );
}

/**
 * Today's calendar date in ABCAC's zone, as "YYYY-MM-DD".
 *
 * `new Date().toISOString().slice(0, 10)` is the UTC date, which from 5pm
 * Phoenix onwards is already tomorrow — so a staff member issuing a credential
 * at the end of the day would stamp it with the wrong date, and a "due within
 * 60 days" window would start a day early.
 */
export function todayInDisplayZone(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    timeZone: DISPLAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// ── Money, counts, durations ───────────────────────────────────────────────

/** Cents → "$1,234.5"-style dollar string (en-US grouping, no forced decimals). */
export function formatCents(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US")}`;
}

/** Whole-dollar amount → "$1,234" (en-US grouping, rounded; non-finite → "$0"). */
export function formatUsd(amount: number): string {
  return `$${Math.round(Number.isFinite(amount) ? amount : 0).toLocaleString("en-US")}`;
}

/** 0..1 ratio → "85%" (rounded whole percent). */
export function formatPercent(ratio: number): string {
  return `${Math.round((Number.isFinite(ratio) ? ratio : 0) * 100)}%`;
}

/**
 * Compact number: 1234 → "1.2K", 25000 → "25K", 1_500_000 → "1.5M";
 * below 1000 falls back to en-US grouping. Lives here (not in the
 * "use client" charts kit) so SERVER components can call it directly —
 * importing a plain function across a "use client" boundary yields a
 * client-reference proxy that throws "is not a function" when invoked
 * during server render.
 */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 10_000) return `${Math.round(n / 1000)}K`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString("en-US");
}

/** Compact money with a leading $. */
export function formatMoneyCompact(n: number): string {
  return `$${formatCompact(n)}`;
}

/** Minutes → compact human duration: "0m", "45m", "3h 20m", "2d 4h". */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const hours = Math.floor(m / 60);
  const rem = m % 60;
  if (hours < 24) return rem ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}
