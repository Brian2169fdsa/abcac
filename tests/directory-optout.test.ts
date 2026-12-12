import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import { directoryListingLabel } from "@/lib/directory";
import {
  DIRECTORY_PREFERENCE_SAVE_ERROR,
  DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
} from "@/lib/write-outcome";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { updateDirectoryListing } from "@/app/(portal)/account/settings/actions";

beforeEach(() => {
  revalidatePath.mockClear();
  // logAndMask writes the real reason to the server log. Silence it so a
  // failing assertion below is readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/**
 * The action now ends its UPDATE with `.select("id").maybeSingle()`, because a
 * PostgREST update that matches no row is NOT an error: a success therefore
 * means a row came back. These tests supply one.
 */
const ROW_CAME_BACK: ResultFor = (table, op): QueryResult =>
  table === "profiles" && op === "update" ? { data: { id: "profile-row" } } : { data: null };

function setup(opts: { user: { id: string } | null; result?: ResultFor }) {
  serverRef.current = makeClient(opts.user, opts.result ?? (() => ({ data: null })));
}

describe("directoryListingLabel", () => {
  it("returns 'Opted out' when opted out", () => {
    expect(directoryListingLabel(true)).toBe("Opted out");
  });
  it("returns 'Listed' when not opted out", () => {
    expect(directoryListingLabel(false)).toBe("Listed");
  });
  it("treats null/undefined as Listed (default not opted out)", () => {
    expect(directoryListingLabel(null)).toBe("Listed");
    expect(directoryListingLabel(undefined)).toBe("Listed");
  });
});

describe("updateDirectoryListing", () => {
  it("rejects when unauthenticated", async () => {
    setup({ user: null });
    expect(await updateDirectoryListing(true)).toEqual({ ok: false, error: "unauthorized" });
    expect(serverRef.current!.callsFor("profiles", "update")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("opts out: updates directory_opt_out=true scoped to the signed-in member id", async () => {
    setup({ user: { id: "u1" }, result: ROW_CAME_BACK });
    expect(await updateDirectoryListing(true)).toEqual({ ok: true });

    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd.payload).toEqual({ directory_opt_out: true });
    expect(upd.filters).toContainEqual({ col: "id", val: "u1" });
  });

  it("opts in: updates directory_opt_out=false scoped to the member id", async () => {
    setup({ user: { id: "u2" }, result: ROW_CAME_BACK });
    expect(await updateDirectoryListing(false)).toEqual({ ok: true });

    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd.payload).toEqual({ directory_opt_out: false });
    expect(upd.filters).toContainEqual({ col: "id", val: "u2" });
  });

  it("does not target any other member's row", async () => {
    setup({ user: { id: "u1" }, result: ROW_CAME_BACK });
    await updateDirectoryListing(true);
    const upd = serverRef.current!.callsFor("profiles", "update")[0];
    expect(upd.filters.every((f) => f.col !== "id" || f.val === "u1")).toBe(true);
  });

  it("revalidates the settings path on success", async () => {
    setup({ user: { id: "u1" }, result: ROW_CAME_BACK });
    await updateDirectoryListing(true);
    expect(revalidatePath).toHaveBeenCalledWith("/account/settings");
  });

  it("surfaces an update error as a plain sentence and does not revalidate", async () => {
    const result: ResultFor = (table, op): QueryResult =>
      table === "profiles" && op === "update" ? { error: { message: "denied" } } : { data: null };
    setup({ user: { id: "u1" }, result });
    // The raw Postgres text used to cross this boundary verbatim (CLAUDE.md:
    // members never read it). It now reaches the server log only.
    expect(await updateDirectoryListing(true)).toEqual({
      ok: false,
      error: DIRECTORY_PREFERENCE_SAVE_ERROR,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("does not leak the database message to the member", async () => {
    const result: ResultFor = (table, op): QueryResult =>
      table === "profiles" && op === "update"
        ? { error: { code: "42501", message: 'new row violates row-level security policy for table "profiles"' } }
        : { data: null };
    setup({ user: { id: "u1" }, result });
    const res = await updateDirectoryListing(true);
    expect(res.error).not.toMatch(/row-level security|42501|profiles/i);
  });

  it("refuses an update that matched no row instead of confirming a stored preference", async () => {
    // THE SILENT ONE. A PostgREST update that changes nothing resolves with
    // error === null, so this used to return { ok: true } and the member read
    // "You have opted out of the public directory." while staying listed in
    // /directory and self-verifiable at /verify.
    setup({ user: { id: "u1" } }); // default resolver: { data: null }
    expect(await updateDirectoryListing(true)).toEqual({
      ok: false,
      error: DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
    });
  });

  it("does not revalidate the settings page for a write that stored nothing", async () => {
    setup({ user: { id: "u1" } });
    await updateDirectoryListing(true);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("asks for the affected row back rather than trusting a null error", async () => {
    setup({ user: { id: "u1" }, result: ROW_CAME_BACK });
    await updateDirectoryListing(true);
    const chain = serverRef.current!.client.from.mock.results[0].value as Record<string, { mock: { calls: unknown[][] } }>;
    expect(chain.select.mock.calls).toEqual([["id"]]);
    expect(chain.maybeSingle.mock.calls).toHaveLength(1);
  });
});
