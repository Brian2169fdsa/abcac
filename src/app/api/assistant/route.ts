export const runtime = "nodejs";

import type Anthropic from "@anthropic-ai/sdk";
import {
  createSupabaseServerClient,
  createSupabaseAdminClient,
} from "@/lib/supabase/server";
import { isAssistantConfigured } from "@/lib/assistant/anthropic";
import { runAssistant, type AssistantTool, type ToolExecutor } from "@/lib/assistant/run";
import { getMemberTools, getMemberExecutors } from "@/lib/assistant/member-tools";
import { getAdminTools, getAdminExecutors } from "@/lib/assistant/admin-tools";
import { getWebsiteTools, getWebsiteExecutors } from "@/lib/assistant/website-tools";
import { isAdminRole } from "@/lib/auth/roles";
import {
  WEBSITE_SYSTEM_DEFAULT,
  MEMBER_SYSTEM_DEFAULT,
  ADMIN_SYSTEM_DEFAULT,
} from "@/lib/assistant/prompts";
import {
  checkRateLimit,
  callerIp,
  checkConversationLength,
} from "@/lib/assistant/rate-limit";

/**
 * POST /api/assistant — the conversational assistant endpoint (all 3 surfaces).
 *
 * Flow:
 *  1. If ANTHROPIC_API_KEY is missing → 503 { error: "assistant_not_configured" }
 *     (the widget degrades gracefully). Build passes with no env vars.
 *  2. Parse + sanitize the posted history to text turns only (no injected
 *     tool_result blocks or non user/assistant roles).
 *  3. PUBLIC surface: if surface === "website", serve the Level-1 public
 *     assistant with NO personal-data tools — it never requires a session and
 *     never reads any member's data. (Even a signed-in visitor on a public page
 *     gets the public, data-free assistant for this surface.)
 *  4. Otherwise authenticate via the Supabase cookie session. No session → 401.
 *     Admins on the "admin" surface get the admin toolset (re-checks is_admin()
 *     on every write); everyone else gets the member toolset (own-rows-only,
 *     RLS-scoped). The role is re-read from the session on EVERY request.
 *  5. Staff WRITE tools (approve / reject account, approve / reject CEU, issue
 *     certification, decide verification, send message, create invoice) are
 *     offered only when ASSISTANT_STAFF_WRITES_ENABLED is on. Default OFF: the
 *     admin surface is read-only and a write tool call is refused.
 *
 * WP-D guardrails applied to ALL surfaces:
 *  - Per-caller rate limit (per IP for public, per user id for authed).
 *  - Conversation length / input-size cap (reject overly long input → 400).
 *  - Bounded max_tokens (ASSISTANT_MAX_TOKENS) + capped tool loop in run.ts.
 *  - 429 with a friendly message when rate limited.
 */

/**
 * Staff WRITE tools — everything on the admin surface that changes a record,
 * contacts a member or creates a charge. The gate itself is the READ allowlist
 * below (fail closed); this list guarantees each named write tool has a
 * refusing executor even if admin-tools.ts stops defining it.
 * (Not exported: a Next.js route file may only export route handlers/config.)
 */
const STAFF_WRITE_TOOLS: readonly string[] = [
  "approve_account",
  "reject_account",
  "approve_ceu",
  "reject_ceu",
  "issue_certification",
  "decide_verification",
  "send_message_to_member",
  "create_invoice",
];

/**
 * Admin-surface tools that only READ (or only draft text). When staff writes
 * are switched off these are the ONLY tools offered and the only executors that
 * run — so a tool added to admin-tools.ts later is treated as a write until it
 * is deliberately listed here.
 */
const STAFF_READ_TOOLS: ReadonlySet<string> = new Set([
  "get_dashboard_counts",
  "get_analytics_trends",
  "list_pending_approvals",
  "list_pending_ceus",
  "list_pending_documents",
  "list_pending_requests",
  "find_member",
  "get_member_overview",
  // Planning / drafting tools (src/lib/assistant/planning-tools.ts): never write.
  "summarize_member_status",
  "create_plan",
  "draft_message",
]);

/**
 * Server-side switch for the assistant's staff WRITE tools. OFF unless
 * ASSISTANT_STAFF_WRITES_ENABLED is exactly one of true / 1 / yes / on
 * (case-insensitive). Read on every request, never from the client.
 */
