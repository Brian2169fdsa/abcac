import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import {
  AI_OFF_NOTE,
  CHANGE_REQUEST_POLL_MS,
  CHAT_GREETING,
  LAUNCHER_DRAGGED_CLASS,
  LAUNCHER_DRAG_HINT,
  LAUNCHER_DRAG_THRESHOLD_PX,
  LAUNCHER_ESTIMATED_SIZE,
  LAUNCHER_HINT_ID,
  LAUNCHER_LABEL,
  LAUNCHER_POSITION_CLASS,
  LAUNCHER_POSITION_STORAGE_KEY,
  PANEL_BACKDROP_CLASS,
  PANEL_OVERLAY_CLASS,
  PANEL_POSITION_CLASS,
  buildPageContext,
  charCount,
  chatFailureMessage,
  checkDraft,
  clampLauncherPosition,
  formHasContent,
  isDragGesture,
  launcherClearsAssistant,
  normalizeDraft,
  readRequestList,
  readStoredLauncherPosition,
  requestDateLabel,
  requestErrorMessage,
  sortByNewest,
  transcriptOf,
  viewportLabel,
  withNewRequest,
  type ChangeRequestChatTurn,
} from "@/components/change-request/change-request-widget";
import { CHANGE_REQUEST_ELIGIBILITY_URL } from "@/components/change-request/change-request-widget-auto";
import {
  authorLabel,
  isOwnerVoice,
  isSystemNote,
  readThread,
  threadDateLabel,
  threadErrorMessage,
} from "@/components/change-request/change-request-thread";
import { CHANGE_REQUEST_LIMITS, type ChangeRequestRow } from "@/lib/change-requests";

// ---------------------------------------------------------------------------
// The "Request a change" pop-out.
//
// There is no jsdom and no react-testing-library in this repository, and this
// suite does not add one. It tests the feature two honest ways:
//
//   1. the pure exported helpers the component delegates every decision to —
//      which sentence a failed status produces, what a model-authored draft is
//      allowed to put in the form, how the list is ordered;
//   2. the component SOURCE, for the handful of facts that are only true of
//      the markup: that the launcher is a LABELLED tab on the left edge and so
//      cannot collide with the AI assistant's bottom-right launcher, that the
//      panel is a centred modal over a backdrop that closes it, that the ROOT
//      layout is the one and only place the widget is mounted, that no date is
//      formatted outside @/lib/format, and that no raw error is ever rendered.
//
// (2) is not a substitute for a render test; it is a guard on the specific
// regressions that would otherwise ship silently.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

const ICON = "src/components/change-request/change-request-icon.tsx";
const WIDGET = "src/components/change-request/change-request-widget.tsx";
const THREAD = "src/components/change-request/change-request-thread.tsx";
const AUTO = "src/components/change-request/change-request-widget-auto.tsx";
const ADMIN_LAYOUT = "src/app/(admin)/admin/layout.tsx";
const PORTAL_LAYOUT = "src/app/(portal)/layout.tsx";
const SITE_LAYOUT = "src/app/(site)/layout.tsx";
const ROOT_LAYOUT = "src/app/layout.tsx";

/** A fabricated row. No real member data — see CLAUDE.md. */
function row(over: Partial<ChangeRequestRow> = {}): ChangeRequestRow {
  return {
    id: "req-1",
    requester_id: "00000000-0000-0000-0000-000000000001",
    requester_name: "Test Staff",
    requester_email: "staff@example.test",
    title: "Show the expiry date in this table",
    body: "The renewals table has no expiry column.",
    page_path: "/admin/renewals",
    page_label: "Renewals",
    page_title: "ABCAC Admin Console",
    surface: "admin",
    viewport: "1440x900",
    status: "new",
    priority: "normal",
    category: null,
    ai_triage: null,
    decided_by: null,
    decided_at: null,
    decision_note: null,
    created_at: "2026-03-04T19:30:00Z",
    updated_at: "2026-03-04T19:30:00Z",
    ...over,
  };
}

// ── The icon ───────────────────────────────────────────────────────────────

