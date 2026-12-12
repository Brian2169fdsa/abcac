import { beforeEach, describe, expect, it, vi } from "vitest";

const verifyOtp = vi.fn();
const exchangeCodeForSession = vi.fn();
const createSupabaseServerClient = vi.fn(() => ({ auth: { verifyOtp, exchangeCodeForSession } }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: () => createSupabaseServerClient() }));

import { GET as confirm, POST as confirmPost } from "@/app/auth/confirm/route";
import { GET as callback } from "@/app/auth/callback/route";
import { emailLinkDestination } from "@/lib/auth/email-link";

const ORIGIN = "https://portal.example.org";
const run = async (handler: (req: Request) => Promise<Response>, path: string) => {
  const res = await handler(new Request(`${ORIGIN}${path}`));
  return { status: res.status, location: res.headers.get("location"), res };
};
/** Submit the Continue form the way a browser does (urlencoded POST to /auth/confirm). */
const post = async (fields: Record<string, string>, init?: { body?: BodyInit; headers?: Record<string, string> }) => {
  const res = await confirmPost(
    new Request(`${ORIGIN}/auth/confirm`, {
      method: "POST",
      headers: init?.headers ?? { "Content-Type": "application/x-www-form-urlencoded" },
      body: init?.body ?? new URLSearchParams(fields).toString(),
    }),
  );
  return { status: res.status, location: res.headers.get("location") };
};
/** The hidden fields of the Continue page, as a browser would submit them. */
const formFields = (html: string) => {
  const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const fields: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[m[1]] = unescape(m[2]);
  return fields;
};

