// Durable rate limiting (migration 067 + src/lib/durable-rate-limit.ts):
// hashing, fixed-window maths, the database path, every fall-back path, and a
// source check that no call site forgets to await the now-async limiters.
//
// Nothing here talks to a database: @supabase/supabase-js is mocked.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

type RpcArgs = { p_bucket: string; p_key: string; p_window_seconds: number };
type RpcAnswer = { data: unknown; error: { message: string } | null };
const rpc = vi.fn<(fn: string, args: RpcArgs) => Promise<RpcAnswer>>();
const createClient = vi.fn((..._args: unknown[]) => ({ rpc }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}));

import {
  DURABLE_TIMEOUT_MS,
  ERROR_COOLDOWN_MS,
  TIMEOUT_COOLDOWN_MS,
  __resetDurableRateLimit,
  decide,
  durableRateLimit,
  purgeRateLimitHits,
  rateLimitKey,
  secondsUntilWindowEnds,
  windowBucket,
  windowSeconds,
  windowStartMs,
} from "@/lib/durable-rate-limit";
import {
  DEFAULT_RULES,
  __resetRateLimitStore,
  checkRateLimit as checkPublic,
  checkRateLimitInMemory,
} from "@/lib/public-rate-limit";
import { checkRateLimit as checkAssistant } from "@/lib/assistant/rate-limit";
import { checkPublicLookup, VERIFY_LOOKUP_RULES, DIRECTORY_RULES } from "@/lib/verify-lookup";

const ROOT = join(__dirname, "..");
const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
const savedEnv: Record<string, string | undefined> = {};

/** Counts the fake database returns, keyed by the stored bucket name. */
let counts: Record<string, number> = {};

