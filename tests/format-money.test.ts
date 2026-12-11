import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/format";

describe("formatMoney", () => {
  it("always shows two decimals, with grouping", () => {
    expect(formatMoney(15000)).toBe("$150.00");
    expect(formatMoney(15050)).toBe("$150.50");
    expect(formatMoney(123456789)).toBe("$1,234,567.89");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(-2500)).toBe("-$25.00");
  });
  it("treats a missing or non-finite amount as zero", () => {
    expect(formatMoney(null)).toBe("$0.00");
    expect(formatMoney(undefined)).toBe("$0.00");
    expect(formatMoney(Number.NaN)).toBe("$0.00");
  });
});
