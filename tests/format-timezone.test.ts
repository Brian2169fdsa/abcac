import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readdirSync, statSync } from "node:fs";

import {
  DISPLAY_LOCALE,
  DISPLAY_TIME_ZONE,
  formatDate,
  formatDateLong,
  formatDateNumeric,
  formatDateShort,
  formatDateTime,
  formatDateTimeWithYear,
  formatMonthYear,
  formatTime,
  isRenderableDate,
  todayInDisplayZone,
} from "@/lib/format";

// ---------------------------------------------------------------------------
// Workstream J — every date renders in America/Phoenix, whatever the ambient
// time zone of the machine doing the rendering.
//
// These tests move `process.env.TZ` out from under the formatters. Node applies
// a TZ reassignment to every subsequent Date operation, so an assertion that
// survives TZ=America/New_York, TZ=UTC and TZ=Pacific/Kiritimati is an
// assertion that the ambient zone is not being consulted at all. That is what
// makes the hydration fix real: a Next.js server component formats on a server
// whose TZ is UTC and then re-renders in a browser whose TZ is the viewer's,
// and React throws #418/#422/#425 when the two strings differ.
//
// The "naive" control assertions matter as much as the Phoenix ones: they prove
// the TZ switch actually took effect, so a passing Phoenix assertion cannot be
// passing vacuously.
// ---------------------------------------------------------------------------

const ORIGINAL_TZ = process.env.TZ;

