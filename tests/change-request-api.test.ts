import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type FakeClient, type ResultFor } from "./helpers/supabase-fake";

/**
 * Tests for the change-request API routes and the data layer underneath them.
 *
 * What is faked, and why:
 *  - @anthropic-ai/sdk, so the chat route never reaches a provider. The fake
 *    `messages.stream()` is also how we force a provider failure.
 *  - @/lib/supabase/server, so every route runs against the chainable fake in
 *    tests/helpers/supabase-fake.ts and we can read back the rows it tried to
 *    write. No real member data is involved anywhere here.
 *  - @/lib/assistant/rate-limit is left REAL for the limiter (12/minute is far
 *    above what one test does) but its key is asserted nowhere; the tests care
 *    about the auth, role and role-forging gates.
 *
 * The invariants worth protecting:
 *  - an absent API key is not an error — the pop-out still works
 *  - a provider failure is not a 500
 *  - a non-staff caller gets nowhere
 *  - a requester can never post ABCAC's answer
 *  - ?scope=all is ignored for anyone who is not an admin
 *  - a request is never lost because its transcript would not insert
 */

const stream = vi.fn();

vi.mock("@anthropic-ai/sdk", () => {
  class Anthropic {
    messages = { stream };
  }
  return { default: Anthropic };
});

/** The fake the mocked `createSupabaseServerClient()` hands out this test. */
let fake: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => fake.client,
  createSupabaseAdminClient: () => fake.client,
}));

import { POST as chat } from "@/app/api/change-requests/chat/route";
import { GET as list, POST as create } from "@/app/api/change-requests/route";
import { GET as readOne, PATCH as patch } from "@/app/api/change-requests/[id]/route";
import { POST as postMessage } from "@/app/api/change-requests/[id]/messages/route";
import { createRequest } from "@/lib/change-requests-server";
import { normalizePageContext } from "@/lib/change-requests";

const STAFF_ID = "11111111-1111-1111-1111-111111111111";
const ADMIN_ID = "22222222-2222-2222-2222-222222222222";
const OTHER_ID = "33333333-3333-3333-3333-333333333333";
const REQUEST_ID = "44444444-4444-4444-4444-444444444444";

/** A stored request row. Invented ids only — nothing here is a real member. */
function requestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    requester_id: STAFF_ID,
    requester_name: "Test Staff",
    requester_email: "staff@example.test",
    title: "Fix the approvals column",
    body: "The renewal date is wrong.",
    page_path: "/admin/approvals",
    page_label: "Approvals",
    page_title: "Approvals — ABCAC",
    surface: "admin",
    viewport: "1440x900",
    status: "new",
    priority: "normal",
    category: null,
    ai_triage: null,
    decided_by: null,
    decided_at: null,
    decision_note: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "55555555-5555-5555-5555-555555555555",
    request_id: REQUEST_ID,
    author_id: STAFF_ID,
    author_name: "Test Staff",
    author_role: "requester",
    body: "The renewal date is wrong.",
    created_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * Point the mocked `createSupabaseServerClient()` at a fake signed in as
 * `role`, resolving each (table, op) through `resultFor`.
 */
function signIn(
  role: string | null,
  userId = STAFF_ID,
  resultFor: ResultFor = () => ({ data: null, error: null }),
): void {
  fake = makeClient(userId ? { id: userId } : null, (table, op) => {
    if (table === "profiles" && op === "select") {
      return {
        data: role
          ? { portal_role: role, first_name: "Test", last_name: "Staff", email: "staff@example.test" }
          : null,
        error: null,
      };
    }
    return resultFor(table, op);
  });
}

