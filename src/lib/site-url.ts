// The ONE place that decides which absolute URL goes into an email, a staff
// task or any other link that is read outside the browser session.
//
// Resolution order (first one that is set wins):
//   1. NEXT_PUBLIC_SITE_URL                — the owner's explicit choice.
//   2. VERCEL_PROJECT_PRODUCTION_URL       — set by Vercel on every deployment.
//   3. VERCEL_URL                          — the deployment's own host (previews).
//   4. http://localhost:3000               — local development only.
//
// No domain is written down here on purpose: which host is "production" is an
// owner decision made in the environment, never in code. Server actions that
// have the incoming request should keep using `requestOrigin()` for browser
// redirects; this helper is for links that leave the request (email, tasks).

const LOCAL_DEV_ORIGIN = "http://localhost:3000";

function normalizeOrigin(raw: string | undefined): string | null {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Keep a configured sub-path (rare), drop query/hash.
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Absolute origin of the site, without a trailing slash. */
export function siteOrigin(): string {
  return (
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) ??
    normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL) ??
    normalizeOrigin(process.env.VERCEL_URL) ??
    LOCAL_DEV_ORIGIN
  );
}

/**
 * Absolute URL for an internal path, e.g. `siteUrl("/account/invoices")`.
 * Anything that is not a plain internal path (another host, `//host`, a
 * backslash trick) resolves to the site root rather than leaving the site.
 */
export function siteUrl(path = "/"): string {
  const origin = siteOrigin();
  if (!path || path === "/") return origin;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return origin;
  return `${origin}${path}`;
}