function configure(): void {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  configure();
  __resetDurableRateLimit();
  __resetRateLimitStore();
  counts = {};
  rpc.mockReset();
  rpc.mockImplementation(async (_fn, args) => ({ data: counts[args.p_bucket] ?? 1, error: null }));
  createClient.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("rateLimitKey (what is stored instead of the IP address)", () => {
  it("is the SHA-256 hex digest of bucket + caller", () => {
    const key = rateLimitKey("contact", "203.0.113.7");
    expect(key).toBe(createHash("sha256").update("contact\n203.0.113.7").digest("hex"));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never contains the IP address or user id", () => {
    expect(rateLimitKey("contact", "203.0.113.7")).not.toContain("203.0.113.7");
    const user = "0b9c2f6e-1111-4222-8333-444455556666";
    expect(rateLimitKey("assistant", `user:${user}`)).not.toContain(user);
  });

  it("is stable, and differs per caller and per bucket", () => {
    expect(rateLimitKey("contact", "1.2.3.4")).toBe(rateLimitKey("contact", "1.2.3.4"));
    expect(rateLimitKey("contact", "1.2.3.4")).not.toBe(rateLimitKey("contact", "1.2.3.5"));
    expect(rateLimitKey("contact", "1.2.3.4")).not.toBe(rateLimitKey("verification", "1.2.3.4"));
    // The separator keeps shifted pairs apart.
    expect(rateLimitKey("ab", "c")).not.toBe(rateLimitKey("a", "bc"));
  });
});

describe("fixed-window maths (must match public.rate_limit_hit)", () => {
  const T = Date.UTC(2026, 11, 11, 10, 30, 42, 500); // 10:30:42.5 UTC

  it("converts rules to whole seconds and puts the length in the bucket name", () => {
    expect(windowSeconds(60_000)).toBe(60);
    expect(windowSeconds(24 * 60 * 60_000)).toBe(86_400);
    expect(windowBucket("contact", 60_000)).toBe("contact:60s");
    expect(windowBucket("contact", 3_600_000)).toBe("contact:3600s");
    // Two window lengths of one limiter never share a row series.
    expect(windowBucket("contact", 60_000)).not.toBe(windowBucket("contact", 3_600_000));
  });

  it("aligns windows to the clock: floor(epoch / window) * window", () => {
    expect(windowStartMs(T, 60_000)).toBe(Date.UTC(2026, 11, 11, 10, 30, 0));
    expect(windowStartMs(T, 3_600_000)).toBe(Date.UTC(2026, 11, 11, 10, 0, 0));
    expect(windowStartMs(T, 86_400_000)).toBe(Date.UTC(2026, 11, 11, 0, 0, 0));
    // The first instant of a window belongs to that window.
    expect(windowStartMs(Date.UTC(2026, 11, 11, 10, 31, 0), 60_000)).toBe(Date.UTC(2026, 11, 11, 10, 31, 0));
  });

  it("retry-after is the time left in the window, rounded up, never 0", () => {
    expect(secondsUntilWindowEnds(T, 60_000)).toBe(18); // 17.5 s left
    expect(secondsUntilWindowEnds(T, 3_600_000)).toBe(29 * 60 + 18);
    expect(secondsUntilWindowEnds(Date.UTC(2026, 11, 11, 10, 30, 59, 999), 60_000)).toBe(1);
    expect(secondsUntilWindowEnds(Date.UTC(2026, 11, 11, 10, 31, 0, 0), 60_000)).toBe(60);
  });

  it("decide: a count equal to the limit is allowed, one more is refused", () => {
    expect(decide([5, 20], DEFAULT_RULES, T)).toEqual({ ok: true, retryAfter: 0, exceededRule: -1 });
    expect(decide([6, 6], DEFAULT_RULES, T)).toEqual({ ok: false, retryAfter: 18, exceededRule: 0 });
    expect(decide([1, 21], DEFAULT_RULES, T)).toEqual({ ok: false, retryAfter: 29 * 60 + 18, exceededRule: 1 });
    // Both exceeded: the first rule is the one reported.
    expect(decide([6, 21], DEFAULT_RULES, T).exceededRule).toBe(0);
  });
});

describe("durableRateLimit — database path", () => {
  it("calls rate_limit_hit once per rule with the hashed key and the service-role client", async () => {
    const result = await durableRateLimit("contact", "203.0.113.7", DEFAULT_RULES);

    expect(result).toEqual({ ok: true, retryAfter: 0, exceededRule: -1 });
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient.mock.calls[0].slice(0, 2)).toEqual(["http://127.0.0.1:1", "service-key"]);
    expect(rpc).toHaveBeenCalledTimes(2);
    const key = rateLimitKey("contact", "203.0.113.7");
    expect(rpc).toHaveBeenCalledWith("rate_limit_hit", { p_bucket: "contact:60s", p_key: key, p_window_seconds: 60 });
    expect(rpc).toHaveBeenCalledWith("rate_limit_hit", { p_bucket: "contact:3600s", p_key: key, p_window_seconds: 3600 });
    // The raw IP address is in no argument sent to the database.
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("203.0.113.7");
  });

  it("reuses one client across requests", async () => {
    await durableRateLimit("contact", "1.1.1.1", DEFAULT_RULES);
    await durableRateLimit("contact", "2.2.2.2", DEFAULT_RULES);
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it("refuses when the shared count is over a limit, even though this instance saw one request", async () => {
    counts = { "contact:60s": 6, "contact:3600s": 6 };
    const result = await durableRateLimit("contact", "203.0.113.7", DEFAULT_RULES);
    expect(result?.ok).toBe(false);
    expect(result?.exceededRule).toBe(0);
    expect(result?.retryAfter).toBeGreaterThanOrEqual(1);
    expect(result?.retryAfter).toBeLessThanOrEqual(60);
  });
});

describe("durableRateLimit — fails open (null = no answer, caller uses in-memory)", () => {
  it("without the service-role key: no client, no call", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("without the Supabase URL: no client, no call", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("when the function is missing (067 not applied): null, then no database call during the cool-off", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 10, 0, 0) });
    rpc.mockResolvedValue({
      data: null,
      error: { message: "Could not find the function public.rate_limit_hit in the schema cache" },
    });

    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
    const callsAfterFailure = rpc.mock.calls.length;
    expect(callsAfterFailure).toBe(2);

    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
    expect(rpc.mock.calls.length).toBe(callsAfterFailure);

    // After the cool-off the database is tried again, and works once 067 is in.
    vi.advanceTimersByTime(ERROR_COOLDOWN_MS + 1);
    rpc.mockResolvedValue({ data: 1, error: null });
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toEqual({
      ok: true,
      retryAfter: 0,
      exceededRule: -1,
    });
  });

  it("when the call throws (network down): null", async () => {
    rpc.mockRejectedValue(new Error("fetch failed"));
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
  });

  it("when the call throws synchronously: null", async () => {
    rpc.mockImplementation(() => {
      throw new Error("client exploded");
    });
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
  });

  it("when the database returns something that is not a count: null", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
  });

  it("when the answer takes longer than the timeout: null after ~300 ms, then a short cool-off", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 10, 0, 0) });
    rpc.mockImplementation(() => new Promise(() => {})); // never answers

    let settled: unknown = "pending";
    const pending = durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(DURABLE_TIMEOUT_MS - 1);
    expect(settled).toBe("pending");
    await vi.advanceTimersByTimeAsync(2);
    await pending;
    expect(settled).toBeNull();

    // During the cool-off the database is not asked at all (no 300 ms wait per request).
    const calls = rpc.mock.calls.length;
    expect(await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES)).toBeNull();
    expect(rpc.mock.calls.length).toBe(calls);

    vi.advanceTimersByTime(TIMEOUT_COOLDOWN_MS + 1);
    rpc.mockImplementation(async () => ({ data: 1, error: null }));
    expect((await durableRateLimit("contact", "1.2.3.4", DEFAULT_RULES))?.ok).toBe(true);
  });

  it("with a window the database would refuse (under 1 s or over a day): null, no call", async () => {
    expect(await durableRateLimit("x", "1.2.3.4", [{ limit: 1, windowMs: 100 }])).toBeNull();
    expect(await durableRateLimit("x", "1.2.3.4", [{ limit: 1, windowMs: 2 * 86_400_000 }])).toBeNull();
    expect(await durableRateLimit("x", "1.2.3.4", [])).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("public limiter (contact / verification / verify / directory) on top of the durable layer", () => {
  it("keeps the same limits", () => {
    expect(DEFAULT_RULES).toEqual([
      { limit: 5, windowMs: 60_000 },
      { limit: 20, windowMs: 3_600_000 },
    ]);
    expect(VERIFY_LOOKUP_RULES).toEqual([
      { limit: 20, windowMs: 60_000 },
      { limit: 200, windowMs: 3_600_000 },
    ]);
    expect(DIRECTORY_RULES).toEqual([
      { limit: 40, windowMs: 60_000 },
      { limit: 400, windowMs: 3_600_000 },
    ]);
  });

  it("allows while both layers allow", async () => {
    expect(await checkPublic("contact", "1.2.3.4")).toEqual({ ok: true, retryAfter: 0 });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("refuses on the shared count although this instance has seen only one request", async () => {
    counts = { "contact:60s": 6 };
    const result = await checkPublic("contact", "1.2.3.4");
    expect(result.ok).toBe(false);
    expect(result.retryAfter).toBeGreaterThanOrEqual(1);
    expect(result.retryAfter).toBeLessThanOrEqual(60);
    // Same shape the routes turn into 429 + Retry-After: nothing extra.
    expect(Object.keys(result).sort()).toEqual(["ok", "retryAfter"]);
  });

  it("the in-memory gate runs first: a flood it refuses never reaches the database", async () => {
    for (let i = 0; i < 5; i++) expect((await checkPublic("contact", "9.9.9.9")).ok).toBe(true);
    const calls = rpc.mock.calls.length;
    expect(calls).toBe(10);
    for (let i = 0; i < 50; i++) expect((await checkPublic("contact", "9.9.9.9")).ok).toBe(false);
    expect(rpc.mock.calls.length).toBe(calls);
  });

  it("falls back to the in-memory limiter when the database errors (never blocks because of it)", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "function not found" } });
    for (let i = 0; i < 5; i++) expect((await checkPublic("contact", "7.7.7.7")).ok).toBe(true);
    const blocked = await checkPublic("contact", "7.7.7.7");
    expect(blocked.ok).toBe(false); // the in-memory limit still applies
    expect(blocked.retryAfter).toBeGreaterThan(0);
  });

  it("falls back to the in-memory limiter without a service-role key", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    for (let i = 0; i < 5; i++) expect((await checkPublic("contact", "6.6.6.6")).ok).toBe(true);
    expect((await checkPublic("contact", "6.6.6.6")).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("falls back to the in-memory limiter when the database hangs", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 10, 0, 0) });
    rpc.mockImplementation(() => new Promise(() => {}));
    const first = checkPublic("contact", "5.5.5.5");
    await vi.advanceTimersByTimeAsync(DURABLE_TIMEOUT_MS + 1);
    expect(await first).toEqual({ ok: true, retryAfter: 0 });
  });

  it("the synchronous in-memory check is unchanged", () => {
    for (let i = 0; i < 5; i++) expect(checkRateLimitInMemory("contact", "4.4.4.4").ok).toBe(true);
    expect(checkRateLimitInMemory("contact", "4.4.4.4").ok).toBe(false);
  });

  it("checkPublicLookup uses its own bucket and rules, per IP", async () => {
    const h = { get: (k: string) => (k === "x-forwarded-for" ? "3.3.3.3, 10.0.0.1" : null) };
    expect((await checkPublicLookup("verify-lookup", h)).ok).toBe(true);
    expect((await checkPublicLookup("directory", h)).ok).toBe(true);
    const buckets = rpc.mock.calls.map((c) => c[1].p_bucket).sort();
    expect(buckets).toEqual(["directory:3600s", "directory:60s", "verify-lookup:3600s", "verify-lookup:60s"]);
    expect(rpc.mock.calls[0][1].p_key).toBe(rateLimitKey("verify-lookup", "3.3.3.3"));

    counts = { "verify-lookup:3600s": 201 };
    expect((await checkPublicLookup("verify-lookup", h)).ok).toBe(false);
    expect((await checkPublicLookup("directory", h)).ok).toBe(true);
  });
});

