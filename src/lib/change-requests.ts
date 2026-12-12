/**
 * Change requests — the shared vocabulary for the in-app "Request a change"
 * pop-out, its API route, its server actions and the admin triage console.
 *
 * Everything in this file is PURE: no Supabase client, no React, no `process`.
 * The widget (client), the route (node) and the console (server) all import it,
 * so one definition of a status, a label or a transition serves all three and
 * the three can never drift apart.
 *
 * Mirrors supabase/migrations/073_change_requests.sql. The CHECK constraints
 * there and the unions here are the same list written twice, once for the
 * database and once for the type checker; `tests/change-requests.test.ts`
 * reads the migration and asserts they still agree.
 */

export const CHANGE_REQUEST_STATUSES = [
  "new",
  "needs_info",
  "accepted",
  "in_progress",
  "shipped",
  "declined",
] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const CHANGE_REQUEST_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type ChangeRequestPriority = (typeof CHANGE_REQUEST_PRIORITIES)[number];

export const CHANGE_REQUEST_SURFACES = ["admin", "portal", "site"] as const;
export type ChangeRequestSurface = (typeof CHANGE_REQUEST_SURFACES)[number];

export const CHANGE_REQUEST_AUTHOR_ROLES = [
  "requester",
  "owner",
  "assistant",
  "system",
] as const;
export type ChangeRequestAuthorRole = (typeof CHANGE_REQUEST_AUTHOR_ROLES)[number];

