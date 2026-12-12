// ─────────────────────────────────────────────────────────────────────────────
// ABCAC's SIDE OF AN APPLICATION'S MESSAGE THREAD
//
// Migration 076 gives every application and every exam registration a thread.
// #244 shipped the member's end of it. This covers the administrator's end:
// the two server actions that post ABCAC's turn, and the two console pages
// that mount the panel.
//
// WHAT THESE TESTS ARE FOR
//   The thread is the one place where a member asks for help and expects a
//   human. Three things can go wrong quietly, and each has a test below that
//   fails in BOTH directions:
//
//   1. A caller who may not reply gets to reply. 076 grants INSERT to
//      `is_admin()` only, and `isAdminRole` is deliberately FALSE for the
//      limited-staff tier. If the action gated on `isStaffRole` instead, the
//      database would refuse the write and staff would see a masked error with
//      no idea why — so the gate is asserted for staff specifically, not only
//      for a member and a signed-out caller.
//
//      The UI side of the same question is NOT a second boolean. An earlier
//      draft of this work threaded a `canPost` prop in from the server page,
//      and tests/admin-write-gates.test.ts rejected it: `useCanWrite()` is the
//      console's one definition of "may write", and a capability computed in a
//      server component cannot have come from it. The composer is wrapped in
//      `ReadOnlyFieldset` instead, which reads that hook itself. These tests
//      assert the wrapper, and assert the prop has NOT come back.
//   2. A reply is filed against the wrong record. The two subject columns are
//      asserted per action, and the unused one asserted explicitly null —
//      076's CHECK wants exactly one set, and "absent" and "null" are not the
//      same payload.
//   3. A failed thread read is drawn as an empty thread. "No messages yet" on
//      a record somebody is waiting on is a lie the panel must not tell, so
//      the pages are read for the load-error wiring.
//
//   And the over-firing direction throughout: an administrator's reply must
//   actually land, with both sides' pages revalidated. A gate that refuses
//   everybody is as broken as one that refuses nobody.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => serverRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { postAdminApplicationMessage } from "@/app/(admin)/admin/applications/[id]/actions";
import { postAdminTestingMessage } from "@/app/(admin)/admin/testing/[id]/actions";

const POSTED = {
  id: "msg1",
  application_id: "app1",
  testing_request_id: null,
  member_id: "member1",
  author_id: "admin1",
  author_name: "Ada Staff",
  author_role: "admin",
  body: "Your transcript arrived.",
  read_by_member_at: null,
  read_by_admin_at: "2026-12-12T00:00:00.000Z",
  created_at: "2026-12-12T00:00:00.000Z",
};

/** A caller with `role`, and an insert on the thread that lands. */
function setup(opts: { user: { id: string } | null; role: string | null; insert?: ResultFor }) {
  const insert = opts.insert;
  serverRef.current = makeClient(opts.user, (table, op) => {
    if (table === "profiles") {
      return { data: { portal_role: opts.role, first_name: "Ada", last_name: "Staff", email: "ada@abcac.org" } };
    }
    if (table === "application_messages") {
      if (insert) return insert(table, op);
      return { data: POSTED };
    }
    return { data: null };
  });
}

function threadCalls() {
  return serverRef.current!.callsFor("application_messages", "insert");
}

beforeEach(() => {
  revalidatePath.mockClear();
});

