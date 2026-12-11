import { afterEach, describe, expect, it, vi } from "vitest";
import { siteConfig } from "@/lib/site-config";

describe("siteConfig.legal", () => {
  afterEach(() => vi.useRealTimers());

  it("carries the current year, not a fixed one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 15));
    expect(siteConfig.legal).toBe(
      "© 2026 Arizona Board for Certification of Addiction Counselors (ABCAC). All rights reserved. Unauthorized use of content, logos, or materials is strictly prohibited.",
    );
    vi.setSystemTime(new Date(2031, 0, 2));
    expect(siteConfig.legal.startsWith("© 2031 Arizona Board")).toBe(true);
  });
});
