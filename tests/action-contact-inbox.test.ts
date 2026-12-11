import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const redirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));

import { contactHandledFormAction, setContactMessageHandled } from "@/app/(admin)/admin/inbox/actions";

function setup(opts: { user?: { id: string } | null; role?: string | null; result?: ResultFor } = {}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.role === undefined ? "admin" : opts.role;
  const result: ResultFor =
    opts.result ?? ((table, op) => (table === "contact_messages" && op === "update" ? { data: [{ id: "c1" }] } : { data: null }));
  serverRef.current = makeClient(user, (table, op) =>
    table === "profiles" ? { data: { portal_role: role } } : result(table, op),
  );
}

beforeEach(() => {
  revalidatePath.mockClear();
  redirect.mockClear();
});

describe("setContactMessageHandled", () => {
  it("is staff-only and writes nothing otherwise", async () => {
    setup({ user: null });
    expect(await setContactMessageHandled("c1", true)).toEqual({ ok: false, error: "Not authorized." });
    expect(serverRef.current!.callsFor("contact_messages")).toHaveLength(0);
    setup({ role: "member" });
    expect(await setContactMessageHandled("c1", true)).toEqual({ ok: false, error: "Not authorized." });
    expect(serverRef.current!.callsFor("contact_messages")).toHaveLength(0);
  });

  it("rejects an empty id", async () => {
    setup();
    expect(await setContactMessageHandled("", true)).toEqual({ ok: false, error: "Invalid message." });
    expect(serverRef.current!.callsFor("contact_messages")).toHaveLength(0);
  });

  it("marks a message handled with the time and the staff member", async () => {
    setup({ role: "superadmin" });
    expect(await setContactMessageHandled("c1", true)).toEqual({ ok: true });
    const [update] = serverRef.current!.callsFor("contact_messages", "update");
    const patch = update.payload as { handled_at: string; handled_by: string };
    expect(patch.handled_by).toBe("admin1");
    expect(Number.isNaN(Date.parse(patch.handled_at))).toBe(false);
    expect(update.filters).toEqual([{ col: "id", val: "c1" }]);
    const [audit] = serverRef.current!.callsFor("admin_audit_log", "insert");
    expect(audit.payload).toMatchObject({ admin_id: "admin1", action: "contact_message_handled", target_table: "contact_messages", target_id: "c1" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/inbox");
  });

  it("reopens a message by clearing both columns", async () => {
    setup();
    expect(await setContactMessageHandled("c1", false)).toEqual({ ok: true });
    const [update] = serverRef.current!.callsFor("contact_messages", "update");
    expect(update.payload).toEqual({ handled_at: null, handled_by: null });
    expect(serverRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({ action: "contact_message_reopened" });
  });

  it("explains a missing column (migration 061 not applied) instead of a raw database error", async () => {
    setup({
      result: (table, op) =>
        table === "contact_messages" && op === "update"
          ? { error: { code: "PGRST204", message: "Could not find the 'handled_at' column of 'contact_messages' in the schema cache" } }
          : { data: null },
    });
    const res = await setContactMessageHandled("c1", true);
    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toMatch(/migration 061/i);
    expect(serverRef.current!.callsFor("admin_audit_log")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes any other database error through", async () => {
    setup({ result: (table, op) => (table === "contact_messages" && op === "update" ? { error: { code: "XX000", message: "boom" } } : { data: null }) });
    expect(await setContactMessageHandled("c1", true)).toEqual({ ok: false, error: "boom" });
  });

  it("fails when no row was updated (unknown id, or no staff UPDATE policy yet)", async () => {
    setup({ result: (table, op) => (table === "contact_messages" && op === "update" ? { data: [] } : { data: null }) });
    const res = await setContactMessageHandled("nope", true);
    expect(res.ok).toBe(false);
    expect(serverRef.current!.callsFor("admin_audit_log")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("contactHandledFormAction", () => {
  function form(id: string, handled: string) {
    const fd = new FormData();
    fd.set("id", id);
    fd.set("handled", handled);
    return fd;
  }

  it("returns to the inbox on success", async () => {
    setup();
    await expect(contactHandledFormAction(form("c1", "1"))).rejects.toThrow("REDIRECT:/admin/inbox");
    expect(redirect).toHaveBeenCalledWith("/admin/inbox");
    expect(serverRef.current!.callsFor("contact_messages", "update")[0].payload).toMatchObject({ handled_by: "admin1" });
  });

  it("reopens when handled=0", async () => {
    setup();
    await expect(contactHandledFormAction(form("c1", "0"))).rejects.toThrow("REDIRECT:/admin/inbox");
    expect(serverRef.current!.callsFor("contact_messages", "update")[0].payload).toEqual({ handled_at: null, handled_by: null });
  });

  it("carries the failure back to the page", async () => {
    setup({ role: "member" });
    await expect(contactHandledFormAction(form("c1", "1"))).rejects.toThrow(/REDIRECT:\/admin\/inbox\?error=Not%20authorized/);
  });
});
