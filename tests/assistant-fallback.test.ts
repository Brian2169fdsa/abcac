import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  ASSISTANT_FALLBACK_REPLY,
  assistantFallbackResponse,
} from "@/lib/assistant/fallback";
import {
  assistantApiKey,
  isAssistantConfigured,
  isProviderError,
} from "@/lib/assistant/anthropic";
import { siteConfig } from "@/lib/site-config";

/**
 * The public chat widget used to show "Sorry, something went wrong" whenever the
 * model provider was unreachable or the key was missing, because /api/assistant
 * turned every such failure into an HTTP 500. These tests pin the replacement:
 * a usable reply carrying the ABCAC phone number and email.
 */

const ORIGINAL_KEY = process.env.ANTHROPIC_API_KEY;

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ORIGINAL_KEY;
});

describe("ASSISTANT_FALLBACK_REPLY", () => {
  it("carries the office phone number and email", () => {
    expect(ASSISTANT_FALLBACK_REPLY).toContain("480-980-1770");
    expect(ASSISTANT_FALLBACK_REPLY).toContain("abcac@abcac.org");
  });

  it("reads the contact details from siteConfig (one source of truth)", () => {
    expect(ASSISTANT_FALLBACK_REPLY).toContain(siteConfig.contact.phone);
    expect(ASSISTANT_FALLBACK_REPLY).toContain(siteConfig.contact.email);
  });

  it("offers the contact form as a third route to staff", () => {
    expect(ASSISTANT_FALLBACK_REPLY).toContain("/contact");
  });

  it("never presents itself as an error", () => {
    expect(ASSISTANT_FALLBACK_REPLY.toLowerCase()).not.toContain("something went wrong");
  });
});

describe("assistantFallbackResponse", () => {
  it("answers 200 with the reply, an empty action log, and the reason", async () => {
    const res = assistantFallbackResponse("not_configured");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      reply: ASSISTANT_FALLBACK_REPLY,
      actions: [],
      fallback: "not_configured",
    });
  });

  it("names a provider outage separately from a missing key", async () => {
    const body = await assistantFallbackResponse("provider_unavailable").json();
    expect(body.fallback).toBe("provider_unavailable");
    expect(body.reply).toBe(ASSISTANT_FALLBACK_REPLY);
  });
});

describe("assistantApiKey / isAssistantConfigured", () => {
  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("is unconfigured when the variable is absent", () => {
    expect(assistantApiKey()).toBe("");
    expect(isAssistantConfigured()).toBe(false);
  });

  it("is unconfigured for a blank or whitespace-only value", () => {
    process.env.ANTHROPIC_API_KEY = "";
    expect(isAssistantConfigured()).toBe(false);
    process.env.ANTHROPIC_API_KEY = "   \n ";
    expect(isAssistantConfigured()).toBe(false);
  });

  it("is unconfigured for an unfilled placeholder", () => {
    for (const value of ["YOUR_ANTHROPIC_API_KEY", "your-anthropic-api-key", "changeme", "TODO", "none"]) {
      process.env.ANTHROPIC_API_KEY = value;
      expect(isAssistantConfigured()).toBe(false);
    }
  });

  it("trims a real key so a stray newline can't make upstream reject it", () => {
    process.env.ANTHROPIC_API_KEY = "  sk-ant-real-key\n";
    expect(assistantApiKey()).toBe("sk-ant-real-key");
    expect(isAssistantConfigured()).toBe(true);
  });
});

describe("isProviderError", () => {
  function sdkError(status: number | undefined): Error {
    // Shape of every @anthropic-ai/sdk error class: status + requestID are own
    // properties, including on APIConnectionError where status is undefined.
    return Object.assign(new Error("upstream"), {
      status,
      headers: undefined,
      requestID: "req_1",
      error: undefined,
      type: null,
    });
  }

  it("recognizes rejected keys, missing models, rate limits and upstream 5xx", () => {
    for (const status of [400, 401, 403, 404, 429, 500, 529]) {
      expect(isProviderError(sdkError(status))).toBe(true);
    }
  });

  it("recognizes a connection failure (no HTTP status)", () => {
    expect(isProviderError(sdkError(undefined))).toBe(true);
  });

  it("does not claim our own bugs are provider failures", () => {
    expect(isProviderError(new Error("boom"))).toBe(false);
    expect(isProviderError(new TypeError("x is not a function"))).toBe(false);
    expect(isProviderError(null)).toBe(false);
    expect(isProviderError("nope")).toBe(false);
  });
});