describe("who may reply on an application thread", () => {
  it("refuses a caller with no session, and touches the thread table zero times", async () => {
    setup({ user: null, role: null });
    const result = await postAdminApplicationMessage("app1", "Hello");
    expect(result.ok).toBe(false);
    expect(threadCalls()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a plain member caller", async () => {
    setup({ user: { id: "u1" }, role: "member" });
    const result = await postAdminApplicationMessage("app1", "Hello");
    expect(result.ok).toBe(false);
    expect(threadCalls()).toHaveLength(0);
  });

  // The one that matters. 076 grants INSERT to is_admin() only; limited staff
  // can read the thread and must be told they cannot answer it, rather than
  // having the database refuse their write.
  it("refuses the limited-staff tier, and says so in words a person can act on", async () => {
    setup({ user: { id: "s1" }, role: "staff" });
    const result = await postAdminApplicationMessage("app1", "Hello");
    expect(result).toEqual({
      ok: false,
      error: "Only an administrator can reply on an application thread.",
    });
    expect(threadCalls()).toHaveLength(0);
  });

  it("refuses an empty record id before reading anything", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    const result = await postAdminApplicationMessage("", "Hello");
    expect(result.ok).toBe(false);
    expect(serverRef.current!.calls).toHaveLength(0);
  });

  // The over-firing direction: a gate that refuses an administrator too is
  // just as broken as one that refuses nobody.
  it("LETS AN ADMINISTRATOR THROUGH, and revalidates both sides' pages", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    const result = await postAdminApplicationMessage("app1", "Your transcript arrived.");
    expect(result).toEqual({ ok: true });
    expect(threadCalls()).toHaveLength(1);
    expect(revalidatePath.mock.calls.map((c) => c[0])).toEqual([
      "/admin/applications/app1",
      "/account/applications/app1",
      "/account/applications",
    ]);
  });
});

