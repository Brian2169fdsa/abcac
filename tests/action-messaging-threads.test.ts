import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// Staff message-thread actions that replaced the browser-side writes in
// components/admin/admin-messaging.tsx.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { markThreadRead, replyToMemberThread } from "@/app/(admin)/admin/messaging/thread-actions";

const MEMBER = "22222222-2222-4222-8222-222222222222";
const MSG = "44444444-4444-4444-8444-444444444444";
const uuid = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;

const storedReply = {
  id: MSG,
  member_id: MEMBER,
  from_name: "ABCAC Admin",
  subject: "Re: Renewal",
  body: "Received, thanks.",
  is_read: false,
  created_at: "2026-12-11T00:00:00Z",
  sender_role: "admin",
};

function setup(opts: { user: { id: string } | null; callerRole: string | null; adminResult?: ResultFor }) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

/** profiles select → the member; messages insert → the stored reply. */
const forReply = (member: unknown = { id: MEMBER }, inserted: { data?: unknown; error?: unknown } = { data: storedReply }): ResultFor => (t, op) =>
  t === "profiles" && op === "select" ? { data: member } : t === "messages" && op === "insert" ? inserted : { data: null };

const audits = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);

beforeEach(() => {
  revalidatePath.mockClear();
});

describe.each([
  ["replyToMemberThread", () => replyToMemberThread(MEMBER, "Re: Renewal", "Received, thanks.")],
  ["markThreadRead", () => markThreadRead(MEMBER, [MSG])],
])("%s — access control", (_name, call) => {
  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null, adminResult: forReply() });
    expect(await call()).toMatchObject({ ok: false, error: "unauthorized", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each(["member", null, "owner"])("forbids a caller whose role is %s — nothing is read or written", async (role) => {
    setup({ user: { id: "u1" }, callerRole: role, adminResult: forReply() });
    expect(await call()).toMatchObject({ ok: false, error: "forbidden", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("replyToMemberThread", () => {
  it("validates the member id, subject and lengths before touching anything", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forReply() });
    expect(await replyToMemberThread("not-a-uuid", "Hi", "x")).toMatchObject({ ok: false, error: "bad_request" });
    // @ts-expect-error deliberately not a string
    expect(await replyToMemberThread(MEMBER, { a: 1 }, "x")).toMatchObject({ ok: false, error: "bad_request" });
    // @ts-expect-error deliberately not a string
    expect(await replyToMemberThread(MEMBER, "Hi", 5)).toMatchObject({ ok: false, error: "bad_request" });
    expect(await replyToMemberThread(MEMBER, "   ", "x")).toMatchObject({ ok: false, error: "subject_required", message: "Enter a subject." });
    expect(await replyToMemberThread(MEMBER, "s".repeat(201), "x")).toMatchObject({ ok: false, error: "too_long" });
    expect(await replyToMemberThread(MEMBER, "Hi", "b".repeat(10001))).toMatchObject({ ok: false, error: "too_long" });
    expect(serverRef.current!.calls).toHaveLength(0);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("returns not_found when the member does not exist — nothing is inserted", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forReply(null) });
    expect(await replyToMemberThread(MEMBER, "Hi", "x")).toMatchObject({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("messages")).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("admin: stores the reply as a staff message, returns it, audits it, revalidates both sides", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forReply() });
    const res = await replyToMemberThread(MEMBER, "  Re: Renewal ", "  Received, thanks.  ");
    expect(res).toEqual({ ok: true, message: storedReply });

    const ins = adminRef.current!.callsFor("messages", "insert");
    expect(ins).toHaveLength(1);
    // sender_role 'admin' is what makes the trg_notify_message trigger
    // (migration 034) raise the member's in-app notification.
    expect(ins[0].payload).toEqual({
      member_id: MEMBER,
      from_name: "ABCAC Admin",
      subject: "Re: Renewal",
      body: "Received, thanks.",
      sender_role: "admin",
      is_read: false,
    });
    expect(audits()).toEqual([
      {
        admin_id: "a1",
        action: "message_sent",
        target_table: "messages",
        target_id: MSG,
        details: { member_id: MEMBER, subject: "Re: Renewal", reply: true },
      },
    ]);
    for (const path of ["/admin/messaging", `/admin/members/${MEMBER}`, "/account/messages", "/account"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("an empty body is stored as null", async () => {
    setup({ user: { id: "s1" }, callerRole: "superadmin", adminResult: forReply() });
    expect(await replyToMemberThread(MEMBER, "Hi", "   ")).toMatchObject({ ok: true });
    expect(adminRef.current!.callsFor("messages", "insert")[0].payload).toMatchObject({ body: null });
  });

  it("surfaces a failed insert and does not audit", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forReply({ id: MEMBER }, { error: { message: "db down" } }) });
    expect(await replyToMemberThread(MEMBER, "Hi", "x")).toMatchObject({
      ok: false,
      error: "send_failed",
      message: expect.stringContaining("db down"),
    });
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("markThreadRead", () => {
  const marking = (rows: unknown): ResultFor => (t, op) => (t === "messages" && op === "update" ? { data: rows } : { data: null });

  it("validates the member id and the id list", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: marking([]) });
    expect(await markThreadRead("nope", [MSG])).toMatchObject({ ok: false, error: "bad_request" });
    // @ts-expect-error deliberately not an array
    expect(await markThreadRead(MEMBER, MSG)).toMatchObject({ ok: false, error: "bad_request" });
    expect(await markThreadRead(MEMBER, [MSG, "x"])).toMatchObject({ ok: false, error: "bad_request" });
    expect(await markThreadRead(MEMBER, Array.from({ length: 1001 }, (_, i) => uuid(i)))).toMatchObject({
      ok: false,
      error: "bad_request",
    });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("an empty list is a no-op (after the staff check)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: marking([]) });
    expect(await markThreadRead(MEMBER, [])).toEqual({ ok: true, ids: [] });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("admin: marks only this member's own unread messages among the ids shown", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: marking([{ id: MSG }]) });
    expect(await markThreadRead(MEMBER, [MSG, MSG, uuid(1)])).toEqual({ ok: true, ids: [MSG] });

    const upd = adminRef.current!.callsFor("messages", "update");
    expect(upd).toHaveLength(1);
    expect(upd[0].payload).toEqual({ is_read: true });
    expect(upd[0].filters).toEqual([
      { col: "member_id", val: MEMBER },
      { col: "sender_role", val: "member" },
      { col: "is_read", val: false },
      { col: "id", val: [MSG, uuid(1)] },
    ]);
    // Reading a message is not a staff decision: no audit row.
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/messaging");
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/members/${MEMBER}`);
  });

  it("already read by a colleague: succeeds with nothing marked and nothing revalidated", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: marking([]) });
    expect(await markThreadRead(MEMBER, [MSG])).toEqual({ ok: true, ids: [] });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("splits a long id list into chunks", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: marking([]) });
    const ids = Array.from({ length: 250 }, (_, i) => uuid(i));
    expect(await markThreadRead(MEMBER, ids)).toEqual({ ok: true, ids: [] });
    const sizes = adminRef.current!.callsFor("messages", "update").map((c) => (c.filters[3].val as string[]).length);
    expect(sizes).toEqual([100, 100, 50]);
  });

  it("surfaces a failed update", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (t, op) => (t === "messages" && op === "update" ? { error: { message: "db down" } } : { data: null }),
    });
    expect(await markThreadRead(MEMBER, [MSG])).toMatchObject({
      ok: false,
      error: "update_failed",
      message: expect.stringContaining("db down"),
    });
  });
});
