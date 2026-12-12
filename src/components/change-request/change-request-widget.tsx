"use client";

/**
 * "Request a change" — the floating pop-out every signed-in person sees.
 *
 * WHAT IT IS FOR
 *   Staff notice things on the page in front of them ("this column should show
 *   the expiry date", "this wording is wrong"). Until now that went by email
 *   and lost the one thing that makes it actionable: WHICH PAGE. So every
 *   request raised here carries its route, the page's name from the page map,
 *   and the browser viewport, and ends in a written answer from the owner —
 *   including "no, because…", which is an answer too.
 *
 * WHERE IT SITS
 *   A LABELLED TAB on the RIGHT edge, vertically centred, which the person can
 *   DRAG anywhere they like. The panel it opens is a centred modal over a
 *   dimmed backdrop.
 *
 *   It used to be a small unlabelled circle in the bottom-left corner, one
 *   corner away from the assistant's circle in the bottom-right. The owner went
 *   looking for it and could not find it, which is the whole verdict on that
 *   design: a floating dot next to another floating dot is a thing you have to
 *   already know about. So now it says what it is, in words, at eye level, and
 *   opening it dims the page behind it so the one question it asks — what is
 *   wrong with the page you are on — is the only thing on screen.
 *
 *   It sits on the right because both consoles have a fixed left sidebar
 *   (280px in the portal, 240px in the admin console) whose nav runs the full
 *   height, and a left-edge tab at z-50 covered it. The conversational
 *   assistant (src/components/assistant/chat-widget.tsx) owns the bottom-right
 *   CORNER, which is a different place: `launcherClearsAssistant` below is the
 *   arithmetic, and it holds at every viewport height a browser window can be.
 *   They are deliberately different jobs: that one is a conversation, this one
 *   files something somebody has to answer.
 *
 * DRAGGING
 *   Pointer events, so mouse and touch are one code path, with
 *   `setPointerCapture` so the gesture survives the pointer leaving the button.
 *   A gesture under `LAUNCHER_DRAG_THRESHOLD_PX` is a CLICK and opens the
 *   panel; past it, it is a drag and must not open anything — a button that
 *   opens a modal every time you move it reads as broken. The position is
 *   clamped into the viewport (and re-clamped on resize, or a tall window made
 *   short would leave it off-screen) and remembered in localStorage, which in a
 *   private window throws on both read and write and is therefore wrapped at
 *   both ends. The keyboard path is untouched: it is still a real <button>, so
 *   Enter and Space open the panel and dragging is pointer-only.
 *
 * NO-AI IS THE NORMAL CASE
 *   At launch there is no model key on the server, so /api/change-requests/chat
 *   answers `configured: false`. That is not a degraded mode to apologise for:
 *   the plain form below the transcript is the whole feature, and it works with
 *   the assistant switched off forever. The assistant only helps word a request
 *   and offer a draft; nothing waits on it and nothing is lost without it.
 *
 * TESTABILITY
 *   Everything decidable is a pure exported function above the component —
 *   which message a failed status produces, what a model-authored draft is
 *   allowed to put in the form, how the list is ordered. tests/ exercises those
 *   directly; there is no jsdom in this repository and this file does not add
 *   one.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Loader2, Send, X } from "lucide-react";

import { ChangeRequestIcon } from "@/components/change-request/change-request-icon";
import { ChangeRequestThread } from "@/components/change-request/change-request-thread";
import { pageLabel } from "@/lib/change-request-pages";
import {
  CHANGE_REQUEST_LIMITS,
  CHANGE_REQUEST_PRIORITIES,
  isChangeRequestPriority,
  normalizePageContext,
  parseTriage,
  priorityLabel,
  statusLabel,
  statusTone,
  validateDraft,
  type AiTriage,
  type ChangeRequestPriority,
  type ChangeRequestRow,
  type PageContext,
  type ValidationResult,
} from "@/lib/change-requests";
import { formatDateTimeWithYear } from "@/lib/format";

// ─────────────────────────────────────────────────────────────────────────────
// Constants the tests pin
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How often the open panel re-reads the list. Thirty seconds is the owner's
 * reply latency rounded to something a person will not notice; the interval is
 * started by opening the panel and cleared by closing it, so a signed-in tab
 * left open overnight makes no requests at all.
 */
export const CHANGE_REQUEST_POLL_MS = 30_000;

