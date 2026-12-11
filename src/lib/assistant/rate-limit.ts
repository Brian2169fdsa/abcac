/**
 * WP-D — Rate limiting + spend/length guardrails for /api/assistant.
 *
 * Two layers:
 *  1. In memory (module scope, per serverless instance; resets on cold start).
 *     The first, free gate: a flood against one instance is refused here and
 *     never reaches the database.
 *  2. Durable (src/lib/durable-rate-limit.ts, migration 067): one atomic
 *     counter per caller hash and window in Postgres, shared by every
 *     instance. Fails open: without the service-role key, before 067 is
 *     applied, on an error or after ~300 ms without an answer, the in-memory
 *     result alone decides.
 *
 * Applies to ALL surfaces (public/member/admin):
 *  - Per-caller rate limit: N requests / minute (key = IP for public, user id for
 *    authed).
 *  - Soft daily cap: M requests / day per caller.
 *  - Spend/length guardrails (see consts below): cap conversation turns and
 *    reject overly long inputs so a single request can't run up the bill. The
 *    per-request token ceiling is enforced separately by ASSISTANT_MAX_TOKENS.
 */

import { durableRateLimit, type DurableRule } from "@/lib/durable-rate-limit";

/** Requests allowed per caller per minute. */
const PER_MINUTE_LIMIT = 12;
/** Soft cap: requests allowed per caller per day. */
const PER_DAY_LIMIT = 200;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The same two limits for the durable layer, in the order they are reported. */
const DURABLE_RULES: DurableRule[] = [
  { limit: PER_MINUTE_LIMIT, windowMs: MINUTE_MS },
  { limit: PER_DAY_LIMIT, windowMs: DAY_MS },
];
const DURABLE_REASONS = ["per_minute", "per_day"] as const;

/** Max number of sanitized history messages the route will accept. */
export const MAX_MESSAGES = 40;
/** Max characters in a single message turn. */
export const MAX_MESSAGE_CHARS = 8_000;
/** Max total characters across the whole conversation we'll send upstream. */
export const MAX_TOTAL_CHARS = 24_000;

interface Window {
  count: number;
  resetAt: number;
}

interface CallerState {
  minute: Window;
  day: Window;
}

const buckets = new Map<string, CallerState>();

/** Periodically drop fully-expired callers so the map can't grow unbounded. */
function sweep(now: number): void {
  if (buckets.size < 5_000) return;
  const expired: string[] = [];
  buckets.forEach((state, key) => {
    if (state.day.resetAt <= now && state.minute.resetAt <= now) {
      expired.push(key);
    }
  });
  for (const key of expired) buckets.delete(key);
}

function bumpWindow(win: Window | undefined, now: number, span: number): Window {
  if (!win || win.resetAt <= now) {
    return { count: 1, resetAt: now + span };
  }
  return { count: win.count + 1, resetAt: win.resetAt };
}

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the caller may retry (only meaningful when !ok). */
  retryAfter: number;
  reason?: "per_minute" | "per_day";
}

/**
 * In-memory layer only: record one request for `key` and decide whether it is
 * allowed. Synchronous; per instance.
 */
export function checkRateLimitInMemory(key: string): RateLimitResult {
  const now = Date.now();
  sweep(now);

  const prev = buckets.get(key);
  const minute = bumpWindow(prev?.minute, now, MINUTE_MS);
  const day = bumpWindow(prev?.day, now, DAY_MS);
  buckets.set(key, { minute, day });

  if (minute.count > PER_MINUTE_LIMIT) {
    return {
      ok: false,
      retryAfter: Math.max(1, Math.ceil((minute.resetAt - now) / 1000)),
      reason: "per_minute",
    };
  }
  if (day.count > PER_DAY_LIMIT) {
    return {
      ok: false,
      retryAfter: Math.max(1, Math.ceil((day.resetAt - now) / 1000)),
      reason: "per_day",
    };
  }
  return { ok: true, retryAfter: 0 };
}

/**
 * Record one request for `key` (`ip:<address>` for public callers,
 * `user:<id>` for signed-in ones) and decide whether it is allowed. Call
 * exactly once per inbound request, BEFORE doing expensive work, and ALWAYS
 * `await` it.
 *
 * The in-memory layer runs first; only a request it allows is counted in the
 * database. When the database gives no answer the in-memory result stands.
 */
export async function checkRateLimit(key: string): Promise<RateLimitResult> {
  const local = checkRateLimitInMemory(key);
  if (!local.ok) return local;
  const durable = await durableRateLimit("assistant", key, DURABLE_RULES);
  if (durable && !durable.ok) {
    return {
      ok: false,
      retryAfter: durable.retryAfter,
      reason: DURABLE_REASONS[durable.exceededRule] ?? "per_minute",
    };
  }
  return local;
}

/** Best-effort client IP from common proxy headers (Vercel sets x-forwarded-for). */
export function callerIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return (
    req.headers.get("x-real-ip") ||
    req.headers.get("cf-connecting-ip") ||
    "unknown"
  );
}

export interface LengthCheck {
  ok: boolean;
  error?: string;
}

/**
 * Spend guardrail: reject conversations that are too long (too many turns or too
 * much text) so a single call can't balloon the input bill. Returns ok=false
 * with a user-facing message → the route should answer 400.
 */
export function checkConversationLength(
  messages: Array<{ content: unknown }>,
): LengthCheck {
  if (messages.length > MAX_MESSAGES) {
    return {
      ok: false,
      error: `This conversation is too long (max ${MAX_MESSAGES} messages). Please start a new chat.`,
    };
  }
  let total = 0;
  for (const m of messages) {
    const text = typeof m.content === "string" ? m.content : "";
    if (text.length > MAX_MESSAGE_CHARS) {
      return {
        ok: false,
        error: `That message is too long (max ${MAX_MESSAGE_CHARS} characters). Please shorten it.`,
      };
    }
    total += text.length;
  }
  if (total > MAX_TOTAL_CHARS) {
    return {
      ok: false,
      error: "This conversation has grown too large. Please start a new chat.",
    };
  }
  return { ok: true };
}
