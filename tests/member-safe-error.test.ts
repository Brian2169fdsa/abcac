import { describe, it, expect, vi, afterEach } from "vitest";
import { MEMBER_SAVE_ERROR, describeError, logAndMask } from "@/lib/member-safe-error";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("describeError", () => {
  it("flattens a Supabase/Postgres error into one log line", () => {
    const line = describeError({
      code: "23514",
      message: 'new row for relation "applications" violates check constraint "applications_app_type_check"',
      details: "Failing row contains (…)",
      hint: null,
    });
    expect(line).toContain("code=23514");
    expect(line).toContain("applications_app_type_check");
    expect(line).toContain("details=Failing row contains (…)");
  });

  it("handles strings, Errors, empty values and odd shapes", () => {
    expect(describeError("plain text")).toBe("plain text");
    expect(describeError(new TypeError("bad input"))).toBe("TypeError: bad input");
    expect(describeError(null)).toBe("unknown error");
    expect(describeError(undefined)).toBe("unknown error");
    expect(describeError({ status: 400 })).toBe('{"status":400}');
  });
});

describe("logAndMask", () => {
  it("logs the real detail and returns only the member copy", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const shown = logAndMask("account/forms:insert-packet", { message: 'violates check constraint "applications_app_type_check"' });
    expect(shown).toBe(MEMBER_SAVE_ERROR);
    expect(shown).not.toContain("constraint");
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain("[account/forms:insert-packet]");
    expect(String(logged.mock.calls[0][0])).toContain("applications_app_type_check");
  });

  it("uses a caller-supplied member message", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(logAndMask("ctx", "boom", "We could not upload that file.")).toBe("We could not upload that file.");
  });
});