describe("what ABCAC's turn is written as", () => {
  it("stamps author_role 'admin' — settled on the server, not taken from the call", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    await postAdminApplicationMessage("app1", "Hello");
    expect((threadCalls()[0].payload as Record<string, unknown>).author_role).toBe("admin");
  });

  it("stamps the admin read column and leaves the member's null — the author has read their own message", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    await postAdminApplicationMessage("app1", "Hello");
    const payload = threadCalls()[0].payload as Record<string, unknown>;
    expect(typeof payload.read_by_admin_at).toBe("string");
    expect(payload.read_by_member_at).toBeUndefined();
  });

  it("never sends member_id — 076 derives it with a trigger that raises rather than guessing", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    await postAdminApplicationMessage("app1", "Hello");
    expect(Object.keys(threadCalls()[0].payload as Record<string, unknown>)).not.toContain("member_id");
  });

  it("files an application reply against application_id, with testing_request_id explicitly null", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    await postAdminApplicationMessage("app7", "Hello");
    const payload = threadCalls()[0].payload as Record<string, unknown>;
    expect(payload.application_id).toBe("app7");
    expect(payload.testing_request_id).toBeNull();
  });

  it("files an exam reply against testing_request_id, with application_id explicitly null", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    const result = await postAdminTestingMessage("tr7", "Your seat is confirmed.");
    expect(result).toEqual({ ok: true });
    const payload = threadCalls()[0].payload as Record<string, unknown>;
    expect(payload.testing_request_id).toBe("tr7");
    expect(payload.application_id).toBeNull();
  });

  it("refuses an empty body without touching the thread table", async () => {
    setup({ user: { id: "admin1" }, role: "admin" });
    const result = await postAdminApplicationMessage("app1", "   \n  ");
    expect(result.ok).toBe(false);
    expect(threadCalls()).toHaveLength(0);
  });

  it("does not report a failed insert as a sent message, and revalidates nothing", async () => {
    setup({
      user: { id: "admin1" },
      role: "admin",
      insert: () => ({ data: null, error: { message: "boom", code: "42501" } }),
    });
    const result = await postAdminApplicationMessage("app1", "Hello");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toMatch(/boom|42501/);
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  // supabase-js resolves a rowless insert with data: null and error: null.
  it("does not report a rowless insert as a sent message either", async () => {
    setup({ user: { id: "admin1" }, role: "admin", insert: () => ({ data: null }) });
    const result = await postAdminApplicationMessage("app1", "Hello");
    expect(result.ok).toBe(false);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HOW THE CONSOLE PAGES MOUNT THE PANEL
//
// These are source-text assertions, read through `blankComments` so a sentence
// that only exists in a comment cannot make one pass. Both pages are server
// components that reach for Supabase, so invoking them here is not an option.
// ─────────────────────────────────────────────────────────────────────────────

const PAGES = [
  {
    label: "admin applications detail",
    path: "src/app/(admin)/admin/applications/[id]/page.tsx",
    subject: '{ kind: "application", id: application.id }',
    bind: "postAdminApplicationMessage.bind(null, application.id)",
  },
  {
    label: "admin exam registration detail",
    path: "src/app/(admin)/admin/testing/[id]/page.tsx",
    subject: '{ kind: "testing_request", id: request.id }',
    bind: "postAdminTestingMessage.bind(null, request.id)",
  },
] as const;

function body(path: string) {
  return blankComments(readFileSync(path, "utf8"));
}

describe("blanking works", () => {
  it("the file's own comments are gone from the blanked text but present in the raw file", () => {
    const raw = readFileSync(PAGES[0].path, "utf8");
    expect(raw).toContain("THE MESSAGE THREAD");
    expect(blankComments(raw)).not.toContain("THE MESSAGE THREAD");
  });
});

describe.each(PAGES)("$label mounts the thread", (page) => {
  it("renders the panel on the admin side", () => {
    const text = body(page.path);
    expect(text).toContain("<ApplicationThread");
    expect(text).toContain('side="admin"');
  });

  it("reads the right subject", () => {
    expect(body(page.path)).toContain(`listThreadMessages(sb, ${page.subject})`);
  });

  it("reads the thread with the caller's own session, never the service-role client", () => {
    const text = body(page.path);
    expect(text).toContain("listThreadMessages(sb,");
    expect(text).not.toContain("listThreadMessages(admin");
    expect(text).not.toContain("markThreadRead(admin");
  });

  it("hands a failed read down as a load error instead of an empty thread", () => {
    const text = body(page.path);
    // THREAD_LOAD_ERROR_STAFF, not `thread.error`: the latter is the member's
    // sentence and ends "nothing you sent has been lost", which is not true of
    // the administrator and tells them nothing. The branch is on `unreadable`,
    // which is always present, so this call site cannot be the one that forgets
    // to ask whether the read answered.
    expect(text).toContain(
      "loadError={thread.unreadable.length > 0 ? THREAD_LOAD_ERROR_STAFF : null}",
    );
    expect(text).not.toContain("loadError={thread.ok ? null : thread.error}");
    expect(text).toContain("thread.ok ? thread.messages : []");
    expect(text).not.toContain("messages={[]}");
  });

  it("stamps the thread read as admin only after a successful read", () => {
    expect(body(page.path)).toContain('thread.ok ? await markThreadRead(sb, "admin", threadMessages) : null');
  });

  // The page must NOT answer "may this caller write". That question has one
  // answer, `useCanWrite()`, and only a client component can ask it.
  it("does not invent a second definition of the write capability", () => {
    const text = body(page.path);
    expect(text).not.toContain("canPost");
    expect(text).not.toContain("cannotPostNote");
    expect(text).not.toContain("isAdminRole");
  });

  it("binds the record id onto the action rather than closing over it", () => {
    expect(body(page.path)).toContain(page.bind);
  });
});

describe("the panel speaks to whichever side is reading it", () => {
  const text = body("src/components/application-thread.tsx");

  it("confirms a sent message differently for a member and for ABCAC", () => {
    const folded = text.replace(/\s+/g, " ");
    expect(folded).toContain("Sent. The administrator will see it with this record.");
    expect(folded).toContain("Sent. The member sees it in their portal, with this record.");
  });

  // The write region is the composer, and the conversation above it is record
  // data — so the repo's rule says disable, not hide, and it says to read the
  // capability here rather than take it as a prop.
  it("wraps the composer in ReadOnlyFieldset and takes no capability prop", () => {
    expect(text).toContain("<ReadOnlyFieldset action=");
    expect(text).toContain("</ReadOnlyFieldset>");
    expect(text).not.toContain("canPost");
    expect(text).not.toContain("cannotPostNote");
  });

  // CanWriteContext defaults to true, so the member portal — which mounts no
  // provider — is unaffected. If that default ever flipped, every member would
  // silently lose the ability to ask a question, so it is pinned here.
  it("relies on a context default of true, which is pinned", () => {
    const capabilities = body("src/components/admin/admin-capabilities.tsx");
    expect(capabilities).toContain("createContext(true)");
  });
});
