import { describe, it, expect, vi, afterEach } from "vitest";
import { resolveStripeApiBase } from "@/lib/stripe-api-base";

const TEST_KEY = "sk_test_local_stub";
const NO_VERCEL = {};

describe("resolveStripeApiBase — the local Stripe stand-in override", () => {
  it("honours a 127.0.0.1 address with a test secret key", () => {
    expect(resolveStripeApiBase("http://127.0.0.1:4242", TEST_KEY, NO_VERCEL)).toEqual({ host: "127.0.0.1", port: 4242, protocol: "http" });
  });

  it("honours localhost, with or without a trailing slash, and defaults the port", () => {
    expect(resolveStripeApiBase("http://localhost:4242/", TEST_KEY, NO_VERCEL)).toEqual({ host: "localhost", port: 4242, protocol: "http" });
    expect(resolveStripeApiBase("http://localhost", TEST_KEY, NO_VERCEL)).toEqual({ host: "localhost", port: 80, protocol: "http" });
    expect(resolveStripeApiBase("https://localhost", TEST_KEY, NO_VERCEL)).toEqual({ host: "localhost", port: 443, protocol: "https" });
  });

  it("is ignored when no override is set", () => {
    expect(resolveStripeApiBase(undefined, TEST_KEY, NO_VERCEL)).toBeNull();
    expect(resolveStripeApiBase(null, TEST_KEY, NO_VERCEL)).toBeNull();
    expect(resolveStripeApiBase("", TEST_KEY, NO_VERCEL)).toBeNull();
  });

  it.each([
    ["live secret key", "sk_live_51Abc"],
    ["live restricted key", "rk_live_51Abc"],
    ["test restricted key", "rk_test_51Abc"],
    ["publishable key", "pk_test_51Abc"],
    ["empty key", ""],
    ["key with the prefix in the middle", "xsk_test_abc"],
    ["upper-case prefix", "SK_TEST_abc"],
    ["live key that mentions sk_test_", "sk_live_sk_test_abc"],
  ])("is ignored with a %s, even for a local address", (_label, key) => {
    expect(resolveStripeApiBase("http://127.0.0.1:4242", key, NO_VERCEL)).toBeNull();
    expect(resolveStripeApiBase("http://localhost:4242", key, NO_VERCEL)).toBeNull();
  });

  it("is ignored when the key is missing", () => {
    expect(resolveStripeApiBase("http://127.0.0.1:4242", undefined, NO_VERCEL)).toBeNull();
    expect(resolveStripeApiBase("http://127.0.0.1:4242", null, NO_VERCEL)).toBeNull();
  });

  it.each([
    "https://api.stripe.com",
    "https://evil.example.com",
    "http://evil.example.com:4242",
    "http://127.0.0.1.evil.example.com:4242",
    "http://localhost.evil.example.com:4242",
    "http://evil.example.com/127.0.0.1",
    "http://evil.example.com?localhost",
    "http://evil.example.com#localhost",
    "http://localhost@evil.example.com:4242",
    "http://127.0.0.1:4242@evil.example.com",
    "http://user:pass@127.0.0.1:4242",
    "http://127.0.0.2:4242",
    "http://127.1:4242",
    "http://0.0.0.0:4242",
    "http://10.0.0.5:4242",
    "http://192.168.1.10:4242",
    "http://169.254.169.254",
    "http://[::1]:4242",
    "http://2130706433:4242",
    "http://0x7f.0.0.1:4242",
    "http://LOCALHOST.example.com",
    "http://localhost.:4242",
    "http://127.0.0.1:4242/v1",
    "http://127.0.0.1:4242/?x=1",
    "http://127.0.0.1:4242/#x",
    "ftp://127.0.0.1:4242",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "127.0.0.1:4242",
    "localhost:4242",
    "//127.0.0.1:4242",
    " http://127.0.0.1:4242",
    "http://127.0.0.1:4242 ",
    "http://127.0.0.1:4242\n",
    "http://127.0.0.1\\@evil.example.com",
    "http://127.0.0.1:0",
    "http://127.0.0.1:99999",
    "not a url",
  ])("is ignored for %j, even with a test key", (url) => {
    expect(resolveStripeApiBase(url, TEST_KEY, NO_VERCEL)).toBeNull();
  });

  it("only ever returns one of the two local hosts", () => {
    // Whatever WHATWG URL normalisation does to the input, the host handed to the
    // SDK is one of exactly two strings.
    for (const url of ["http://127.0.0.1:4242", "http://LOCALHOST:4242", "http://localhost:4242", "HTTP://127.0.0.1:4242"]) {
      const base = resolveStripeApiBase(url, TEST_KEY, NO_VERCEL);
      if (base) expect(["127.0.0.1", "localhost"]).toContain(base.host);
    }
  });

  it("is ignored on Vercel, whatever the key and address", () => {
    expect(resolveStripeApiBase("http://127.0.0.1:4242", TEST_KEY, { VERCEL: "1" })).toBeNull();
    expect(resolveStripeApiBase("http://127.0.0.1:4242", TEST_KEY, { VERCEL_ENV: "preview" })).toBeNull();
    expect(resolveStripeApiBase("http://127.0.0.1:4242", TEST_KEY, { VERCEL_ENV: "production" })).toBeNull();
  });
});

describe("the Stripe client built in src/lib/stripe.ts", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function clientHost(env: Record<string, string>): Promise<{ host: string; port: string | number; protocol: string }> {
    vi.resetModules();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { stripe } = await import("@/lib/stripe");
    const api = (stripe as unknown as { _api: { host: string; port: string | number; protocol: string } })._api;
    return { host: api.host, port: api.port, protocol: api.protocol };
  }

  it("talks to api.stripe.com by default", async () => {
    expect(await clientHost({ STRIPE_SECRET_KEY: "sk_test_abc", STRIPE_API_BASE_URL: "" })).toMatchObject({ host: "api.stripe.com", protocol: "https" });
  });

  it("talks to the local stand-in for a test key and a local address", async () => {
    expect(await clientHost({ STRIPE_SECRET_KEY: "sk_test_abc", STRIPE_API_BASE_URL: "http://127.0.0.1:4242" })).toEqual({ host: "127.0.0.1", port: 4242, protocol: "http" });
  });

  it("a LIVE key with the override set still talks only to api.stripe.com", async () => {
    expect(await clientHost({ STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_API_BASE_URL: "http://127.0.0.1:4242" })).toMatchObject({ host: "api.stripe.com", protocol: "https" });
  });

  it("a test key with a NON-local override still talks only to api.stripe.com", async () => {
    expect(await clientHost({ STRIPE_SECRET_KEY: "sk_test_abc", STRIPE_API_BASE_URL: "https://evil.example.com" })).toMatchObject({ host: "api.stripe.com", protocol: "https" });
  });
});