function withTz<T>(tz: string, fn: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

beforeEach(() => {
  // Start every test somewhere that is NOT Phoenix and NOT UTC.
  process.env.TZ = "America/New_York";
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

// 8:30 PM Phoenix on Jul 4; already Jul 5 in UTC and 12:30 AM Jul 5 in New York.
const EVENING = "2026-07-05T03:30:00Z";
// 10:00 AM Phoenix on Jan 15 — same calendar day everywhere, winter (no DST).
const MIDDAY_WINTER = "2026-01-15T17:00:00Z";

describe("the zone itself", () => {
  it("is a real IANA zone, not a hand-rolled offset", () => {
    expect(DISPLAY_TIME_ZONE).toBe("America/Phoenix");
    expect(DISPLAY_TIME_ZONE).not.toMatch(/[+-]\d\d:?\d\d/);
    // Resolvable by ICU — a typo would silently fall back or throw.
    expect(
      new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone: DISPLAY_TIME_ZONE }).resolvedOptions()
        .timeZone,
    ).toBe("America/Phoenix");
  });

  it("does not observe daylight saving — the offset is -07:00 in both January and July", () => {
    const offsetOn = (iso: string) => {
      const label = new Intl.DateTimeFormat("en-US", {
        timeZone: DISPLAY_TIME_ZONE,
        timeZoneName: "longOffset",
      })
        .formatToParts(new Date(iso))
        .find((p) => p.type === "timeZoneName")?.value;
      return label;
    };
    expect(offsetOn("2026-01-15T17:00:00Z")).toBe("GMT-07:00");
    expect(offsetOn("2026-07-15T17:00:00Z")).toBe("GMT-07:00");
  });
});

describe("instants render on the Phoenix clock whatever TZ is set", () => {
  const cases: Array<[string, (d: string) => string, string]> = [
    ["formatDate", formatDate, "Jul 4, 2026"],
    ["formatDateLong", formatDateLong, "July 4, 2026"],
    ["formatDateShort", formatDateShort, "Jul 4"],
    ["formatDateNumeric", formatDateNumeric, "7/4/2026"],
    ["formatMonthYear", formatMonthYear, "Jul 2026"],
    ["formatTime", formatTime, "8:30 PM"],
    ["formatDateTime", formatDateTime, "Jul 4, 8:30 PM"],
    ["formatDateTimeWithYear", formatDateTimeWithYear, "Jul 4, 2026, 8:30 PM"],
  ];

  for (const [name, fn, expected] of cases) {
    it(`${name} is Phoenix time under TZ=UTC, New_York and Kiritimati`, () => {
      for (const tz of ["UTC", "America/New_York", "Pacific/Kiritimati", "America/Phoenix"]) {
        expect(withTz(tz, () => fn(EVENING))).toBe(expected);
      }
    });
  }

  it("the ambient zone really is changing — the naive format does not agree with itself", () => {
    const zones = ["UTC", "America/New_York", "Pacific/Kiritimati", "Pacific/Honolulu"];
    const naive = zones.map((tz) =>
      withTz(tz, () => new Date(EVENING).toLocaleDateString("en-US")),
    );
    // Without a pinned zone the same instant renders as three different days,
    // which is precisely the server/browser disagreement React complains about.
    expect(new Set(naive).size).toBeGreaterThan(1);
    expect(naive).toContain("7/5/2026"); // UTC and Kiritimati have rolled over
    expect(naive).toContain("7/4/2026"); // Phoenix, New York and Hawaii have not

    // Ours does agree with itself, and lands on the Phoenix day.
    const ours = zones.map((tz) => withTz(tz, () => formatDate(EVENING)));
    expect(new Set(ours)).toEqual(new Set(["Jul 4, 2026"]));
  });

  it("a server render (TZ=UTC) and a browser render (TZ=America/New_York) produce the same string", () => {
    // This is the hydration contract. Pre-fix, these two differed and React
    // reported a text-content mismatch (#418/#422) and bailed out (#425).
    for (const iso of [EVENING, MIDDAY_WINTER, "2026-03-08T09:30:00Z"]) {
      const onServer = withTz("UTC", () => formatDateTimeWithYear(iso));
      const inBrowser = withTz("America/New_York", () => formatDateTimeWithYear(iso));
      const inHawaii = withTz("Pacific/Honolulu", () => formatDateTimeWithYear(iso));
      expect(onServer).toBe(inBrowser);
      expect(onServer).toBe(inHawaii);
    }
  });

  it("is stable across the US DST switchover, when Phoenix does not move but others do", () => {
    // 2026-03-08 is the US spring-forward date. Phoenix ignores it.
    const before = formatTime("2026-03-08T08:30:00Z"); // 1:30 AM Phoenix
    const after = formatTime("2026-03-08T10:30:00Z"); // 3:30 AM Phoenix
    expect(before).toBe("1:30 AM");
    expect(after).toBe("3:30 AM");
  });
});

describe("calendar dates are rendered as written, never converted", () => {
  it("does not shift a plain `date` value by a day in any zone", () => {
    for (const tz of ["UTC", "America/New_York", "Pacific/Kiritimati", "Pacific/Honolulu"]) {
      expect(withTz(tz, () => formatDate("2026-01-31"))).toBe("Jan 31, 2026");
      expect(withTz(tz, () => formatDateLong("2026-01-31"))).toBe("January 31, 2026");
      expect(withTz(tz, () => formatDateShort("2026-01-31"))).toBe("Jan 31");
    }
  });

  it("keeps a date column and an end-of-day timestamp distinct", () => {
    // The whole point of the two shapes: "2026-07-05" is Jul 5 everywhere, but
    // the instant 2026-07-05T03:30:00Z is still Jul 4 in Phoenix.
    expect(formatDate("2026-07-05")).toBe("Jul 5, 2026");
    expect(formatDate("2026-07-05T03:30:00Z")).toBe("Jul 4, 2026");
  });

  it("rejects an impossible calendar date instead of rolling it over", () => {
    expect(formatDate("2026-13-99")).toBe("—");
    expect(formatDate("2026-02-30")).toBe("—");
    expect(formatDate("2026-00-10")).toBe("—");
    expect(isRenderableDate("2026-13-99")).toBe(false);
  });

  it("accepts a leap day in a leap year and refuses one otherwise", () => {
    expect(formatDate("2028-02-29")).toBe("Feb 29, 2028");
    expect(formatDate("2026-02-29")).toBe("—");
  });
});

describe("missing and malformed input", () => {
  it("renders an em dash by default", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("")).toBe("—");
    expect(formatDate("not a date")).toBe("—");
    expect(formatDateTime(null)).toBe("—");
    expect(formatTime("nonsense")).toBe("—");
  });

  it("honours a caller-supplied fallback, including an empty string", () => {
    expect(formatDate(null, "")).toBe("");
    expect(formatDate("junk", "")).toBe("");
    expect(formatDateShort("2026-99-99", "2026-99-99")).toBe("2026-99-99");
  });

  it("accepts a Date and an epoch number as well as a string", () => {
    expect(formatDate(new Date(EVENING))).toBe("Jul 4, 2026");
    expect(formatDate(Date.parse(EVENING))).toBe("Jul 4, 2026");
    expect(formatDate(new Date("nope"))).toBe("—");
  });

  it("isRenderableDate agrees with the formatters", () => {
    expect(isRenderableDate(EVENING)).toBe(true);
    expect(isRenderableDate("2026-01-31")).toBe(true);
    expect(isRenderableDate(null)).toBe(false);
    expect(isRenderableDate("")).toBe(false);
  });
});

