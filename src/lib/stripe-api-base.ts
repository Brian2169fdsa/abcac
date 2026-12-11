// Optional redirection of the Stripe SDK to a LOCAL stand-in (scripts/local-stack/stripe-stub)
// so the payment flow can be tested end to end without contacting Stripe.
//
// SAFETY RULE — the override is honoured only when ALL of these hold; in every
// other case it is ignored and the SDK talks to api.stripe.com as usual:
//
//   1. the secret key is a Stripe TEST secret key (starts with "sk_test_");
//   2. the URL parses, is http(s), and its host is exactly 127.0.0.1 or localhost
//      (no user:password@, no path, query or fragment);
//   3. the app is not running on Vercel (a deployment has no local stand-in).
//
// A misconfigured production (live key, or any non-local address) can therefore
// never send its Stripe key anywhere but Stripe.

export interface StripeApiBase {
  host: string;
  port: number;
  protocol: "http" | "https";
}

/** Hosts a stand-in may live on. Compared against URL.hostname exactly. */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function resolveStripeApiBase(
  rawUrl: string | undefined | null,
  secretKey: string | undefined | null,
  env: Record<string, string | undefined> = process.env,
): StripeApiBase | null {
  if (typeof rawUrl !== "string" || typeof secretKey !== "string") return null;
  // Exact value only: surrounding whitespace or control characters mean a
  // mangled setting, and a mangled setting is never trusted.
  if (!rawUrl || rawUrl !== rawUrl.trim() || /[\u0000- \u007f\\]/.test(rawUrl)) return null;
  if (!secretKey.startsWith("sk_test_")) return null;
  if (env.VERCEL || env.VERCEL_ENV) return null;

  // The literal spelling is required too: nothing that merely normalises to a
  // local address (127.1, 0x7f.0.0.1, a decimal IP) is accepted.
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/?$/i.test(rawUrl)) return null;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!LOCAL_HOSTS.has(url.hostname)) return null;
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) return null;

  const protocol = url.protocol === "https:" ? "https" : "http";
  const port = url.port ? Number(url.port) : protocol === "https" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: url.hostname, port, protocol };
}
