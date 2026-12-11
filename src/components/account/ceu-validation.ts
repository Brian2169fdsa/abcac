/**
 * Validation for a member's CEU entry (edit form). Pure, so it is unit-tested.
 * Limits come from the table: `hours NUMERIC(4,1)` (max 999.9, one decimal) and
 * NOT NULL course_name / provider / category / completion_date (migration 001).
 */

export const CEU_CATEGORIES = ["General", "Ethics", "Cultural Diversity", "HIV/AIDS"] as const;

export interface CeuEntryInput {
  course: string;
  provider: string;
  hours: string;
  category: string;
  date: string;
}

export interface CeuEntryValues {
  course_name: string;
  provider: string;
  hours: number;
  category: string;
  completion_date: string;
}

export type CeuEntryResult = { ok: true; values: CeuEntryValues } | { ok: false; error: string };

/** Today as YYYY-MM-DD in the given IANA zone (ABCAC works on Arizona time). */
function today(now: Date, timeZone = "America/Phoenix"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function validateCeuEntry(input: CeuEntryInput, now: Date = new Date()): CeuEntryResult {
  const course = (input.course ?? "").trim();
  const provider = (input.provider ?? "").trim();
  const category = (input.category ?? "").trim();
  const date = (input.date ?? "").trim();
  const hoursText = (input.hours ?? "").trim();
  if (!course || !provider || !hoursText || !category || !date) return { ok: false, error: "Please complete all fields." };

  const hours = Number(hoursText);
  if (!Number.isFinite(hours) || hours <= 0) return { ok: false, error: "Hours must be more than 0." };
  if (hours > 999.9) return { ok: false, error: "Hours must be 999.9 or fewer." };
  // The column keeps one decimal; say so instead of silently rounding 1.25 to 1.3.
  if (Math.abs(hours * 10 - Math.round(hours * 10)) > 1e-9) {
    return { ok: false, error: "Enter hours to one decimal place at most (for example 1.5)." };
  }

  if (!(CEU_CATEGORIES as readonly string[]).includes(category)) return { ok: false, error: "Choose a category from the list." };

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
    return { ok: false, error: "Enter a valid completion date." };
  }
  if (date > today(now)) return { ok: false, error: "The completion date can't be in the future." };

  return { ok: true, values: { course_name: course, provider, hours, category, completion_date: date } };
}