/** Field limits, mirroring the CHECK constraints in migration 073. */
export const CHANGE_REQUEST_LIMITS = {
  title: 160,
  body: 8000,
  pagePath: 512,
  pageLabel: 160,
  pageTitle: 300,
  viewport: 32,
  category: 48,
  decisionNote: 4000,
  message: 8000,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Labels
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<ChangeRequestStatus, string> = {
  new: "New",
  needs_info: "Needs more info",
  accepted: "Accepted",
  in_progress: "In progress",
  shipped: "Shipped",
  declined: "Declined",
};

/**
 * What each status means to the person who raised the request. The pop-out
 * shows this under the status chip so "declined" never arrives bare — the
 * owner's written reason sits beside it.
 */
const STATUS_HELP: Record<ChangeRequestStatus, string> = {
  new: "Received. Nobody has looked at it yet.",
  needs_info: "ABCAC has a question before this can move.",
  accepted: "Agreed — queued to be built.",
  in_progress: "Being built now.",
  shipped: "Live on the site.",
  declined: "Not being made. The reason is in the thread.",
};

/** Tailwind classes for the status chip. Keyed so no surface invents its own. */
const STATUS_TONE: Record<ChangeRequestStatus, string> = {
  new: "border-info/30 bg-info/10 text-info",
  needs_info: "border-accent/40 bg-accent/10 text-accent-strong",
  accepted: "border-brand/30 bg-brand/10 text-brand",
  in_progress: "border-brand/40 bg-brand/15 text-brand",
  shipped: "border-success/30 bg-success/10 text-success",
  declined: "border-line bg-surface text-muted",
};

const PRIORITY_LABEL: Record<ChangeRequestPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

export function statusLabel(status: string | null | undefined): string {
  return isChangeRequestStatus(status) ? STATUS_LABEL[status] : "Unknown";
}

export function statusHelp(status: string | null | undefined): string {
  return isChangeRequestStatus(status)
    ? STATUS_HELP[status]
    : "This request is in a state the portal does not recognise.";
}

export function statusTone(status: string | null | undefined): string {
  return isChangeRequestStatus(status) ? STATUS_TONE[status] : STATUS_TONE.declined;
}

export function priorityLabel(priority: string | null | undefined): string {
  return isChangeRequestPriority(priority) ? PRIORITY_LABEL[priority] : "Normal";
}

/** True once the request is finished either way — shipped or declined. */
export function isClosed(status: string | null | undefined): boolean {
  return status === "shipped" || status === "declined";
}

/** Requests an owner still owes an answer on, newest work first. */
export const OPEN_STATUSES: readonly ChangeRequestStatus[] = [
  "new",
  "needs_info",
  "accepted",
  "in_progress",
];

// ─────────────────────────────────────────────────────────────────────────────
// Guards
// ─────────────────────────────────────────────────────────────────────────────

export function isChangeRequestStatus(v: unknown): v is ChangeRequestStatus {
  return typeof v === "string" && (CHANGE_REQUEST_STATUSES as readonly string[]).includes(v);
}

export function isChangeRequestPriority(v: unknown): v is ChangeRequestPriority {
  return typeof v === "string" && (CHANGE_REQUEST_PRIORITIES as readonly string[]).includes(v);
}

export function isChangeRequestSurface(v: unknown): v is ChangeRequestSurface {
  return typeof v === "string" && (CHANGE_REQUEST_SURFACES as readonly string[]).includes(v);
}

// ─────────────────────────────────────────────────────────────────────────────
// Page context
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Where a request was raised. Collected by the widget from the live page and
 * sent with every request, so a request never has to say "the page with the
 * table on it".
 */
export interface PageContext {
  path: string;
  label: string | null;
  title: string | null;
  surface: ChangeRequestSurface;
  viewport: string | null;
}

/** Which part of the product a route belongs to. */
export function surfaceForPath(path: string): ChangeRequestSurface {
  if (path.startsWith("/admin")) return "admin";
  if (path.startsWith("/account")) return "portal";
  return "site";
}

/**
 * Normalize whatever the browser sent into something that satisfies migration
 * 073's CHECK constraints. Every field is clamped rather than rejected: a
 * request from a staff member at 11pm must not be lost because their browser
 * reported a 400-character document title.
 */
export function normalizePageContext(raw: unknown): PageContext {
  const r = (raw ?? {}) as Record<string, unknown>;
  const path = clamp(str(r.path) || "/", CHANGE_REQUEST_LIMITS.pagePath);
  return {
    path,
    label: clampOrNull(str(r.label), CHANGE_REQUEST_LIMITS.pageLabel),
    title: clampOrNull(str(r.title), CHANGE_REQUEST_LIMITS.pageTitle),
    surface: isChangeRequestSurface(r.surface) ? r.surface : surfaceForPath(path),
    viewport: clampOrNull(str(r.viewport), CHANGE_REQUEST_LIMITS.viewport),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────────────────────────────────────

export interface DraftRequest {
  title: string;
  body: string;
  priority: ChangeRequestPriority;
  page: PageContext;
}

export type ValidationResult =
  | { ok: true; value: DraftRequest }
  | { ok: false; error: string };

/**
 * Validate a draft before it reaches the database. Returns a message a person
 * can act on, never a database error — the rule in CLAUDE.md applies to staff
 * as much as to members.
 */
export function validateDraft(raw: unknown): ValidationResult {
  const r = (raw ?? {}) as Record<string, unknown>;

  const title = str(r.title).trim();
  if (!title) return { ok: false, error: "Give the request a short title." };
  if (title.length > CHANGE_REQUEST_LIMITS.title) {
    return { ok: false, error: `Keep the title under ${CHANGE_REQUEST_LIMITS.title} characters.` };
  }

  const body = str(r.body).trim();
  if (!body) return { ok: false, error: "Describe the change you want." };
  if (body.length > CHANGE_REQUEST_LIMITS.body) {
    return { ok: false, error: "That description is too long — trim it and send the rest as a reply." };
  }

  return {
    ok: true,
    value: {
      title,
      body,
      priority: isChangeRequestPriority(r.priority) ? r.priority : "normal",
      page: normalizePageContext(r.page),
    },
  };
}

/** Validate a reply on an existing thread. */
export function validateReply(raw: unknown): { ok: true; body: string } | { ok: false; error: string } {
  const body = str((raw ?? {}) as unknown as string).trim() || str((raw as Record<string, unknown>)?.body).trim();
  if (!body) return { ok: false, error: "Write a reply first." };
  if (body.length > CHANGE_REQUEST_LIMITS.message) {
    return { ok: false, error: "That reply is too long." };
  }
  return { ok: true, body };
}

// ─────────────────────────────────────────────────────────────────────────────
// Rows
// ─────────────────────────────────────────────────────────────────────────────

export interface ChangeRequestRow {
  id: string;
  requester_id: string;
  requester_name: string | null;
  requester_email: string | null;
  title: string;
  body: string;
  page_path: string;
  page_label: string | null;
  page_title: string | null;
  surface: string;
  viewport: string | null;
  status: string;
  priority: string;
  category: string | null;
  ai_triage: AiTriage | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChangeRequestMessageRow {
  id: string;
  request_id: string;
  author_id: string | null;
  author_name: string | null;
  author_role: string;
  body: string;
  created_at: string;
}

/** The assistant's reading of a request. Every field optional — see below. */
export interface AiTriage {
  summary?: string;
  category?: string;
  files?: string[];
  effort?: string;
  questions?: string[];
  model?: string;
  at?: string;
}

/**
 * The columns every surface selects. One constant so the triage console and
 * the pop-out cannot fetch different shapes of the same row.
 */
export const CHANGE_REQUEST_SELECT =
  "id,requester_id,requester_name,requester_email,title,body,page_path,page_label," +
  "page_title,surface,viewport,status,priority,category,ai_triage,decided_by," +
  "decided_at,decision_note,created_at,updated_at";

export const CHANGE_REQUEST_MESSAGE_SELECT =
  "id,request_id,author_id,author_name,author_role,body,created_at";

/**
 * Read an `ai_triage` value back out of the database defensively. The column is
 * free-form jsonb written by a model, so nothing about its shape is guaranteed:
 * anything unexpected reads as "no triage" rather than throwing inside a React
 * render on the admin console.
 */
export function parseTriage(raw: unknown): AiTriage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const triage: AiTriage = {};
  if (typeof r.summary === "string") triage.summary = r.summary;
  // `category` lands in a 48-character column. The value is written by a model,
  // so "the model will keep it short" is not a constraint — clamp it here, at
  // the one place every surface reads the column through.
  if (typeof r.category === "string") {
    const c = r.category.trim().slice(0, CHANGE_REQUEST_LIMITS.category);
    if (c) triage.category = c;
  }
  if (typeof r.effort === "string") triage.effort = r.effort;
  if (typeof r.model === "string") triage.model = r.model;
  if (typeof r.at === "string") triage.at = r.at;
  // Assign only once the filter result is known to be worth having. Writing the
  // key first made `{ files: [7] }` survive as `{ files: [] }` — a truthy triage
  // whose only field is an empty list, which the console then draws as a triage
  // block with nothing in it.
  if (Array.isArray(r.files)) {
    const files = r.files.filter((f): f is string => typeof f === "string").slice(0, 25);
    if (files.length > 0) triage.files = files;
  }
  if (Array.isArray(r.questions)) {
    const questions = r.questions.filter((q): q is string => typeof q === "string").slice(0, 10);
    if (questions.length > 0) triage.questions = questions;
  }
  return Object.keys(triage).length > 0 ? triage : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function clamp(v: string, max: number): string {
  return v.length > max ? v.slice(0, max) : v;
}

function clampOrNull(v: string, max: number): string | null {
  const t = v.trim();
  return t ? clamp(t, max) : null;
}