function staffWritesEnabled(): boolean {
  const raw = (process.env.ASSISTANT_STAFF_WRITES_ENABLED ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes" || raw === "on";
}

const STAFF_WRITES_OFF_MESSAGE =
  "This action is switched off: the assistant cannot change records, message members or create invoices on this site. " +
  "Nothing was changed. Tell the staff member to do it from the matching admin screen.";

const STAFF_WRITES_OFF_PROMPT =
  "\n\nREAD-ONLY MODE: On this site you can look things up, summarize, plan and draft text, but you CANNOT approve or reject " +
  "accounts or CEUs, issue certifications, decide verifications, send messages or create invoices. Never say or imply that you " +
  "did any of those. When asked to, explain that the action must be done by staff on the matching admin screen and offer to " +
  "prepare what they need (a summary, a plan or a draft).";

/**
 * Apply the staff-writes switch to the admin toolset. With writes off, write
 * tools are not offered to the model AND their executors are replaced by a
 * refusal, so a call that arrives anyway (a hallucinated or replayed tool name)
 * does nothing.
 */
function gateStaffWrites(
  tools: AssistantTool[],
  executors: Record<string, ToolExecutor>,
): { tools: AssistantTool[]; executors: Record<string, ToolExecutor> } {
  const gated: Record<string, ToolExecutor> = {};
  for (const name of Array.from(new Set([...Object.keys(executors), ...tools.map((t) => t.name), ...STAFF_WRITE_TOOLS]))) {
    gated[name] =
      STAFF_READ_TOOLS.has(name) && executors[name]
        ? executors[name]
        : async () => {
            throw new Error(STAFF_WRITES_OFF_MESSAGE);
          };
  }
  return { tools: tools.filter((tool) => STAFF_READ_TOOLS.has(tool.name)), executors: gated };
}

interface IncomingMessage {
  role?: string;
  content?: unknown;
}

function sanitizeMessages(raw: unknown): Anthropic.MessageParam[] {
  if (!Array.isArray(raw)) return [];
  const out: Anthropic.MessageParam[] = [];
  for (const m of raw as IncomingMessage[]) {
    const role = m?.role === "assistant" ? "assistant" : "user";
    const text =
      typeof m?.content === "string"
        ? m.content
        : Array.isArray(m?.content)
          ? (m.content as Array<{ text?: unknown }>)
              .map((b) => (typeof b?.text === "string" ? b.text : ""))
              .join("")
          : "";
    const trimmed = text.trim();
    if (trimmed) out.push({ role, content: trimmed });
  }
  // The API requires the first message to be from the user.
  while (out.length > 0 && out[0].role !== "user") out.shift();
  return out;
}

function rateLimited(retryAfter: number): Response {
  return Response.json(
    {
      error: "rate_limited",
      message:
        "You're sending messages too quickly. Please wait a moment and try again.",
      retryAfter,
    },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  );
}

export async function POST(req: Request): Promise<Response> {
  // 1. Graceful degradation when the key is absent.
  if (!isAssistantConfigured()) {
    return Response.json({ error: "assistant_not_configured" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  const requested = (body as { surface?: unknown })?.surface;
  const messages = sanitizeMessages((body as { messages?: unknown })?.messages);
  if (messages.length === 0) {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  // WP-D: reject overly long conversations/inputs before any upstream spend.
  const lengthCheck = checkConversationLength(messages);
  if (!lengthCheck.ok) {
    return Response.json(
      { error: "input_too_large", message: lengthCheck.error },
      { status: 400 },
    );
  }

  // ── PUBLIC (Level 1) surface ────────────────────────────────────────────
  // No session required, NO personal-data tools, never reads any member's data.
  if (requested === "website") {
    const limit = await checkRateLimit(`ip:${callerIp(req)}`);
    if (!limit.ok) return rateLimited(limit.retryAfter);

    try {
      const result = await runAssistant({
        system: WEBSITE_SYSTEM_DEFAULT, // SWAP: MASTER-PLAN §3.A (later WP)
        messages,
        tools: getWebsiteTools(),
        executors: getWebsiteExecutors(),
      });
      return Response.json({ reply: result.reply, actions: result.actions });
    } catch (err) {
      const message = err instanceof Error ? err.message : "assistant_error";
      return Response.json({ error: "assistant_error", detail: message }, { status: 500 });
    }
  }

  // ── AUTHENTICATED (Level 2/3) surfaces ──────────────────────────────────
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  // WP-D: rate-limit authed callers per user id.
  const limit = await checkRateLimit(`user:${user.id}`);
  if (!limit.ok) return rateLimited(limit.retryAfter);

  // Resolve role + the requested surface (member vs admin). The role comes
  // ONLY from this request's validated cookie session + a fresh profiles read —
  // never from the request body. Nothing the client sends (`surface`, the
  // message history, any extra field) can grant staff tools: `surface` merely
  // lets a real staff member choose the admin toolset, and the history was
  // reduced to plain user/assistant text by sanitizeMessages above.
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role,first_name,last_name,cert_status,account_status")
    .eq("id", user.id)
    .maybeSingle();
  const isAdmin = isAdminRole(profile?.portal_role);
  const useAdmin = isAdmin && requested === "admin";

  let system: string;
  let tools: AssistantTool[];
  let executors: Record<string, ToolExecutor>;

  if (useAdmin) {
    const admin = createSupabaseAdminClient();
    system = ADMIN_SYSTEM_DEFAULT; // SWAP: MASTER-PLAN §3.B (later WP)
    tools = getAdminTools();
    executors = getAdminExecutors({ sb, admin, uid: user.id });
    // Staff WRITE tools are behind a server-side switch (default OFF): the
    // prompt-level "confirm first" rule is not a control on its own.
    if (!staffWritesEnabled()) {
      ({ tools, executors } = gateStaffWrites(tools, executors));
      system += STAFF_WRITES_OFF_PROMPT;
    }
  } else {
    // Member surface: own-rows-only, RLS-scoped. Inject the member's name +
    // status into the system prompt context.
    const name =
      [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") ||
      user.email ||
      "Member";
    system =
      `${MEMBER_SYSTEM_DEFAULT}\n\nContext: You are speaking with ${name}` + // SWAP: MASTER-PLAN §3.C (later WP)
      ` (account status: ${profile?.account_status ?? "unknown"},` +
      ` certification status: ${profile?.cert_status ?? "unknown"}).`;
    tools = getMemberTools();
    executors = getMemberExecutors({ sb, uid: user.id });
  }

  try {
    const result = await runAssistant({ system, messages, tools, executors });
    return Response.json({ reply: result.reply, actions: result.actions });
  } catch (err) {
    const message = err instanceof Error ? err.message : "assistant_error";
    return Response.json({ error: "assistant_error", detail: message }, { status: 500 });
  }
}