/**
 * Where the launcher starts: flush to the RIGHT EDGE, vertically centred. Not a
 * corner — a corner is where things hide — and clear of the assistant's
 * bottom-right corner by `launcherClearsAssistant` below.
 */
export const LAUNCHER_POSITION_CLASS = "fixed right-0 top-1/2 -translate-y-1/2 z-50";

/**
 * Where it sits once it has been DRAGGED: the same fixed layer, but positioned
 * by `left`/`top` in pixels, so none of the edge-anchoring classes above may
 * remain or they would fight the inline style.
 */
export const LAUNCHER_DRAGGED_CLASS = "fixed z-50";

/**
 * Under this much movement the gesture is a CLICK and opens the panel; at or
 * past it, it is a drag and opens nothing. 5px is about the slop in a real
 * mouse click and well under a deliberate shove.
 */
export const LAUNCHER_DRAG_THRESHOLD_PX = 5;

/** Where a dragged position is remembered, so it survives a reload. */
export const LAUNCHER_POSITION_STORAGE_KEY = "abcac:change-request-launcher";

/**
 * Used only to clamp a restored position before the button has been measured
 * (the ref is null until it has painted). Generous on purpose: clamping with a
 * size slightly larger than the real one keeps it on-screen.
 */
export const LAUNCHER_ESTIMATED_SIZE = { width: 200, height: 56 };

/**
 * The hint that says it can be moved: on the `title`, and on a screen-reader
 * description. `aria-describedby` and not `aria-description`, which no role
 * officially supports yet — the id points at the sr-only span in the button.
 */
export const LAUNCHER_DRAG_HINT = "Drag it anywhere you like.";

/** The id that ties the launcher's `aria-describedby` to its hint. */
export const LAUNCHER_HINT_ID = "change-request-launcher-hint";

/**
 * The block the AI assistant reserves in the bottom-right: `bottom-5 right-5`
 * is a 20px inset, around an `h-14 w-14` circle — and on the public site a
 * slightly taller "Need help?" tile beside it, which 72px covers.
 */
export const ASSISTANT_CORNER_INSET_PX = 20;
export const ASSISTANT_CORNER_HEIGHT_PX = 72;

/** The tab's own height at its largest (`sm:py-3.5` around a 24px icon). */
export const LAUNCHER_HEIGHT_PX = 56;

/**
 * Can the launcher's default position touch the assistant's corner?
 *
 * Both are on the right-hand side now, so this is no longer obvious the way
 * "other side of the screen" was: the tab is centred vertically, the assistant
 * is 92px up from the bottom, and they only meet if the window is shorter than
 * about 240px — which is below every browser's minimum window height. The test
 * pins it at real viewport heights rather than taking the geometry on trust.
 */
export function launcherClearsAssistant(viewportHeight: number): boolean {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return false;
  const launcherBottom = viewportHeight / 2 + LAUNCHER_HEIGHT_PX / 2;
  const assistantTop = viewportHeight - ASSISTANT_CORNER_INSET_PX - ASSISTANT_CORNER_HEIGHT_PX;
  return launcherBottom <= assistantTop;
}

/**
 * The words on the launcher. It is a labelled tab, never an icon on its own:
 * the icon says "something about this page" to somebody who already knows, and
 * nothing at all to somebody who does not.
 */
export const LAUNCHER_LABEL = "Request a change";

/** The full-viewport layer that centres the panel on both axes. */
export const PANEL_OVERLAY_CLASS = "fixed inset-0 z-50 flex items-center justify-center";

/**
 * The dimmed page behind the panel. Clicking it closes.
 *
 * `bg-ink opacity-40` rather than `bg-ink/40`: this theme's colours are plain
 * `var(--…)` strings in tailwind.config.ts, and Tailwind 3 cannot parse one to
 * apply an alpha, so `bg-ink/40` compiles to NOTHING — no dim at all. A real
 * `opacity` on a backdrop element of its own is the same picture and actually
 * ships. The panel is a sibling, not a child, so it does not inherit the fade.
 */
export const PANEL_BACKDROP_CLASS = "absolute inset-0 bg-ink opacity-40";

/**
 * The panel itself: a centred card from `sm` up, and effectively full-screen
 * under it (a 390px phone has no room for a floating card). Its body scrolls;
 * the card is capped at `max-h-[calc(100vh-4rem)]` so the header and tabs stay
 * put however long the form gets.
 */
