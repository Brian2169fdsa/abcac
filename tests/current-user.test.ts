import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient } from "./helpers/supabase-fake";

// requireUserId()/optionalUserId()/requireStaff(): the x-user-id header is only
// believed with a valid middleware signature; anything else falls back to the
// validated Supabase session.

let incoming = new Headers();
vi.mock("next/headers", () => ({ headers: () => incoming, cookies: () => ({ getAll: () => [] }) }));

class Redirect extends Error {
  constructor(public to: string) {
    super(`redirect:${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
}));

import { optionalUserId, requireStaff, requireUserId } from "@/lib/auth/current-user";
import { signUserId } from "@/lib/auth/identity-header";

const SECRET = "test-service-role-key";

async function signedHeaders(id: string) {
  return new Headers({ "x-user-id": id, "x-user-id-sig": (await signUserId(id))! });
}

function session(user: { id: string } | null, profile: Record<string, unknown> | null = null) {
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: profile } : { data: null }));
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = SECRET;
  delete process.env.IDENTITY_HEADER_SECRET;
  incoming = new Headers();
  session(null);
});

describe("requireUserId", () => {
  it("accepts the middleware-signed header without calling getUser()", async () => {
    incoming = await signedHeaders("member-1");
    expect(await requireUserId()).toBe("member-1");
    expect(serverRef.current!.client.auth.getUser).not.toHaveBeenCalled();
  });

  it("ignores a bare client-supplied x-user-id and uses the real session", async () => {
    incoming = new Headers({ "x-user-id": "victim" });
    session({ id: "attacker" });
    expect(await requireUserId()).toBe("attacker");
    expect(serverRef.current!.client.auth.getUser).toHaveBeenCalledTimes(1);
  });

  it("redirects to /login when a spoofed header arrives with no session", async () => {
    incoming = new Headers({ "x-user-id": "victim" });
    await expect(requireUserId()).rejects.toMatchObject({ to: "/login" });
  });

  it.each([
    ["a made-up signature", "deadbeef"],
    ["a non-hex signature", "not-hex!"],
    ["an empty signature", ""],
  ])("rejects %s", async (_label, sig) => {
    incoming = new Headers({ "x-user-id": "victim", "x-user-id-sig": sig });
    session({ id: "attacker" });
    expect(await requireUserId()).toBe("attacker");
  });

  it("rejects a valid signature replayed for a different user id", async () => {
    const real = await signedHeaders("attacker");
    incoming = new Headers({ "x-user-id": "victim", "x-user-id-sig": real.get("x-user-id-sig")! });
    session({ id: "attacker" });
    expect(await requireUserId()).toBe("attacker");
  });

  it("rejects a signature made with a different secret", async () => {
    incoming = await signedHeaders("victim");
    process.env.SUPABASE_SERVICE_ROLE_KEY = "rotated";
    session({ id: "attacker" });
    expect(await requireUserId()).toBe("attacker");
  });

  it("never trusts the header when no secret is configured", async () => {
    incoming = await signedHeaders("victim");
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    session({ id: "attacker" });
    expect(await requireUserId()).toBe("attacker");
  });

  it("prefers IDENTITY_HEADER_SECRET when set", async () => {
    process.env.IDENTITY_HEADER_SECRET = "dedicated";
    incoming = await signedHeaders("member-1");
    expect(await requireUserId()).toBe("member-1");
    delete process.env.IDENTITY_HEADER_SECRET;
    session({ id: "someone-else" });
    expect(await requireUserId()).toBe("someone-else");
  });
});

describe("optionalUserId", () => {
  it("returns the signed id", async () => {
    incoming = await signedHeaders("member-1");
    expect(optionalUserId()).toBe("member-1");
  });

  it("returns null for an unsigned or forged header", () => {
    incoming = new Headers({ "x-user-id": "victim" });
    expect(optionalUserId()).toBeNull();
    incoming = new Headers({ "x-user-id": "victim", "x-user-id-sig": "00" });
    expect(optionalUserId()).toBeNull();
  });
});

describe("requireStaff", () => {
  it.each(["admin", "superadmin"])("admits %s and reports the tier", async (role) => {
    incoming = await signedHeaders("staff-1");
    session({ id: "staff-1" }, { portal_role: role, first_name: "Sam", last_name: "Staff" });
    expect(await requireStaff()).toEqual({
      userId: "staff-1",
      role,
      isSuperadmin: role === "superadmin",
      firstName: "Sam",
      lastName: "Staff",
    });
  });

  it.each([
    ["a member", { portal_role: "member" }],
    ["an unknown role", { portal_role: "owner" }],
    ["a null role", { portal_role: null }],
    ["no readable profile", null],
  ])("redirects %s to /account", async (_label, profile) => {
    incoming = await signedHeaders("member-1");
    session({ id: "member-1" }, profile);
    await expect(requireStaff()).rejects.toMatchObject({ to: "/account" });
  });

  it("redirects a signed-out visitor to /login, spoofed header or not", async () => {
    incoming = new Headers({ "x-user-id": "an-admin-id" });
    session(null, { portal_role: "superadmin" });
    await expect(requireStaff()).rejects.toMatchObject({ to: "/login" });
  });

  it("looks the role up for the SESSION user, not the spoofed id", async () => {
    incoming = new Headers({ "x-user-id": "an-admin-id" });
    session({ id: "member-1" }, { portal_role: "member" });
    await expect(requireStaff()).rejects.toMatchObject({ to: "/account" });
    const lookup = serverRef.current!.callsFor("profiles", "select")[0];
    expect(lookup.filters).toEqual([{ col: "id", val: "member-1" }]);
  });
});
