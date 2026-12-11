import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

const broadcastToMembers = vi.fn(async (..._args: unknown[]) => ({ ok: true, recipientCount: 0 }));
vi.mock("@/lib/notifications-broadcast", () => ({
  broadcastToMembers: (...args: unknown[]) => broadcastToMembers(...args),
}));

import { POST } from "@/app/api/admin/announcements/route";

function prefRow(n: number, email: string | null = `m${n}@example.org`) {
  return { member_id: `m${n}`, profiles: { id: `m${n}`, email, first_name: "M", last_name: String(n), account_status: "approved" } };
}

/** Serves the recipient lookup page by page, like PostgREST's 1,000-row cap. */
function setup(opts: { user?: { id: string } | null; role?: string | null; pages?: unknown[][]; adminResult?: ResultFor } = {}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.role === undefined ? "admin" : opts.role;
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: { portal_role: role } } : { data: null }));
  const pages = [...(opts.pages ?? [[prefRow(1), prefRow(2)]])];
  adminRef.current = makeClient(
    user,
    opts.adminResult ??
      ((table, op) => (table === "notification_preferences" && op === "select" ? { data: pages.shift() ?? [] } : { data: null })),
  );
}

function makeReq(body: unknown) {
  return new Request("http://x/api/admin/announcements", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const valid = { audience: "abcac_announcements", subject: "Board & Staff <update>", body: "Line one\nLine <two>" };

const fetchMock = vi.fn();

beforeEach(() => {
  broadcastToMembers.mockClear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
  delete process.env.RESEND_API_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.RESEND_API_KEY;
});

describe("POST /api/admin/announcements", () => {
  it("rejects signed-out and non-staff callers before touching the service role", async () => {
    setup({ user: null });
    expect((await POST(makeReq(valid))).status).toBe(401);
    setup({ role: "member" });
    expect((await POST(makeReq(valid))).status).toBe(403);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("validates the payload", async () => {
    setup();
    expect((await POST(makeReq("{bad"))).status).toBe(400);
    expect((await POST(makeReq({ ...valid, subject: " " }))).status).toBe(400);
    const res = await POST(makeReq({ ...valid, audience: "everyone" }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "invalid_audience" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("only looks up opted-in members with an approved account", async () => {
    setup();
    await POST(makeReq({ ...valid, audience: "icrc_updates" }));
    const [lookup] = adminRef.current!.callsFor("notification_preferences", "select");
    expect(String(lookup.payload)).toContain("profiles!inner(");
    expect(lookup.filters).toEqual([
      { col: "icrc_updates", val: true },
      { col: "profiles.account_status", val: "approved" },
    ]);
  });

  it("pages the recipient lookup past 1,000 rows", async () => {
    const page = (start: number, n: number) => Array.from({ length: n }, (_, i) => prefRow(start + i));
    setup({ pages: [page(0, 1000), page(1000, 1000), page(2000, 5)] });
    const res = await POST(makeReq(valid));
    await expect(res.json()).resolves.toEqual({ ok: true, recipients: 2005, emailed: 0, emailFailed: 0, emailConfigured: false });
    expect(adminRef.current!.callsFor("notification_preferences", "select")).toHaveLength(3);
    // Inbox rows are written in bounded chunks, one row per recipient overall.
    const inserts = adminRef.current!.callsFor("messages", "insert");
    expect(inserts.length).toBeGreaterThan(1);
    expect(inserts.every((c) => (c.payload as unknown[]).length <= 500)).toBe(true);
    expect(inserts.reduce((n, c) => n + (c.payload as unknown[]).length, 0)).toBe(2005);
  });

  it("stops after one request when the first page is not full, and sends nothing to an empty audience", async () => {
    setup({ pages: [[]] });
    const res = await POST(makeReq(valid));
    await expect(res.json()).resolves.toEqual({ ok: true, recipients: 0, emailed: 0, emailFailed: 0 });
    expect(adminRef.current!.callsFor("notification_preferences", "select")).toHaveLength(1);
    expect(adminRef.current!.callsFor("messages")).toHaveLength(0);
    expect(broadcastToMembers).not.toHaveBeenCalled();
  });

  it("returns lookup_failed when the lookup errors", async () => {
    setup({ adminResult: (table) => (table === "notification_preferences" ? { error: { message: "nope" } } : { data: null }) });
    const res = await POST(makeReq(valid));
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "lookup_failed" });
  });

  it("does not email without a Resend key", async () => {
    setup();
    const res = await POST(makeReq(valid));
    await expect(res.json()).resolves.toEqual({ ok: true, recipients: 2, emailed: 0, emailFailed: 0, emailConfigured: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the subject as typed and escapes only the HTML body", async () => {
    process.env.RESEND_API_KEY = "re_test";
    setup({ pages: [[prefRow(1)]] });
    await POST(makeReq(valid));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.to).toBe("m1@example.org");
    expect(sent.subject).toBe("Board & Staff <update>");
    expect(sent.html).toContain("Board &amp; Staff &lt;update&gt;</h2>");
    // Shared layer: text alternative, reply-to, and a link to change preferences.
    expect(sent.text).toContain("Line one\nLine <two>");
    expect(sent.reply_to).toBeTruthy();
    expect(sent.html).toMatch(/href="[^"]*\/account"/);
    expect(sent.html).toContain("/account/settings");
    expect(sent.html).toContain("Line one<br/>Line &lt;two&gt;");
    expect(sent.html).not.toContain("<update>");
    // The inbox copy is stored as typed too.
    const [insert] = adminRef.current!.callsFor("messages", "insert");
    expect((insert.payload as { subject: string }[])[0].subject).toBe("Board & Staff <update>");
  });

  it("emails in bounded batches and reports sent and failed counts", async () => {
    process.env.RESEND_API_KEY = "re_test";
    // 25 recipients: 23 with an email address, 2 without.
    const rows = Array.from({ length: 25 }, (_, i) => prefRow(i, i < 2 ? null : `m${i}@example.org`));
    setup({ pages: [rows] });
    let inFlight = 0;
    let peak = 0;
    let n = 0;
    fetchMock.mockImplementation(async () => {
      const call = n++;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      if (call === 3) throw new Error("network");
      return { ok: call % 5 !== 0 }; // calls 0, 5, 10, 15, 20 are rejected by the provider
    });
    const res = await POST(makeReq(valid));
    await expect(res.json()).resolves.toEqual({ ok: true, recipients: 25, emailed: 17, emailFailed: 6, emailConfigured: true });
    expect(fetchMock).toHaveBeenCalledTimes(23);
    expect(peak).toBeLessThanOrEqual(10);
    expect(peak).toBeGreaterThan(1);
    const [audit] = adminRef.current!.callsFor("admin_audit_log", "insert");
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      action: "announcement_broadcast",
      details: { recipients: 25, emailed: 17, email_failed: 6 },
    });
  });

  it("reports how many inbox messages were written when a later chunk fails", async () => {
    const rows = Array.from({ length: 600 }, (_, i) => prefRow(i));
    let inserts = 0;
    setup({
      adminResult: (table, op) => {
        if (table === "notification_preferences") return { data: rows };
        if (table === "messages" && op === "insert") return ++inserts === 2 ? { error: { message: "boom" } } : { data: null };
        return { data: null };
      },
    });
    const res = await POST(makeReq(valid));
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "insert_failed", delivered: 500 });
  });

  it("fans out in-app notifications only for the ABCAC announcements audience", async () => {
    setup();
    await POST(makeReq(valid));
    expect(broadcastToMembers).toHaveBeenCalledTimes(1);
    setup();
    await POST(makeReq({ ...valid, audience: "icrc_updates" }));
    expect(broadcastToMembers).toHaveBeenCalledTimes(1);
  });
});
