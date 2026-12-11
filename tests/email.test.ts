import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverEmail, emailFrom, emailReplyTo, isEmailConfigured, sendEmail } from "@/lib/email";

const fetchMock = vi.fn();
const KEYS = ["RESEND_API_KEY", "RESEND_FROM_EMAIL", "RESEND_REPLY_TO_EMAIL"] as const;
const saved: Record<string, string | undefined> = {};

const MESSAGE = { to: "dana@example.com", subject: "Hello", html: '<p>Hi <strong>Dana</strong>,</p><p><a href="https://portal.example.org/account">Open the portal</a></p>' };

function sentBody(call = 0) {
  const init = fetchMock.mock.calls[call][1] as { body: string; headers: Record<string, string> };
  return { payload: JSON.parse(init.body) as Record<string, unknown>, headers: init.headers };
}

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: "email_123" }) });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("email wrapper — RESEND_API_KEY unset", () => {
  it("is a clean no-op with a clear result and no network call", async () => {
    expect(isEmailConfigured()).toBe(false);
    await expect(deliverEmail(MESSAGE)).resolves.toEqual({ ok: false, skipped: true, reason: "not_configured" });
    await expect(sendEmail(MESSAGE)).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a blank key as unset", async () => {
    process.env.RESEND_API_KEY = "   ";
    await expect(deliverEmail(MESSAGE)).resolves.toMatchObject({ ok: false, skipped: true, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("email wrapper — sending", () => {
  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test";
  });

  it("posts to Resend with from / reply-to from the environment and a text alternative", async () => {
    process.env.RESEND_FROM_EMAIL = "portal@mail.example.org";
    process.env.RESEND_REPLY_TO_EMAIL = "office@example.org";
    await expect(deliverEmail(MESSAGE)).resolves.toEqual({ ok: true, id: "email_123" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.resend.com/emails");
    const { payload, headers } = sentBody();
    expect(headers.Authorization).toBe("Bearer re_test");
    expect(payload.from).toBe("ABCAC <portal@mail.example.org>");
    expect(payload.reply_to).toBe("office@example.org");
    expect(payload.to).toBe("dana@example.com");
    expect(payload.subject).toBe("Hello");
    expect(payload.html).toBe(MESSAGE.html);
    // Derived automatically from the HTML when the caller gives none.
    expect(payload.text).toBe("Hi Dana,\n\nOpen the portal (https://portal.example.org/account)");
  });

  it("keeps a display name that is already in RESEND_FROM_EMAIL and defaults reply-to to the board address", async () => {
    process.env.RESEND_FROM_EMAIL = "Arizona Board <portal@mail.example.org>";
    expect(emailFrom()).toBe("Arizona Board <portal@mail.example.org>");
    expect(emailReplyTo()).toBe("abcac@abcac.org");
    await sendEmail(MESSAGE);
    expect(sentBody().payload.reply_to).toBe("abcac@abcac.org");
  });

  it("uses the caller's text, reply-to and attachments when given", async () => {
    await sendEmail({ ...MESSAGE, text: "plain body", replyTo: "visitor@example.com", attachments: [{ filename: "letter.pdf", content: "QUJD" }] });
    const { payload } = sentBody();
    expect(payload.text).toBe("plain body");
    expect(payload.reply_to).toBe("visitor@example.com");
    expect(payload.attachments).toEqual([{ filename: "letter.pdf", content: "QUJD" }]);
  });

  it("ignores a malformed reply-to rather than sending a header-injection attempt", async () => {
    await sendEmail({ ...MESSAGE, replyTo: "x@example.com\r\nBcc: evil@example.com" });
    expect(sentBody().payload.reply_to).toBe("abcac@abcac.org");
  });

  it("sends the subject as typed (never HTML-escaped) on a single line", async () => {
    await sendEmail({ ...MESSAGE, subject: 'Tom & "Jerry" <CADC>\r\nBcc: evil@example.com' });
    expect(sentBody().payload.subject).toBe('Tom & "Jerry" <CADC> Bcc: evil@example.com');
  });

  it("skips (without a network call) when there is no usable recipient", async () => {
    await expect(deliverEmail({ ...MESSAGE, to: "" })).resolves.toEqual({ ok: false, skipped: true, reason: "no_recipient" });
    await expect(deliverEmail({ ...MESSAGE, to: ["not-an-address", " "] })).resolves.toMatchObject({ reason: "no_recipient" });
    await expect(deliverEmail({ ...MESSAGE, to: null as unknown as string })).resolves.toMatchObject({ reason: "no_recipient" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("de-duplicates a recipient list", async () => {
    await sendEmail({ ...MESSAGE, to: ["a@example.com", "a@example.com", "b@example.com"] });
    expect(sentBody().payload.to).toEqual(["a@example.com", "b@example.com"]);
  });

  it("reports a provider rejection without throwing", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 422, text: async () => "domain not verified" });
    await expect(deliverEmail(MESSAGE)).resolves.toEqual({ ok: false, skipped: false, reason: "provider_error", status: 422, detail: "domain not verified" });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 }); // a response with no readable body
    await expect(sendEmail(MESSAGE)).resolves.toBe(false);
  });

  it("reports a network failure without throwing", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(deliverEmail(MESSAGE)).resolves.toEqual({ ok: false, skipped: false, reason: "network_error", detail: "ECONNREFUSED" });
    fetchMock.mockRejectedValueOnce("boom");
    await expect(sendEmail(MESSAGE)).resolves.toBe(false);
  });

  it("still reports success when Resend's response body cannot be parsed", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200 });
    await expect(deliverEmail(MESSAGE)).resolves.toEqual({ ok: true, id: null });
  });

  it("never throws, even for a nonsense message", async () => {
    await expect(deliverEmail(undefined as unknown as Parameters<typeof deliverEmail>[0])).resolves.toMatchObject({ ok: false });
  });
});
