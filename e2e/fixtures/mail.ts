/**
 * Reads emails from the local mail catcher (Mailpit, part of the local Supabase
 * stack). Used only to follow the sign-up confirmation link; never a real inbox.
 *
 * E2E_MAILPIT_URL   default http://127.0.0.1:54324 — set to "off" to disable
 * (journey 1 then stops at "Email not confirmed" when confirmation is on).
 */
import type { APIRequestContext } from "playwright/test";

const configured = (process.env.E2E_MAILPIT_URL ?? process.env.MAILPIT_URL ?? "http://127.0.0.1:54324").replace(/\/+$/, "");
export const MAILPIT_URL: string | null = configured === "" || configured.toLowerCase() === "off" ? null : configured;

/** The newest link matching `pattern` in the newest email to `to`, or null if none arrives in time. */
export async function latestMailLink(request: APIRequestContext, to: string, pattern: RegExp, timeoutMs = 20_000): Promise<string | null> {
  if (!MAILPIT_URL) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await request.get(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}&limit=1`, { timeout: 5_000 });
      const id = list.ok() ? (await list.json())?.messages?.[0]?.ID : undefined;
      if (id) {
        const message = await (await request.get(`${MAILPIT_URL}/api/v1/message/${id}`, { timeout: 5_000 })).json();
        const text = `${message?.HTML ?? ""} ${message?.Text ?? ""}`.replace(/&amp;/g, "&");
        const link = (text.match(/https?:\/\/[^\s"'<>)]+/g) ?? []).find((candidate) => pattern.test(candidate));
        if (link) return link;
      }
    } catch {
      // The mail catcher is not reachable (yet); keep trying until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}
