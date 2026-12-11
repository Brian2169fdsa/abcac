import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

// The middleware is the only writer of the trusted identity headers. These
// tests pin: (1) a client-supplied x-user-id / x-user-id-sig never survives,
// on any route; (2) the id the middleware forwards is the validated session
// user and is HMAC-signed; (3) the matcher has no gap a real route can sit in.

let sessionUser: { id: string } | null = null;
let profile: Record<string, unknown> | null = null;

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: sessionUser } }) },
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: profile });
      return b;
    },
  }),
}));

import { middleware, config } from "@/middleware";
import { identityMessage } from "@/lib/auth/identity-header";

const SECRET = "test-service-role-key";

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, { headers });
}

/** The request headers Next will hand to the route, as rewritten by the middleware. */
function forwarded(res: Response) {
  const names = (res.headers.get("x-middleware-override-headers") ?? "").split(",").filter(Boolean);
  const out: Record<string, string> = {};
  for (const name of names) out[name] = res.headers.get(`x-middleware-request-${name}`) ?? "";
  return out;
}

beforeEach(() => {
  sessionUser = null;
  profile = null;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  process.env.SUPABASE_SERVICE_ROLE_KEY = SECRET;
  delete process.env.IDENTITY_HEADER_SECRET;
  delete process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED;
});

const SPOOF = { "x-user-id": "victim-id", "x-user-id-sig": "00ff", "x-other": "kept" };

describe("middleware: client-supplied identity headers", () => {
  it.each([
    "/",
    "/blog/some-post",
    "/blog/x.png",
    "/api/stripe/checkout",
    "/api/admin/export/members",
    "/api/cron/reminders",
    "/sign/application/tok.js",
    "/login",
  ])("strips them on the ungated route %s", async (path) => {
    const res = await middleware(request(path, SPOOF));
    const h = forwarded(res);
    expect(h["x-user-id"]).toBeUndefined();
    expect(h["x-user-id-sig"]).toBeUndefined();
    expect(h["x-other"]).toBe("kept");
  });

  it("redirects a signed-out /account request instead of forwarding the spoofed id", async () => {
    const res = await middleware(request("/account/forms", SPOOF));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/portal");
  });

  it("redirects a signed-out /admin request to /login", async () => {
    const res = await middleware(request("/admin/members/abc.js", SPOOF));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("replaces a spoofed id with the validated session user, signed", async () => {
    sessionUser = { id: "real-user" };
    profile = { account_status: "approved", portal_role: "member" };
    const res = await middleware(request("/account/forms", SPOOF));
    const h = forwarded(res);
    expect(h["x-user-id"]).toBe("real-user");
    expect(h["x-user-id-sig"]).toBe(createHmac("sha256", SECRET).update(identityMessage("real-user")).digest("hex"));
  });

  it("forwards no identity at all when no signing secret is configured", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    sessionUser = { id: "real-user" };
    profile = { account_status: "approved", portal_role: "member" };
    const h = forwarded(await middleware(request("/account/forms", SPOOF)));
    expect(h["x-user-id"]).toBeUndefined();
    expect(h["x-user-id-sig"]).toBeUndefined();
  });

  it("still strips when Supabase env is missing on a gated route", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const h = forwarded(await middleware(request("/account/forms", SPOOF)));
    expect(h["x-user-id"]).toBeUndefined();
    expect(h["x-user-id-sig"]).toBeUndefined();
  });

  it("keeps a member out of /admin", async () => {
    sessionUser = { id: "real-user" };
    profile = { account_status: "approved", portal_role: "member" };
    const res = await middleware(request("/admin/members", SPOOF));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/account");
  });
});

describe("middleware matcher", () => {
  const matchers = config.matcher.map((m) => new RegExp(`^${m}$`));
  const runs = (path: string) => matchers.some((re) => re.test(path));

  it.each([
    "/",
    "/account",
    "/account/forms",
    "/admin/members/1b2c.js",
    "/admin/applications/x.pdf",
    "/account/documents.png",
    "/blog/post.png",
    "/store/thing.css",
    "/sign/application/token.txt",
    "/api/account/export",
    "/api/admin/export/members",
    "/favicon.ico",
    "/brand/logo.svg",
  ])("runs on %s (no file-extension carve-out)", (path) => {
    expect(runs(path)).toBe(true);
  });

  it.each(["/_next/static/chunks/main.js", "/_next/image"])("skips Next build output %s", (path) => {
    expect(runs(path)).toBe(false);
  });
});

describe("middleware: the /portal sign-in gateway", () => {
  const SESSION_COOKIE = { cookie: "sb-127-auth-token=base64-abc" };

  it("shows the gateway to a signed-out visitor without an auth round-trip", async () => {
    const res = await middleware(request("/portal?next=%2Faccount%2Fceus"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("shows the gateway when the session cookie is stale (no valid user)", async () => {
    const res = await middleware(request("/portal?next=%2Faccount%2Fceus", SESSION_COOKIE));
    expect(res.headers.get("location")).toBeNull();
  });

  it("sends a signed-in visitor on to the destination they were going to", async () => {
    sessionUser = { id: "user-1" };
    const res = await middleware(request("/portal?next=%2Faccount%2Ftesting%3Fmode%3Din_person", SESSION_COOKIE));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname + location.search).toBe("/account/testing?mode=in_person");
  });

  it("falls back to the portal home for a missing, external or self-referencing next", async () => {
    sessionUser = { id: "user-1" };
    for (const path of ["/portal", "/portal?next=https%3A%2F%2Fevil.example%2Fx", "/portal?next=%2F%2Fevil.example", "/portal?next=%2Fportal%3Fnext%3D%252Fportal"]) {
      const res = await middleware(request(path, SESSION_COOKIE));
      const location = new URL(res.headers.get("location")!);
      expect(location.origin, path).toBe("http://localhost");
      expect(location.pathname, path).toBe("/account");
    }
  });
});

describe("middleware: signed-out client-router requests to gated pages", () => {
  it.each(["/account/testing?mode=in_person", "/account", "/admin/members"])("answers a script fetch of %s with an empty non-RSC response (forces a full-page load, nothing cacheable)", async (path) => {
    const res = await middleware(request(path, { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("still redirects the full-page load that follows", async () => {
    const res = await middleware(request("/account/testing?mode=in_person", { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" }));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/portal");
    expect(location.searchParams.get("next")).toBe("/account/testing?mode=in_person");
  });

  it("serves a signed-in member's RSC fetch normally", async () => {
    sessionUser = { id: "user-1" };
    profile = { account_status: "approved", portal_role: "member" };
    const res = await middleware(request("/account/testing?mode=in_person", { "sec-fetch-dest": "empty" }));
    expect(res.status).toBe(200);
    expect(forwarded(res)["x-user-id"]).toBe("user-1");
  });
});