beforeEach(() => {
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
  createSupabaseServerClient.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe.each([
  ["/auth/confirm", confirm],
  ["/auth/callback", callback],
])("%s — GET of a token_hash link never spends the token (mail scanners)", (base, handler) => {
  it.each(["recovery", "invite", "signup", "email_change", "magiclink", "email"])(
    "%s: renders the Continue page and does not call Supabase",
    async (type) => {
      const { status, location, res } = await run(handler, `${base}?token_hash=abc123&type=${type}&next=/account/settings`);
      expect(status).toBe(200);
      expect(location).toBeNull();
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      const html = await res.text();
      expect(html).toContain('<form method="post" action="/auth/confirm">');
      expect(html).toContain('<button type="submit">Continue</button>');
      expect(formFields(html)).toEqual({ token_hash: "abc123", type, next: "/account/settings" });
      expect(createSupabaseServerClient).not.toHaveBeenCalled();
      expect(verifyOtp).not.toHaveBeenCalled();
      expect(exchangeCodeForSession).not.toHaveBeenCalled();
    },
  );

  it("the page has no script and no auto-submit, so rendering it cannot spend the token", async () => {
    const html = await (await run(handler, `${base}?token_hash=abc123&type=recovery`)).res.text();
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\.submit\(|http-equiv="refresh"|onload=/i);
  });

  it("fetching the link repeatedly (scanner, then the person) leaves it usable", async () => {
    for (let i = 0; i < 3; i++) await run(handler, `${base}?token_hash=abc123&type=invite&next=/reset-password`);
    expect(verifyOtp).not.toHaveBeenCalled();
    const { res } = await run(handler, `${base}?token_hash=abc123&type=invite&next=/reset-password`);
    const done = await post(formFields(await res.text()));
    expect(verifyOtp).toHaveBeenCalledTimes(1);
    expect(done).toEqual({ status: 303, location: `${ORIGIN}/reset-password` });
  });

  it("escapes the values it echoes into the form", async () => {
    const hostile = `"><script>alert(1)</script>`;
    const { res } = await run(handler, `${base}?token_hash=${encodeURIComponent(hostile)}&type=signup&next=${encodeURIComponent(`/account?x=${hostile}&y='`)}`);
    const html = await res.text();
    expect(html).not.toContain("<script>");
    expect(formFields(html)).toEqual({ token_hash: hostile, type: "signup", next: `/account?x=${hostile}&y='` });
  });

  it("omits next when the link has none", async () => {
    const { res } = await run(handler, `${base}?token_hash=abc123&type=signup`);
    expect(formFields(await res.text())).toEqual({ token_hash: "abc123", type: "signup" });
  });

  it("rejects an unknown or missing type without calling Supabase", async () => {
    for (const query of ["token_hash=abc123&type=phone_change", "token_hash=abc123"]) {
      const res = await run(handler, `${base}?${query}`);
      expect(res.status).toBe(307);
      expect(res.location).toBe(`${ORIGIN}/login?error=link_invalid`);
    }
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("prefers token_hash over a stray code parameter (nothing is exchanged on GET)", async () => {
    const res = await run(handler, `${base}?token_hash=abc123&type=recovery&code=zzz`);
    expect(res.status).toBe(200);
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });
});

describe("POST /auth/confirm — the Continue button verifies the token", () => {
  it.each(["recovery", "invite"])("%s: verifies the token and lands on the set-password page", async (type) => {
    const res = await post({ token_hash: "abc123", type, next: "/account/invoices" });
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(res.status).toBe(303);
    // `next` is not honoured: the person must choose a password first.
    expect(res.location).toBe(`${ORIGIN}/reset-password`);
  });

  it.each(["signup", "email_change", "magiclink", "email"])("%s: verifies the token and forwards to next", async (type) => {
    const res = await post({ token_hash: "abc123", type, next: "/account/settings" });
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type });
    expect(res).toEqual({ status: 303, location: `${ORIGIN}/account/settings` });
  });

  it("defaults next to the member portal", async () => {
    expect((await post({ token_hash: "abc123", type: "signup" })).location).toBe(`${ORIGIN}/account`);
  });

  it.each([
    "https://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example",
    "javascript:alert(1)",
  ])("refuses an external next (%s)", async (next) => {
    const res = await post({ token_hash: "abc123", type: "signup", next });
    expect(res).toEqual({ status: 303, location: `${ORIGIN}/account` });
  });

  it("rejects an unknown or missing type, or a missing token, without calling Supabase", async () => {
    for (const fields of [{ token_hash: "abc123", type: "phone_change" }, { token_hash: "abc123" }, { type: "signup" }, {}] as Record<string, string>[]) {
      expect(await post(fields)).toEqual({ status: 303, location: `${ORIGIN}/login?error=link_invalid` });
    }
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("a body that is not a form is refused the same way", async () => {
    const res = await post({}, { body: '{"token_hash":"abc123","type":"signup"}', headers: { "Content-Type": "application/json" } });
    expect(res).toEqual({ status: 303, location: `${ORIGIN}/login?error=link_invalid` });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("an expired / used recovery or invite token goes to /forgot for a fresh link", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "Email link is invalid or has expired" } });
    for (const type of ["recovery", "invite"]) {
      expect(await post({ token_hash: "old", type })).toEqual({ status: 303, location: `${ORIGIN}/forgot?error=reset_link_invalid` });
    }
  });

  it("an expired signup / email-change token goes to /login with an explanation", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    const res = await post({ token_hash: "old", type: "email_change", next: "/account/settings" });
    expect(res).toEqual({ status: 303, location: `${ORIGIN}/login?error=link_invalid` });
  });

  it("never throws: a crashing client becomes a redirect", async () => {
    verifyOtp.mockRejectedValue(new Error("network down"));
    expect(await post({ token_hash: "a", type: "invite" })).toEqual({ status: 303, location: `${ORIGIN}/forgot?error=reset_link_invalid` });
    expect(await post({ token_hash: "a", type: "signup" })).toEqual({ status: 303, location: `${ORIGIN}/login?error=auth` });
  });
});

describe("/auth/callback — PKCE code links", () => {
  it("exchanges the code and forwards to next", async () => {
    const res = await run(callback, "/auth/callback?code=pkce-1&next=/reset-password");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("pkce-1");
    expect(res.location).toBe(`${ORIGIN}/reset-password`);
  });

  it("a code opened in another browser (no verifier) explains itself", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { message: "code verifier missing" } });
    expect((await run(callback, "/auth/callback?code=pkce-1&next=/reset-password")).location).toBe(`${ORIGIN}/forgot?error=reset_link_invalid`);
    expect((await run(callback, "/auth/callback?code=pkce-1&next=/account")).location).toBe(`${ORIGIN}/login?error=link_invalid`);
  });

  it("never throws: a crashing client becomes a redirect", async () => {
    exchangeCodeForSession.mockRejectedValue(new Error("network down"));
    expect((await run(callback, "/auth/callback?code=pkce-1")).location).toBe(`${ORIGIN}/login?error=auth`);
  });
});