export const PANEL_POSITION_CLASS =
  "relative flex h-full w-full flex-col overflow-hidden border border-line bg-bg shadow-2xl " +
  "sm:h-auto sm:max-h-[calc(100vh-4rem)] sm:w-[min(44rem,calc(100vw-2rem))] sm:rounded-2xl";

/** Shown when the server says no model key is configured. */
export const AI_OFF_NOTE =
  "The AI assistant isn't switched on yet — write your request below and it goes straight to ABCAC.";

/** The greeting in the transcript before anything has been said. */
export const CHAT_GREETING =
  "Describe the change you want and I'll help word it, then draft the request for you. Or skip me and fill in the form below.";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type ChangeRequestTab = "new" | "mine";

export interface ChangeRequestChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** Where the launcher has been dragged to, in viewport pixels. */
export interface LauncherPosition {
  x: number;
  y: number;
}

/** What the assistant may put in the form, once it has been through the sieve below. */
export interface ChangeRequestChatDraft {
  title: string;
  body: string;
  priority: ChangeRequestPriority;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What to tell the person when the chat endpoint did not return a reply.
 *
 * Never the status code and never the server's raw text: the rule in CLAUDE.md
 * about members seeing plain messages is not relaxed for staff. 429 is the one
 * status whose body we do show, because the route writes a human sentence there
 * ("you've sent a few in a row, give it a minute") that is better than anything
 * this file could guess.
 */
export function chatFailureMessage(status: number, reply?: unknown): string {
  if (status === 401) return "Your session ended. Sign in again.";
  if (status === 429) {
    const text = typeof reply === "string" ? reply.trim() : "";
    return text || "That's a few messages in a row — give it a moment and try again.";
  }
  if (status === 400) return "That message couldn't be sent. Try a shorter one.";
  return "The assistant couldn't answer just now. Write your request in the form below and it goes straight to ABCAC.";
}

/**
 * What to tell the person when a write (filing a request) failed.
 *
 * A 4xx from the API carries `{ error }` that is ALREADY a human sentence
 * written by the route — validateDraft's wording, for instance. Showing it
 * verbatim is the point: re-wording it here would lose which field was wrong.
 */
export function requestErrorMessage(status: number, payload?: unknown): string {
  const given = (payload ?? {}) as Record<string, unknown>;
  const error = typeof given.error === "string" ? given.error.trim() : "";
  if (error) return error;
  if (status === 401) return "Your session ended. Sign in again.";
  if (status === 403) return "Your account can't file change requests. Ask an ABCAC administrator.";
  return "That request couldn't be saved. Try again in a moment.";
}

/**
 * Sieve a model-authored draft before it is allowed near the form.
 *
 * The draft arrives from a language model, so nothing about it is guaranteed:
 * it is clamped to the same limits as migration 073, an unrecognised priority
 * becomes "normal" rather than a value the database would reject, and a draft
 * with nothing in it at all reads as "no draft" so no empty "Use this" button
 * is offered.
 */
export function normalizeDraft(raw: unknown): ChangeRequestChatDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === "string" ? r.title.trim().slice(0, CHANGE_REQUEST_LIMITS.title) : "";
  const body = typeof r.body === "string" ? r.body.trim().slice(0, CHANGE_REQUEST_LIMITS.body) : "";
  if (!title && !body) return null;
  return {
    title,
    body,
    priority: isChangeRequestPriority(r.priority) ? r.priority : "normal",
  };
}

/** The turns to send with a request. Empty-content turns are dropped. */
export function transcriptOf(turns: readonly ChangeRequestChatTurn[]): ChangeRequestChatTurn[] {
  return turns
    .filter((t) => typeof t.content === "string" && t.content.trim().length > 0)
    .map((t) => ({ role: t.role, content: t.content }));
}

/** Newest first, with the id as a stable tie-break so the order never flickers. */
export function sortByNewest(rows: readonly ChangeRequestRow[]): ChangeRequestRow[] {
  return [...rows].sort((a, b) => {
    if (a.created_at === b.created_at) return a.id < b.id ? 1 : -1;
    return a.created_at < b.created_at ? 1 : -1;
  });
}

/**
 * Put a just-filed request at the top of the list without waiting for the next
 * poll, and without ever showing it twice if the poll got there first.
 */
export function withNewRequest(
  rows: readonly ChangeRequestRow[],
  row: ChangeRequestRow,
): ChangeRequestRow[] {
  return [row, ...rows.filter((r) => r.id !== row.id)];
}

