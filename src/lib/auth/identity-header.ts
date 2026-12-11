// Trusted identity headers forwarded by the middleware (src/middleware.ts) to
// Server Components / Server Actions. EDGE-SAFE: this module is imported by the
// middleware, so it uses WebCrypto only (no node:crypto).
//
// `x-user-id` alone is NOT proof of identity: any HTTP client can send it. The
// middleware therefore (a) deletes both headers from every incoming request and
// (b) when it has validated a session, sets `x-user-id` together with
// `x-user-id-sig` = HMAC-SHA256(server secret, user id). Readers
// (src/lib/auth/current-user.ts) accept the id only when the signature
// verifies, so a header that reaches a handler WITHOUT passing through the
// middleware (a matcher gap, a rewrite, a future refactor) is ignored instead
// of impersonating a member.

export const USER_ID_HEADER = "x-user-id";
export const USER_ID_SIG_HEADER = "x-user-id-sig";

/** Every header the middleware owns. All are stripped from incoming requests. */
export const IDENTITY_HEADERS = [USER_ID_HEADER, USER_ID_SIG_HEADER] as const;

/**
 * Server-only key for the signature. A dedicated IDENTITY_HEADER_SECRET wins;
 * otherwise the service-role key (always present server-side, never shipped to
 * the browser) is used as HMAC key material. Null when neither is configured —
 * the header is then never trusted and readers fall back to getUser().
 */
export function identityHeaderSecret(): string | null {
  return process.env.IDENTITY_HEADER_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || null;
}

/** The exact bytes that are signed (versioned + domain-separated). */
export function identityMessage(userId: string): string {
  return `abcac:x-user-id:v1:${userId}`;
}

/** Hex HMAC-SHA256 of the user id, or null when no secret is configured. */
export async function signUserId(userId: string): Promise<string | null> {
  const secret = identityHeaderSecret();
  if (!secret || !userId) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(identityMessage(userId)));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
