import { beforeEach, describe, expect, it, vi } from "vitest";

const verifyOtp = vi.fn();
const exchangeCodeForSession = vi.fn();
const createSupabaseServerClient = vi.fn(() => ({ auth: { verifyOtp, exchangeCodeForSession } }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: () => createSupabaseServerClient() }));

import { GET as confirm } from "@/app/auth/confirm/route";
import { GET as callback } from "@/app/auth/callback/route";
import { emailLinkDestination } from "@/lib/auth/email-link";

const ORIGIN = "https://portal.example.org";
const run = async (handler: (req: Request) => Promise<Response>, path: string) => {
  const res = await handler(new Request(`${ORIGIN}${path}`));
  return { status: res.status, location: res.headers.get("location") };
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
])("%s — token_hash links (work in any browser)", (base, handler) => {
  it.each(["recovery", "invite"])("%s: verifies the token and lands on the set-password page", async (type) => {
    const res = await run(handler, `${base}?token_hash=abc123&type=${type}&next=/account/invoices`);
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(res.status).toBe(307);
    // `next` is not honoured: the person must choose a password first.
    expect(res.location).toBe(`${ORIGIN}/reset-password`);
  });

  it.each(["signup", "email_change", "magiclink", "email"])("%s: verifies the token and forwards to next", async (type) => {
    const res = await run(handler, `${base}?token_hash=abc123&type=${type}&next=/account/settings`);
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type });
    expect(res.location).toBe(`${ORIGIN}/account/settings`);
  });

  it("defaults next to the member portal", async () => {
    const res = await run(handler, `${base}?token_hash=abc123&type=signup`);
    expect(res.location).toBe(`${ORIGIN}/account`);
  });

  it.each([
    "https://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example",
    "javascript:alert(1)",
  ])("refuses an external next (%s)", async (next) => {
    const res = await run(handler, `${base}?token_hash=abc123&type=signup&next=${encodeURIComponent(next)}`);
    expect(res.location).toBe(`${ORIGIN}/account`);
  });

  it("rejects an unknown or missing type without calling Supabase", async () => {
    for (const query of ["token_hash=abc123&type=phone_change", "token_hash=abc123"]) {
      const res = await run(handler, `${base}?${query}`);
      expect(res.location).toBe(`${ORIGIN}/login?error=link_invalid`);
    }
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("an expired / used recovery or invite token goes to /forgot for a fresh link", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "Email link is invalid or has expired" } });
    for (const type of ["recovery", "invite"]) {
      const res = await run(handler, `${base}?token_hash=old&type=${type}`);
      expect(res.location).toBe(`${ORIGIN}/forgot?error=reset_link_invalid`);
    }
  });

  it("an expired signup / email-change token goes to /login with an explanation", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    const res = await run(handler, `${base}?token_hash=old&type=email_change&next=/account/settings`);
    expect(res.location).toBe(`${ORIGIN}/login?error=link_invalid`);
  });

  it("prefers token_hash over a stray code parameter", async () => {
    await run(handler, `${base}?token_hash=abc123&type=recovery&code=zzz`);
    expect(verifyOtp).toHaveBeenCalledTimes(1);
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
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
    verifyOtp.mockRejectedValue(new Error("network down"));
    expect((await run(confirm, "/auth/confirm?token_hash=a&type=invite")).location).toBe(`${ORIGIN}/forgot?error=reset_link_invalid`);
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