describe("assistant limiter on top of the durable layer", () => {
  it("counts public callers by IP and signed-in callers by user id, 12 a minute and 200 a day", async () => {
    expect(await checkAssistant("ip:1.2.3.4")).toEqual({ ok: true, retryAfter: 0 });
    expect(await checkAssistant("user:abc")).toEqual({ ok: true, retryAfter: 0 });
    expect(rpc.mock.calls.map((c) => c[1])).toEqual([
      { p_bucket: "assistant:60s", p_key: rateLimitKey("assistant", "ip:1.2.3.4"), p_window_seconds: 60 },
      { p_bucket: "assistant:86400s", p_key: rateLimitKey("assistant", "ip:1.2.3.4"), p_window_seconds: 86_400 },
      { p_bucket: "assistant:60s", p_key: rateLimitKey("assistant", "user:abc"), p_window_seconds: 60 },
      { p_bucket: "assistant:86400s", p_key: rateLimitKey("assistant", "user:abc"), p_window_seconds: 86_400 },
    ]);

    counts = { "assistant:60s": 12, "assistant:86400s": 200 };
    expect((await checkAssistant(`ip:${Math.random()}`)).ok).toBe(true); // at the limit
    counts = { "assistant:60s": 13 };
    expect(await checkAssistant(`ip:${Math.random()}`)).toMatchObject({ ok: false, reason: "per_minute" });
    counts = { "assistant:86400s": 201 };
    const day = await checkAssistant(`ip:${Math.random()}`);
    expect(day).toMatchObject({ ok: false, reason: "per_day" });
    expect(day.retryAfter).toBeGreaterThanOrEqual(1);
    expect(day.retryAfter).toBeLessThanOrEqual(86_400);
  });

  it("falls back to the in-memory limiter when the database errors", async () => {
    rpc.mockRejectedValue(new Error("fetch failed"));
    const key = `ip:${Math.random()}`;
    for (let i = 0; i < 12; i++) expect((await checkAssistant(key)).ok).toBe(true);
    expect(await checkAssistant(key)).toMatchObject({ ok: false, reason: "per_minute" });
  });

  it("a flood the in-memory gate refuses never reaches the database", async () => {
    const key = `ip:${Math.random()}`;
    for (let i = 0; i < 12; i++) await checkAssistant(key);
    const calls = rpc.mock.calls.length;
    for (let i = 0; i < 20; i++) expect((await checkAssistant(key)).ok).toBe(false);
    expect(rpc.mock.calls.length).toBe(calls);
  });
});

