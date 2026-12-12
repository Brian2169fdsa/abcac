import Anthropic from "@anthropic-ai/sdk";

/**
 * Anthropic client factory + configuration gate for the ABCAC conversational
 * assistant.
 *
 * GRACEFUL DEGRADATION: nothing here reads the key at module load. The route
 * calls `isAssistantConfigured()` first and returns a 503
 * `{ error: "assistant_not_configured" }` when `ANTHROPIC_API_KEY` is unset, so
 * `npm run build` passes with NO env vars and the chat widget shows a friendly
 * "AI assistant isn't enabled yet" message instead of erroring.
 */

/** The model + request surface the assistant always uses. */
export const ASSISTANT_MODEL = "claude-opus-4-8";
export const ASSISTANT_MAX_TOKENS = 8000;

/**
 * Values that look like a key but are really an unfilled placeholder. A blank
 * or placeholder value used to pass the old `Boolean(...)` gate, so the route
 * went on to call the provider and failed with a 401 the visitor saw as a
 * server error. Treat them as "not configured" instead.
 */
const PLACEHOLDER_KEYS = new Set([
  "your_anthropic_api_key",
  "your-anthropic-api-key",
  "changeme",
  "placeholder",
  "todo",
  "none",
]);

/**
 * The configured API key, trimmed. Empty when unset, whitespace-only, or an
 * unfilled placeholder. Trimming matters: a key pasted into a dashboard with a
 * trailing newline is otherwise sent verbatim and rejected upstream.
 */
export function assistantApiKey(): string {
  const raw = (process.env.ANTHROPIC_API_KEY ?? "").trim();
  if (!raw) return "";
  const lowered = raw.toLowerCase();
  if (PLACEHOLDER_KEYS.has(lowered) || lowered.startsWith("your_") || lowered.startsWith("your-")) {
    return "";
  }
  return raw;
}

/** True only when a usable API key is present in the environment. */
export function isAssistantConfigured(): boolean {
  return assistantApiKey().length > 0;
}

/**
 * Construct the Anthropic client with the trimmed key from the environment.
 * Callers MUST gate on `isAssistantConfigured()` first.
 */
export function getAnthropicClient(): Anthropic {
  const apiKey = assistantApiKey();
  return new Anthropic(apiKey ? { apiKey } : {});
}

/**
 * True when `err` came from the model provider rather than from our own code:
 * a rejected key (401), an unavailable model (404), a rate limit (429), an
 * upstream 5xx, or a connection failure. Every SDK error class carries both
 * `status` and `requestID` as own properties, so we duck-type on those instead
 * of `instanceof` — the route must classify correctly even when the SDK module
 * is mocked (tests) or duplicated in the bundle.
 *
 * Callers answer these with the human fallback (see ./fallback.ts); anything
 * else is a bug on our side and stays a 500.
 */
export function isProviderError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    "requestID" in err
  );
}
