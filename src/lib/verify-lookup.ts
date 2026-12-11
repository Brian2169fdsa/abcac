// ABCAC — pure helpers for the public /verify instant-lookup page.
//
// These are deliberately framework-free (no Supabase, no React) so the server
// page stays thin and the parsing / decision logic is unit-testable.

import { isSearchableName, type PublicCredential } from "@/lib/directory";
import { checkRateLimit, type RateLimitResult, type RateLimitRule } from "@/lib/public-rate-limit";

/** Raw Next.js searchParams for the /verify page (plain object in Next 14.2). */
export type VerifySearchParams = Record<string, string | string[] | undefined>;

/** Parsed + cleaned lookup inputs. */
export interface VerifyQuery {
  /** Trimmed cert number, or "" when absent/blank. */
  cert: string;
  /** Trimmed name, or "" when absent/blank. */
  name: string;
  /** Optional credential type narrowing a cert-number lookup (QR links carry it). */
  type: string;
}

/** Coerce a possibly-array search param to a single trimmed string. */
export function firstParam(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return (v[0] ?? "").trim();
  return (v ?? "").trim();
}

/** Pull the cert + name inputs out of raw searchParams. */
export function parseVerifyParams(params: VerifySearchParams): VerifyQuery {
  return {
    cert: firstParam(params.cert),
    name: firstParam(params.name),
    type: firstParam(params.type).slice(0, 32),
  };
}

/**
 * What the page should render, given the (already parsed) query:
 * - "idle"        — nothing searched yet (show just the form + intro)
 * - "cert"        — a cert number was provided; show the verify result card
 * - "name"        — only a name was provided; show the search results list
 *
 * A cert number always wins over a name (exact verification is the headline use).
 */
export type VerifyMode = "idle" | "cert" | "name" | "name-too-short";

export function decideMode(q: Pick<VerifyQuery, "cert" | "name">): VerifyMode {
  if (q.cert) return "cert";
  if (q.name) return isSearchableName(q.name) ? "name" : "name-too-short";
  return "idle";
}

// ── Abuse protection for the public lookups ──────────────────────────────────
// /verify and /directory are unauthenticated GET pages over the public register.
// They only ever return public fields, but a per-IP limit keeps the register
// from being scraped or the cert-number lookup from being brute-forced at speed.
// Same limiter as the public POST endpoints (in-memory gate, then the durable
// database counter; see public-rate-limit.ts).

/** /verify lookups: 20 a minute, 200 an hour per IP. */
export const VERIFY_LOOKUP_RULES: RateLimitRule[] = [
  { limit: 20, windowMs: 60_000 },
  { limit: 200, windowMs: 60 * 60_000 },
];

/** /directory pages: 40 a minute, 400 an hour per IP. */
export const DIRECTORY_RULES: RateLimitRule[] = [
  { limit: 40, windowMs: 60_000 },
  { limit: 400, windowMs: 60 * 60_000 },
];

/** Client IP from request headers (first x-forwarded-for hop, then x-real-ip). */
export function clientIpFromHeaders(h: { get(name: string): string | null }): string {
  const first = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || h.get("x-real-ip")?.trim() || "unknown";
}

/**
 * Consume one public-lookup unit for the caller's IP in the named bucket.
 * Async (the durable counter is in the database): callers must `await` it.
 */
export async function checkPublicLookup(
  bucket: "verify-lookup" | "directory",
  h: { get(name: string): string | null },
): Promise<RateLimitResult> {
  return checkRateLimit(bucket, clientIpFromHeaders(h), bucket === "directory" ? DIRECTORY_RULES : VERIFY_LOOKUP_RULES);
}

/**
 * Result kind for a cert lookup, given the credential row (or null) returned by
 * `lookupByCertNumber` and whether it's currently valid. Kept separate from the
 * DB call so it can be tested without a client.
 * - "verified-active"  — found + valid today (green check)
 * - "verified-lapsed"  — found but not currently valid (e.g. past expiration)
 * - "not-found"        — null lookup (unknown number OR opted-out — be careful!)
 */
export type CertResultKind = "verified-active" | "verified-lapsed" | "not-found";

export function certResultKind(
  cred: PublicCredential | null,
  valid: boolean,
): CertResultKind {
  if (!cred) return "not-found";
  return valid ? "verified-active" : "verified-lapsed";
}

/** Clamp the directory search limit to the same 1..100 bounds as the lib. */
export function clampLimit(raw: number | undefined, fallback = 10): number {
  const n = raw ?? fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), 1), 100);
}

/** Format an ISO date (yyyy-mm-dd) as "May 19, 2028"; em dash when missing/bad. */
export function formatCredDate(d: string | null): string {
  if (!d) return "—";
  // Parse as a plain calendar date (avoid TZ shifting yyyy-mm-dd back a day).
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  const date = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    : new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}
