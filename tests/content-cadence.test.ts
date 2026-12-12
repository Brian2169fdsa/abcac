import { describe, it, expect } from "vitest";
import { DEFAULT_CADENCE, generateSlots, slotsFor } from "@/lib/content/cadence";
import {
  civilDateIn,
  civilDayOfWeek,
  localDateString,
  nthWeekdayOfMonth,
  parseTimeOfDay,
  zonedTimeToUtc,
} from "@/lib/content/zoned-time";

const TZ = "America/Phoenix";
// A Saturday afternoon in Phoenix, so the first slot is genuinely in the future.
const NOW = new Date("2026-12-12T20:00:00Z");

/** The wall-clock "HH:MM" an instant reads as in the zone. */
function localTime(instant: Date, timeZone = TZ) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(instant)
    // Some ICU builds render midnight as 24:00 under hour12:false.
    .replace(/^24:/, "00:");
}

describe("zoned-time", () => {
  it("resolves a Phoenix wall-clock time to the right UTC instant", () => {
    // Arizona keeps UTC-7 all year, so 8:00 local is 15:00Z in both January
    // and July — the test that would fail if the planner assumed a DST shift.
    const winter = zonedTimeToUtc({ year: 2027, month: 1, day: 5 }, 8, 0, TZ);
    const summer = zonedTimeToUtc({ year: 2027, month: 7, day: 6 }, 8, 0, TZ);
    expect(winter.toISOString()).toBe("2027-01-05T15:00:00.000Z");
    expect(summer.toISOString()).toBe("2027-07-06T15:00:00.000Z");
  });

  it("round-trips a civil date through a zone", () => {
    const instant = zonedTimeToUtc({ year: 2027, month: 3, day: 2 }, 8, 0, TZ);
    expect(localDateString(instant, TZ)).toBe("2027-03-02");
    expect(civilDayOfWeek(civilDateIn(instant, TZ))).toBe(2); // Tuesday
  });

  it("handles a zone that does observe DST, so the helper is not Arizona-only", () => {
    // 9:00 in New York is 14:00Z in February (EST) and 13:00Z in July (EDT).
    const est = zonedTimeToUtc({ year: 2027, month: 2, day: 4 }, 9, 0, "America/New_York");
    const edt = zonedTimeToUtc({ year: 2027, month: 7, day: 1 }, 9, 0, "America/New_York");
    expect(est.toISOString()).toBe("2027-02-04T14:00:00.000Z");
    expect(edt.toISOString()).toBe("2027-07-01T13:00:00.000Z");
  });

  it("counts the nth weekday of a month from the day number", () => {
    expect(nthWeekdayOfMonth({ year: 2027, month: 1, day: 7 })).toBe(1);
    expect(nthWeekdayOfMonth({ year: 2027, month: 1, day: 8 })).toBe(2);
    expect(nthWeekdayOfMonth({ year: 2027, month: 1, day: 21 })).toBe(3);
  });

  it("rejects a malformed time_of_day", () => {
    expect(parseTimeOfDay("08:00")).toEqual({ hour: 8, minute: 0 });
    expect(parseTimeOfDay("11:30:00")).toEqual({ hour: 11, minute: 30 });
    expect(() => parseTimeOfDay("25:00")).toThrow();
    expect(() => parseTimeOfDay("8am")).toThrow();
  });
});

describe("generateSlots at the default cadence", () => {
  const slots = generateSlots(DEFAULT_CADENCE, { from: NOW, horizonDays: 90, timeZone: TZ });

  it("lays out 90 days of calendar", () => {
    expect(slots.length).toBeGreaterThan(0);
    // Every slot is in the future and inside the window.
    for (const slot of slots) {
      expect(slot.scheduledAt.getTime()).toBeGreaterThan(NOW.getTime());
      expect(slot.localDate >= "2026-12-12").toBe(true);
      expect(slot.localDate <= "2027-03-12").toBe(true);
    }
  });

  it("is sorted by time", () => {
    const times = slots.map((s) => s.scheduledAt.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("puts every blog article on a Tuesday at 8:00 AM Phoenix", () => {
    const blog = slotsFor(slots, "blog");
    // 90 days spans 12 or 13 Tuesdays depending on the start weekday.
    expect(blog.length).toBeGreaterThanOrEqual(12);
    expect(blog.length).toBeLessThanOrEqual(13);
    for (const slot of blog) {
      expect(civilDayOfWeek(civilDateIn(slot.scheduledAt, TZ))).toBe(2);
      expect(localTime(slot.scheduledAt)).toBe("08:00");
    }
  });

  it("puts Facebook on Mon/Wed/Fri at 11:30 AM Phoenix", () => {
    const fb = slotsFor(slots, "facebook");
    expect(fb.length).toBeGreaterThanOrEqual(36);
    for (const slot of fb) {
      expect([1, 3, 5]).toContain(civilDayOfWeek(civilDateIn(slot.scheduledAt, TZ)));
      expect(localTime(slot.scheduledAt)).toBe("11:30");
    }
  });

  it("puts LinkedIn posts on Tue/Thu/Sat at 9:00 AM Phoenix", () => {
    const li = slotsFor(slots, "linkedin_post");
    expect(li.length).toBeGreaterThanOrEqual(36);
    for (const slot of li) {
      expect([2, 4, 6]).toContain(civilDayOfWeek(civilDateIn(slot.scheduledAt, TZ)));
      expect(localTime(slot.scheduledAt)).toBe("09:00");
    }
  });

  it("puts LinkedIn articles on the 1st and 3rd Thursday at 9:00 AM Phoenix", () => {
    const articles = slotsFor(slots, "linkedin_article");
    // 2 per month over ~3 months.
    expect(articles.length).toBeGreaterThanOrEqual(5);
    expect(articles.length).toBeLessThanOrEqual(7);
    for (const slot of articles) {
      const date = civilDateIn(slot.scheduledAt, TZ);
      expect(civilDayOfWeek(date)).toBe(4); // Thursday
      expect([1, 3]).toContain(nthWeekdayOfMonth(date));
      expect(localTime(slot.scheduledAt)).toBe("09:00");
    }
  });

  it("never places two slots for the same platform at the same instant", () => {
    const seen = new Set<string>();
    for (const slot of slots) {
      const key = `${slot.platform}|${slot.scheduledAt.toISOString()}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("honors the per-platform enable flag", () => {
    const paused = DEFAULT_CADENCE.map((rule) =>
      rule.platform === "facebook" ? { ...rule, enabled: false } : rule,
    );
    const out = generateSlots(paused, { from: NOW, horizonDays: 90, timeZone: TZ });
    expect(slotsFor(out, "facebook")).toHaveLength(0);
    expect(slotsFor(out, "blog").length).toBeGreaterThan(0);
  });

  it("returns nothing for an empty or disabled cadence", () => {
    expect(generateSlots([], { from: NOW, horizonDays: 90, timeZone: TZ })).toHaveLength(0);
    const allOff = DEFAULT_CADENCE.map((r) => ({ ...r, enabled: false }));
    expect(generateSlots(allOff, { from: NOW, horizonDays: 90, timeZone: TZ })).toHaveLength(0);
  });

  it("scales with the horizon", () => {
    const short = generateSlots(DEFAULT_CADENCE, { from: NOW, horizonDays: 7, timeZone: TZ });
    expect(short.length).toBeLessThan(slots.length);
    expect(slotsFor(short, "blog").length).toBe(1);
  });
});