describe("purgeRateLimitHits", () => {
  it("calls rate_limit_purge and returns the number of rows deleted", async () => {
    const client = { rpc: vi.fn(async () => ({ data: 42, error: null })) };
    expect(await purgeRateLimitHits(client)).toBe(42);
    expect(client.rpc).toHaveBeenCalledWith("rate_limit_purge");
  });

  it("returns null instead of throwing when the purge cannot run", async () => {
    expect(await purgeRateLimitHits({ rpc: async () => ({ data: null, error: { message: "no function" } }) })).toBeNull();
    expect(
      await purgeRateLimitHits({
        rpc: async () => {
          throw new Error("down");
        },
      }),
    ).toBeNull();
    expect(await purgeRateLimitHits({})).toBeNull();
  });
});

// The limiters used to be synchronous. `!checkRateLimit(...).ok` on a Promise is
// always true (every request refused) and `if (!rl.ok)` on a Promise never
// fires (no limit at all) — so every call in src/ must be awaited.
describe("every call site awaits the limiter", () => {
  const SRC = join(ROOT, "src");
  const DEFINED_IN = new Set([
    "src/lib/public-rate-limit.ts",
    "src/lib/assistant/rate-limit.ts",
    "src/lib/verify-lookup.ts",
    "src/lib/durable-rate-limit.ts",
  ]);
  const ASYNC_CALL = /\b(checkRateLimit|checkPublicLookup|durableRateLimit|purgeRateLimitHits)\s*\(/g;

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }

  function calls(file: string): { awaited: boolean; text: string }[] {
    const source = readFileSync(file, "utf8");
    const found: { awaited: boolean; text: string }[] = [];
    for (const match of Array.from(source.matchAll(ASYNC_CALL))) {
      const before = source.slice(Math.max(0, match.index! - 40), match.index!);
      const line = source.slice(source.lastIndexOf("\n", match.index!) + 1, source.indexOf("\n", match.index!));
      if (/^\s*(\/\/|\*)/.test(line)) continue; // a comment
      found.push({ awaited: /(\bawait|\breturn)\s*\(?\s*$/.test(before), text: line.trim() });
    }
    return found;
  }

  const callSites = walk(SRC)
    .map((file) => ({ file: relative(ROOT, file).split("\\").join("/"), found: calls(file) }))
    .filter((f) => f.found.length > 0);

  it("finds the known call sites (so the scan cannot pass by finding nothing)", () => {
    const outside = callSites.filter((f) => !DEFINED_IN.has(f.file)).map((f) => f.file).sort();
    expect(outside).toEqual([
      "src/app/(site)/directory/page.tsx",
      "src/app/(site)/verify/page.tsx",
      "src/app/api/assistant/route.ts",
      "src/app/api/contact/route.ts",
      "src/app/api/cron/reminders/route.ts",
      "src/app/api/verification/route.ts",
    ]);
    const assistant = callSites.find((f) => f.file === "src/app/api/assistant/route.ts");
    expect(assistant?.found).toHaveLength(2); // public (IP) and signed-in (user id)
  });

  it("awaits (or returns) every call", () => {
    const missing = callSites.flatMap((f) =>
      f.found.filter((c) => !c.awaited && !/^export (async )?function /.test(c.text)).map((c) => `${f.file}: ${c.text}`),
    );
    expect(missing).toEqual([]);
  });

  it("the limiter entry points are declared async", () => {
    const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
    expect(read("src/lib/public-rate-limit.ts")).toMatch(/export async function checkRateLimit\(/);
    expect(read("src/lib/assistant/rate-limit.ts")).toMatch(/export async function checkRateLimit\(/);
    expect(read("src/lib/verify-lookup.ts")).toMatch(/export async function checkPublicLookup\(/);
  });

  it("the pages negate the awaited result, not the promise", () => {
    const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
    expect(read("src/app/(site)/directory/page.tsx")).toContain('!(await checkPublicLookup("directory", headers())).ok');
    expect(read("src/app/(site)/verify/page.tsx")).toContain('!(await checkPublicLookup("verify-lookup", headers())).ok');
  });
});

describe("migration 067 (file checks only; behaviour is proven on a local PostgreSQL, docs/ship/07-migration-dry-run.md)", () => {
  const sql = readFileSync(join(ROOT, "supabase", "migrations", "067_rate_limit_hits.sql"), "utf8");
  const code = sql
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");

  it("creates the table with the composite primary key, RLS on and no policy", () => {
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS public\.rate_limit_hits \(/);
    expect(code).toMatch(/PRIMARY KEY \(bucket, key, window_start\)/);
    expect(code).toContain("ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;");
    expect(code).not.toMatch(/CREATE POLICY/);
    expect(code).toContain("REVOKE ALL ON TABLE public.rate_limit_hits FROM PUBLIC, anon, authenticated;");
  });

  it("counts in one atomic statement and both functions are SECURITY DEFINER with a pinned search_path", () => {
    expect(code).toMatch(/ON CONFLICT \(bucket, key, window_start\) DO UPDATE SET count = h\.count \+ 1\s+RETURNING h\.count INTO v_count;/);
    expect(code.match(/LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS \$\$/g)).toHaveLength(2);
    expect(code).toContain("floor(extract(epoch FROM clock_timestamp()) / p_window_seconds) * p_window_seconds");
  });

  it("lets only service_role execute the functions", () => {
    expect(code).toContain("REVOKE ALL ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;");
    expect(code).toMatch(/REVOKE ALL ON FUNCTION public\.rate_limit_purge\(\)\s+FROM PUBLIC, anon, authenticated;/);
    expect(code).toContain("GRANT EXECUTE ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) TO service_role;");
    expect(code).toMatch(/GRANT EXECUTE ON FUNCTION public\.rate_limit_purge\(\)\s+TO service_role;/);
    expect(code).not.toMatch(/GRANT[^;]*\b(anon|authenticated|PUBLIC)\b/);
  });

  it("does not schedule anything with pg_cron (047 retired it; the Vercel cron calls the purge)", () => {
    expect(code).not.toMatch(/cron\./);
    expect(readFileSync(join(ROOT, "src/app/api/cron/reminders/route.ts"), "utf8")).toContain("purgeRateLimitHits(admin)");
  });
});
