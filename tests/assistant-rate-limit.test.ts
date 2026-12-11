import { describe, it, expect } from "vitest";
import {
  checkRateLimit,
  checkRateLimitInMemory,
  checkConversationLength,
  callerIp,
  MAX_MESSAGES,
  MAX_MESSAGE_CHARS,
} from "@/lib/assistant/rate-limit";

// No SUPABASE_SERVICE_ROLE_KEY in the unit-test environment: the durable layer
// answers "unavailable" and these exercise the in-memory layer through the
// async entry point. tests/durable-rate-limit.test.ts covers the database path.
describe("rate limiter (WP-D)", () => {
  it("allows the first N requests then 429s within a minute", async () => {
    const key = `test:${Math.random()}`;
    let lastOk = true;
    let blocked = false;
    for (let i = 0; i < 30; i++) {
      const r = await checkRateLimit(key);
      if (!r.ok) {
        blocked = true;
        expect(i).toBe(12); // 12 a minute: the 13th is refused
        expect(r.retryAfter).toBeGreaterThan(0);
        expect(r.reason).toBe("per_minute");
        break;
      }
      lastOk = r.ok;
    }
    expect(lastOk).toBe(true);
    expect(blocked).toBe(true);
  });

  it("keys are isolated per caller", async () => {
    const a = `a:${Math.random()}`;
    const b = `b:${Math.random()}`;
    // Exhaust a's minute budget.
    for (let i = 0; i < 30; i++) await checkRateLimit(a);
    // b should still be allowed on its first request.
    expect((await checkRateLimit(b)).ok).toBe(true);
  });

  it("the synchronous in-memory layer is still available on its own", () => {
    const key = `mem:${Math.random()}`;
    expect(checkRateLimitInMemory(key)).toEqual({ ok: true, retryAfter: 0 });
  });
});

describe("callerIp", () => {
  it("uses the first x-forwarded-for hop", () => {
    const req = new Request("http://x", {
      headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
    });
    expect(callerIp(req)).toBe("1.2.3.4");
  });

  it("falls back to 'unknown' without headers", () => {
    expect(callerIp(new Request("http://x"))).toBe("unknown");
  });
});

describe("conversation length guardrail", () => {
  it("accepts a normal conversation", () => {
    expect(checkConversationLength([{ content: "hello" }]).ok).toBe(true);
  });

  it("rejects too many messages", () => {
    const msgs = Array.from({ length: MAX_MESSAGES + 1 }, () => ({ content: "hi" }));
    expect(checkConversationLength(msgs).ok).toBe(false);
  });

  it("rejects an over-long single message", () => {
    const big = "x".repeat(MAX_MESSAGE_CHARS + 1);
    const res = checkConversationLength([{ content: big }]);
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
  });
});