function post(url: string, body: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The chat route's body: one turn plus the page it was raised from. */
const CHAT_BODY = {
  messages: [{ role: "user", content: "The renewal date in this table is wrong." }],
  page: { path: "/admin/approvals", label: "Approvals", surface: "admin" },
};

function structuredReply(): string {
  return JSON.stringify({
    reply: "Which renewal date should it show?",
    draft_ready: true,
    title: "Fix the approvals renewal date",
    description: "The approvals table shows the wrong renewal date.",
    priority: "normal",
    summary: "Wrong renewal date in the approvals table.",
    category: "bug",
    files: [],
    effort: "small",
    questions: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ANTHROPIC_API_KEY = "test-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
  stream.mockReturnValue({
    finalMessage: () =>
      Promise.resolve({ stop_reason: "end_turn", content: [{ type: "text", text: structuredReply() }] }),
  });
  signIn("admin");
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/change-requests/chat
// ─────────────────────────────────────────────────────────────────────────────

describe("POST /api/change-requests/chat — who gets in", () => {
  it("401 with no session", async () => {
    fake = makeClient(null);
    const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
    expect(res.status).toBe(401);
    expect(stream).not.toHaveBeenCalled();
  });

  it("403 for a signed-in member — this assistant names source files", async () => {
    signIn("member", OTHER_ID);
    const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(stream).not.toHaveBeenCalled();
  });

  it("lets limited staff in", async () => {
    signIn("staff");
    const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
    expect(res.status).toBe(200);
    expect(stream).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/change-requests/chat — answers", () => {
  it("returns the reply, the draft and the triage", async () => {
    const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(true);
    expect(body.reply).toContain("Which renewal date");
    expect(body.draft.title).toBe("Fix the approvals renewal date");
    expect(body.triage.category).toBe("bug");
  });

  it("answers 200 with configured:false and a usable reply when there is no API key", async () => {
    for (const value of [undefined, "   ", "YOUR_ANTHROPIC_API_KEY"]) {
      if (value === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = value;

      const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.configured).toBe(false);
      expect(body.draft).toBeNull();
      expect(body.reply).toContain("form below");
      expect(body.reply.length).toBeGreaterThan(20);
    }
    // Never calls the provider without a usable key.
    expect(stream).not.toHaveBeenCalled();
  });

  it("does not 500 when the provider fails — it serves the fallback", async () => {
    stream.mockImplementation(() => {
      throw Object.assign(new Error("upstream 529"), { status: 529, requestID: "req_test" });
    });
    const res = await chat(post("/api/change-requests/chat", CHAT_BODY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(true);
    expect(body.draft).toBeNull();
    expect(body.reply).toContain("form below");
    // The provider's own words never reach the browser.
    expect(body.reply).not.toContain("529");
  });

  it("400 on an empty conversation", async () => {
    const res = await chat(post("/api/change-requests/chat", { messages: [], page: {} }));
    expect(res.status).toBe(400);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/change-requests
// ─────────────────────────────────────────────────────────────────────────────

describe("GET /api/change-requests", () => {
  const rows: ResultFor = (table, op) =>
    table === "change_requests" && op === "select" ? { data: [requestRow()], error: null } : { data: null, error: null };

  it("ignores ?scope=all for limited staff and returns their own requests", async () => {
    signIn("staff", STAFF_ID, rows);
    const res = await list(new Request("http://localhost/api/change-requests?scope=all"));
    expect(res.status).toBe(200);
    expect((await res.json()).scope).toBe("mine");

    const query = fake.callsFor("change_requests", "select")[0];
    expect(query.filters).toEqual([{ col: "requester_id", val: STAFF_ID }]);
  });

  it("honours ?scope=all for an admin", async () => {
    signIn("admin", ADMIN_ID, rows);
    const res = await list(new Request("http://localhost/api/change-requests?scope=all"));
    expect((await res.json()).scope).toBe("all");

    const query = fake.callsFor("change_requests", "select")[0];
    expect(query.filters.some((f) => f.col === "requester_id")).toBe(false);
  });

  it("filters by status when asked, and refuses a member outright", async () => {
    signIn("admin", ADMIN_ID, rows);
    await list(new Request("http://localhost/api/change-requests?scope=all&status=shipped"));
    expect(fake.callsFor("change_requests", "select")[0].filters).toContainEqual({
      col: "status",
      val: "shipped",
    });

    signIn("member", OTHER_ID, rows);
    const res = await list(new Request("http://localhost/api/change-requests"));
    expect(res.status).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/change-requests
// ─────────────────────────────────────────────────────────────────────────────

describe("POST /api/change-requests", () => {
  const writes: ResultFor = (table, op) =>
    table === "change_requests" && op === "insert" ? { data: requestRow(), error: null } : { data: null, error: null };

  const body = {
    title: "Fix the approvals column",
    body: "The renewal date is wrong.",
    priority: "high",
    page: { path: "/admin/approvals", label: "Approvals", surface: "admin" },
    transcript: [{ role: "assistant", body: "Which renewal date should it show?" }],
  };

  it("400 with a sentence a person can act on when the draft is incomplete", async () => {
    signIn("staff", STAFF_ID, writes);
    const res = await create(post("/api/change-requests", { ...body, title: "  " }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Give the request a short title.");
  });

  it("stores the request, then the requester's description and the assistant turn", async () => {
    signIn("staff", STAFF_ID, writes);
    const res = await create(post("/api/change-requests", body));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.request.id).toBe(REQUEST_ID);
    expect(payload.transcriptSaved).toBe(true);

    const inserted = fake.callsFor("change_requests", "insert")[0].payload as Record<string, unknown>;
    expect(inserted.requester_id).toBe(STAFF_ID);
    expect(inserted.page_path).toBe("/admin/approvals");
    expect(inserted.surface).toBe("admin");
    expect(inserted.priority).toBe("high");
    // Status is left to the column default, so 'new' is defined in one place.
    expect(inserted.status).toBeUndefined();

    const thread = fake.callsFor("change_request_messages", "insert")[0]
      .payload as Array<Record<string, unknown>>;
    expect(thread.map((row) => row.author_role)).toEqual(["requester", "assistant"]);
    expect(thread[0].body).toBe("The renewal date is wrong.");
    expect(thread[0].author_id).toBe(STAFF_ID);
    // An assistant turn has no account behind it.
    expect(thread[1].author_id).toBeNull();
    // Explicit, ordered timestamps: now() would be identical for both rows.
    expect(String(thread[0].created_at) < String(thread[1].created_at)).toBe(true);
  });

  it("refuses a member", async () => {
    signIn("member", OTHER_ID, writes);
    const res = await create(post("/api/change-requests", body));
    expect(res.status).toBe(403);
    expect(fake.callsFor("change_requests", "insert")).toHaveLength(0);
  });
});

describe("createRequest — the transcript never costs us the request", () => {
  it("keeps the request when the transcript insert fails", async () => {
    const client = makeClient({ id: STAFF_ID }, (table, op) => {
      if (table === "change_requests" && op === "insert") return { data: requestRow(), error: null };
      if (table === "change_request_messages" && op === "insert") {
        return { data: null, error: { code: "23514", message: "violates check constraint" } };
      }
      return { data: null, error: null };
    });

    const result = await createRequest(client.client as never, {
      userId: STAFF_ID,
      draft: {
        title: "Fix the approvals column",
        body: "The renewal date is wrong.",
        priority: "normal",
        page: normalizePageContext({ path: "/admin/approvals" }),
      },
      triage: null,
      transcript: ["Which renewal date should it show?"],
      requesterName: "Test Staff",
      requesterEmail: "staff@example.test",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.id).toBe(REQUEST_ID);
    expect(result.transcriptSaved).toBe(false);
  });

  it("masks a failed request insert behind a readable sentence", async () => {
    const client = makeClient({ id: STAFF_ID }, () => ({
      data: null,
      error: { code: "23514", message: 'new row for relation "change_requests" violates check constraint' },
    }));

    const result = await createRequest(client.client as never, {
      userId: STAFF_ID,
      draft: {
        title: "T",
        body: "B",
        priority: "normal",
        page: normalizePageContext({ path: "/admin/approvals" }),
      },
      triage: null,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).not.toContain("check constraint");
    expect(result.error).not.toContain("change_requests");
    expect(result.error).toContain("please try again");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET / PATCH /api/change-requests/[id]
// ─────────────────────────────────────────────────────────────────────────────

describe("/api/change-requests/[id]", () => {
  const one: ResultFor = (table, op) => {
    if (table === "change_requests" && op === "select") return { data: requestRow(), error: null };
    if (table === "change_request_messages" && op === "select") return { data: [messageRow()], error: null };
    if (table === "change_requests" && op === "update") {
      return { data: requestRow({ status: "declined" }), error: null };
    }
    return { data: null, error: null };
  };

  const ctx = { params: { id: REQUEST_ID } };

  it("serves the request and its thread to the requester", async () => {
    signIn("staff", STAFF_ID, one);
    const res = await readOne(new Request("http://localhost"), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.request.id).toBe(REQUEST_ID);
    expect(body.messages).toHaveLength(1);
  });

  it("403s a member who is neither the requester nor staff", async () => {
    signIn("member", OTHER_ID, one);
    const res = await readOne(new Request("http://localhost"), ctx);
    expect(res.status).toBe(403);
  });

  it("404s a request that is not there", async () => {
    signIn("admin", ADMIN_ID, () => ({ data: null, error: null }));
    const res = await readOne(new Request("http://localhost"), ctx);
    expect(res.status).toBe(404);
  });

  it("lets an admin record the decision, stamped with their own id", async () => {
    signIn("admin", ADMIN_ID, one);
    const res = await patch(
      post(`/api/change-requests/${REQUEST_ID}`, {
        status: "declined",
        decision_note: "The report this would feed is being replaced.",
      }),
      ctx,
    );
    expect(res.status).toBe(200);

    const update = fake.callsFor("change_requests", "update")[0].payload as Record<string, unknown>;
    expect(update.status).toBe("declined");
    expect(update.decision_note).toBe("The report this would feed is being replaced.");
    expect(update.decided_by).toBe(ADMIN_ID);
    expect(typeof update.decided_at).toBe("string");
  });

  it("403s limited staff: triage is a write, and staff may only read", async () => {
    signIn("staff", STAFF_ID, one);
    const res = await patch(post(`/api/change-requests/${REQUEST_ID}`, { status: "shipped" }), ctx);
    expect(res.status).toBe(403);
    expect(fake.callsFor("change_requests", "update")).toHaveLength(0);
  });

  it("400s an unknown status rather than letting the CHECK constraint do it", async () => {
    signIn("admin", ADMIN_ID, one);
    const res = await patch(post(`/api/change-requests/${REQUEST_ID}`, { status: "on_fire" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("not a status");
    expect(fake.callsFor("change_requests", "update")).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/change-requests/[id]/messages
// ─────────────────────────────────────────────────────────────────────────────

describe("POST /api/change-requests/[id]/messages", () => {
  const thread: ResultFor = (table, op) => {
    if (table === "change_requests" && op === "select") return { data: requestRow(), error: null };
    if (table === "change_request_messages" && op === "select") return { data: [], error: null };
    if (table === "change_request_messages" && op === "insert") return { data: messageRow(), error: null };
    return { data: null, error: null };
  };

  const ctx = { params: { id: REQUEST_ID } };

  it("writes a requester's reply as 'requester', whatever the body claims", async () => {
    signIn("staff", STAFF_ID, thread);
    const res = await postMessage(
      post(`/api/change-requests/${REQUEST_ID}/messages`, {
        body: "Any news on this?",
        author_role: "owner",
        authorRole: "owner",
      }),
      ctx,
    );
    expect(res.status).toBe(200);

    const inserted = fake.callsFor("change_request_messages", "insert")[0].payload as Record<
      string,
      unknown
    >;
    expect(inserted.author_role).toBe("requester");
    expect(inserted.author_id).toBe(STAFF_ID);
    expect(inserted.body).toBe("Any news on this?");
  });

  it("writes an admin's reply as 'owner'", async () => {
    signIn("admin", ADMIN_ID, thread);
    const res = await postMessage(
      post(`/api/change-requests/${REQUEST_ID}/messages`, { body: "Shipped this morning." }),
      ctx,
    );
    expect(res.status).toBe(200);
    const inserted = fake.callsFor("change_request_messages", "insert")[0].payload as Record<
      string,
      unknown
    >;
    expect(inserted.author_role).toBe("owner");
    expect(inserted.author_id).toBe(ADMIN_ID);
  });

  it("writes an admin's reply on their OWN request as 'requester'", async () => {
    signIn("admin", ADMIN_ID, (table, op) =>
      table === "change_requests" && op === "select"
        ? { data: requestRow({ requester_id: ADMIN_ID }), error: null }
        : thread(table, op),
    );
    await postMessage(post(`/api/change-requests/${REQUEST_ID}/messages`, { body: "Adding a detail." }), ctx);
    const inserted = fake.callsFor("change_request_messages", "insert")[0].payload as Record<
      string,
      unknown
    >;
    expect(inserted.author_role).toBe("requester");
  });

  it("403s staff who did not raise the request — they may read it, not answer it", async () => {
    signIn("staff", OTHER_ID, thread);
    const res = await postMessage(
      post(`/api/change-requests/${REQUEST_ID}/messages`, { body: "Me too." }),
      ctx,
    );
    expect(res.status).toBe(403);
    expect(fake.callsFor("change_request_messages", "insert")).toHaveLength(0);
  });

  it("400s an empty reply", async () => {
    signIn("staff", STAFF_ID, thread);
    const res = await postMessage(post(`/api/change-requests/${REQUEST_ID}/messages`, { body: "   " }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Write a reply first.");
  });

  it("401s with no session", async () => {
    fake = makeClient(null);
    const res = await postMessage(post(`/api/change-requests/${REQUEST_ID}/messages`, { body: "Hi" }), ctx);
    expect(res.status).toBe(401);
  });
});
