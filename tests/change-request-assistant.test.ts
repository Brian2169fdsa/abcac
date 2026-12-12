import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Tests for the change-request model layer (src/lib/change-request-assistant.ts).
 *
 * The SDK is mocked, so nothing here reaches a provider: `messages.stream()`
 * returns a fake whose `finalMessage()` resolves to a canned reply. That lets
 * us drive the three things that actually matter — the request we send, what we
 * do with a well-formed reply, and what we do with every malformed one.
 */

const stream = vi.fn();

vi.mock("@anthropic-ai/sdk", () => {
  class Anthropic {
    messages = { stream };
  }
  return { default: Anthropic };
});

import {
  CHANGE_REQUEST_MAX_TOKENS,
  CHANGE_REQUEST_MODEL,
  buildChangeRequestSystemPrompt,
  changeRequestFallbackReply,
  runChangeRequestChat,
} from "@/lib/change-request-assistant";
import { pageFiles } from "@/lib/change-request-pages";
import { normalizePageContext } from "@/lib/change-requests";

/** A real route from the generated page map, so the file list is the real one. */
const ROUTE = "/admin/approvals";
const PAGE = normalizePageContext({ path: ROUTE, label: "Approvals", surface: "admin" });
const REAL_FILES = pageFiles(ROUTE);

/** Resolve `finalMessage()` with one text block. */
function reply(text: string, stopReason: string = "end_turn") {
  stream.mockReturnValue({
    finalMessage: () =>
      Promise.resolve({
        stop_reason: stopReason,
        content: [{ type: "text", text }],
        usage: null,
      }),
  });
}

/** A well-formed structured reply, with the fields a test cares about overridden. */
function structured(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    reply: "Which column is wrong — the date or the status?",
    draft_ready: true,
    title: "Fix the renewals column",
    description: "The approvals table shows the wrong renewal date for pending applications.",
    priority: "high",
    summary: "Wrong renewal date in the approvals table.",
    category: "bug",
    files: REAL_FILES.slice(0, 2),
    effort: "small",
    questions: ["Which renewal date is correct?"],
    ...overrides,
  });
}

const turns = [{ role: "user" as const, content: "This table shows the wrong date." }];

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ANTHROPIC_API_KEY = "test-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the system prompt", () => {
  it("names the route and the real source files behind the page", () => {
    const prompt = buildChangeRequestSystemPrompt(PAGE);
    expect(prompt).toContain(ROUTE);
    expect(REAL_FILES.length).toBeGreaterThan(0);
    expect(prompt).toContain(REAL_FILES[0]);
  });

  it("tells the model plainly what it cannot do", () => {
    const prompt = buildChangeRequestSystemPrompt(PAGE).toLowerCase();
    expect(prompt).toContain("cannot make the change");
    expect(prompt).toContain("do not promise");
    expect(prompt).toContain("never invent");
  });

  it("does not claim a file list for a route that is not in the page map", () => {
    const prompt = buildChangeRequestSystemPrompt(
      normalizePageContext({ path: "/admin/not-a-real-page-xyz" }),
    );
    expect(prompt).toContain("not in the page map");
    expect(prompt).toContain("Leave the file list empty");
  });
});

describe("runChangeRequestChat — the request we send", () => {
  it("uses the agreed model, a bounded ceiling, high effort and a json schema", async () => {
    reply(structured());
    await runChangeRequestChat({ messages: turns, page: PAGE });

    const sent = stream.mock.calls[0][0] as Record<string, any>;
    expect(sent.model).toBe(CHANGE_REQUEST_MODEL);
    expect(CHANGE_REQUEST_MODEL).toBe("claude-opus-5-5");
    expect(sent.max_tokens).toBe(CHANGE_REQUEST_MAX_TOKENS);
    expect(sent.max_tokens).toBeLessThanOrEqual(8000);
    expect(sent.output_config.effort).toBe("high");
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(sent.output_config.format.schema.required).toContain("reply");
    // No sampling params and no thinking block: both are rejected on this model.
    expect(sent.temperature).toBeUndefined();
    expect(sent.thinking).toBeUndefined();
    expect(sent.messages).toEqual([{ role: "user", content: "This table shows the wrong date." }]);
  });
});

