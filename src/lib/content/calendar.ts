// ABCAC — turns a flat list of content items into the month/week/day grid the
// dashboard renders. Pure and synchronous: no database, no clock of its own,
// so the "next 3 months" layout is directly unit-testable.
//
// Every bucket is decided by the item's wall-clock date in the engine's zone,
// not the server's. An item at Tuesday 8:00 AM Phoenix is 15:00Z, which in UTC
// is still Tuesday — but a 6:00 PM Phoenix post is 01:00Z the NEXT day, and
// bucketing that by UTC would put it on the wrong square.

import {
  addCivilDays,
  civilDateIn,
  civilDayOfWeek,
  formatCivilDate,
  type CivilDate,
} from "./zoned-time";

/** The minimum an item needs to be placed on the calendar. */
export interface CalendarItemLike {
  id: string;
  platform: string;
  status: string;
  topic: string | null;
  title: string | null;
  scheduled_at: string;
  parent_item_id: string | null;
}

export interface CalendarDay {
  /** "YYYY-MM-DD" in the engine's zone. */
  date: string;
  dayOfMonth: number;
  /** False for the leading/trailing days that pad a week to seven. */
  inMonth: boolean;
  isToday: boolean;
  items: CalendarItemLike[];
}

export interface CalendarMonth {
  /** "YYYY-MM" */
  key: string;
  year: number;
  month: number;
  /** An instant inside the month, for formatting its heading in the zone. */
  anchor: Date;
  /** Whole weeks, Sunday-first, padded so every row has seven days. */
  weeks: CalendarDay[][];
  itemCount: number;
}

export interface BuildCalendarOptions {
  /** The month containing this instant is the first one shown. */
  from: Date;
  /** How many months to lay out, including `from`'s own. */
  months: number;
  timeZone: string;
  /** Marks "today" on the grid; defaults to `from`. */
  today?: Date;
}

const monthKey = (d: CivilDate) => `${d.year}-${String(d.month).padStart(2, "0")}`;
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Group items into a Sunday-first grid for `months` consecutive months.
 *
 * Items outside the window are dropped; the caller decides the window, so a
 * stray item from last year never silently stretches the grid. Items within a
 * day are ordered by time, then platform, so a blog article sorts above the
 * posts promoting it when they share a slot time.
 */
export function buildCalendar(
  items: CalendarItemLike[],
  options: BuildCalendarOptions,
): CalendarMonth[] {
  const { from, months, timeZone } = options;
  if (months < 1) return [];

  const todayKey = formatCivilDate(civilDateIn(options.today ?? from, timeZone));
  const start = civilDateIn(from, timeZone);

  // Bucket every item by its local date once, rather than scanning the list
  // again for each of ~90 day cells.
  const byDate = new Map<string, CalendarItemLike[]>();
  for (const item of items) {
    const at = new Date(item.scheduled_at);
    if (Number.isNaN(at.getTime())) continue;
    const key = formatCivilDate(civilDateIn(at, timeZone));
    const bucket = byDate.get(key);
    if (bucket) bucket.push(item);
    else byDate.set(key, [item]);
  }
  // forEach rather than for-of over .values(): this project's tsconfig sets no
  // `target`, so it compiles as ES5 and iterating a Map iterator would need
  // --downlevelIteration.
  byDate.forEach((bucket) => {
    bucket.sort(
      (a: CalendarItemLike, b: CalendarItemLike) =>
        new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime() ||
        a.platform.localeCompare(b.platform),
    );
  });

  const result: CalendarMonth[] = [];

  for (let offset = 0; offset < months; offset += 1) {
    // Normalise to the 1st, then step whole months, so a 31st start does not
    // skip February.
    const monthIndex = start.month - 1 + offset;
    const year = start.year + Math.floor(monthIndex / 12);
    const month = (((monthIndex % 12) + 12) % 12) + 1;

    const first: CivilDate = { year, month, day: 1 };
    const total = daysInMonth(year, month);

    // Pad back to the Sunday on or before the 1st.
    const lead = civilDayOfWeek(first);
    let cursor = addCivilDays(first, -lead);

    const weeks: CalendarDay[][] = [];
    let itemCount = 0;
    let week: CalendarDay[] = [];

    // Seven columns per row; enough rows to cover the lead padding plus every
    // day of the month, then one trailing row's worth of padding.
    const cells = Math.ceil((lead + total) / 7) * 7;

    for (let i = 0; i < cells; i += 1) {
      const key = formatCivilDate(cursor);
      const inMonth = cursor.year === year && cursor.month === month;
      const dayItems = byDate.get(key) ?? [];
      if (inMonth) itemCount += dayItems.length;

      week.push({
        date: key,
        dayOfMonth: cursor.day,
        inMonth,
        isToday: key === todayKey,
        // Padding days belong to a neighbouring month's grid; showing their
        // items here would double-count them across two month views.
        items: inMonth ? dayItems : [],
      });

      if (week.length === 7) {
        weeks.push(week);
        week = [];
      }
      cursor = addCivilDays(cursor, 1);
    }
    if (week.length > 0) weeks.push(week);

    result.push({
      key: monthKey(first),
      year,
      month,
      // Midday UTC is inside the civil day for every real zone offset, so this
      // anchor formats to the right month name everywhere.
      anchor: new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)),
      weeks,
      itemCount,
    });
  }

  return result;
}

/**
 * The UTC instants bounding `months` whole months from `from`, in the engine's
 * zone — what to pass to a `scheduled_at` range query so the calendar fetches
 * exactly the rows it will show.
 */
export function calendarRange(
  from: Date,
  months: number,
  timeZone: string,
): { start: Date; end: Date } {
  const startCivil = civilDateIn(from, timeZone);
  const monthIndex = startCivil.month - 1 + Math.max(1, months);
  const endYear = startCivil.year + Math.floor(monthIndex / 12);
  const endMonth = (((monthIndex % 12) + 12) % 12) + 1;

  return {
    // From the very start of the first month shown…
    start: new Date(Date.UTC(startCivil.year, startCivil.month - 1, 1) - 36 * 3_600_000),
    // …to just past the end of the last, padded by a day and a half each side
    // so no zone offset can clip an edge item out of the query.
    end: new Date(Date.UTC(endYear, endMonth - 1, 1) + 36 * 3_600_000),
  };
}

export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