describe("todayInDisplayZone", () => {
  it("returns the Phoenix calendar date, not the UTC one", () => {
    // 8:30 PM Phoenix on Jul 4 — UTC has already rolled to Jul 5.
    const evening = new Date(EVENING);
    expect(todayInDisplayZone(evening)).toBe("2026-07-04");
    expect(evening.toISOString().slice(0, 10)).toBe("2026-07-05");
  });

  it("is the same answer under every ambient TZ", () => {
    for (const tz of ["UTC", "America/New_York", "Pacific/Kiritimati"]) {
      expect(withTz(tz, () => todayInDisplayZone(new Date(EVENING)))).toBe("2026-07-04");
    }
  });

  it("round-trips through formatDate without shifting", () => {
    expect(formatDate(todayInDisplayZone(new Date(EVENING)))).toBe("Jul 4, 2026");
  });
});

// ---------------------------------------------------------------------------
// Source guard: no screen may go back to ambient-zone formatting. A bare
// toLocaleDateString / toLocaleTimeString, or a toLocaleString on a Date,
// reintroduces exactly the hydration mismatch this workstream removed.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

describe("no ambient-zone date formatting anywhere in src/", () => {
  const files = walk(path.join(ROOT, "src"));
  const FORMAT_MODULE = path.join("src", "lib", "format.ts");

  it("finds the application source to scan", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("has no toLocaleDateString / toLocaleTimeString call outside @/lib/format", () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return /toLocale(Date|Time)String\s*\(/.test(src);
    });
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it("has no toLocaleString on a Date outside @/lib/format", () => {
    const offenders = files
      .filter((f) => path.relative(ROOT, f) !== FORMAT_MODULE)
      .filter((f) => /new Date\([^)]*\)\s*\.toLocaleString\s*\(/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it("never hand-rolls the Arizona offset", () => {
    // format.ts names "-07:00" only in the comment warning against using it.
    const offenders = files
      .filter((f) => path.relative(ROOT, f) !== FORMAT_MODULE)
      .filter((f) => /["'][+-]07:?00["']/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it("names America/Phoenix in exactly one place", () => {
    // One source of truth: every screen reaches the zone through @/lib/format.
    // Comments are stripped first — prose may name the zone, code may not, so
    // the only zone *literal* in src/ stays the one in @/lib/format.
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const naming = files.filter((f) => stripComments(readFileSync(f, "utf8")).includes("America/Phoenix"));
    expect(naming.map((f) => path.relative(ROOT, f))).toEqual([FORMAT_MODULE]);
  });
});
