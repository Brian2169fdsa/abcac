/**
 * The model layer behind the "Request a change" pop-out.
 *
 * Pure of HTTP: it takes a conversation and the page it is about, and returns
 * what to say next plus the structured reading of the request. The route owns
 * authentication, rate limiting and the shape of the response; this file owns
 * the prompt and the parsing, so the two can be tested apart.
 *
 * WHAT THIS ASSISTANT IS FOR
 *   A staff member is looking at a page and wants it changed. Left alone they
 *   write "the renewals table is wrong", which cannot be acted on. One or two
 *   questions, with the actual route and the actual source files in hand, turn
 *   that into something a developer can pick up. That is the whole job: it
 *   cannot make the change, and it must not imply that anybody will.
 *
 * WHY STRUCTURED OUTPUT RATHER THAN A TOOL
 *   The reply and the draft come back in one call, so the pop-out can show the
 *   answer and prefill the form from the same turn. Forced `tool_choice` is
 *   rejected on this model anyway; `output_config.format` is the supported way
 *   to be sure of the shape. The schema is deliberately flat — every field
 *   required, no nullable unions — because a flat object is the shape the
 *   strict schema subset is happiest with, and "no draft yet" is then just
 *   `draft_ready: false` instead of a missing branch.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { getAnthropicClient } from "@/lib/assistant/anthropic";
import { describePage, pageFiles } from "@/lib/change-request-pages";
import {
  isChangeRequestPriority,
  type AiTriage,
  type ChangeRequestPriority,
  type PageContext,
} from "@/lib/change-requests";

/** The model and the request surface this assistant always uses. */
export const CHANGE_REQUEST_MODEL = "claude-opus-5-5";
/**
 * Bounded on purpose. The visible reply is a couple of sentences and the draft
 * is a paragraph, so the only thing a larger ceiling would buy is a larger
 * bill when something goes wrong. Thinking is always on for this model, so the
 * ceiling has to leave room for it as well as the answer.
 */
export const CHANGE_REQUEST_MAX_TOKENS = 8000;
export const CHANGE_REQUEST_EFFORT: "low" | "medium" | "high" | "xhigh" | "max" = "high";

/** How many files the triage may name. The prompt holds at most 14. */
const MAX_TRIAGE_FILES = 14;
/** How many open questions are worth carrying into the queue. */
const MAX_TRIAGE_QUESTIONS = 5;

/** The categories the triage console groups by. Mirrors the 48-char column cap. */
const CATEGORIES = [
  "wording",
  "layout",
  "bug",
  "new_feature",
  "data",
  "email",
  "access",
  "other",
] as const;

const EFFORTS = ["small", "medium", "large", "unclear"] as const;

export interface ChangeRequestChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** What the pop-out may prefill its form with. */
export interface ChangeRequestDraft {
  title: string;
  body: string;
  priority: ChangeRequestPriority;
}

