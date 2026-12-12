import { siteConfig } from "@/lib/site-config";

/**
 * The human fallback for /api/assistant.
 *
 * WHY THIS EXISTS: the widget used to show "Sorry, something went wrong" for
 * every provider failure, because the route turned any error from the model
 * provider (missing/invalid ANTHROPIC_API_KEY, upstream 4xx/5xx, network
 * trouble) into an HTTP 500. A visitor asking a certification question then had
 * no answer AND no way to reach staff. When the assistant is genuinely
 * unavailable we now answer with a usable message instead: the office phone,
 * the office email, and the /contact form, all read from siteConfig so there is
 * one source of truth for the contact details.
 */

/** Why the assistant could not answer. Reported to the client for diagnostics. */
export type AssistantFallbackReason = "not_configured" | "provider_unavailable";

const { phone, email } = siteConfig.contact;

/** The reply shown in the chat thread when the assistant cannot answer. */
export const ASSISTANT_FALLBACK_REPLY =
  `The AI assistant can't answer right now, but our team can help you directly.\n\n` +
  `- Call the ABCAC office at **${phone}**\n` +
  `- Email **${email}**\n` +
  `- Or send us a message from the [contact page](/contact)\n\n` +
  `You can also browse [certification steps](/initial-certification), ` +
  `[fees in the store](/store), and the [FAQ](/faq) in the meantime.`;

/**
 * A 200 response carrying the fallback reply, so the widget renders it as a
 * normal assistant message rather than the generic "something went wrong"
 * notice. `fallback` names the reason for logs/tests; `actions` stays an empty
 * array so the client contract is identical to a successful reply.
 */
export function assistantFallbackResponse(reason: AssistantFallbackReason): Response {
  return Response.json({
    reply: ASSISTANT_FALLBACK_REPLY,
    actions: [],
    fallback: reason,
  });
}
