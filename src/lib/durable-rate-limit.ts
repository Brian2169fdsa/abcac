// ABCAC — durable (cross-instance) rate limiting, shared by the public limiter
// (src/lib/public-rate-limit.ts) and the assistant limiter
// (src/lib/assistant/rate-limit.ts).
//
// The counters live in Postgres (migration 067): public.rate_limit_hit() does
// one atomic INSERT … ON CONFLICT DO UPDATE per request and returns the new
// count for the current fixed window, so every Vercel instance counts against
// the same number.
//
// FAILS OPEN. This module never blocks a request because the database is
// unavailable. `durableRateLimit` resolves to `null` ("no answer") when
//   * the service-role key or the Supabase URL is not configured,
//   * the function is missing (migration 067 not applied yet) or errors,
//   * the answer takes longer than DURABLE_TIMEOUT_MS,
// and the caller then goes by its in-memory limiter alone. It never throws.
//
// PRIVACY. The stored key is a SHA-256 hash of bucket + caller (IP address or
// user id). The raw IP address is never sent to or stored in the database.
// (An IPv4 address has few enough values that a hash of one can be reversed
// by trying them all; the table is service-role only and rows are deleted
// within two days.)

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export interface DurableRule {
  /** Max requests permitted within the window. */
  limit: number;
  /** Window length in milliseconds (whole seconds, at most one day). */
  windowMs: number;
}

export interface DurableResult {
  /** False when one of the rules is exceeded. */
  ok: boolean;
  /** Seconds until the exceeded window ends (0 when ok). */
  retryAfter: number;
  /** Index (in the rules passed in) of the first exceeded rule, -1 when ok. */
  exceededRule: number;
}

/** How long a request may wait for the database before falling back. */
export const DURABLE_TIMEOUT_MS = 300;
/** After an error, skip the database for this long (in-memory only). */
export const ERROR_COOLDOWN_MS = 30_000;
/** After a timeout, skip the database for this long (in-memory only). */
export const TIMEOUT_COOLDOWN_MS = 5_000;

/** The longest window public.rate_limit_hit() accepts. */
const MAX_WINDOW_SECONDS = 86_400;

/**
 * The value stored in rate_limit_hits.key: SHA-256 (hex) of bucket + caller.
 * The separator keeps ("ab", "c") and ("a", "bc") apart.
 */
export function rateLimitKey(bucket: string, subject: string): string {
  return createHash("sha256").update(`${bucket}\n${subject}`).digest("hex");
}

/** Whole seconds in a window. */
export function windowSeconds(windowMs: number): number {
  return Math.round(windowMs / 1000);
}

/**
 * The bucket name stored for one rule. The window length is part of the name
 * because the database keeps one series of windows per (bucket, key): two
 * window lengths under one name would collide and purge each other.
 */
export function windowBucket(bucket: string, windowMs: number): string {
  return `${bucket}:${windowSeconds(windowMs)}s`;
}

/** Start (epoch ms) of the fixed window `nowMs` falls in. Same maths as 067. */
export function windowStartMs(nowMs: number, windowMs: number): number {
  return Math.floor(nowMs / windowMs) * windowMs;
}

/** Seconds from `nowMs` until its fixed window ends; at least 1. */
export function secondsUntilWindowEnds(nowMs: number, windowMs: number): number {
  const endsAt = windowStartMs(nowMs, windowMs) + windowMs;
  return Math.max(1, Math.ceil((endsAt - nowMs) / 1000));
}

/** Turn the counts the database returned into a decision. */
export function decide(counts: number[], rules: DurableRule[], nowMs: number): DurableResult {
  for (let i = 0; i < rules.length; i++) {
    if (counts[i] > rules[i].limit) {
      return {
        ok: false,
        retryAfter: secondsUntilWindowEnds(nowMs, rules[i].windowMs),
        exceededRule: i,
      };
    }
  }
  return { ok: true, retryAfter: 0, exceededRule: -1 };
}