describe("links with nothing to verify", () => {
  it("forwards to next when there is no token at all", async () => {
    const res = await run(callback, "/auth/callback?next=/account/profile");
    expect(res.location).toBe(`${ORIGIN}/account/profile`);
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("surfaces Supabase's own rejection (?error=…&error_code=otp_expired)", async () => {
    expect((await run(callback, "/auth/callback?next=/reset-password&error=access_denied&error_code=otp_expired")).location).toBe(
      `${ORIGIN}/forgot?error=reset_link_invalid`,
    );
    expect((await run(confirm, "/auth/confirm?error_code=otp_expired")).location).toBe(`${ORIGIN}/login?error=link_invalid`);
  });
});

describe("emailLinkDestination", () => {
  it("sends recovery and invite to the set-password page, everything else to a safe next", () => {
    expect(emailLinkDestination("recovery", "/account")).toBe("/reset-password");
    expect(emailLinkDestination("invite", null)).toBe("/reset-password");
    expect(emailLinkDestination("signup", "/account/onboarding")).toBe("/account/onboarding");
    expect(emailLinkDestination("email_change", "https://evil.example")).toBe("/account");
    expect(emailLinkDestination(null, undefined)).toBe("/account");
  });
});

describe("confirm-signup link carries the sign-up destination in redirect_to", () => {
  const inner = "/account/forms?workflow=initial%3Acadac";
  const redirectTo = `${ORIGIN}/auth/callback?next=${encodeURIComponent(inner)}`;

  it("uses the next inside redirect_to when the template encodes it", async () => {
    const { res } = await run(confirm, `/auth/confirm?token_hash=abc123&type=signup&redirect_to=${encodeURIComponent(redirectTo)}`);
    expect(formFields(await res.text())).toEqual({ token_hash: "abc123", type: "signup", next: inner });
  });

  it("uses it when the template leaves redirect_to unencoded", async () => {
    const { res } = await run(confirm, `/auth/confirm?token_hash=abc123&type=signup&redirect_to=${redirectTo}`);
    expect(formFields(await res.text()).next).toBe("/account/forms?workflow=initial:cadac");
  });

  it("an explicit next wins, and an off-site or missing inner next is ignored", async () => {
    const both = await run(confirm, `/auth/confirm?token_hash=abc123&type=signup&next=/account/profile&redirect_to=${encodeURIComponent(redirectTo)}`);
    expect(formFields(await both.res.text()).next).toBe("/account/profile");
    for (const bad of ["https://evil.example/x?next=//evil.example", "https://evil.example/", "not a url %%", `${ORIGIN}/auth/callback?next=https%3A%2F%2Fevil.example`]) {
      const { res } = await run(confirm, `/auth/confirm?token_hash=abc123&type=signup&redirect_to=${encodeURIComponent(bad)}`);
      expect(formFields(await res.text())).toEqual({ token_hash: "abc123", type: "signup" });
    }
  });

  it("recovery links still go to the set-password page whatever redirect_to says", async () => {
    const res = await post({ token_hash: "abc123", type: "recovery", next: "/account/profile" });
    expect(res.location).toBe(`${ORIGIN}/reset-password`);
  });
});
