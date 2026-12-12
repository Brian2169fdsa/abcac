export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAssistantConfigured, isProviderError } from "@/lib/assistant/anthropic";
import { checkConversationLength, checkRateLimit } from "@/lib/assistant/rate-limit";
import { isStaffRole } from "@/lib/auth/roles";
import { resolveCaller } from "@/lib/change-requests-server";
import { normalizePageContext } from "@/lib/change-requests";
import {
  changeRequestFallbackReply,
  runChangeRequestChat,
  type ChangeRequestChatTurn,
} from "@/lib/change-request-assistant";

/**
 * POST /api/change-requests/chat — talk a change request through before filing it.
 *
 * ALWAYS 200 WHEN THE CALLER IS ALLOWED IN. The pop-out's form works on its own;
 * this endpoint only makes it easier. So an absent API key and a provider
 * outage both answer 200 with a calm sentence and `configured` telling the
 * widget which of the two happened — there is no key in production today and
 * the feature has to work without one. Only a bug on our side is still a 500.
 *
 * 401 / 403 are real refusals: this assistant is told which source files draw
 * the page the caller is on, so it is for staff and nobody else.
 */
export async function POST(req: Request): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isStaffRole(caller.role)) return Response.json({ error: "forbidden" }, { status: 403 });

  // Own bucket, keyed on the user: a conversation here must not eat the
  // allowance the member assistant has for the same person, or vice versa.
  const limit = checkRateLimit(`change-request-chat:${caller.userId}`);
  if (!limit.ok) {
    return Response.json(
      {
        error: "rate_limited",
        message: "You're sending messages too quickly. Wait a moment and try again.",
        retryAfter: limit.retryAfter,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  const messages = sanitizeTurns((body as { messages?: unknown })?.messages);
  if (messages.length === 0) return Response.json({ error: "bad_request" }, { status: 400 });

  const length = checkConversationLength(messages.map((m) => ({ content: m.content })));
  if (!length.ok) {
    return Response.json({ error: "input_too_large", message: length.error }, { status: 400 });
  }

  const page = normalizePageContext((body as { page?: unknown })?.page);

  if (!isAssistantConfigured()) {
    return Response.json({
      reply: changeRequestFallbackReply(),
      configured: false,
      draft: null,
      triage: null,
    });
  }

  try {
    const result = await runChangeRequestChat({ messages, page });
    return Response.json({
      reply: result.reply,
      configured: true,
      draft: result.draft,
      triage: result.triage,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown";
    if (isProviderError(err)) {
      // Logged here and nowhere else: the provider's message can quote the
      // request back, and the person on the screen needs none of it.
      console.error(`[change-request-chat] provider unavailable: ${detail}`);
      return Response.json({
        reply: changeRequestFallbackReply(),
        configured: true,
        draft: null,
        triage: null,
      });
    }
    console.error(`[change-request-chat] unexpected failure: ${detail}`);
    return Response.json({ error: "chat_failed" }, { status: 500 });
  }
}

/**
 * Keep only text turns in user/assistant order. Anything else the browser sent
 * — tool blocks, other roles, empty turns — is dropped rather than forwarded,
 * and the history must start with the user for the API to accept it.
 */
function sanitizeTurns(raw: unknown): ChangeRequestChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: ChangeRequestChatTurn[] = [];
  for (const entry of raw as Array<{ role?: unknown; content?: unknown }>) {
    const content = typeof entry?.content === "string" ? entry.content.trim() : "";
    if (!content) continue;
    out.push({ role: entry?.role === "assistant" ? "assistant" : "user", content });
  }
  while (out.length > 0 && out[0].role !== "user") out.shift();
  return out;
}