// ── database access ─────────────────────────────────────────────────────────

interface RpcResult {
  data: unknown;
  error: { message?: string } | null;
}
interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult>;
}

let cachedClient: RpcClient | null = null;
let cachedFor = "";

/**
 * Service-role client, created once per instance. Null when not configured.
 * Built here (not via src/lib/supabase/server.ts) so the limiter stays free of
 * next/headers and can be imported from plain library code.
 */
function serviceClient(): RpcClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !serviceKey) return null;
  const signature = `${url}\n${serviceKey}`;
  if (!cachedClient || cachedFor !== signature) {
    cachedClient = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      // A counter must never be answered from Next's fetch cache.
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
    }) as unknown as RpcClient;
    cachedFor = signature;
  }
  return cachedClient;
}

/** Epoch ms until which the database is skipped (after an error / timeout). */
let skipUntil = 0;
let warned = false;

function backOff(ms: number, why: string): void {
  skipUntil = Date.now() + ms;
  if (!warned) {
    warned = true;
    console.warn(`[rate-limit] durable limiter unavailable (${why}); using in-memory limits.`);
  }
}

async function hitAll(
  client: RpcClient,
  bucket: string,
  key: string,
  rules: DurableRule[],
): Promise<number[]> {
  return Promise.all(
    rules.map(async (rule) => {
      const { data, error } = await client.rpc("rate_limit_hit", {
        p_bucket: windowBucket(bucket, rule.windowMs),
        p_key: key,
        p_window_seconds: windowSeconds(rule.windowMs),
      });
      if (error) throw new Error(error.message || "rate_limit_hit failed");
      if (typeof data !== "number" || !Number.isFinite(data)) {
        throw new Error("rate_limit_hit returned no count");
      }
      return data;
    }),
  );
}

/**
 * Count one request for `subject` (an IP address or a user id) in `bucket`
 * against every rule, in the database.
 *
 * Resolves to the decision, or to `null` when the database gave no answer in
 * time — the caller must then rely on its in-memory limiter. Never throws.
 */
export async function durableRateLimit(
  bucket: string,
  subject: string,
  rules: DurableRule[],
): Promise<DurableResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (rules.length === 0) return null;
    if (rules.some((r) => windowSeconds(r.windowMs) < 1 || windowSeconds(r.windowMs) > MAX_WINDOW_SECONDS)) {
      return null;
    }
    if (Date.now() < skipUntil) return null;
    const client = serviceClient();
    if (!client) return null;

    const key = rateLimitKey(bucket, subject);
    // Not aborted on timeout: the hit is still counted, and a slow first
    // connection still gets established for the next request.
    const work: Promise<number[] | null> = hitAll(client, bucket, key, rules).catch((err) => {
      backOff(ERROR_COOLDOWN_MS, err instanceof Error ? err.message : "error");
      return null;
    });
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), DURABLE_TIMEOUT_MS);
    });

    const outcome = await Promise.race([work, timeout]);
    if (outcome === "timeout") {
      backOff(TIMEOUT_COOLDOWN_MS, `no answer within ${DURABLE_TIMEOUT_MS} ms`);
      return null;
    }
    if (!outcome) return null;
    return decide(outcome, rules, Date.now());
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Delete expired counter rows (public.rate_limit_purge()). Called once a day
 * from the reminders cron route. Returns how many rows were deleted, or null
 * when the purge could not run (never throws — a failed purge must not fail
 * the cron run).
 */
export async function purgeRateLimitHits(client: unknown): Promise<number | null> {
  try {
    const { data, error } = await (client as RpcClient).rpc("rate_limit_purge");
    if (error || typeof data !== "number") return null;
    return data;
  } catch {
    return null;
  }
}

/** Test-only: forget the cached client, the cool-off and the one-time warning. */
export function __resetDurableRateLimit(): void {
  cachedClient = null;
  cachedFor = "";
  skipUntil = 0;
  warned = false;
}
