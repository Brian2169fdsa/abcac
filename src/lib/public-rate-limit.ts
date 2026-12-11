// Abuse protection for the PUBLIC, unauthenticated endpoints (/api/contact,
// /api/verification, the /verify and /directory lookups): a per-IP
// fixed-window limiter in two layers.
//
//  1. In memory (this file). Per serverless instance, resets on cold start.
//     It is the first, free gate: an obvious flood against one instance is
//     refused here and never reaches the database.
//  2. Durable (src/lib/durable-rate-limit.ts, migration 067). One atomic
//     counter per IP hash and window in Postgres, shared by every instance.
//
// The durable layer fails open: without the service-role key, before migration
// 067 is applied, on an error or when the database takes longer than ~300 ms,
// the in-memory answer alone decides. A request is never refused because the
// database is unavailable.

import { durableRateLimit } from "@/lib/durable-rate-limit";

export interface RateLimitRule {
  /** Max requests permitted within the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  /** Whether the request is allowed (false => should return 429). */
  ok: boolean;
  /** Seconds the caller should wait before retrying (for Retry-After). */
  retryAfter: number;
}

// Default limits: ~5/min and ~20/hour per IP. Both must pass.
export const DEFAULT_RULES: RateLimitRule[] = [
  { limit: 5, windowMs: 60_000 }, // 5 per minute
  { limit: 20, windowMs: 60 * 60_000 }, // 20 per hour
];

interface WindowState {
  count: number;
  resetAt: number; // epoch ms when the current window expires
}

// key = `${bucketName}:${ip}:${windowMs}` -> window state
const store = new Map<string, WindowState>();

// Opportunistic cleanup so the map does not grow unbounded under churn.
let lastSweep = 0;
function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  store.forEach((state, key) => {
    if (state.resetAt <= now) store.delete(key);
  });
}

/**
 * Extract the client IP from `x-forwarded-for`. Vercel/edge proxies prepend the
 * real client IP as the first entry. Falls back to a constant so the limiter
 * still applies (shared bucket) when no header is present.
 */
export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * In-memory layer only: check (and consume) one unit against the given rules
 * for an IP within a named bucket. Returns `ok: false` with a `retryAfter`
 * (seconds) when any rule is exceeded. Synchronous; per instance.
 */
export function checkRateLimitInMemory(
  bucket: string,
  ip: string,
  rules: RateLimitRule[] = DEFAULT_RULES,
): RateLimitResult {
  const now = Date.now();
  sweep(now);

  // Evaluate every rule first; only consume if all pass, so a request blocked by
  // the tighter window does not also burn the looser window's quota.
  const states: { key: string; state: WindowState }[] = [];
  for (const rule of rules) {
    const key = `${bucket}:${ip}:${rule.windowMs}`;
    let state = store.get(key);
    if (!state || state.resetAt <= now) {
      state = { count: 0, resetAt: now + rule.windowMs };
      store.set(key, state);
    }
    if (state.count >= rule.limit) {
      return { ok: false, retryAfter: Math.ceil((state.resetAt - now) / 1000) };
    }
    states.push({ key, state });
  }

  for (const { state } of states) state.count += 1;
  return { ok: true, retryAfter: 0 };
}

/**
 * Check (and consume) one unit against the given rules for an IP within a named
 * bucket. Returns `ok: false` with a `retryAfter` (seconds) when any rule is
 * exceeded. ALWAYS `await` it: an un-awaited call is a Promise, and
 * `!promise.ok` is always true.
 *
 * The in-memory layer runs first; only a request it allows is counted in the
 * database. When the database gives no answer the in-memory result stands.
 * (The database counts a request in every window even when one of them then
 * refuses it; the in-memory layer in front keeps that to a handful per
 * instance.)
 */
export async function checkRateLimit(
  bucket: string,
  ip: string,
  rules: RateLimitRule[] = DEFAULT_RULES,
): Promise<RateLimitResult> {
  const local = checkRateLimitInMemory(bucket, ip, rules);
  if (!local.ok) return local;
  const durable = await durableRateLimit(bucket, ip, rules);
  if (durable && !durable.ok) return { ok: false, retryAfter: durable.retryAfter };
  return local;
}

/** Test-only: clear all in-memory limiter state. */
export function __resetRateLimitStore() {
  store.clear();
  lastSweep = 0;
}
