import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeClient } from "./helpers/supabase-fake";

// Admin → Change Requests: the owner's console.
//
// Node environment, no DOM: what is tested here is the part that must hold
// regardless of what the interface draws —
//
//   • a decline without a written reason is REFUSED, before any write;
//   • a non-admin (including the limited-staff tier) is refused;
//   • the "use server" file exports nothing but async functions, because an
//     `export const` there type-checks, lints, passes tests and then breaks
//     `next build`;
//   • the nav item is where it is meant to be;
//   • "Copy for Claude" assembles a block a developer can act on and leaks
//     nobody else's email address.
//
// No real member data anywhere: every fixture below is invented.

const ROOT = path.resolve(__dirname, "..");
const ACTIONS_FILE = path.join(ROOT, "src", "app", "(admin)", "admin", "change-requests", "actions.ts");

// ── Mocks ────────────────────────────────────────────────────────────────────

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

const resolveCaller = vi.fn();
const getRequest = vi.fn();
const addMessage = vi.fn();
const updateRequest = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => serverRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/change-requests-server", () => ({
  resolveCaller: (...args: unknown[]) => resolveCaller(...args),
  getRequest: (...args: unknown[]) => getRequest(...args),
  addMessage: (...args: unknown[]) => addMessage(...args),
  updateRequest: (...args: unknown[]) => updateRequest(...args),
}));

import {
  replyToRequest,
  setRequestPriority,
  setRequestStatus,
} from "@/app/(admin)/admin/change-requests/actions";
import {
  authorRoleLabel,
  changeRequestMarkdown,
  redactOtherEmails,
} from "@/components/admin/change-request-controls";
import type { ChangeRequestMessageRow, ChangeRequestRow } from "@/lib/change-requests";

// ── Fixtures (invented: no real member or staff data) ────────────────────────

const REQUESTER_EMAIL = "dana.staff@example.test";

const REQUEST: ChangeRequestRow = {
  id: "cr-1",
  requester_id: "user-requester",
  requester_name: "Dana Staff",
  requester_email: REQUESTER_EMAIL,
  title: "Approvals table needs the submitted date first",
  body: "On the approvals queue the submitted date is the last column. It is the thing I sort by, so it should be first. Ask kim.other@example.test if you need the history.",
  page_path: "/admin/approvals",
  page_label: "Admin · Approvals",
  page_title: "Account Approvals",
  surface: "admin",
  viewport: "1440x900",
  status: "new",
  priority: "normal",
  category: null,
  ai_triage: null,
  decided_by: null,
  decided_at: null,
  decision_note: null,
  created_at: "2026-12-01T18:04:00Z",
  updated_at: "2026-12-02T15:30:00Z",
};

const THREAD: ChangeRequestMessageRow[] = [
  {
    id: "m-1",
    request_id: "cr-1",
    author_id: "user-requester",
    author_name: "Dana Staff",
    author_role: "requester",
    body: "Adding: the same is true of the documents queue.",
    created_at: "2026-12-01T18:10:00Z",
  },
  {
    id: "m-2",
    request_id: "cr-1",
    author_id: null,
    author_name: null,
    author_role: "assistant",
    body: "This is a column order change in the approvals page table head and body.",
    created_at: "2026-12-01T18:11:00Z",
  },
  {
    id: "m-3",
    request_id: "cr-1",
    author_id: "user-owner",
    author_name: "Owner Example",
    author_role: "owner",
    body: "Makes sense. Queued for this week. Reply here (not to pat.someone@example.test) if it is urgent.",
    created_at: "2026-12-02T15:30:00Z",
  },
];

function setup(opts: { caller?: Record<string, unknown> | null; request?: ChangeRequestRow | null } = {}) {
  const caller =
    opts.caller === undefined
      ? { userId: "user-owner", role: "admin", name: "Owner Example", email: "owner@example.test" }
      : opts.caller;
  const request = opts.request === undefined ? REQUEST : opts.request;

  serverRef.current = makeClient({ id: "user-owner" }, () => ({ data: null }));
  resolveCaller.mockResolvedValue(caller);
  getRequest.mockResolvedValue({ ok: true, request, messages: THREAD });
  addMessage.mockResolvedValue({ ok: true, message: THREAD[2] });
  updateRequest.mockResolvedValue({ ok: true, request });
}

beforeEach(() => {
  revalidatePath.mockClear();
  resolveCaller.mockReset();
  getRequest.mockReset();
  addMessage.mockReset();
  updateRequest.mockReset();
});

// ─────────────────────────────────────────────────────────────────────────────
// Declining requires a written reason
// ─────────────────────────────────────────────────────────────────────────────

