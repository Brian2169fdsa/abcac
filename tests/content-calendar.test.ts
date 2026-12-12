import { describe, it, expect } from "vitest";
import { buildCalendar, calendarRange, type CalendarItemLike } from "@/lib/content/calendar";
import {
  platformShort,
  statusLabel,
  toLocalInputValue,
  zonedDate,
  zonedDateTime,
  zonedMonthLabel,
  zonedTime,
} from "@/lib/content/display";

const TZ = "America/Phoenix";
// Saturday 13:00 Phoenix.
const FROM = new Date("2026-12-12T20:00:00Z");

function item(id: string, iso: string, over: Partial<CalendarItemLike> = {}): CalendarItemLike {
  return {
    id,
    platform: "blog",
    status: "planned",
    topic: `Topic ${id}`,
    title: null,
    scheduled_at: iso,
    parent_item_id: null,
    ...over,
  };
}

describe("buildCalendar", () => {
  it("lays out the requested number of months starting from the given one", () => {
    const months = buildCalendar([], { from: FROM, months: 3, timeZone: TZ });
    expect(months.map((m) => m.key)).toEqual(["2026-12", "2027-01", "2027-02"]);
  });

  it("rolls the year over correctly", () => {
    const months = buildCalendar([], {
      from: new Date("2026-11-20T20:00:00Z"),
      months: 4,
      timeZone: TZ,
    });
    expect(months.map((m) => m.key)).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });

  it("does not skip February when starting on a 31st", () => {
    const months = buildCalendar([], {
      from: new Date("2027-01-31T20:00:00Z"),
      months: 3,
      timeZone: TZ,
    });
    expect(months.map((m) => m.key)).toEqual(["2027-01", "2027-02", "2027-03"]);
  });

  it("builds whole Sunday-first weeks of exactly seven days", () => {
    for (const month of buildCalendar([], { from: FROM, months: 3, timeZone: TZ })) {
      for (const week of month.weeks) {
        expect(week).toHaveLength(7);
      }
      // First cell of the grid is always a Sunday.
      expect(new Date(`${month.weeks[0][0].date}T12:00:00Z`).getUTCDay()).toBe(0);
    }
  });

  it("covers every day of each month exactly once", () => {
    for (const month of buildCalendar([], { from: FROM, months: 3, timeZone: TZ })) {
      const inMonth = month.weeks.flat().filter((d) => d.inMonth).map((d) => d.dayOfMonth);
      const expected = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
      expect(inMonth).toHaveLength(expected);
      expect(new Set(inMonth).size).toBe(expected);
      expect(Math.min(...inMonth)).toBe(1);
      expect(Math.max(...inMonth)).toBe(expected);
    }
  });

  it("places an item on its Phoenix date, not its UTC date", () => {
    // 2026-12-15T01:00:00Z is Dec 14, 6:00 PM in Phoenix. Bucketing by UTC
    // would wrongly land it on the 15th.
    const months = buildCalendar([item("a", "2026-12-15T01:00:00Z")], {
      from: FROM,
      months: 1,
      timeZone: TZ,
    });
    const days = months[0].weeks.flat();
    expect(days.find((d) => d.date === "2026-12-14")?.items.map((i) => i.id)).toEqual(["a"]);
    expect(days.find((d) => d.date === "2026-12-15")?.items).toEqual([]);
  });

  it("orders a day's items by time, then platform", () => {
    const items = [
      item("li", "2026-12-15T16:00:00Z", { platform: "linkedin_post" }),
      item("fb", "2026-12-15T16:00:00Z", { platform: "facebook" }),
      item("blog", "2026-12-15T15:00:00Z", { platform: "blog" }),
    ];
    const days = buildCalendar(items, { from: FROM, months: 1, timeZone: TZ })[0].weeks.flat();
    const cell = days.find((d) => d.date === "2026-12-15");
    expect(cell?.items.map((i) => i.id)).toEqual(["blog", "fb", "li"]);
  });

  it("counts only in-month items and never shows padding-day items twice", () => {
    // Dec 1 2026 is a Tuesday, so the December grid pads back to Nov 29.
    const items = [item("nov", "2026-11-30T15:00:00Z"), item("dec", "2026-12-15T15:00:00Z")];
    const months = buildCalendar(items, {
      from: new Date("2026-11-01T20:00:00Z"),
      months: 2,
      timeZone: TZ,
    });
    const nov = months[0];
    const dec = months[1];
    expect(nov.itemCount).toBe(1);
    expect(dec.itemCount).toBe(1);
    // The Nov 30 item must not also appear on December's padding cell.
    const decPadding = dec.weeks.flat().filter((d) => !d.inMonth);
    expect(decPadding.every((d) => d.items.length === 0)).toBe(true);
  });

  it("marks today once, on the right square", () => {
    const months = buildCalendar([], { from: FROM, months: 3, timeZone: TZ });
    const todays = months.flatMap((m) => m.weeks.flat()).filter((d) => d.isToday);
    expect(todays).toHaveLength(1);
    expect(todays[0].date).toBe("2026-12-12");
  });

  it("drops items outside the window rather than stretching the grid", () => {
    const months = buildCalendar([item("old", "2025-01-01T15:00:00Z")], {
      from: FROM,
      months: 3,
      timeZone: TZ,
    });
    expect(months).toHaveLength(3);
    expect(months.reduce((n, m) => n + m.itemCount, 0)).toBe(0);
  });

  it("ignores an unparseable timestamp instead of throwing", () => {
    const months = buildCalendar([item("bad", "not-a-date")], {
      from: FROM,
      months: 1,
      timeZone: TZ,
    });
    expect(months[0].itemCount).toBe(0);
  });

  it("returns nothing for a non-positive month count", () => {
    expect(buildCalendar([], { from: FROM, months: 0, timeZone: TZ })).toEqual([]);
  });
});