export interface ChangeRequestChatResult {
  /** What to show the staff member now. Always a non-empty sentence. */
  reply: string;
  /** Null until the assistant believes the request is ready to be written down. */
  draft: ChangeRequestDraft | null;
  /** Null when the model returned nothing usable. A request is never blocked on it. */
  triage: AiTriage | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// The fallback
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What the pop-out says when there is no API key, or the provider is down.
 *
 * The point of the sentence is that nothing is lost: the form underneath works
 * on its own, and the request reaches ABCAC whether or not a model ever saw it.
 * No apology, no error code, no suggestion to try again later.
 */
export function changeRequestFallbackReply(): string {
  return (
    "I can't talk this through with you right now — write the change you want in the form below " +
    "and send it. It reaches ABCAC either way."
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The prompt
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The system prompt, with the real route and the real source files in it.
 *
 * `describePage` is what keeps this honest: the model is told which files draw
 * the page instead of guessing from the URL, and the "never invent" rule below
 * has something concrete to stand on.
 */
export function buildChangeRequestSystemPrompt(page: PageContext): string {
  const lines = [
    "You are the change-request assistant inside the ABCAC certification portal — the staff",
    "console and member portal of the Arizona Board for Certification of Addiction Counselors.",
    "",
    "WHO YOU ARE TALKING TO",
    "ABCAC staff. They are looking at a page of the portal right now and want something about it",
    "changed. They are not members and not developers.",
    "",
    "YOUR JOB",
    "Understand the request well enough that a developer who has never seen this conversation",
    "could act on it. Ask at most one or two clarifying questions — only the ones that genuinely",
    "change what would be built. As soon as the request is clear enough, stop asking and propose a",
    "short title and a description written in the staff member's own terms.",
    "",
    "WHAT YOU MUST NOT DO",
    "- You cannot make the change. You have no access to the code and you are not editing anything.",
    "- Do not promise that anything will be built, scheduled, fixed, or looked at by a date. The",
    "  request goes into a queue that a person at ABCAC answers in writing. Say that if it comes up.",
    "- Never invent facts about how the portal works: no made-up settings, page names, fields,",
    "  buttons, file names or past decisions. If you do not know, say so, or ask.",
    "- Do not ask for or repeat any member's personal details. A request is about a page, not a person.",
    "",
    "TONE",
    "Plain, short, practical. No exclamation marks, no filler, no restating what they just said.",
    "",
    "THE PAGE THEY ARE ON",
    describePage(page.path),
  ];

  if (page.label) lines.push(`Console name for this page: ${page.label}`);
  if (page.title) lines.push(`Browser title: ${page.title}`);
  lines.push(`Surface: ${page.surface}`);
  if (page.viewport) lines.push(`Their viewport: ${page.viewport}`);

  const files = pageFiles(page.path);
  lines.push(
    "",
    "ABOUT THE FILE LIST",
    files.length
      ? "Those are the real files behind this page. When you name files in your triage, name only " +
          "files from that list. Do not invent a path, and do not guess at a file that is not listed."
      : "This route is not in the page map, so you have no file list. Leave the file list empty " +
          "rather than guessing at one.",
    "",
    "EVERY REPLY",
    "Answer with the structured object you have been given a schema for. `reply` is the only part",
    "the staff member reads, so it must stand on its own. Set `draft_ready` true only once you",
    "could hand the title and description to a developer as they stand.",
  );

  return lines.join("\n");
}

/**
 * The output schema. Flat and fully required — see the note at the top of the
 * file. Unused fields come back as "" or [], which `toDraft`/`toTriage` read as
 * "nothing said".
 */
export function changeRequestOutputSchema(): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "reply",
      "draft_ready",
      "title",
      "description",
      "priority",
      "summary",
      "category",
      "files",
      "effort",
      "questions",
    ],
    properties: {
      reply: {
        type: "string",
        description:
          "What to say to the staff member now: an answer, or one or two clarifying questions.",
      },
      draft_ready: {
        type: "boolean",
        description: "True only when the title and description below are ready to be sent as-is.",
      },
      title: {
        type: "string",
        description: "A short title for the request, under 160 characters. \"\" if not ready.",
      },
      description: {
        type: "string",
        description:
          "The request as a developer should read it: what to change, where, and why. \"\" if not ready.",
      },
      priority: { type: "string", enum: ["low", "normal", "high", "urgent"] },
      summary: { type: "string", description: "One sentence for the triage queue." },
      category: { type: "string", enum: [...CATEGORIES] },
      files: {
        type: "array",
        items: { type: "string" },
        description: "Only files from the list in the system prompt. [] if none apply.",
      },
      effort: { type: "string", enum: [...EFFORTS] },
      questions: {
        type: "array",
        items: { type: "string" },
        description: "Anything still unanswered that ABCAC would need to decide. [] if none.",
      },
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The call
// ─────────────────────────────────────────────────────────────────────────────

export interface RunChangeRequestChatInput {
  messages: readonly ChangeRequestChatTurn[];
  page: PageContext;
  /** Injectable for tests; the route lets this default to the configured client. */
  client?: Anthropic;
}

/**
 * One turn of the conversation.
 *
 * Throws only when the provider does — the route answers that with the human
 * fallback. A reply the parser cannot make sense of is NOT an error: the text
 * still goes to the staff member and the draft is simply null, because a model
 * having an off day must not stop somebody filing a request.
 */
export async function runChangeRequestChat({
  messages,
  page,
  client,
}: RunChangeRequestChatInput): Promise<ChangeRequestChatResult> {
  const anthropic = client ?? getAnthropicClient();

  // Streamed: the SDK wants streaming for anything with real thinking behind
  // it, so the request cannot trip an HTTP timeout mid-answer.
  const stream = anthropic.messages.stream({
    model: CHANGE_REQUEST_MODEL,
    max_tokens: CHANGE_REQUEST_MAX_TOKENS,
    output_config: {
      effort: CHANGE_REQUEST_EFFORT,
      format: { type: "json_schema", schema: changeRequestOutputSchema() },
    },
    system: buildChangeRequestSystemPrompt(page),
    messages: messages.map((turn) => ({ role: turn.role, content: turn.content })),
  });
  const message = await stream.finalMessage();

  // Check how it stopped before reading the content: a refusal or a truncated
  // reply has no usable object in it, and half an object must not pass as one.
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") {
    return { reply: changeRequestFallbackReply(), draft: null, triage: null };
  }

  const text = textOf(message);
  const parsed = parseObject(text);
  if (!parsed) {
    // Unexpected shape. Show whatever text came back rather than nothing.
    return {
      reply: text.trim() || changeRequestFallbackReply(),
      draft: null,
      triage: null,
    };
  }

  return {
    reply: str(parsed.reply).trim() || changeRequestFallbackReply(),
    draft: toDraft(parsed),
    triage: toTriage(parsed, page),
  };
}

/** Join the text blocks of a reply. Thinking blocks are ignored. */
function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/** Parse the structured reply, tolerating text either side of the object. */
function parseObject(text: string): Record<string, unknown> | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * The draft, or null. `draft_ready` alone is not enough: a model that says yes
 * and then leaves the title blank would otherwise prefill an empty form that
 * `validateDraft` immediately rejects.
 */
function toDraft(parsed: Record<string, unknown>): ChangeRequestDraft | null {
  if (parsed.draft_ready !== true) return null;
  const title = str(parsed.title).trim();
  const body = str(parsed.description).trim();
  if (!title || !body) return null;
  return {
    title,
    body,
    priority: isChangeRequestPriority(parsed.priority) ? parsed.priority : "normal",
  };
}

/**
 * The triage, or null when the model said nothing worth storing.
 *
 * The file list is intersected with `pageFiles()` rather than trusted: a path
 * the model made up would send whoever picks the request up to a file that does
 * not exist, which is worse than no list at all.
 */
function toTriage(parsed: Record<string, unknown>, page: PageContext): AiTriage | null {
  const allowed = new Set(pageFiles(page.path));
  const files = Array.isArray(parsed.files)
    ? parsed.files
        .filter((f): f is string => typeof f === "string")
        .filter((f) => allowed.has(f))
        .slice(0, MAX_TRIAGE_FILES)
    : [];
  const questions = Array.isArray(parsed.questions)
    ? parsed.questions
        .filter((q): q is string => typeof q === "string")
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, MAX_TRIAGE_QUESTIONS)
    : [];

  const triage: AiTriage = {
    model: CHANGE_REQUEST_MODEL,
    at: new Date().toISOString(),
  };
  const summary = str(parsed.summary).trim();
  if (summary) triage.summary = summary;
  const category = str(parsed.category).trim();
  if ((CATEGORIES as readonly string[]).includes(category)) triage.category = category;
  const effort = str(parsed.effort).trim();
  if ((EFFORTS as readonly string[]).includes(effort)) triage.effort = effort;
  if (files.length) triage.files = files;
  if (questions.length) triage.questions = questions;

  // model + at alone is just a timestamp; it is not a reading of the request.
  const hasContent =
    triage.summary || triage.category || triage.effort || triage.files || triage.questions;
  return hasContent ? triage : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
