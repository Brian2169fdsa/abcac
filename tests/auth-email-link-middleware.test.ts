import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

// The email-link Continue page POSTs to /auth/confirm with NO session (that is
// the point: the POST creates it). The middleware must pass that request
// through untouched — no session lookup, no redirect.

const getUser = vi.fn(async () => ({ data: { user: null } }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser } }) }));

import { middleware } from "@/middleware";

describe("middleware: /auth/confirm", () => {
  it.each(["GET", "POST"])("%s passes through without a session check or redirect", async (method) => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    const res = await middleware(
      new NextRequest("http://localhost/auth/confirm?token_hash=abc&type=recovery", {
        method,
        ...(method === "POST"
          ? { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "token_hash=abc&type=recovery" }
          : {}),
      }),
    );
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("location")).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });
});