describe("the change-request icon", () => {
  const src = source(ICON);

  it("is a purpose-made inline SVG, not a lucide icon", () => {
    expect(src).toContain("export function ChangeRequestIcon");
    expect(src).toContain("<svg");
    expect(src).not.toMatch(/from\s+"lucide-react"/);
  });

  it("inherits colour and takes a className, so it works at 20px and 24px", () => {
    expect(src).toContain('stroke="currentColor"');
    expect(src).toContain('fill="currentColor"');
    expect(src).toContain("className?: string");
    expect(src).toContain("className={className}");
    // One coordinate space, so h-5/h-6 are the only size knobs.
    expect(src).toContain('viewBox="0 0 24 24"');
    // No baked-in colour could survive both the brand header and the launcher.
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("is hidden from assistive tech, which labels the button instead", () => {
    expect(src).toContain("aria-hidden");
    expect(src).toContain('focusable="false"');
  });

  it("draws a document, a pencil and a spark", () => {
    // The three marks that make it read as "request a change" rather than
    // "chat": the sheet, the pencil body, and the filled spark.
    expect(src).toContain("M14.25 3.25H5.75");
    expect(src).toContain("M19.2 12.1a1.65 1.65 0 0 1 2.33 2.33");
    expect(src).toContain("M20.6 2.4 21.35 4.25");
  });
});

// ── Position: a labelled tab on the right edge, clear of the assistant ─────
//
// It used to be an unlabelled circle in the bottom-left corner and the owner
// could not find it; then a labelled tab on the left edge, which covered the
// portal and admin sidebars. It is now on the RIGHT edge, vertically centred,
// and draggable. These assertions are the same two assertions as before — the
// markup must agree with the exported constant, and it must not collide with
// the AI assistant — restated for where it sits now.

describe("where the launcher sits", () => {
  const src = source(WIDGET);

  it("is flush to the right edge, vertically centred, and off every corner", () => {
    expect(LAUNCHER_POSITION_CLASS).toBe("fixed right-0 top-1/2 -translate-y-1/2 z-50");
    // ...and the button actually uses the constant, so the test cannot pass
    // while the markup says something else.
    expect(src).toContain("LAUNCHER_POSITION_CLASS}");
    // The right EDGE, centred — not the right-hand corners, where the
    // assistant lives and where a small button goes unnoticed.
    expect(LAUNCHER_POSITION_CLASS).toContain("right-0");
    expect(LAUNCHER_POSITION_CLASS).toContain("top-1/2");
    expect(LAUNCHER_POSITION_CLASS).toContain("-translate-y-1/2");
    expect(LAUNCHER_POSITION_CLASS).not.toMatch(/\bbottom-/);
    // Rounded on the LEFT now, because the right side is against the edge.
    expect(src).toContain("rounded-l-xl");
    expect(src).toContain("sm:rounded-l-2xl");
  });

  it("carries a visible text label, not an icon on its own", () => {
    expect(LAUNCHER_LABEL).toBe("Request a change");
    // Rendered text next to the icon — an aria-label alone is what people
    // cannot see, and not being seen is the bug this change fixes.
    expect(src).toMatch(/<span className="whitespace-nowrap">\{LAUNCHER_LABEL\}<\/span>/);
    expect(src).toContain("<ChangeRequestIcon");
    // Even the narrow-screen fallback keeps the words: the classes that shrink
    // it are padding and type size, and there is no `sm:` that hides the label.
    expect(src).not.toMatch(/(?:hidden sm:inline|sm:inline-block)/);
    // A solid brand tab with a hover and a focus ring, not a floating dot.
    expect(src).toContain("bg-brand py-2");
    expect(src).toContain("hover:bg-brand-600");
    expect(src).toContain("focus-visible:ring-brand");
    // The 56px circle it used to be. Prose may name those classes (the
    // assistant's corner arithmetic does); no className may use them.
    expect(src).not.toMatch(/className=[^\n]*h-14 w-14/);
    expect(src).not.toMatch(/className=[^\n]*rounded-full bg-surface/);
  });

  it("cannot touch the AI assistant's bottom-right corner at any real window height", () => {
    // Both are on the right-hand side now, so "other side of the screen" is no
    // longer the argument — the arithmetic is. The assistant's launcher is
    // `bottom-5 right-5` around an `h-14 w-14` circle; this tab is centred
    // vertically. If the neighbour ever moves, these two lines fail and
    // somebody re-checks the pair rather than discovering a stack of two.
    const assistant = source("src/components/assistant/chat-widget.tsx");
    expect(assistant).toContain("bottom-5 right-5");
    expect(assistant).toContain("h-14 w-14");
    // This launcher is at the edge, not in that corner.
    expect(LAUNCHER_POSITION_CLASS).not.toContain("bottom-5");
    expect(PANEL_POSITION_CLASS).not.toContain("bottom-5");

    // Every height a browser window can realistically be, from a short laptop
    // window to a 4K display, and a phone in landscape.
    for (const height of [320, 414, 480, 568, 667, 768, 800, 900, 1080, 1440, 2160]) {
      expect(launcherClearsAssistant(height)).toBe(true);
    }
    // The geometry only fails below ~240px, which no browser window can be —
    // and a nonsense height is reported as "not clear" rather than cleared.
    expect(launcherClearsAssistant(200)).toBe(false);
    expect(launcherClearsAssistant(0)).toBe(false);
    expect(launcherClearsAssistant(Number.NaN)).toBe(false);
  });

  it("opens a modal centred on both axes over a dimmed backdrop", () => {
    expect(PANEL_OVERLAY_CLASS).toContain("fixed inset-0");
    expect(PANEL_OVERLAY_CLASS).toContain("z-50");
    expect(PANEL_OVERLAY_CLASS).toContain("items-center");
    expect(PANEL_OVERLAY_CLASS).toContain("justify-center");
    expect(src).toContain("className={PANEL_OVERLAY_CLASS}");

    // The dim is a real `opacity` on an element of its own. `bg-ink/40` would
    // compile to NOTHING here: this theme's colours are plain `var(--…)`
    // strings, which Tailwind 3 cannot parse to apply an alpha to.
    expect(PANEL_BACKDROP_CLASS).toContain("absolute inset-0");
    expect(PANEL_BACKDROP_CLASS).toContain("bg-ink");
    expect(PANEL_BACKDROP_CLASS).toMatch(/opacity-\d/);
    expect(PANEL_BACKDROP_CLASS).not.toContain("bg-ink/");
    expect(src).toContain("className={PANEL_BACKDROP_CLASS}");

    // The card itself: capped both ways, and its body is what scrolls.
    expect(PANEL_POSITION_CLASS).toContain("sm:w-[min(44rem,calc(100vw-2rem))]");
    expect(PANEL_POSITION_CLASS).toContain("sm:max-h-[calc(100vh-4rem)]");
    expect(PANEL_POSITION_CLASS).toContain("overflow-hidden");
    expect(src).toContain("min-h-0 flex-1 overflow-y-auto");
    // Under `sm` it is still effectively full-screen, as it was before.
    expect(PANEL_POSITION_CLASS).toContain("h-full w-full");
    expect(PANEL_POSITION_CLASS).toContain("sm:rounded-2xl");
  });

  it("closes on a backdrop click, and a click inside the panel cannot reach it", () => {
    // The backdrop is a SIBLING of the panel with its own onClick, so nothing
    // in the panel is inside it and no stopPropagation is needed to protect a
    // click on the form.
    expect(src).toMatch(/onClick=\{close\}\s*\n\s*className=\{PANEL_BACKDROP_CLASS\}/);
    expect(src).toMatch(/aria-hidden\s*\n\s*onClick=\{close\}/);
  });

  it("uses only the colours this theme defines", () => {
    const stockPalette =
      /\b(?:bg|text|border|ring|from|to)-(?:gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d/;
    for (const file of [ICON, WIDGET, THREAD]) {
      expect(source(file)).not.toMatch(stockPalette);
      expect(source(file)).not.toMatch(/\b(?:bg|text|border)-(?:ok|warn)\b/);
    }
  });
});

// ── Dragging it around ─────────────────────────────────────────────────────
//
// The owner asked for a button he can "drag around if you want". The one thing
// that would make it feel broken is a drag that also opens the panel, so the
// drag/click decision is a pure function and is tested as one.

describe("drag or click", () => {
  it("treats a wobble as a click and a shove as a drag", () => {
    expect(LAUNCHER_DRAG_THRESHOLD_PX).toBe(5);
    // Under the threshold: a click. Fingers and mice both move a pixel or two.
    expect(isDragGesture(0, 0)).toBe(false);
    expect(isDragGesture(1, 1)).toBe(false);
    expect(isDragGesture(-3, 2)).toBe(false);
    expect(isDragGesture(4.9, 0)).toBe(false);
    // At or past it: a drag, in any direction.
    expect(isDragGesture(5, 0)).toBe(true);
    expect(isDragGesture(0, -5)).toBe(true);
    expect(isDragGesture(-40, 120)).toBe(true);
    // Diagonals go by distance, not by either axis alone: 4,4 is 5.66px.
    expect(isDragGesture(4, 4)).toBe(true);
    expect(isDragGesture(3, 3)).toBe(false);
  });

  it("never reads a nonsense delta as a drag", () => {
    for (const [dx, dy] of [
      [Number.NaN, 0],
      [0, Number.NaN],
      [Infinity, 0],
      [0, -Infinity],
    ]) {
      expect(isDragGesture(dx, dy)).toBe(false);
    }
  });

  it("opens on a click and not after a drag, and keeps the keyboard path", () => {
    const src = source(WIDGET);
    // Pointer events, one path for mouse and touch. NOT HTML5 drag-and-drop,
    // which fires nothing on a touchscreen.
    expect(src).toContain("onPointerDown={onLauncherPointerDown}");
    expect(src).toContain("onPointerMove={onLauncherPointerMove}");
    expect(src).toContain("onPointerUp={onLauncherPointerUp}");
    expect(src).toContain("onPointerCancel={onLauncherPointerUp}");
    expect(src).toContain("setPointerCapture");
    expect(src).toContain("releasePointerCapture");
    expect(src).not.toContain("onDragStart");
    expect(src).not.toContain("draggable");
    expect(src).not.toContain("dataTransfer");
    // Without `touch-action: none` the browser scrolls the page instead of
    // sending pointermove, and a finger can never move the button.
    expect(src).toContain("touch-none");
    // The click that follows a drag is swallowed; every other click opens.
    expect(src).toContain("suppressClick.current = true;");
    expect(src).toMatch(
      /function onLauncherClick\(\) \{\s*\n\s*if \(suppressClick\.current\) \{\s*\n\s*suppressClick\.current = false;\s*\n\s*return;\s*\n\s*\}\s*\n\s*setOpen\(true\);/,
    );
    // Still a real <button> with onClick, so Enter and Space open it and the
    // drag is pointer-only.
    expect(src).toContain("onClick={onLauncherClick}");
    expect(src).toContain('type="button"');
    // A right-click does not start a drag.
    expect(src).toContain('if (e.pointerType === "mouse" && e.button !== 0) return;');
  });

  it("says that it can be moved", () => {
    const src = source(WIDGET);
    expect(LAUNCHER_DRAG_HINT.length).toBeGreaterThan(5);
    expect(LAUNCHER_HINT_ID).toBe("change-request-launcher-hint");
    // `aria-describedby` → an sr-only span in the button, because no role
    // officially supports `aria-description` yet and eslint-plugin-jsx-a11y
    // rightly says so.
    expect(src).toContain("aria-describedby={LAUNCHER_HINT_ID}");
    expect(src).toContain('<span id={LAUNCHER_HINT_ID} className="sr-only">');
    expect(src).not.toContain("aria-description=");
    expect(src).toContain("title={`Request a change to this page. ${LAUNCHER_DRAG_HINT}`}");
    // The aria-label the rest of the suite pins is untouched.
    expect(src).toContain('aria-label="Request a change to this page"');
  });

  it("positions a dragged button by pixels, and an untouched one by the constant", () => {
    const src = source(WIDGET);
    expect(LAUNCHER_DRAGGED_CLASS).toBe("fixed z-50");
    // The edge-anchoring classes must not survive into the dragged state or
    // they would fight the inline left/top.
    expect(LAUNCHER_DRAGGED_CLASS).not.toContain("right-0");
    expect(LAUNCHER_DRAGGED_CLASS).not.toContain("translate");
    expect(src).toContain("${launcherPos ? LAUNCHER_DRAGGED_CLASS : LAUNCHER_POSITION_CLASS}");
    expect(src).toContain("style={launcherPos ? { left: launcherPos.x, top: launcherPos.y } : undefined}");
  });
});

describe("keeping the launcher on screen", () => {
  const viewport = { width: 1440, height: 900 };
  const size = { width: 200, height: 56 };

  it("clamps to the viewport so it can never be dragged off-screen", () => {
    expect(clampLauncherPosition({ x: 300, y: 400 }, viewport, size)).toEqual({ x: 300, y: 400 });
    // Past the right edge and past the bottom: pulled back so all of it shows,
    // including the strip the scrollbar sits on.
    expect(clampLauncherPosition({ x: 5000, y: 5000 }, viewport, size)).toEqual({ x: 1240, y: 844 });
    expect(clampLauncherPosition({ x: -80, y: -80 }, viewport, size)).toEqual({ x: 0, y: 0 });
  });

  it("pins a button wider than the window to the corner rather than off it", () => {
    const phone = { width: 320, height: 560 };
    expect(clampLauncherPosition({ x: 100, y: 100 }, phone, { width: 400, height: 700 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("treats a nonsense coordinate as zero instead of NaN", () => {
    expect(clampLauncherPosition({ x: Number.NaN, y: Infinity }, viewport, size)).toEqual({ x: 0, y: 0 });
    expect(
      clampLauncherPosition({ x: 10, y: 10 }, { width: Number.NaN, height: 900 }, size),
    ).toEqual({ x: 0, y: 10 });
  });

  it("re-clamps on resize, measuring the button when it is on screen", () => {
    const src = source(WIDGET);
    expect(src).toContain('window.addEventListener("resize", onResize)');
    expect(src).toContain('window.removeEventListener("resize", onResize)');
    expect(src).toContain("clampToViewport(prev)");
    expect(src).toContain("launcherRef.current?.getBoundingClientRect()");
    // The fallback size is used while the button is unmounted (the panel is
    // open) or not yet painted, so a restored position is still clamped.
    expect(LAUNCHER_ESTIMATED_SIZE.width).toBeGreaterThan(0);
    expect(LAUNCHER_ESTIMATED_SIZE.height).toBeGreaterThan(0);
    expect(src).toContain("LAUNCHER_ESTIMATED_SIZE.width");
    expect(src).toContain("LAUNCHER_ESTIMATED_SIZE.height");
  });
});

describe("remembering where it was put", () => {
  it("reads only an object with two finite numbers", () => {
    expect(readStoredLauncherPosition('{"x":12,"y":34}')).toEqual({ x: 12, y: 34 });
    expect(readStoredLauncherPosition('{"x":0,"y":0}')).toEqual({ x: 0, y: 0 });
  });

  it("reads anything else as 'no stored position'", () => {
    for (const raw of [
      null,
      undefined,
      "",
      "   ",
      "not json",
      "[1,2]",
      "42",
      '"left"',
      "null",
      '{"x":12}',
      '{"y":34}',
      '{"x":"12","y":"34"}',
      '{"x":null,"y":null}',
      // JSON cannot carry NaN or Infinity, but a hand-edited key can try.
      '{"x":1e999,"y":0}',
    ]) {
      expect(readStoredLauncherPosition(raw as string | null | undefined)).toBeNull();
    }
  });

  it("wraps every localStorage call, because a private window throws", () => {
    const src = source(WIDGET);
    expect(LAUNCHER_POSITION_STORAGE_KEY).toBe("abcac:change-request-launcher");
    // Read: wrapped, and the failure path falls back to the default position.
    expect(src).toMatch(
      /try \{\s*\n\s*raw = window\.localStorage\.getItem\(LAUNCHER_POSITION_STORAGE_KEY\);\s*\n\s*\} catch \{/,
    );
    // Write: wrapped too, and a failure to save is not an error anybody sees.
    expect(src).toMatch(
      /try \{\s*\n\s*window\.localStorage\.setItem\(LAUNCHER_POSITION_STORAGE_KEY, JSON\.stringify\(p\.latest\)\);\s*\n\s*\} catch \{/,
    );
    // A restored position is clamped to THIS window, which may be smaller.
    expect(src).toContain("if (stored) setLauncherPos(clampToViewport(stored));");
  });
});

// ── Mounting ───────────────────────────────────────────────────────────────

/** Every `layout.tsx` under src/app, as repo-relative paths. */
function allLayouts(): string[] {
  const found: string[] = [];
  function walk(rel: string) {
    for (const entry of readdirSync(path.join(ROOT, rel))) {
      const child = `${rel}/${entry}`;
      if (statSync(path.join(ROOT, child)).isDirectory()) walk(child);
      else if (entry === "layout.tsx") found.push(child);
    }
  }
  walk("src/app");
  return found.sort();
}

describe("mounting", () => {
  // The six routes that had NO launcher before this was moved to the root
  // layout, because no route group owns them. Four are signed-out auth flows
  // where the gate correctly renders nothing; /styleguide and the application
  // signing page are pages staff genuinely look at.
  const PAGES_WITH_NO_GROUP_LAYOUT = [
    "src/app/forgot/page.tsx",
    "src/app/login/page.tsx",
    "src/app/reset-password/page.tsx",
    "src/app/sign/application/[token]/page.tsx",
    "src/app/signup/page.tsx",
    "src/app/styleguide/page.tsx",
  ];

  it("is mounted in the root layout, which every single route goes through", () => {
    const src = source(ROOT_LAYOUT);
    expect(src).toContain('from "@/components/change-request/change-request-widget-auto"');
    expect(src.match(/<ChangeRequestWidgetAuto \/>/g)).toHaveLength(1);
    // Inside <body>, after {children} — a sibling of the page, not a wrapper.
    expect(src).toMatch(/\{children\}[\s\S]*<ChangeRequestWidgetAuto \/>[\s\S]*<\/body>/);
    // The root layout stays a plain synchronous component. An `async` root
    // layout reading a session here would make every prerendered page in the
    // whole application dynamic — the entire point of the client gate.
    expect(src).toContain("export default function RootLayout(");
    expect(src).not.toContain("async function RootLayout");
    expect(src).not.toContain("force-dynamic");
  });

  it("is mounted in exactly one layout in the whole app, so it cannot double-mount", () => {
    const mounting = allLayouts().filter((f) => /<ChangeRequestWidget(Auto)? \/>/.test(source(f)));
    expect(mounting).toEqual([ROOT_LAYOUT]);
  });

  it("is not mounted again by any route group, which would stack two launchers", () => {
    // These three used to mount it themselves, which is what left the pages
    // below uncovered and put "who is staff" in three places at once.
    for (const layout of [SITE_LAYOUT, PORTAL_LAYOUT, ADMIN_LAYOUT]) {
      const src = source(layout);
      expect(src).not.toContain("<ChangeRequestWidget />");
      expect(src).not.toContain("<ChangeRequestWidgetAuto />");
      expect(src).not.toContain("change-request-widget");
    }
    // The wrapper mounts the widget itself, and nothing else does.
    expect(source(AUTO)).toContain("<ChangeRequestWidget />");
  });

  it("reaches the pages that no route group owns — the gap this closed", () => {
    const layouts = new Set(allLayouts());
    for (const page of PAGES_WITH_NO_GROUP_LAYOUT) {
      // The page is really there. (If one is renamed, fix the list — do not
      // delete the case: the point is that bare routes get the launcher too.)
      expect(() => source(page), page).not.toThrow();
      // Walk from the page up to src/app. If any directory in between had its
      // own layout.tsx, this route would be owned by a group and the old
      // three-mount arrangement would have covered it. None of them do, so the
      // root mount is the ONLY thing that can put a launcher on these pages.
      let dir = path.posix.dirname(page);
      while (dir !== "src/app") {
        expect(layouts.has(`${dir}/layout.tsx`), `${dir} must have no layout of its own`).toBe(false);
        dir = path.posix.dirname(dir);
      }
    }
  });

  it("leaves each surface's AI assistant exactly where it was", () => {
    // The launcher moving must not disturb the two chat widgets, which are
    // still mounted per surface because their `surface` prop differs.
    expect(source(SITE_LAYOUT)).toContain('<ChatWidget surface="website" />');
    expect(source(ADMIN_LAYOUT)).toContain('<ChatWidget surface="admin" />');
    expect(source(ROOT_LAYOUT)).not.toContain("ChatWidget");
  });

  it("no longer restates the staff rule in a layout, now that one gate owns it", () => {
    // The portal used to read portal_role purely to decide this, and the admin
    // layout mounted it unconditionally. Both are gone: the API is the rule.
    const portal = source(PORTAL_LAYOUT);
    expect(portal).not.toContain("canRequestChanges");
    expect(portal).not.toContain("isStaffRole");
    // It still reads the role for the things it actually needs it for.
    expect(portal).toContain("isAdminRole(portalRole)");
  });

  it("asks the server who may file one, and never restates the rule in the browser", () => {
    const src = source(AUTO);
    // The one question, asked of the route that already owns the answer.
    expect(CHANGE_REQUEST_ELIGIBILITY_URL).toBe("/api/change-requests?scope=mine&limit=1");
    expect(src).toContain("fetch(CHANGE_REQUEST_ELIGIBILITY_URL");
    expect(src).toContain('cache: "no-store"');
    // No second copy of "staff": the browser neither imports the role helpers
    // nor reads a profile. (The comment in that file explains why, so these
    // assertions look for the code, not for the words.)
    expect(src).not.toMatch(/from "@\/lib\/auth\/roles"/);
    expect(src).not.toContain("isStaffRole(");
    expect(src).not.toContain('select("portal_role")');
    expect(src).not.toContain("createSupabaseBrowserClient");
  });

  it("fails closed, renders nothing until it knows, and asks exactly once", () => {
    const src = source(AUTO);
    // 200 and only 200 mounts the widget; 401, 403, 500 and a thrown fetch all
    // leave `allowed` false. This matters more now that the gate runs on
    // signed-out pages like /login, where 401 is the normal answer.
    expect(src).toContain("if (!cancelled && res.ok) setAllowed(true);");
    expect(src).toContain("if (!allowed) return null;");
    expect(src).toContain("useState(false)");
    // One request per page load: no retry, no interval, no polling.
    expect(src).not.toContain("setInterval");
    expect(src).not.toContain("setTimeout");
    expect(src).toContain("}, []);");
    // The pop-out is a separate chunk, so an anonymous visitor to abcac.org
    // never downloads it.
    expect(src).toContain("dynamic(");
    expect(src).toContain("ssr: false");
  });
});

// ── Accessibility and polling, as the markup states them ───────────────────

describe("the panel's behaviour", () => {
  const src = source(WIDGET);

  it("is a real button with aria-expanded, and a labelled dialog", () => {
    expect(src).toContain("<button");
    expect(src).toContain("aria-expanded");
    expect(src).toContain('aria-label="Request a change to this page"');
    expect(src).toContain('role="dialog"');
    expect(src).toContain('aria-label="Request a change"');
  });

  it("is a modal: aria-modal, and the page behind it does not scroll", () => {
    expect(src).toContain('aria-modal="true"');
    expect(src).toContain('document.body.style.overflow = "hidden"');
    // The PREVIOUS value is restored, not `""` — the portal shell and the
    // mobile nav lock the same property, and clearing it would quietly unlock
    // their drawer. The restore is the effect's cleanup, so it covers both
    // closing the panel and unmounting it mid-navigation.
    expect(src).toContain("const prev = document.body.style.overflow;");
    expect(src).toMatch(/return \(\) => \{\s*\n\s*document\.body\.style\.overflow = prev;/);
    expect(src).not.toMatch(/document\.body\.style\.overflow = "";/);
  });

  it("closes on Escape and moves focus in on open, back to the launcher on close", () => {
    expect(src).toContain('e.key === "Escape"');
    expect(src).toContain("panelRef.current?.focus()");
    expect(src).toContain("launcherRef.current?.focus()");
    expect(src).toContain("tabIndex={-1}");
  });

  it("polls every 30s and only while open", () => {
    expect(CHANGE_REQUEST_POLL_MS).toBe(30_000);
    // The effect bails out when closed and clears its own interval, so a tab
    // left open overnight on some other page makes no requests at all.
    expect(src).toContain("if (!open) return;");
    expect(src).toContain("clearInterval(timer)");
    expect(src).toContain("setInterval(() => void load(false), CHANGE_REQUEST_POLL_MS)");
  });

  it("shows the page label and the raw path, so the person sees what it attaches to", () => {
    expect(src).toContain("usePathname");
    expect(src).toContain("{label}");
    expect(src).toContain("{pathname}");
  });
});

// ── Dates go through @/lib/format ──────────────────────────────────────────

describe("dates", () => {
  it("are never formatted outside @/lib/format", () => {
    for (const file of [WIDGET, THREAD]) {
      const src = source(file);
      expect(src).toContain('from "@/lib/format"');
      expect(src).not.toContain("toLocaleDateString");
      expect(src).not.toContain("toLocaleTimeString");
      expect(src).not.toContain("toLocaleString");
      expect(src).not.toContain("America/Phoenix");
    }
  });

  it("render on the Phoenix clock in both the list and the thread", () => {
    // 19:30Z is 12:30 PM in Arizona, which does not observe daylight saving.
    expect(requestDateLabel("2026-03-04T19:30:00Z")).toBe("Mar 4, 2026, 12:30 PM");
    expect(threadDateLabel("2026-03-04T19:30:00Z")).toBe("Mar 4, 2026, 12:30 PM");
  });

  it("fall back to an em dash rather than Invalid Date", () => {
    expect(requestDateLabel(null)).toBe("—");
    expect(threadDateLabel("not a date")).toBe("—");
  });
});

// ── Chat failures ──────────────────────────────────────────────────────────

describe("chatFailureMessage", () => {
  it("names the real problem for an expired session", () => {
    expect(chatFailureMessage(401)).toBe("Your session ended. Sign in again.");
  });

  it("shows the route's own sentence on 429", () => {
    expect(chatFailureMessage(429, "You've sent a few in a row — one minute.")).toBe(
      "You've sent a few in a row — one minute.",
    );
  });

  it("still says something useful when 429 arrives with no sentence", () => {
    for (const reply of [undefined, null, "", "   ", 42, {}]) {
      const message = chatFailureMessage(429, reply);
      expect(message.length).toBeGreaterThan(10);
      expect(message).toContain("try again");
    }
  });

  it("points at the plain form for anything else, and leaks no status code", () => {
    for (const status of [0, 500, 502, 503, 418]) {
      const message = chatFailureMessage(status);
      expect(message).toContain("form below");
      expect(message).not.toMatch(/\d{3}/);
    }
  });

  it("has a calm one-line note for the launch case: no AI key on the server", () => {
    expect(AI_OFF_NOTE).toContain("isn't switched on yet");
    expect(AI_OFF_NOTE).toContain("goes straight to ABCAC");
    expect(AI_OFF_NOTE.split("\n")).toHaveLength(1);
    // The form is offered in the greeting too, so the assistant is never a gate.
    expect(CHAT_GREETING).toContain("form below");
    // configured:false hides the composer and shows the note; it does not
    // disable the form or the submit button.
    const src = source(WIDGET);
    expect(src).toContain("configured === false ? null :");
    expect(src).toContain("setChatNotice(AI_OFF_NOTE)");
    expect(src).toContain("disabled={submitting}");
  });
});

// ── Write failures ─────────────────────────────────────────────────────────

describe("requestErrorMessage", () => {
  it("shows the API's sentence verbatim — it is already written for a person", () => {
    expect(requestErrorMessage(400, { error: "Give the request a short title." })).toBe(
      "Give the request a short title.",
    );
    expect(requestErrorMessage(422, { error: "  Describe the change you want.  " })).toBe(
      "Describe the change you want.",
    );
  });

  it("writes its own sentence when the API sent none", () => {
    expect(requestErrorMessage(401, {})).toBe("Your session ended. Sign in again.");
    expect(requestErrorMessage(403, null)).toContain("administrator");
    expect(requestErrorMessage(500, { error: 500 })).toBe("That request couldn't be saved. Try again in a moment.");
  });

  it("never renders a raw error object or a status code", () => {
    const message = requestErrorMessage(500, { detail: 'column "titel" does not exist' });
    expect(message).not.toContain("column");
    expect(message).not.toMatch(/\d{3}/);
  });

  it("is matched in the thread, which has its own wording for a dead request", () => {
    expect(threadErrorMessage(404, {})).toBe("That request no longer exists.");
    expect(threadErrorMessage(403, {})).toContain("isn't yours");
    expect(threadErrorMessage(400, { error: "Write a reply first." })).toBe("Write a reply first.");
  });

  it("is the only way either component surfaces a failure", () => {
    for (const file of [WIDGET, THREAD]) {
      const src = source(file);
      expect(src).not.toContain("err.message");
      expect(src).not.toContain("error.message");
      expect(src).not.toContain("String(err");
      expect(src).not.toContain("JSON.stringify(err");
    }
  });
});

// ── The assistant's draft ──────────────────────────────────────────────────

describe("normalizeDraft", () => {
  it("accepts a well-formed draft", () => {
    expect(normalizeDraft({ title: " Add an expiry column ", body: " Please. ", priority: "high" })).toEqual({
      title: "Add an expiry column",
      body: "Please.",
      priority: "high",
    });
  });

  it("falls back to normal for a priority the database would reject", () => {
    expect(normalizeDraft({ title: "t", body: "b", priority: "CRITICAL" })?.priority).toBe("normal");
    expect(normalizeDraft({ title: "t", body: "b" })?.priority).toBe("normal");
  });

  it("clamps a model that wrote too much", () => {
    const draft = normalizeDraft({ title: "x".repeat(400), body: "y".repeat(9000), priority: "low" });
    expect(draft?.title).toHaveLength(CHANGE_REQUEST_LIMITS.title);
    expect(draft?.body).toHaveLength(CHANGE_REQUEST_LIMITS.body);
  });

  it("offers no 'Use this' button for a draft with nothing in it", () => {
    for (const raw of [null, undefined, {}, [], "draft", 7, { title: "   ", body: "" }]) {
      expect(normalizeDraft(raw)).toBeNull();
    }
  });

  it("is only ever applied by an explicit press, never silently", () => {
    const src = source(WIDGET);
    expect(src).toContain("onClick={useDraft}");
    expect(src).toContain("Use this");
    // The warning only appears when there is something to lose.
    expect(src).toContain("formHasContent(title, body)");
    expect(formHasContent("", "")).toBe(false);
    expect(formHasContent("  ", "\n")).toBe(false);
    expect(formHasContent("", "a word")).toBe(true);
  });
});

// ── The transcript sent with a request ─────────────────────────────────────

describe("transcriptOf", () => {
  it("sends role and content only", () => {
    const turns = [
      { role: "user", content: "the table has no expiry column" },
      { role: "assistant", content: "Which table?", extra: "dropped" },
    ] as unknown as ChangeRequestChatTurn[];
    expect(transcriptOf(turns)).toEqual([
      { role: "user", content: "the table has no expiry column" },
      { role: "assistant", content: "Which table?" },
    ]);
  });

  it("may be empty — a request filed without saying a word to the assistant", () => {
    expect(transcriptOf([])).toEqual([]);
    expect(
      transcriptOf([{ role: "user", content: "   " }] as ChangeRequestChatTurn[]),
    ).toEqual([]);
  });
});

// ── The list ───────────────────────────────────────────────────────────────

describe("the list of my requests", () => {
  it("is newest first", () => {
    const older = row({ id: "a", created_at: "2026-01-01T00:00:00Z" });
    const newer = row({ id: "b", created_at: "2026-06-01T00:00:00Z" });
    expect(sortByNewest([older, newer]).map((r) => r.id)).toEqual(["b", "a"]);
    expect(sortByNewest([newer, older]).map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("does not flicker when two requests share a timestamp", () => {
    const a = row({ id: "aaa", created_at: "2026-01-01T00:00:00Z" });
    const b = row({ id: "bbb", created_at: "2026-01-01T00:00:00Z" });
    expect(sortByNewest([a, b]).map((r) => r.id)).toEqual(sortByNewest([b, a]).map((r) => r.id));
  });

  it("puts a just-filed request at the top without ever duplicating it", () => {
    const existing = row({ id: "old" });
    const fresh = row({ id: "new" });
    expect(withNewRequest([existing], fresh).map((r) => r.id)).toEqual(["new", "old"]);
    // The 30s poll may already have fetched it.
    expect(withNewRequest([fresh, existing], fresh).map((r) => r.id)).toEqual(["new", "old"]);
  });

  it("reads a malformed response as an empty list rather than throwing in render", () => {
    expect(readRequestList(null)).toEqual([]);
    expect(readRequestList({})).toEqual([]);
    expect(readRequestList({ requests: "nope" })).toEqual([]);
    expect(readRequestList({ requests: [null, 3, { noId: true }] })).toEqual([]);
    expect(readRequestList({ requests: [row({ id: "k" })] }).map((r) => r.id)).toEqual(["k"]);
  });
});

// ── Page context ───────────────────────────────────────────────────────────

describe("buildPageContext", () => {
  it("names the page from the page map, not the document title", () => {
    const ctx = buildPageContext("/admin/renewals", "ABCAC Admin Console", "1440x900");
    expect(ctx.path).toBe("/admin/renewals");
    expect(ctx.surface).toBe("admin");
    expect(ctx.title).toBe("ABCAC Admin Console");
    expect(ctx.label).toBeTruthy();
    expect(ctx.label).not.toBe("ABCAC Admin Console");
  });

  it("works on a route the page map has never heard of", () => {
    const ctx = buildPageContext("/admin/some-page-added-tomorrow");
    expect(ctx.path).toBe("/admin/some-page-added-tomorrow");
    expect(ctx.surface).toBe("admin");
    expect(ctx.title).toBeNull();
    expect(ctx.viewport).toBeNull();
  });

  it("puts a portal route on the portal surface", () => {
    expect(buildPageContext("/account/ceus").surface).toBe("portal");
  });

  it("records the viewport, clamped to what the column allows", () => {
    expect(viewportLabel(390, 844)).toBe("390x844");
    expect(viewportLabel(1439.6, 900.2)).toBe("1440x900");
    for (const bad of [0, -1, NaN, Infinity, "390", null, undefined]) {
      expect(viewportLabel(bad, 844)).toBeNull();
    }
    expect((viewportLabel(1e30, 1e30) ?? "").length).toBeLessThanOrEqual(
      CHANGE_REQUEST_LIMITS.viewport,
    );
  });
});

// ── Client-side validation ─────────────────────────────────────────────────

describe("checkDraft", () => {
  const page = buildPageContext("/admin/renewals");

  it("passes a good request through with the trimmed values", () => {
    const result = checkDraft({ title: "  Add a column ", body: " Please ", priority: "high", page });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.title).toBe("Add a column");
      expect(result.value.body).toBe("Please");
      expect(result.value.priority).toBe("high");
      expect(result.value.page.path).toBe("/admin/renewals");
    }
  });

  it("tells the person which field is missing, in the API's own words", () => {
    const noTitle = checkDraft({ title: "  ", body: "something", priority: "normal", page });
    expect(noTitle.ok).toBe(false);
    if (!noTitle.ok) expect(noTitle.error).toBe("Give the request a short title.");

    const noBody = checkDraft({ title: "something", body: "", priority: "normal", page });
    expect(noBody.ok).toBe(false);
    if (!noBody.ok) expect(noBody.error).toBe("Describe the change you want.");
  });

  it("counts characters for the fields it will reject", () => {
    expect(charCount("abc", CHANGE_REQUEST_LIMITS.title)).toBe("3/160");
    expect(charCount("", CHANGE_REQUEST_LIMITS.body)).toBe("0/8000");
  });
});

// ── The thread ─────────────────────────────────────────────────────────────

describe("the thread", () => {
  it("labels every author in the reader's own words", () => {
    expect(authorLabel("requester")).toBe("You");
    expect(authorLabel("owner")).toBe("ABCAC");
    expect(authorLabel("assistant")).toBe("Assistant");
    expect(authorLabel("system")).toBe("Note");
  });

  it("never attributes an unrecognised role to ABCAC", () => {
    for (const role of ["staff", "", null, undefined]) {
      expect(authorLabel(role)).toBe("Unknown");
    }
  });

  it("renders a system line as a plain italic note, not a speaker", () => {
    expect(isSystemNote("system")).toBe(true);
    expect(isSystemNote("owner")).toBe(false);
    expect(isOwnerVoice("owner")).toBe(true);
    expect(isOwnerVoice("requester")).toBe(false);
    expect(source(THREAD)).toContain("italic");
  });

  it("explains the status under the chip, so 'declined' never arrives bare", () => {
    const src = source(THREAD);
    expect(src).toContain("statusHelp(request.status)");
    expect(src).toContain("statusTone(request.status)");
    expect(src).toContain("statusLabel(request.status)");
  });

  it("has a reply box that posts to the thread's own endpoint", () => {
    const src = source(THREAD);
    expect(src).toContain("/messages");
    expect(src).toContain('method: "POST"');
    expect(src).toContain("validateReply({ body: reply })");
  });

  it("reads a malformed thread response without throwing in render", () => {
    expect(readThread(null)).toEqual({ request: null, messages: [] });
    expect(readThread({ request: "nope", messages: "nope" })).toEqual({ request: null, messages: [] });
    const good = readThread({ request: row(), messages: [{ id: "m1", body: "ok" }, 3, null] });
    expect(good.request?.id).toBe("req-1");
    expect(good.messages).toHaveLength(1);
  });

  it("does not import the widget, so neither module half-initialises the other", () => {
    expect(source(THREAD)).not.toContain("change-request-widget");
    expect(source(WIDGET)).toContain("change-request-thread");
  });
});

// ── The API contract the widget speaks ─────────────────────────────────────

describe("the endpoints the widget calls", () => {
  const src = source(WIDGET);

  it("posts a turn to the chat route with the messages and the page", () => {
    expect(src).toContain('"/api/change-requests/chat"');
    expect(src).toContain("messages: transcriptOf(next), page: pageContext()");
  });

  it("files the request with the triage and the transcript attached", () => {
    expect(src).toContain('"/api/change-requests"');
    expect(src).toContain("triage,");
    expect(src).toContain("transcript: transcriptOf(turns)");
  });

  it("clears the form, switches tab and shows the new request on success", () => {
    expect(src).toContain('setTab("mine")');
    expect(src).toContain("withNewRequest(prev, payload.request as ChangeRequestRow)");
    expect(src).toContain('setTitle("")');
    expect(src).toContain('setBody("")');
  });
});
