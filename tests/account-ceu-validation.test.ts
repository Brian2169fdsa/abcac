import { describe, it, expect } from "vitest";
import { validateCeuEntry } from "@/components/account/ceu-validation";

const NOW = new Date("2026-06-10T18:00:00Z");
const good = { course: " Ethics in Practice ", provider: "NAADAC", hours: "1.5", category: "Ethics", date: "2026-06-01" };

describe("validateCeuEntry", () => {
  it("returns trimmed column values for a valid entry", () => {
    expect(validateCeuEntry(good, NOW)).toEqual({
      ok: true,
      values: { course_name: "Ethics in Practice", provider: "NAADAC", hours: 1.5, category: "Ethics", completion_date: "2026-06-01" },
    });
  });

  it("requires every field", () => {
    for (const key of ["course", "provider", "hours", "category", "date"] as const) {
      expect(validateCeuEntry({ ...good, [key]: "  " }, NOW)).toEqual({ ok: false, error: "Please complete all fields." });
    }
  });

  it("rejects zero, negative, non-numeric and oversized hours", () => {
    for (const hours of ["0", "-2", "abc"]) {
      expect(validateCeuEntry({ ...good, hours }, NOW)).toEqual({ ok: false, error: "Hours must be more than 0." });
    }
    expect(validateCeuEntry({ ...good, hours: "1000" }, NOW)).toEqual({ ok: false, error: "Hours must be 999.9 or fewer." });
    expect(validateCeuEntry({ ...good, hours: "999.9" }, NOW).ok).toBe(true);
  });

  it("rejects more than one decimal place rather than silently rounding", () => {
    const result = validateCeuEntry({ ...good, hours: "1.25" }, NOW);
    expect(result.ok).toBe(false);
    expect(validateCeuEntry({ ...good, hours: "0.1" }, NOW).ok).toBe(true);
    expect(validateCeuEntry({ ...good, hours: "2.3" }, NOW).ok).toBe(true);
  });

  it("only accepts a listed category", () => {
    expect(validateCeuEntry({ ...good, category: "Underwater Basketry" }, NOW)).toEqual({ ok: false, error: "Choose a category from the list." });
    for (const category of ["General", "Ethics", "Cultural Diversity", "HIV/AIDS"]) {
      expect(validateCeuEntry({ ...good, category }, NOW).ok).toBe(true);
    }
  });

  it("rejects malformed and future completion dates (Arizona time)", () => {
    expect(validateCeuEntry({ ...good, date: "06/01/2026" }, NOW).ok).toBe(false);
    expect(validateCeuEntry({ ...good, date: "2026-13-45" }, NOW).ok).toBe(false);
    expect(validateCeuEntry({ ...good, date: "2026-06-11" }, NOW)).toEqual({ ok: false, error: "The completion date can't be in the future." });
    expect(validateCeuEntry({ ...good, date: "2026-06-10" }, NOW).ok).toBe(true);
    // 03:00 UTC on the 11th is still the 10th in Phoenix.
    expect(validateCeuEntry({ ...good, date: "2026-06-11" }, new Date("2026-06-11T03:00:00Z")).ok).toBe(false);
  });
});