/** `{ requests }` from the API, defensively — anything else reads as empty. */
export function readRequestList(payload: unknown): ChangeRequestRow[] {
  const given = (payload ?? {}) as Record<string, unknown>;
  if (!Array.isArray(given.requests)) return [];
  return sortByNewest(
    given.requests.filter((r): r is ChangeRequestRow => !!r && typeof r === "object" && typeof (r as ChangeRequestRow).id === "string"),
  );
}

/**
 * "390x844", clamped to the 32 characters migration 073 allows. Null when the
 * browser has not told us anything useful — a request is never held up by it.
 */
export function viewportLabel(width: unknown, height: unknown): string | null {
  const w = typeof width === "number" && Number.isFinite(width) ? Math.round(width) : 0;
  const h = typeof height === "number" && Number.isFinite(height) ? Math.round(height) : 0;
  if (w <= 0 || h <= 0) return null;
  return `${w}x${h}`.slice(0, CHANGE_REQUEST_LIMITS.viewport);
}

/**
 * Everything the server needs to know about where this request came from. The
 * label comes from the page map rather than the document title, so a request
 * raised on /admin/members/<uuid> arrives named "Member detail" and not
 * "ABCAC Admin Console".
 */
export function buildPageContext(
  pathname: string,
  documentTitle?: string | null,
  viewport?: string | null,
): PageContext {
  return normalizePageContext({
    path: pathname,
    label: pageLabel(pathname),
    title: documentTitle ?? null,
    viewport: viewport ?? null,
  });
}

/** The same validation the API runs, run early so the person is told sooner. */
export function checkDraft(input: {
  title: string;
  body: string;
  priority: string;
  page: PageContext;
}): ValidationResult {
  return validateDraft(input);
}

/** "12/160" under a field. Cheap, and it stops people pasting an essay into the title. */
export function charCount(value: string, max: number): string {
  return `${value.length}/${max}`;
}

/** Every date in this widget goes through @/lib/format — see CLAUDE.md. */
export function requestDateLabel(iso: string | null | undefined): string {
  return formatDateTimeWithYear(iso);
}

/** True when the form already holds something a draft would destroy. */
export function formHasContent(title: string, body: string): boolean {
  return title.trim().length > 0 || body.trim().length > 0;
}

/**
 * Was that a DRAG or a CLICK?
 *
 * The whole feel of the button is in this one decision. A press that moved
 * less than the threshold is a click and opens the panel — fingers and even
 * mice wobble a pixel or two, and a button that refuses to open because you
 * breathed on it is broken. Past the threshold the person is moving it, and
 * opening a modal on top of that is equally broken. Distance, not time: a slow
 * careful drag is still a drag, and a quick decisive tap is still a tap.
 */
export function isDragGesture(dx: number, dy: number): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.hypot(dx, dy) >= LAUNCHER_DRAG_THRESHOLD_PX;
}

/**
 * Keep the button inside the window — all of it, including the edge the
 * scrollbar sits on. Applied while dragging, to a position restored from
 * storage, and again on resize: drag it to the foot of a tall window, make the
 * window short, and without this it is simply gone with no way to get it back.
 *
 * A button bigger than the viewport is pinned to the top-left rather than given
 * a negative offset, so the label stays readable on the smallest phone.
 */
export function clampLauncherPosition(
  pos: LauncherPosition,
  viewport: { width: number; height: number },
  size: { width: number; height: number },
): LauncherPosition {
  const num = (v: number) => (Number.isFinite(v) ? v : 0);
  const maxX = Math.max(0, num(viewport.width) - num(size.width));
  const maxY = Math.max(0, num(viewport.height) - num(size.height));
  return {
    x: Math.min(Math.max(num(pos.x), 0), maxX),
    y: Math.min(Math.max(num(pos.y), 0), maxY),
  };
}

/**
 * What came back from localStorage, which is anything at all: a private window
 * throws, a cleared store gives null, and the key itself may hold whatever some
 * other version of this code — or a person with devtools — put there. Only an
 * object with two finite numbers is a position; everything else reads as "no
 * stored position", and the caller falls back to the default right-middle.
 */