describe("runChangeRequestChat — a well-formed reply", () => {
  it("returns the reply, the draft and the triage", async () => {
    reply(structured());
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });

    expect(result.reply).toContain("Which column");
    expect(result.draft).toEqual({
      title: "Fix the renewals column",
      body: "The approvals table shows the wrong renewal date for pending applications.",
      priority: "high",
    });
    expect(result.triage?.summary).toBe("Wrong renewal date in the approvals table.");
    expect(result.triage?.category).toBe("bug");
    expect(result.triage?.effort).toBe("small");
    expect(result.triage?.questions).toEqual(["Which renewal date is correct?"]);
    expect(result.triage?.model).toBe(CHANGE_REQUEST_MODEL);
    expect(typeof result.triage?.at).toBe("string");
  });

  it("confines the triage file list to pageFiles() — invented paths are dropped", async () => {
    reply(
      structured({
        files: [
          REAL_FILES[0],
          "src/app/(admin)/admin/approvals/totally-made-up.tsx",
          "src/lib/does-not-exist.ts",
          "../../etc/passwd",
        ],
      }),
    );
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });

    expect(result.triage?.files).toEqual([REAL_FILES[0]]);
    for (const file of result.triage?.files ?? []) {
      expect(REAL_FILES).toContain(file);
    }
  });

  it("falls back to a normal priority when the model offers one we do not have", async () => {
    reply(structured({ priority: "catastrophic" }));
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.draft?.priority).toBe("normal");
  });

  it("holds the draft back while the assistant is still asking", async () => {
    reply(structured({ draft_ready: false }));
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.draft).toBeNull();
    // The triage is still kept: it is what the queue sorts on.
    expect(result.triage?.category).toBe("bug");
  });

  it("holds the draft back when draft_ready is true but the title is empty", async () => {
    reply(structured({ title: "   " }));
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.draft).toBeNull();
  });

  it("returns a null triage when the model read nothing into the request", async () => {
    reply(
      structured({
        draft_ready: false,
        summary: "",
        category: "",
        effort: "",
        files: [],
        questions: [],
      }),
    );
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.triage).toBeNull();
  });
});

describe("runChangeRequestChat — degrading instead of throwing", () => {
  it("keeps the text and drops the draft when the reply is not an object", async () => {
    reply("I can help with that, but which table do you mean?");
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.reply).toBe("I can help with that, but which table do you mean?");
    expect(result.draft).toBeNull();
    expect(result.triage).toBeNull();
  });

  it("serves the fallback for a refusal or a truncated reply", async () => {
    for (const stopReason of ["refusal", "max_tokens"]) {
      reply(structured(), stopReason);
      const result = await runChangeRequestChat({ messages: turns, page: PAGE });
      expect(result.reply).toBe(changeRequestFallbackReply());
      expect(result.draft).toBeNull();
      expect(result.triage).toBeNull();
    }
  });

  it("serves the fallback when there is no text at all", async () => {
    stream.mockReturnValue({
      finalMessage: () => Promise.resolve({ stop_reason: "end_turn", content: [] }),
    });
    const result = await runChangeRequestChat({ messages: turns, page: PAGE });
    expect(result.reply).toBe(changeRequestFallbackReply());
    expect(result.draft).toBeNull();
  });

  it("lets a provider failure through, so the route can answer it with the fallback", async () => {
    stream.mockImplementation(() => {
      throw Object.assign(new Error("overloaded"), { status: 529, requestID: "req_test" });
    });
    await expect(runChangeRequestChat({ messages: turns, page: PAGE })).rejects.toThrow(
      "overloaded",
    );
  });
});

describe("changeRequestFallbackReply", () => {
  it("is one short, calm sentence pointing at the form", () => {
    const text = changeRequestFallbackReply();
    expect(text.length).toBeLessThan(220);
    expect(text).toContain("form below");
    expect(text).toContain("ABCAC");
    // No apology, no error code, no "try again later".
    expect(text.toLowerCase()).not.toContain("error");
    expect(text.toLowerCase()).not.toContain("sorry");
  });
});
