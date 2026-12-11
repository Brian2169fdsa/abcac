import { describe, it, expect, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// The standalone public board application is retired: the one intake is the
// Member Portal workflow /account/forms?workflow=board:member, which creates a
// real `applications` row. The old endpoint must store and send nothing.

const createSupabaseAdminClient = vi.fn(() => {
  throw new Error("the retired board-application route must not touch the database");
});
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => createSupabaseAdminClient(),
}));

import { GET, POST } from "@/app/api/board-application/route";
import { getFormWorkflow } from "@/lib/form-library";

const root = path.resolve(__dirname, "..");

describe("POST /api/board-application — retired", () => {
  it("returns 410 with a JSON message pointing to the portal workflow", async () => {
    const res = await POST();
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.error).toBe("gone");
    expect(body.message).toMatch(/Member Portal/);
    expect(body.portal_url).toBe("/account/forms?workflow=board%3Amember");
  });

  it("GET answers the same way", async () => {
    const res = await GET();
    expect(res.status).toBe(410);
    expect((await res.json()).portal_url).toBe("/account/forms?workflow=board%3Amember");
  });

  it("stores nothing and emails nothing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.RESEND_API_KEY = "re_test";
    await POST();
    delete process.env.RESEND_API_KEY;
    expect(createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const source = readFileSync(path.join(root, "src/app/api/board-application/route.ts"), "utf8");
    expect(source).not.toMatch(/\.from\(|\.insert\(/);
    expect(source).not.toContain("createSupabaseAdminClient");
    expect(source).not.toMatch(/api\.resend\.com|fetch\(/);
  });
});

describe("public /board-application page — informational hand-off", () => {
  const page = readFileSync(path.join(root, "src/app/(site)/board-application/page.tsx"), "utf8");

  it("links into the portal board workflow, which exists", () => {
    expect(page).toContain("/account/forms?workflow=board%3Amember");
    expect(getFormWorkflow("board:member")?.appType).toBe("board_member");
  });

  it("no longer embeds or ships the standalone form", () => {
    expect(page).not.toContain("BoardApplicationForm");
    expect(page).not.toContain("<form");
    expect(page).not.toContain("/api/board-application");
    expect(existsSync(path.join(root, "src/components/board-application-form.tsx"))).toBe(false);
  });
});