export function readStoredLauncherPosition(raw: string | null | undefined): LauncherPosition | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { x, y } = parsed as Record<string, unknown>;
  if (typeof x !== "number" || typeof y !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

export function ChangeRequestWidget() {
  const rawPath = usePathname();
  const pathname = rawPath || "/";

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ChangeRequestTab>("new");

  // Chat
  const [turns, setTurns] = useState<ChangeRequestChatTurn[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<ChangeRequestChatDraft | null>(null);
  const [triage, setTriage] = useState<AiTriage | null>(null);

  // Form
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<ChangeRequestPriority>("normal");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // List
  const [requests, setRequests] = useState<ChangeRequestRow[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // Where the launcher has been dragged to. `null` means "nowhere yet", which
  // is the default right-middle position expressed in classes, not pixels.
  const [launcherPos, setLauncherPos] = useState<LauncherPosition | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const everOpened = useRef(false);
  /**
   * The press in progress: where it started, whether it became a drag, and the
   * last position it produced — kept here rather than read back out of state,
   * so saving it is not a side effect inside a state updater.
   */
  const press = useRef<{
    pointerX: number;
    pointerY: number;
    originX: number;
    originY: number;
    dragged: boolean;
    latest: LauncherPosition | null;
  } | null>(null);
  /** Set by a drag, read and cleared by the click that follows it. */
  const suppressClick = useRef(false);

  const label = pageLabel(pathname);

  const pageContext = useCallback(
    (): PageContext =>
      buildPageContext(
        pathname,
        typeof document === "undefined" ? null : document.title,
        typeof window === "undefined" ? null : viewportLabel(window.innerWidth, window.innerHeight),
      ),
    [pathname],
  );

  /**
   * Clamp against the live viewport, measuring the button when it is on screen
   * and falling back to `LAUNCHER_ESTIMATED_SIZE` when it is not (it is
   * unmounted while the panel is open, and not yet painted on first render).
   */
  const clampToViewport = useCallback((pos: LauncherPosition): LauncherPosition => {
    const rect = launcherRef.current?.getBoundingClientRect();
    return clampLauncherPosition(
      pos,
      { width: window.innerWidth, height: window.innerHeight },
      {
        width: rect?.width || LAUNCHER_ESTIMATED_SIZE.width,
        height: rect?.height || LAUNCHER_ESTIMATED_SIZE.height,
      },
    );
  }, []);

  // Restore where it was left. Reading localStorage THROWS in a private window
  // and may hold anything at all, so the read is wrapped and the value is
  // validated; either way the fallback is the default right-middle position.
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(LAUNCHER_POSITION_STORAGE_KEY);
    } catch {
      return;
    }
    const stored = readStoredLauncherPosition(raw);
    // Clamped to THIS window, which may be smaller than the one it was saved in.
    if (stored) setLauncherPos(clampToViewport(stored));
  }, [clampToViewport]);

  // A window that gets smaller must not take the button with it.
  useEffect(() => {
    function onResize() {
      setLauncherPos((prev) => (prev ? clampToViewport(prev) : prev));
    }
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampToViewport]);

  // Focus moves into the panel on open and back to the launcher on close. The
  // `everOpened` guard keeps the page from stealing focus to a corner button on
  // first paint.
  useEffect(() => {
    if (open) {
      everOpened.current = true;
      panelRef.current?.focus();
    } else if (everOpened.current) {
      launcherRef.current?.focus();
    }
  }, [open]);

  // The page behind a modal does not scroll. The PREVIOUS value is restored on
  // close and on unmount — not `""`. The portal shell and the mobile nav lock
  // the same property, and clearing it here would quietly unlock their drawer.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Poll ONLY while open. Closing clears the interval; there is no background
  // traffic from a widget nobody opened.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function load(initial: boolean) {
      if (initial) setListLoading(true);
      try {
        const res = await fetch("/api/change-requests", { headers: { Accept: "application/json" } });
        const payload = (await res.json().catch(() => ({}))) as unknown;
        if (cancelled) return;
        if (!res.ok) {
          setListError(requestErrorMessage(res.status, payload));
          return;
        }
        setListError(null);
        setRequests(readRequestList(payload));
      } catch {
        if (!cancelled) setListError("Couldn't load your requests. Check your connection and try again.");
      } finally {
        if (!cancelled && initial) setListLoading(false);
      }
    }

    void load(true);
    const timer = setInterval(() => void load(false), CHANGE_REQUEST_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open]);

  function scrollTranscript() {
    requestAnimationFrame(() => {
      transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" });
    });
  }

  function close() {
    setOpen(false);
    setOpenId(null);
  }

  async function sendTurn(text: string) {
    const trimmed = text.trim();
    if (!trimmed || chatBusy) return;
    const next: ChangeRequestChatTurn[] = [...turns, { role: "user", content: trimmed }];
    setTurns(next);
    setChatInput("");
    setChatBusy(true);
    setChatNotice(null);
    scrollTranscript();

    try {
      const res = await fetch("/api/change-requests/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: transcriptOf(next), page: pageContext() }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        reply?: unknown;
        configured?: unknown;
        draft?: unknown;
        triage?: unknown;
      };

      if (typeof payload.configured === "boolean") setConfigured(payload.configured);

      if (!res.ok) {
        setChatNotice(chatFailureMessage(res.status, payload.reply));
        return;
      }

      const reply = typeof payload.reply === "string" ? payload.reply.trim() : "";
      if (payload.configured === false) {
        setChatNotice(AI_OFF_NOTE);
      } else if (reply) {
        setTurns((prev) => [...prev, { role: "assistant", content: reply }]);
      } else {
        setChatNotice(chatFailureMessage(0));
      }

      const nextDraft = normalizeDraft(payload.draft);
      if (nextDraft) setDraft(nextDraft);
      const nextTriage = parseTriage(payload.triage);
      if (nextTriage) setTriage(nextTriage);
    } catch {
      setChatNotice(chatFailureMessage(0));
    } finally {
      setChatBusy(false);
      scrollTranscript();
    }
  }

  function useDraft() {
    if (!draft) return;
    if (draft.title) setTitle(draft.title.slice(0, CHANGE_REQUEST_LIMITS.title));
    if (draft.body) setBody(draft.body.slice(0, CHANGE_REQUEST_LIMITS.body));
    setPriority(draft.priority);
    setDraft(null);
    setFormError(null);
  }

  async function submit() {
    if (submitting) return;
    const page = pageContext();
    const checked = checkDraft({ title, body, priority, page });
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await fetch("/api/change-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: checked.value.title,
          body: checked.value.body,
          priority: checked.value.priority,
          page,
          triage,
          transcript: transcriptOf(turns),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { request?: ChangeRequestRow };
      if (!res.ok) {
        setFormError(requestErrorMessage(res.status, payload));
        return;
      }
      setTitle("");
      setBody("");
      setPriority("normal");
      setTurns([]);
      setDraft(null);
      setTriage(null);
      setChatNotice(null);
      setOpenId(null);
      setTab("mine");
      if (payload.request) setRequests((prev) => withNewRequest(prev, payload.request as ChangeRequestRow));
    } catch {
      setFormError("That request couldn't be sent. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  // ── Dragging the launcher ──────────────────────────────────────────────────
  //
  // Pointer events only: one path for mouse, touch and pen, and no HTML5
  // drag-and-drop, which cannot be styled, fires no events on touch at all and
  // is meant for dropping things onto other things.

  function onLauncherPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    // Left button / any touch. A right-click must not start a drag.
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    press.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      dragged: false,
      latest: null,
    };
    // Capture, so the gesture keeps coming to this button even when the pointer
    // outruns it or leaves the window.
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function onLauncherPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const p = press.current;
    if (!p) return;
    const dx = e.clientX - p.pointerX;
    const dy = e.clientY - p.pointerY;
    // Still inside the slop: this is a click being made, not a drag.
    if (!p.dragged && !isDragGesture(dx, dy)) return;
    p.dragged = true;
    const next = clampToViewport({ x: p.originX + dx, y: p.originY + dy });
    p.latest = next;
    setLauncherPos(next);
  }

  function onLauncherPointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    const p = press.current;
    press.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (!p?.dragged) return;
    // A `click` still fires after a drag, because press and release share this
    // element. Swallow exactly that one.
    suppressClick.current = true;
    if (!p.latest) return;
    // Writing throws in a private window; where it cannot be saved the button
    // still moves, it just forgets by the next reload.
    try {
      window.localStorage.setItem(LAUNCHER_POSITION_STORAGE_KEY, JSON.stringify(p.latest));
    } catch {
      /* no persistence available — not worth a word to the person */
    }
  }

  function onLauncherClick() {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setOpen(true);
  }

  // ── Launcher ───────────────────────────────────────────────────────────────

  if (!open) {
    return (
      <button
        ref={launcherRef}
        type="button"
        onClick={onLauncherClick}
        onPointerDown={onLauncherPointerDown}
        onPointerMove={onLauncherPointerMove}
        onPointerUp={onLauncherPointerUp}
        onPointerCancel={onLauncherPointerUp}
        aria-label="Request a change to this page"
        aria-describedby={LAUNCHER_HINT_ID}
        aria-expanded={false}
        title={`Request a change to this page. ${LAUNCHER_DRAG_HINT}`}
        // `touch-none` is load-bearing: without `touch-action: none` a finger
        // drag scrolls the page and the browser never sends pointermove here.
        className={`${launcherPos ? LAUNCHER_DRAGGED_CLASS : LAUNCHER_POSITION_CLASS} flex touch-none items-center gap-2 rounded-l-xl bg-brand py-2 pl-2.5 pr-2 text-[12px] font-semibold text-white shadow-lg transition-colors hover:bg-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 sm:gap-2.5 sm:rounded-l-2xl sm:py-3.5 sm:pl-4 sm:pr-3 sm:text-sm`}
        style={launcherPos ? { left: launcherPos.x, top: launcherPos.y } : undefined}
      >
        <ChangeRequestIcon className="h-5 w-5 shrink-0 sm:h-6 sm:w-6" />
        {/* The label is the point. Under `sm` it tightens into a pill; it never
            becomes an unlabelled circle, which is the design that got lost. */}
        <span className="whitespace-nowrap">{LAUNCHER_LABEL}</span>
        {/* The drag hint, for a screen reader. `aria-label` above provides the
            name, so this is read as the button's description, not its name. */}
        <span id={LAUNCHER_HINT_ID} className="sr-only">
          {LAUNCHER_DRAG_HINT}
        </span>
      </button>
    );
  }

  // ── Panel ──────────────────────────────────────────────────────────────────

  const tabButton = (value: ChangeRequestTab, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      onClick={() => {
        setTab(value);
        if (value === "mine") setOpenId(null);
      }}
      className={`flex-1 border-b-2 px-3 py-2 text-[13px] font-semibold transition-colors ${
        tab === value ? "border-brand text-brand" : "border-transparent text-muted hover:text-ink"
      }`}
    >
      {text}
    </button>
  );

  return (
    <div className={PANEL_OVERLAY_CLASS}>
      {/* The dimmed page. A click here closes; a click in the panel does not,
          because the panel is a SIBLING of this element and not inside it. It
          is hidden from assistive tech, which closes with Escape instead. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={close}
        className={PANEL_BACKDROP_CLASS}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Request a change"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
        className={`${PANEL_POSITION_CLASS} focus:outline-none`}
      >
        {/* Header. It says what the thing is FOR — "what's wrong with this page" —
            rather than its own name, which told the owner nothing. */}
        <div className="flex items-center justify-between gap-2 bg-brand px-4 py-3 text-white">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15">
              <ChangeRequestIcon className="h-[18px] w-[18px]" />
            </span>
            <div className="flex flex-col leading-tight">
              <span className="text-sm font-semibold">Tell us what&rsquo;s wrong with this page</span>
              <span className="text-[11px] text-white/75">
                Say what should change and ABCAC answers every one in writing.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close request a change"
            className="rounded-md p-1 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        {/* Tabs */}
        <div role="tablist" aria-label="Change requests" className="flex border-b border-line bg-surface">
          {tabButton("new", "New request")}
          {tabButton("mine", `My requests${requests.length ? ` (${requests.length})` : ""}`)}
        </div>

        {tab === "new" ? (
          <div role="tabpanel" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {/* Page context — exactly what this request will be attached to. */}
            <div className="rounded-xl border border-line bg-surface px-3 py-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">About this page</div>
              <div className="mt-0.5 text-sm font-semibold text-ink">{label}</div>
              <code className="mt-0.5 block break-all text-[11px] text-muted">{pathname}</code>
            </div>

            {/* Assistant */}
            <div className="rounded-xl border border-line">
              <div
                ref={transcriptRef}
                className="max-h-48 space-y-2 overflow-y-auto p-3"
                aria-live="polite"
              >
                {turns.length === 0 && (
                  <p className="text-[13px] text-muted">{CHAT_GREETING}</p>
                )}
                {turns.map((t, i) =>
                  t.role === "user" ? (
                    <div key={i} className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-3 py-2 text-[13px] text-white">
                      {t.content}
                    </div>
                  ) : (
                    <div key={i} className="mr-auto max-w-[92%] whitespace-pre-wrap rounded-2xl rounded-bl-sm border border-line bg-surface px-3 py-2 text-[13px] text-ink">
                      {t.content}
                    </div>
                  ),
                )}
                {chatBusy && (
                  <div className="mr-auto flex items-center gap-2 text-[13px] text-muted">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Thinking…
                  </div>
                )}
                {chatNotice && (
                  <p className="rounded-lg border border-info/30 bg-info/5 px-3 py-2 text-[12px] text-muted">{chatNotice}</p>
                )}
              </div>

              {configured === false ? null : (
                <div className="flex items-end gap-2 border-t border-line p-2">
                  <textarea
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void sendTurn(chatInput);
                      }
                    }}
                    rows={1}
                    aria-label="Describe the change to the assistant"
                    placeholder="Talk it through first (optional)…"
                    className="max-h-24 flex-1 resize-none rounded-xl border border-line bg-bg px-3 py-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  />
                  <button
                    type="button"
                    onClick={() => void sendTurn(chatInput)}
                    disabled={chatBusy || !chatInput.trim()}
                    aria-label="Send to the assistant"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-white transition-colors hover:bg-brand-600 disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              )}
            </div>

            {/* A draft is only ever OFFERED — the person presses the button. */}
            {draft && (
              <div className="rounded-xl border border-accent/40 bg-accent/10 p-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-accent-strong">Suggested request</div>
                <div className="mt-1 text-sm font-semibold text-ink">{draft.title || "(no title)"}</div>
                {draft.body && <p className="mt-1 whitespace-pre-wrap text-[12px] text-muted">{draft.body}</p>}
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={useDraft}
                    className="rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-brand-600"
                  >
                    Use this
                  </button>
                  {formHasContent(title, body) && (
                    <span className="text-[11px] text-muted">replaces what you&rsquo;ve typed</span>
                  )}
                </div>
              </div>
            )}

            {/* The plain form. Always here, always enough on its own. */}
            <div className="space-y-2.5">
              <div>
                <label htmlFor="cr-title" className="block text-[12px] font-semibold text-ink">
                  Title
                </label>
                <input
                  id="cr-title"
                  type="text"
                  value={title}
                  maxLength={CHANGE_REQUEST_LIMITS.title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Show the expiry date in this table"
                  className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
                <div className="mt-0.5 text-right text-[10px] text-muted">
                  {charCount(title, CHANGE_REQUEST_LIMITS.title)}
                </div>
              </div>

              <div>
                <label htmlFor="cr-body" className="block text-[12px] font-semibold text-ink">
                  What should change?
                </label>
                <textarea
                  id="cr-body"
                  value={body}
                  rows={4}
                  maxLength={CHANGE_REQUEST_LIMITS.body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="What you see now, what you'd like instead, and why it matters."
                  className="mt-1 w-full resize-y rounded-xl border border-line bg-bg px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
                <div className="mt-0.5 text-right text-[10px] text-muted">
                  {charCount(body, CHANGE_REQUEST_LIMITS.body)}
                </div>
              </div>

              <div>
                <label htmlFor="cr-priority" className="block text-[12px] font-semibold text-ink">
                  Priority
                </label>
                <select
                  id="cr-priority"
                  value={priority}
                  onChange={(e) =>
                    setPriority(isChangeRequestPriority(e.target.value) ? e.target.value : "normal")
                  }
                  className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  {CHANGE_REQUEST_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {priorityLabel(p)}
                    </option>
                  ))}
                </select>
              </div>

              {formError && (
                <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[13px] text-accent-strong">
                  {formError}
                </p>
              )}

              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-600 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                Send to ABCAC
              </button>
            </div>
          </div>
        ) : (
          <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
            {openId ? (
              <ChangeRequestThread requestId={openId} onBack={() => setOpenId(null)} />
            ) : (
              <div className="space-y-2">
                {listLoading && requests.length === 0 && (
                  <div className="flex items-center gap-2 text-sm text-muted">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading…
                  </div>
                )}
                {listError && (
                  <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[13px] text-accent-strong">
                    {listError}
                  </p>
                )}
                {!listLoading && !listError && requests.length === 0 && (
                  <p className="text-sm text-muted">
                    Nothing yet. Anything you send from the other tab shows up here with ABCAC&rsquo;s answer.
                  </p>
                )}
                {requests.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setOpenId(r.id)}
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">{r.title}</span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTone(r.status)}`}
                      >
                        {statusLabel(r.status)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
                      <span className="break-all">{r.page_label || r.page_path}</span>
                      <span aria-hidden>·</span>
                      <span>{requestDateLabel(r.created_at)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