describe("calendarRange", () => {
  it("brackets the months shown, with slack at both edges", () => {
    const { start, end } = calendarRange(FROM, 3, TZ);
    expect(start.getTime()).toBeLessThan(Date.UTC(2026, 11, 1));
    expect(end.getTime()).toBeGreaterThan(Date.UTC(2027, 2, 1));
    // An item on the very first Phoenix evening of the window is inside it.
    const edge = new Date("2026-12-01T07:30:00Z"); // Nov 30, 12:30 AM Phoenix
    expect(edge.getTime()).toBeGreaterThan(start.getTime());
  });
});

describe("display formatting", () => {
  it("renders times in the engine's zone, not the server's", () => {
    // 15:00Z is 8:00 AM in Phoenix — the blog cadence time.
    expect(zonedTime("2026-12-15T15:00:00Z", TZ)).toBe("8:00 AM");
    expect(zonedDate("2026-12-15T15:00:00Z", TZ)).toBe("Tue, Dec 15");
    expect(zonedDateTime("2026-12-15T15:00:00Z", TZ)).toBe("Tue, Dec 15, 8:00 AM");
    expect(zonedMonthLabel("2026-12-15T15:00:00Z", TZ)).toBe("December 2026");
  });

  it("formats an em dash for a missing value", () => {
    expect(zonedTime(null, TZ)).toBe("—");
    expect(zonedDateTime(null, TZ)).toBe("—");
  });

  it("produces a datetime-local value in the engine's zone", () => {
    expect(toLocalInputValue("2026-12-15T15:00:00Z", TZ)).toBe("2026-12-15T08:00");
    // Midnight must render as 00, never 24.
    expect(toLocalInputValue("2026-12-15T07:00:00Z", TZ)).toBe("2026-12-15T00:00");
    expect(toLocalInputValue(null, TZ)).toBe("");
  });

  it("labels platforms and statuses, falling back to the raw value", () => {
    expect(platformShort("linkedin_post")).toBe("LI");
    expect(statusLabel("needs_review")).toBe("Needs review");
    expect(statusLabel("something_new")).toBe("something_new");
  });
});