describe("setRequestStatus — declining requires a written reason", () => {
  for (const note of [undefined, null, "", "   ", "\n\t "] as (string | null | undefined)[]) {
    it(`refuses a decline with note ${JSON.stringify(note)} and writes nothing`, async () => {
      setup();
      expect(await setRequestStatus("cr-1", "declined", note)).toEqual({
        ok: false,
        error: "decision_note_required",
      });
      expect(updateRequest).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it("refuses the decline BEFORE it even looks the request up", async () => {
    setup();
    await setRequestStatus("cr-1", "declined", "");
    // The rule is not a late guard behind a read: nothing is touched at all.
    expect(getRequest).not.toHaveBeenCalled();
    expect(resolveCaller).not.toHaveBeenCalled();
  });

  it("accepts a decline that carries a reason, and puts the reason in the thread", async () => {
    setup();
    const res = await setRequestStatus("cr-1", "declined", "  The exam vendor owns this screen.  ");
    expect(res).toEqual({ ok: true });

    expect(updateRequest).toHaveBeenCalledWith(expect.anything(), "cr-1", {
      status: "declined",
      decisionNote: "The exam vendor owns this screen.",
      decidedBy: "user-owner",
    });
    // The requester reads the thread, so a decline is never only a chip change.
    expect(addMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestId: "cr-1",
        authorRole: "owner",
        body: "The exam vendor owns this screen.",
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/admin/change-requests");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/change-requests/cr-1");
  });

  it("does not require a note for any other status, and leaves a system turn", async () => {
    for (const status of ["new", "needs_info", "accepted", "in_progress", "shipped"]) {
      setup();
      expect(await setRequestStatus("cr-1", status)).toEqual({ ok: true });
      expect(addMessage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ authorRole: "system" }),
      );
    }
  });

  it("refuses a status that is not in the vocabulary", async () => {
    setup();
    expect(await setRequestStatus("cr-1", "wontfix", "because")).toEqual({
      ok: false,
      error: "bad_status",
    });
    expect(updateRequest).not.toHaveBeenCalled();
  });

  it("answers request_not_found when the row is not readable", async () => {
    setup({ request: null });
    expect(await setRequestStatus("cr-1", "accepted")).toEqual({
      ok: false,
      error: "request_not_found",
    });
    expect(updateRequest).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Who may answer
// ─────────────────────────────────────────────────────────────────────────────

describe("every action re-checks the caller server-side", () => {
  const calls: [string, () => Promise<{ ok: boolean }>][] = [
    ["setRequestStatus", () => setRequestStatus("cr-1", "accepted")],
    ["setRequestPriority", () => setRequestPriority("cr-1", "high")],
    ["replyToRequest", () => replyToRequest("cr-1", "Looking at this now.")],
  ];

  for (const [name, call] of calls) {
    it(`${name} refuses a signed-out caller`, async () => {
      setup({ caller: null });
      expect(await call()).toEqual({ ok: false, error: "unauthorized" });
      expect(updateRequest).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    // `staff` is the limited read-only tier (migration 064): it may open the
    // console and read this queue, and may not answer anything in it.
    for (const role of ["member", "staff", null, "", "administrator"]) {
      it(`${name} refuses a caller whose role is ${JSON.stringify(role)}`, async () => {
        setup({
          caller: { userId: "user-x", role, name: "Someone Example", email: "x@example.test" },
        });
        expect(await call()).toEqual({ ok: false, error: "forbidden" });
        expect(updateRequest).not.toHaveBeenCalled();
        expect(addMessage).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
      });
    }

    it(`${name} allows an admin and a superadmin`, async () => {
      for (const role of ["admin", "superadmin"]) {
        setup({ caller: { userId: "user-owner", role, name: "Owner Example", email: null } });
        expect((await call()).ok).toBe(true);
      }
    });
  }
});

describe("replyToRequest", () => {
  it("refuses an empty reply without reaching the data layer", async () => {
    setup();
    expect(await replyToRequest("cr-1", "   ")).toEqual({ ok: false, error: "reply_empty" });
    expect(resolveCaller).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("posts an 'owner' turn — never a requester or assistant one", async () => {
    setup();
    expect(await replyToRequest("cr-1", "  Having a look.  ")).toEqual({ ok: true });
    expect(addMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ authorRole: "owner", body: "Having a look.", userId: "user-owner" }),
    );
  });

  it("refuses a reply past the column limit", async () => {
    setup();
    const res = await replyToRequest("cr-1", "x".repeat(8001));
    expect(res).toEqual({ ok: false, error: "reply_too_long" });
    expect(addMessage).not.toHaveBeenCalled();
  });
});

describe("setRequestPriority", () => {
  it("refuses a priority outside the vocabulary", async () => {
    setup();
    expect(await setRequestPriority("cr-1", "whenever")).toEqual({
      ok: false,
      error: "bad_priority",
    });
    expect(updateRequest).not.toHaveBeenCalled();
  });

  it("sets a known priority and does not touch the status", async () => {
    setup();
    expect(await setRequestPriority("cr-1", "urgent")).toEqual({ ok: true });
    expect(updateRequest).toHaveBeenCalledWith(expect.anything(), "cr-1", { priority: "urgent" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The "use server" file's export surface
// ─────────────────────────────────────────────────────────────────────────────

describe("actions.ts export surface", () => {
  const source = readFileSync(ACTIONS_FILE, "utf8");

  it('is a "use server" file', () => {
    expect(source.trimStart().startsWith('"use server"')).toBe(true);
  });

  it("exports no const — that breaks `next build` while tsc, lint and tests pass", () => {
    expect(source).not.toMatch(/^\s*export\s+const\b/m);
    expect(source).not.toMatch(/^\s*export\s+(let|var)\b/m);
    expect(source).not.toMatch(/^\s*export\s+default\b/m);
    expect(source).not.toMatch(/^\s*export\s*\{/m);
  });

  it("exports async functions only", () => {
    const exports = source.match(/^\s*export\s+[^\n]*/gm) ?? [];
    expect(exports.length).toBeGreaterThan(0);
    for (const line of exports) {
      expect(line.trim()).toMatch(/^export async function \w+\(/);
    }
  });

  it("gates every exported action on isAdminRole", () => {
    const names = (source.match(/^export async function (\w+)/gm) ?? []).map((l) =>
      l.replace("export async function ", ""),
    );
    expect(names.sort()).toEqual(["replyToRequest", "setRequestPriority", "setRequestStatus"]);
    expect(source).toContain("isAdminRole");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Nav
// ─────────────────────────────────────────────────────────────────────────────

describe("admin nav", () => {
  const nav = readFileSync(path.join(ROOT, "src", "components", "admin", "admin-nav.tsx"), "utf8");

  it("has a Change Requests item pointing at the console", () => {
    expect(nav).toContain('{ label: "Change Requests", href: "/admin/change-requests" }');
  });

  it("sits directly after Inbox", () => {
    const items = [...nav.matchAll(/\{\s*label:\s*"([^"]+)",\s*href:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(items.indexOf("Change Requests")).toBe(items.indexOf("Inbox") + 1);
  });

  it("carries no count key, which would need the admin layout to supply one", () => {
    expect(nav).not.toMatch(/href: "\/admin\/change-requests", count/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Console pages
// ─────────────────────────────────────────────────────────────────────────────

describe("console pages", () => {
  const queue = readFileSync(
    path.join(ROOT, "src", "app", "(admin)", "admin", "change-requests", "page.tsx"),
    "utf8",
  );
  const detail = readFileSync(
    path.join(ROOT, "src", "app", "(admin)", "admin", "change-requests", "[id]", "page.tsx"),
    "utf8",
  );

  it("are dynamic — a triage queue must never be served from a build cache", () => {
    for (const src of [queue, detail]) {
      expect(src).toMatch(/export const dynamic = "force-dynamic"/);
    }
  });

  it("render dates through @/lib/format, never toLocaleDateString", () => {
    for (const src of [queue, detail]) {
      expect(src).toContain('from "@/lib/format"');
      expect(src).not.toContain("toLocaleDateString");
      expect(src).not.toContain("toLocaleString");
    }
  });

  it("read through the change-request data layer rather than querying Supabase themselves", () => {
    expect(queue).toContain('from "@/lib/change-requests-server"');
    expect(detail).toContain('from "@/lib/change-requests-server"');
    for (const src of [queue, detail]) {
      expect(src).not.toContain('.from("change_requests")');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Copy for Claude
// ─────────────────────────────────────────────────────────────────────────────

describe("authorRoleLabel", () => {
  it("labels every role the migration allows", () => {
    expect(authorRoleLabel("requester")).toBe("Requester");
    expect(authorRoleLabel("owner")).toBe("ABCAC (owner)");
    expect(authorRoleLabel("assistant")).toBe("AI assistant");
    expect(authorRoleLabel("system")).toBe("System");
  });

  it("never renders a bare database value for something it does not know", () => {
    expect(authorRoleLabel("robot")).toBe("Unknown");
    expect(authorRoleLabel(null)).toBe("Unknown");
    expect(authorRoleLabel(undefined)).toBe("Unknown");
  });
});

describe("redactOtherEmails", () => {
  it("keeps the requester's own address and removes every other", () => {
    const out = redactOtherEmails(
      `write to ${REQUESTER_EMAIL} or kim.other@example.test`,
      REQUESTER_EMAIL,
    );
    expect(out).toContain(REQUESTER_EMAIL);
    expect(out).not.toContain("kim.other@example.test");
    expect(out).toContain("[email removed]");
  });

  it("removes everything when there is no requester address to keep", () => {
    expect(redactOtherEmails("kim.other@example.test", null)).toBe("[email removed]");
    expect(redactOtherEmails("kim.other@example.test", "")).toBe("[email removed]");
  });

  it("matches the requester's address whatever its case", () => {
    const out = redactOtherEmails("DANA.STAFF@EXAMPLE.TEST wrote this", REQUESTER_EMAIL);
    expect(out).toContain("DANA.STAFF@EXAMPLE.TEST");
  });

  it("leaves text with no address alone", () => {
    expect(redactOtherEmails("no addresses here", REQUESTER_EMAIL)).toBe("no addresses here");
  });
});

describe("changeRequestMarkdown", () => {
  const md = changeRequestMarkdown(REQUEST, THREAD);

  it("leads with the title and carries the description as written", () => {
    expect(md.split("\n")[0]).toBe(`# Change request: ${REQUEST.title}`);
    expect(md).toContain("the submitted date is the last column");
  });

  it("names the route and the page", () => {
    expect(md).toContain("- Route: `/admin/approvals`");
    expect(md).toContain("- Page: Admin · Approvals");
  });

  it("names the source files behind that page — this is what makes it actionable", () => {
    expect(md).toContain("## Source files behind that page");
    expect(md).toContain("- `src/app/(admin)/admin/approvals/page.tsx`");
    expect(md).toContain("- `src/components/admin/account-approval-actions.tsx`");
  });

  it("carries the whole thread, in order, labelled by role", () => {
    for (const m of THREAD) {
      expect(md).toContain(m.body.replace("pat.someone@example.test", "[email removed]"));
    }
    const positions = THREAD.map((m) => md.indexOf(m.body.slice(0, 20)));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(md).toContain("### Requester");
    expect(md).toContain("### AI assistant");
    expect(md).toContain("### ABCAC (owner)");
  });

  it("ends with the request id and its status", () => {
    expect(md).toContain("- Request id: `cr-1`");
    expect(md).toContain("- Status: New");
    expect(md).toContain("- Priority: Normal");
  });

  it("contains no email address other than the requester's own", () => {
    const found = md.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    expect(found.length).toBeGreaterThan(0); // the requester's own is in there
    expect([...new Set(found.map((e) => e.toLowerCase()))]).toEqual([REQUESTER_EMAIL]);
  });

  it("renders cleanly with no triage, which is the normal case", () => {
    expect(md).not.toContain("## AI triage");
    expect(() => changeRequestMarkdown({ ...REQUEST, ai_triage: null }, [])).not.toThrow();
    expect(changeRequestMarkdown(REQUEST, [])).toContain(
      "(No replies yet — the description above is the whole request.)",
    );
  });

  it("includes the triage summary and suggested files when there is triage", () => {
    const withTriage = changeRequestMarkdown(
      {
        ...REQUEST,
        ai_triage: {
          summary: "Column order change on one table.",
          category: "copy",
          effort: "small",
          files: ["src/app/(admin)/admin/approvals/page.tsx"],
          questions: ["Should the documents queue change too?"],
          model: "claude-test",
        },
      },
      THREAD,
    );
    expect(withTriage).toContain("## AI triage");
    expect(withTriage).toContain("Column order change on one table.");
    expect(withTriage).toContain("Files the assistant suggested:");
    expect(withTriage).toContain("- `src/app/(admin)/admin/approvals/page.tsx`");
    expect(withTriage).toContain("Should the documents queue change too?");
  });

  it("says so plainly when the route is not in the page map", () => {
    const out = changeRequestMarkdown({ ...REQUEST, page_path: "/admin/not-a-real-page" }, []);
    expect(out).toContain("not in the page map");
  });

  it("survives a triage value of the wrong shape entirely", () => {
    for (const bad of ["nonsense", 42, [], { files: "not-a-list" }] as unknown[]) {
      const out = changeRequestMarkdown(
        { ...REQUEST, ai_triage: bad as ChangeRequestRow["ai_triage"] },
        THREAD,
      );
      expect(out).toContain("## Conversation");
    }
  });
});
