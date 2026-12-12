#!/usr/bin/env node
/**
 * Signed-in audit: phone-size and accessibility pass over the member portal
 * (/account/**) and the staff admin (/admin/**). Re-runnable, no test framework.
 * Same method as e2e/public/crawl.mjs, plus the phone-specific checks.
 *
 *   BASE_URL=http://localhost:3000 node e2e/signed-in/audit.mjs
 *
 * Env:
 *   BASE_URL       app under test                       (default http://localhost:3000)
 *   OUT_DIR        report.json / report.md              (default ./signed-in-audit-out)
 *   SHOT_DIR       full-page screenshots, <role>/<viewport>/<route>.png (default: none)
 *   ROLES          comma list                           (default holder,applicant,candidate,expired,pending,staff,superadmin)
 *   ONLY           regex; only routes that match are opened (probes are skipped)
 *   PROBES_ONLY    set to run the probes without opening the pages
 *   CONCURRENCY    pages opened at once per role        (default 3)
 *   NAV_TIMEOUT    ms per navigation; `next dev` compiles on first visit (default 180000)
 *   E2E_PASSWORD, E2E_<ROLE>_EMAIL, E2E_<ROLE>_PASSWORD   as in e2e/fixtures/accounts.ts
 *
 * What it does
 *   1. Discovers routes from the filesystem (src/app/(portal)/account, src/app/(admin)/admin)
 *      and checks every href in the two nav components resolves to one of them.
 *      Dynamic segments ([id], [workflow]) are filled from the first matching link the
 *      list pages show; a dynamic route with no record to open is reported, not guessed.
 *   2. Signs in as each role through /login and opens every page of that role's area
 *      at 1280x800 and at an iPhone-class viewport (390x844, touch).
 *   3. Per page: HTTP status, console errors, failed requests, horizontal overflow,
 *      tap targets under 40px, tables that neither scroll nor fit on a phone, clipped
 *      text, h1 / heading order, unlabeled fields, unnamed controls, images without alt,
 *      controls parked off-screen but still in the tab order, controls permanently covered
 *      by a fixed bar or the chat launcher, keyboard focus visibility (desktop, first
 *      40 tab stops), axe-core WCAG 2.1 A/AA (incl. colour contrast).
 *   4. Probes: portal and admin mobile drawers by keyboard, notification menu, chat
 *      panel, nav #anchors under the fixed header, and the window.prompt staff actions
 *      (opened and CANCELLED - nothing is decided).
 *   5. Lists every window.prompt / confirm / alert call in src/ (file:line).
 *
 * It is read-only: it never submits a form, never clicks Sign Out (that would end every
 * session of the account, see e2e/README.md), and cancels every native dialog.
 * Do not point it at production.
 *
 * Exit code: 1 if any "error"-level finding is present, else 0.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const ROOT = path.resolve(import.meta.dirname, "../..");
const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR || path.resolve("signed-in-audit-out");
const SHOT_DIR = process.env.SHOT_DIR || "";
const CONCURRENCY = Number(process.env.CONCURRENCY || 3);
const NAV_TIMEOUT = Number(process.env.NAV_TIMEOUT || 180000);
const PROBES_ONLY = !!process.env.PROBES_ONLY;
const ONLY = PROBES_ONLY ? /^$/ : process.env.ONLY ? new RegExp(process.env.ONLY) : null;
if (/abcac\.org|supabase\.co|vercel\.app/.test(BASE)) {
  console.error("Refusing to run against a hosted site.");
  process.exit(2);
}

const MEMBER_ROLES = ["holder", "applicant", "candidate", "expired", "pending"];
const STAFF_ROLES = ["staff", "superadmin"];
const ROLES = (process.env.ROLES || [...MEMBER_ROLES, ...STAFF_ROLES].join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const account = (role) => ({
  email: process.env[`E2E_${role.toUpperCase()}_EMAIL`] || `${role}@test.local`,
  password: process.env[`E2E_${role.toUpperCase()}_PASSWORD`] || process.env.E2E_PASSWORD || "Test-Passw0rd!",
});

const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { ...devices["iPhone 13"] }, // 390x844, touch, mobile UA
};

/**
 * Pages that legitimately do not answer 200 with their own content, with the reason.
 * Anything else that redirects or errors is a finding.
 */
const EXPECTED = [
  { role: /./, route: /^\/account\/(apply|renew)$/, why: "old address; sends everyone to the Certification hub" },
  { role: /./, route: /^\/account\/forms$/, why: "no ?workflow= given; the Certification hub is where one is chosen (the ?workflow= variants are audited)" },
  { role: /^(?!pending)/, route: /^\/account\/onboarding$/, why: "approved account; onboarding is finished" },
  { role: /./, route: /^\/account\/testing\/checkout(\?.*)?$/, why: "only opens for a request that is awaiting payment while online payment is on" },
  { role: /^pending$/, route: /^\/account\/forms\?/, why: "pending account is held at /account/onboarding until staff approve it" },
  // Every page but onboarding. The hold itself is expected; what is NOT allowed is offering a pending
  // account a link to a held page (it would bounce straight back) - see "link to a held page" below.
  { role: /^pending$/, route: /^\/account(\/(?!onboarding).*)?$/, why: "pending account is held at /account/onboarding until staff approve it" },
];

let axeSource = "";
try {
  axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js", { paths: [ROOT] }), "utf8");
} catch {
  /* axe-core is optional */
}

// ── Route discovery ─────────────────────────────────────────────────────────
function walkPages(dir, prefix) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const seg = /^\(.*\)$/.test(e.name) ? "" : `/${e.name}`;
      out.push(...walkPages(path.join(dir, e.name), prefix + seg));
    } else if (/^page\.(tsx|jsx|ts|js)$/.test(e.name)) {
      out.push({ pattern: prefix || "/", file: path.relative(ROOT, path.join(dir, e.name)) });
    }
  }
  return out;
}
const memberRoutes = walkPages(path.join(ROOT, "src/app/(portal)/account"), "/account");
const adminRoutes = walkPages(path.join(ROOT, "src/app/(admin)/admin"), "/admin");
const patternRe = (p) => new RegExp("^" + p.replace(/[.*+?^${}()|\\]/g, "\\$&").replace(/\\?\[[^\]]+\\?\]/g, "[^/?#]+") + "$");
const isDynamic = (p) => /\[[^\]]+\]/.test(p);

function navHrefs(file) {
  const src = fs.readFileSync(path.join(ROOT, file), "utf8");
  return [...src.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
}
const NAV_FILES = { member: ["src/components/portal/portal-nav-config.ts", "src/components/portal/portal-sidebar.tsx"], admin: ["src/components/admin/admin-nav.tsx"] };
const navLinks = { member: NAV_FILES.member.flatMap(navHrefs), admin: NAV_FILES.admin.flatMap(navHrefs) };

/**
 * Pages that only show their content with a query string. Taken from the source, not a hand list:
 * literal hrefs with a query anywhere in src/, plus the first workflow of each kind in the form library.
 */
function queryVariants() {
  const out = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|ts)$/.test(e.name)) for (const m of fs.readFileSync(p, "utf8").matchAll(/["'`](\/(?:account|admin)\/[a-z/-]+\?[a-zA-Z0-9=&%:_-]+)["'`]/g)) out.add(m[1]);
    }
  };
  walk(path.join(ROOT, "src"));
  try {
    const lib = fs.readFileSync(path.join(ROOT, "src/lib/form-library.ts"), "utf8");
    const seen = new Set();
    for (const m of lib.matchAll(/key:\s*"((initial|renewal|testing|ceu|board):[a-z-]+)"/g)) {
      if (seen.has(m[2])) continue;
      seen.add(m[2]);
      out.add(`/account/forms?workflow=${encodeURIComponent(m[1])}`);
    }
  } catch {
    /* no form library */
  }
  return [...out];
}

/** window.prompt / confirm / alert call sites (file:line), for the follow-up list. */
function nativeDialogCalls() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|ts)$/.test(e.name)) {
        fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          const m = line.match(/(?:^|[^\w.])(?:window\.)?(prompt|confirm|alert)\(/);
          if (m && !/^\s*(\/\/|\*)/.test(line)) out.push({ file: path.relative(ROOT, p), line: i + 1, kind: m[1], code: line.trim().slice(0, 160) });
        });
      }
    }
  };
  walk(path.join(ROOT, "src/components"));
  walk(path.join(ROOT, "src/app/(portal)"));
  walk(path.join(ROOT, "src/app/(admin)"));
  return out;
}

// ── In-page collection ──────────────────────────────────────────────────────
/** Runs in the page. `phone` switches on the phone-only checks. */
function collect(phone) {
  const inOverlay = (el) => !!el.closest("nextjs-portal, [data-nextjs-toast], #__next-build-watcher");
  const visible = (el) => {
    if (inOverlay(el)) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkVisibilityCSS: true })) return false; // closed <details>, hidden ancestors
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  const accName = (el) =>
    (
      el.getAttribute("aria-label") ||
      (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id && document.getElementById(id) ? text(document.getElementById(id)) : "")).join(" ") ||
      text(el) ||
      [...el.querySelectorAll("img[alt]")].map((i) => i.alt).join(" ") ||
      el.getAttribute("title") ||
      (el.tagName === "INPUT" ? el.value : "") ||
      ""
    ).trim();
  const desc = (el) => {
    const name = accName(el).slice(0, 40);
    const cls = String(el.className?.baseVal ?? el.className ?? "").split(/\s+/).slice(0, 4).join(".");
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls ? "." + cls : ""}${name ? ` "${name}"` : ""}`;
  };

  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const out = {
    title: document.title,
    lang: doc.getAttribute("lang"),
    hasMain: !!document.querySelector("main"),
    overflowPx: Math.max(0, doc.scrollWidth - doc.clientWidth),
    overflowCulprits: [],
    h1: [...document.querySelectorAll("h1")].filter(visible).map(text),
    emptyHeadings: [],
    headingSkips: [],
    brokenImages: [],
    imagesMissingAlt: [],
    unnamedControls: [],
    unlabeledFields: [],
    offscreenFocusable: [],
    smallPrimaryTargets: [],
    smallTargets: [],
    tables: [],
    clippedText: [],
    rawErrorText: null,
    links: [],
  };

  // Horizontal overflow: the document, and any element that sticks out of it.
  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 && r.left < vw && r.width <= vw * 4) {
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o !== "visible" && p.getBoundingClientRect().right <= vw + 1) {
          clipped = true;
          break;
        }
      }
      // position:fixed children escape the document scroll width but are still cut off.
      if (!clipped) {
        out.overflowCulprits.push(`${desc(el)} right=${Math.round(r.right)}`);
        if (out.overflowCulprits.length >= 5) break;
      }
    }
  }

  let prev = 0;
  for (const h of document.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    if (!visible(h)) continue;
    const level = Number(h.tagName[1]);
    if (!text(h) && !h.querySelector("img[alt]:not([alt=''])")) out.emptyHeadings.push(h.outerHTML.slice(0, 120));
    if (prev && level > prev + 1) out.headingSkips.push(`h${prev} -> h${level} "${text(h).slice(0, 50)}"`);
    prev = level;
  }

  for (const img of document.querySelectorAll("img")) {
    if (inOverlay(img)) continue;
    const src = img.currentSrc || img.src;
    if (src && img.getClientRects().length > 0 && (!img.complete || img.naturalWidth === 0)) out.brokenImages.push(src);
    if (!img.hasAttribute("alt")) out.imagesMissingAlt.push(src);
  }
  for (const svg of document.querySelectorAll('svg[role="img"]')) {
    if (visible(svg) && !svg.getAttribute("aria-label") && !svg.querySelector("title")) out.imagesMissingAlt.push(`svg[role=img] ${svg.outerHTML.slice(0, 80)}`);
  }

  for (const a of document.querySelectorAll("a[href]")) {
    if (inOverlay(a)) continue;
    const raw = a.getAttribute("href");
    if (visible(a) && !accName(a)) out.unnamedControls.push(`a[href="${raw}"]`);
    try {
      const u = new URL(raw, location.href);
      if (u.origin === location.origin) out.links.push(u.pathname + u.search + u.hash);
    } catch {
      /* ignore */
    }
  }
  for (const b of document.querySelectorAll("button, [role=button], summary")) {
    if (visible(b) && !accName(b)) out.unnamedControls.push(b.outerHTML.slice(0, 140));
  }
  for (const f of document.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea")) {
    if (!visible(f)) continue;
    const labelled =
      f.getAttribute("aria-label") ||
      f.getAttribute("aria-labelledby") ||
      f.closest("label") ||
      (f.id && document.querySelector(`label[for="${CSS.escape(f.id)}"]`)) ||
      f.getAttribute("title");
    if (!labelled) out.unlabeledFields.push(f.outerHTML.replace(/\sclass="[^"]*"/, "").slice(0, 140));
  }

  // Controls that are off-canvas (a closed drawer) but still reachable with Tab.
  // Controls inside something that scrolls sideways (a wide table) are reachable and not counted.
  const inSideScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if ((o === "auto" || o === "scroll") && p.scrollWidth > p.clientWidth + 1) return true;
    }
    return false;
  };
  const focusable = "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  const parked = [];
  for (const el of document.querySelectorAll(focusable)) {
    if (inOverlay(el) || el.closest("[inert]") || el.tabIndex < 0 || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.right <= 0 || r.left >= vw) && !inSideScroller(el)) parked.push(accName(el).slice(0, 24) || el.tagName.toLowerCase());
  }
  if (parked.length) out.offscreenFocusable.push(`${parked.length} control(s) off-screen but still in the tab order: ${parked.slice(0, 4).join(", ")}${parked.length > 4 ? ", ..." : ""}`);

  if (phone) {
    // Tap targets. Inline text links are exempt (WCAG 2.5.8); controls are not.
    const isTransparent = (c) => !c || c === "transparent" || /rgba?\([^)]*,\s*0\)$/.test(c);
    for (const el of document.querySelectorAll("button, [role=button], summary, select, textarea, input:not([type=hidden]), a[href]")) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= 0 || r.left >= vw) continue; // off-canvas; reported above
      const s = getComputedStyle(el);
      const type = (el.getAttribute("type") || "").toLowerCase();
      let box = r;
      if (type === "checkbox" || type === "radio" || el.getAttribute("role") === "switch") {
        // The label is the target.
        const label = el.closest("label") || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
        if (!label) continue;
        box = label.getBoundingClientRect();
        if (box.height >= 24) continue;
      }
      if (type === "file") continue; // the visible target is its label/button wrapper
      const isLink = el.tagName === "A";
      const filled = !isTransparent(s.backgroundColor) || (s.borderTopWidth !== "0px" && !isTransparent(s.borderTopColor));
      const inChrome = !!el.closest("header, nav, [role=dialog]") || s.position === "fixed" || !el.closest("main");
      // An inline link inside a sentence or a table cell is text, not a button.
      if (isLink && !filled && !inChrome) continue;
      if (isLink && s.display === "inline" && !inChrome) continue;
      if (box.height >= 40 && box.width >= 40) continue;
      // A small visual control may still have a large hit area through padding on a wrapper label.
      const line = `${desc(el)} ${Math.round(box.width)}x${Math.round(box.height)}`;
      const primary = type === "submit" || (el.tagName === "BUTTON" && !isTransparent(s.backgroundColor) && /rgb\(123, 31, 31\)|rgb\(13, 34, 63\)/.test(s.backgroundColor)) || /^(Open|Close) menu$/.test(el.getAttribute("aria-label") || "") || el.tagName === "SELECT" || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && type !== "checkbox" && type !== "radio");
      (primary ? out.smallPrimaryTargets : out.smallTargets).push(line);
    }

    // Tables: on a phone a table must fit, or sit in something that scrolls sideways.
    for (const t of document.querySelectorAll("table")) {
      if (!visible(t)) continue;
      const r = t.getBoundingClientRect();
      let scroller = null;
      for (let p = t.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === "auto" || o === "scroll") {
          scroller = p;
          break;
        }
      }
      const label = `table(${[...t.querySelectorAll("th")].slice(0, 4).map(text).join(", ").slice(0, 60)})`;
      const cols = t.rows[0]?.cells.length ?? 0;
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        const scrolls = scroller.scrollWidth > scroller.clientWidth + 1;
        out.tables.push({ label, cols, state: sr.right > vw + 1 ? "scroller wider than screen" : scrolls ? "scrolls" : "fits" });
      } else if (r.right > vw + 1 || t.scrollWidth > t.clientWidth + 1) {
        out.tables.push({ label, cols, state: "overflows, no scroll container" });
      } else {
        // Fits, but did it get there by crushing a column to a few characters?
        let crushed = false;
        for (const c of t.querySelectorAll("th, td")) {
          const cr = c.getBoundingClientRect();
          if (text(c).length > 12 && cr.width < 48) crushed = true;
        }
        out.tables.push({ label, cols, state: crushed ? "fits but a column is crushed" : "fits" });
      }
    }
  }

  // Text cut off by its own box (no ellipsis), or spilling out of a control.
  for (const el of document.querySelectorAll("main button, main a, main label, main th, main td, main h1, main h2, main h3, main p, main span, main div, header *")) {
    if (!visible(el)) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (!own) continue;
    const s = getComputedStyle(el);
    if (s.display === "inline") continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
      if (s.overflowX === "visible") out.clippedText.push(`spills: ${desc(el)} (${el.scrollWidth}px of text in ${el.clientWidth}px)`);
      else if ((s.overflowX === "hidden" || s.overflowX === "clip") && s.textOverflow !== "ellipsis") out.clippedText.push(`cut off: ${desc(el)} (${el.scrollWidth}px in ${el.clientWidth}px)`);
    }
    if (out.clippedText.length >= 8) break;
  }

  const body = document.querySelector("main")?.innerText ?? document.body.innerText;
  const raw = body.match(/(TypeError|ReferenceError|Unhandled Runtime Error|Application error: a (client|server)-side exception|fetch failed|ENOTFOUND|ECONNREFUSED|PGRST\d+|Internal Server Error|\bundefined\b|\[object Object\]|\bNaN\b|Something went wrong)/);
  if (raw) out.rawErrorText = body.slice(Math.max(0, raw.index - 60), raw.index + 100).replace(/\s+/g, " ");
  return out;
}

/**
 * Runs in the page while it is scrolled top to bottom: a control counts as covered
 * only if it was under a fixed/sticky element at every scroll position where it was
 * on screen - i.e. the user cannot scroll it clear.
 */
async function coveredControls() {
  const controls = [...document.querySelectorAll("main button, main a[href], main input:not([type=hidden]), main select, main textarea")].filter((el) => {
    if (el.checkVisibility && !el.checkVisibility({ checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !el.disabled;
  });
  const state = new Map(controls.map((c) => [c, { seen: 0, clear: 0, by: "" }]));
  const fixedAncestor = (el) => {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const pos = getComputedStyle(p).position;
      if (pos === "fixed" || pos === "sticky") return p;
    }
    return null;
  };
  const vh = window.innerHeight, vw = document.documentElement.clientWidth;
  const max = document.documentElement.scrollHeight - vh;
  for (let y = 0; ; y += Math.round(vh / 3)) {
    window.scrollTo({ top: Math.min(y, max), behavior: "instant" });
    await new Promise((r) => setTimeout(r, 30));
    for (const c of controls) {
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (cy < 0 || cy > vh || cx < 0 || cx > vw) continue;
      const st = state.get(c);
      st.seen++;
      const top = document.elementFromPoint(cx, cy);
      if (!top || c.contains(top) || top.contains(c) || top.closest("label")?.contains(c) || c.closest("label")?.contains(top)) st.clear++;
      else {
        const f = fixedAncestor(top);
        // Covered by ordinary in-flow content is an overlap, not a sticky bar; still a problem.
        st.by = f ? `${f.tagName.toLowerCase()}.${String(f.className).split(/\s+/).slice(0, 3).join(".")}` : `${top.tagName.toLowerCase()} (in flow)`;
        // A file input drawn under its own styled label, or an sr-only input, is fine.
        if (getComputedStyle(c).opacity === "0" || c.classList.contains("sr-only")) st.clear++;
      }
    }
    if (y >= max) break;
  }
  window.scrollTo({ top: 0, behavior: "instant" });
  const out = [];
  for (const [c, st] of state) {
    if (st.seen > 0 && st.clear === 0) out.push(`${c.tagName.toLowerCase()} "${(c.getAttribute("aria-label") || c.textContent || c.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 40)}" always under ${st.by}`);
  }
  return out;
}

/** Tab through the first stops of the page and report the ones with no visible focus indicator. */
async function focusCheck(page, stops = 40) {
  const bad = [];
  // Transitions would make the focused and unfocused styles read the same for 200ms.
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    document.activeElement?.blur?.();
  });
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const res = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el.closest("nextjs-portal")) return null;
      const lum = (c) => {
        const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => {
          v = Number(v) / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
      const opaque = (c) => c && c !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(c);
      // The outline is drawn outside the element (offset >= 0): it is seen against the parent's background.
      const behind = (start) => {
        for (let p = start; p; p = p.parentElement) {
          const bg = getComputedStyle(p).backgroundColor;
          if (opaque(bg)) return bg;
        }
        return "rgb(255, 255, 255)";
      };
      const s = getComputedStyle(el);
      const snap = () => {
        const c = getComputedStyle(el);
        return { shadow: c.boxShadow, border: c.borderTopColor + c.borderTopWidth, bg: c.backgroundColor, deco: c.textDecorationLine };
      };
      const focused = snap();
      const outlineOn = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 && opaque(s.outlineColor);
      const outlineBg = behind(parseFloat(s.outlineOffset) < 0 ? el : el.parentElement);
      const outlineRatio = outlineOn ? ratio(s.outlineColor, outlineBg) : 0;
      el.blur();
      const blurred = snap();
      el.focus({ preventScroll: true });
      const changed = focused.shadow !== blurred.shadow || focused.border !== blurred.border;
      const r = el.getBoundingClientRect();
      const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("name") || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim().slice(0, 40);
      const where = el.closest("main") ? "main" : el.closest("nav, aside") ? "nav" : "header";
      return {
        key: `${el.tagName.toLowerCase()} "${name}" [${where}]`,
        ok: (outlineOn && outlineRatio >= 3) || changed,
        why: outlineOn ? `outline ${s.outlineColor} on ${outlineBg} = ${outlineRatio.toFixed(2)}:1` : "no outline, no ring, no border change",
        ring: focused.shadow,
        onScreen: r.width > 0 && r.right > 0 && r.left < innerWidth,
      };
    });
    if (!res) continue;
    if (!res.ok) bad.push(`${res.key}: ${res.why}`);
  }
  return [...new Set(bad)];
}

// ── Sign-in and page visits ─────────────────────────────────────────────────
async function signIn(browser, role) {
  const { email, password } = account(role);
  const ctx = await browser.newContext(VIEWPORTS.desktop);
  const page = await ctx.newPage();
  page.setDefaultTimeout(NAV_TIMEOUT);
  await page.goto(`${BASE}/login`, { waitUntil: "load", timeout: NAV_TIMEOUT });
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await page.getByLabel(/email/i).first().fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('form button[type="submit"]').first().click();
  await page.waitForURL((u) => u.pathname !== "/login", { timeout: NAV_TIMEOUT });
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  const state = await ctx.storageState();
  const landed = new URL(page.url()).pathname;
  await ctx.close();
  return { state, landed };
}

const shotName = (route) => (route.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "_") || "root").slice(0, 90);

async function visit(context, role, route, vpName) {
  const page = await context.newPage();
  const rec = { role, route, viewport: vpName, status: null, finalUrl: null, console: [], failedRequests: [], badResponses: [] };
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  page.on("console", (m) => {
    const t = m.text();
    // Dev-server chatter that says nothing about the app.
    if (/Download the React DevTools|\[Fast Refresh\]|\[HMR\]|webpack-hmr/.test(t)) return;
    if (m.type() === "error" || m.type() === "warning") rec.console.push(`[${m.type()}] ${t.slice(0, 300)}`);
  });
  page.on("pageerror", (e) => rec.console.push(`[pageerror] ${String(e).slice(0, 300)}`));
  page.on("requestfailed", (r) => {
    const u = new URL(r.url());
    const line = `${r.method()} ${u.origin === BASE ? "" : u.origin}${u.pathname} (${r.failure()?.errorText})`;
    // Aborted = navigation or prefetch cancelled by the browser, not a failure.
    if (!/ERR_ABORTED/.test(line) && !/_next\/webpack-hmr|__nextjs/.test(line)) rec.failedRequests.push(line);
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && r.url() !== `${BASE}${route}` && !/__nextjs|_next\/static\/webpack/.test(u.pathname)) rec.badResponses.push(`${r.status()} ${u.origin === BASE ? "" : u.origin}${u.pathname}`);
  });
  try {
    const resp = await page.goto(`${BASE}${route}`, { waitUntil: "load", timeout: NAV_TIMEOUT });
    rec.status = resp?.status() ?? null;
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    // Streaming pages (loading.tsx) swap their skeleton for content after load.
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && !!document.querySelector("main, h1"), null, { timeout: 30000 }).catch(() => {});
    const u = new URL(page.url());
    rec.finalUrl = u.pathname + u.search;
    rec.redirected = u.pathname !== route.split(/[?#]/)[0];
    if (!rec.redirected || !/^\/login/.test(rec.finalUrl)) {
      const phone = vpName === "phone";
      rec.covered = await page.evaluate(coveredControls);
      Object.assign(rec, await page.evaluate(collect, phone));
      if (axeSource) {
        await page.addScriptTag({ content: axeSource });
        const res = await page.evaluate(() =>
          // eslint-disable-next-line no-undef
          axe.run({ exclude: [["nextjs-portal"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }),
        );
        rec.axe = res.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          count: v.nodes.length,
          sample: v.nodes.slice(0, 4).map((n) => `${n.target.join(" ").slice(0, 110)} :: ${(n.any[0]?.message || n.failureSummary || "").slice(0, 170)}`),
        }));
      }
      if (SHOT_DIR) {
        const dir = path.join(SHOT_DIR, role, vpName);
        fs.mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: path.join(dir, `${shotName(route)}.png`), fullPage: true }).catch(() => {});
      }
      if (!phone) rec.focusNotVisible = await focusCheck(page);
    }
  } catch (e) {
    rec.error = String(e).slice(0, 300);
  }
  await page.close();
  return rec;
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

// ── Probes ──────────────────────────────────────────────────────────────────
async function probes(browser, states) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  const open = async (role, vp, route) => {
    const ctx = await browser.newContext({ ...VIEWPORTS[vp], storageState: states[role] });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${BASE}${route}`, { waitUntil: "load", timeout: 60000 }).catch(() => page.goto(`${BASE}${route}`, { waitUntil: "load", timeout: NAV_TIMEOUT }));
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    return { ctx, page };
  };
  const safely = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      add(name, false, `probe threw: ${String(e).slice(0, 200)}`);
    }
  };

  // Mobile drawers (member portal + admin): keyboard open, focus, trap, Escape, link.
  for (const [role, route, navName, linkHref] of [
    ["holder", "/account", "Member portal", "/account/ceus"],
    ["staff", "/admin", "Admin", "/admin/members"],
  ]) {
    if (!states[role]) continue;
    await safely(`${route} mobile menu`, async () => {
      const { ctx, page } = await open(role, "phone", route);
      const toggle = page.locator('button[aria-label="Open menu"]').first();
      const size = await toggle.boundingBox();
      add(`${route} [phone] menu button is at least 40x40`, !!size && size.width >= 40 && size.height >= 40, size ? `${Math.round(size.width)}x${Math.round(size.height)}` : "not found");
      const closedTabbable = await page.evaluate((n) => {
        // The off-canvas copy: laid out (not display:none) but parked left of the screen.
        const nav = [...document.querySelectorAll(`nav[aria-label="${n}"]`)].find((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right <= 0) ?? null;
        if (!nav) return 0;
        return [...nav.querySelectorAll("a[href], button")].filter((a) => !a.closest("[inert]") && getComputedStyle(a).visibility !== "hidden" && a.tabIndex >= 0).length;
      }, navName);
      add(`${route} [phone] closed menu is out of the tab order`, closedTabbable === 0, `${closedTabbable} hidden links still reachable with Tab`);
      await toggle.focus();
      const expandedBefore = await toggle.getAttribute("aria-expanded");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(450);
      const state = await page.evaluate((n) => {
        const nav = [...document.querySelectorAll(`nav[aria-label="${n}"]`)].find((x) => {
          const r = x.getBoundingClientRect();
          return r.right > 0 && r.width > 0;
        });
        const dlg = nav?.closest('[role="dialog"]');
        return { open: !!nav, dialog: !!dlg, modal: dlg?.getAttribute("aria-modal") ?? null, label: dlg?.getAttribute("aria-label") ?? null, focusInside: !!(nav && (dlg ?? nav).contains(document.activeElement)), links: nav ? nav.querySelectorAll("a").length : 0 };
      }, navName);
      add(`${route} [phone] menu opens with Enter as a labelled modal dialog and takes focus`, state.open && state.dialog && state.modal === "true" && !!state.label && state.focusInside && expandedBefore === "false", { ...state, expandedBefore });
      let escaped = false;
      for (let i = 0; i < 45; i++) {
        await page.keyboard.press("Tab");
        if (!(await page.evaluate(() => !!document.activeElement.closest('[role="dialog"]')))) {
          escaped = true;
          break;
        }
      }
      add(`${route} [phone] Tab stays inside the open menu`, state.dialog && !escaped, `escaped=${escaped}`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);
      const after = await page.evaluate((n) => ({
        open: [...document.querySelectorAll(`nav[aria-label="${n}"]`)].some((x) => x.getBoundingClientRect().right > 0 && x.getBoundingClientRect().width > 0 && getComputedStyle(x).visibility !== "hidden" && innerWidth < 800),
        focus: document.activeElement.getAttribute("aria-label"),
      }), navName);
      add(`${route} [phone] Escape closes the menu and returns focus to the menu button`, !after.open && after.focus === "Open menu", after);
      await toggle.click();
      await page.waitForTimeout(450);
      const link = page.locator(`nav[aria-label="${navName}"] a[href="${linkHref}"]`).last();
      const box = await link.boundingBox();
      await link.click();
      await page.waitForURL(`**${linkHref}`, { timeout: NAV_TIMEOUT }).catch(() => {});
      await page.waitForTimeout(600);
      const closed = await page.evaluate(() => ![...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some((d) => d.checkVisibility({ checkVisibilityCSS: true })));
      add(`${route} [phone] a menu link navigates and the menu closes`, page.url().endsWith(linkHref) && closed, `url=${page.url().replace(BASE, "")} closed=${closed} linkHeight=${box ? Math.round(box.height) : "?"}`);
      await ctx.close();
    });
  }

  // Notification menu (member top bar).
  if (states.holder) {
    for (const vp of ["phone", "desktop"]) {
      await safely(`notification menu [${vp}]`, async () => {
        const { ctx, page } = await open("holder", vp, "/account");
        const bell = page.locator('button[aria-label^="Notifications"]').first();
        await bell.focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        const st = await page.evaluate(() => {
          const b = document.querySelector('button[aria-label^="Notifications"]');
          const panel = b.nextElementSibling;
          const r = panel?.getBoundingClientRect();
          return { expanded: b.getAttribute("aria-expanded"), panel: !!panel, left: r ? Math.round(r.left) : null, right: r ? Math.round(r.right) : null, vw: document.documentElement.clientWidth };
        });
        add(`notification menu [${vp}] opens with Enter and fits the screen`, st.expanded === "true" && st.panel && st.left >= 0 && st.right <= st.vw, st);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => ({ expanded: document.querySelector('button[aria-label^="Notifications"]').getAttribute("aria-expanded"), focus: document.activeElement.getAttribute("aria-label") }));
        add(`notification menu [${vp}] Escape closes it and focus returns to the bell`, after.expanded === "false" && /^Notifications/.test(after.focus || ""), after);
        await ctx.close();
      });
    }
  }

  // Chat assistant panel, member and admin.
  for (const [role, route] of [["holder", "/account/ceus"], ["staff", "/admin/members"]]) {
    if (!states[role]) continue;
    await safely(`${route} chat panel`, async () => {
      const { ctx, page } = await open(role, "phone", route);
      const launcher = page.locator('button[aria-label="Open AI assistant"]');
      await launcher.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const st = await page.evaluate(() => {
        const d = document.querySelector('[role="dialog"]');
        const r = d?.getBoundingClientRect();
        const close = d?.querySelector('button[aria-label="Close assistant"]')?.getBoundingClientRect();
        return { dialog: !!d, label: d?.getAttribute("aria-label"), focusInside: !!d?.contains(document.activeElement), fits: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, close: close ? `${Math.round(close.width)}x${Math.round(close.height)}` : null, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      const closeOk = st.close && st.close.split("x").every((n) => Number(n) >= 40);
      add(`${route} [phone] assistant opens with Enter, takes focus, fits the screen, close button >= 40px`, st.dialog && !!st.label && st.focusInside && st.fits && closeOk && st.overflow <= 1, st);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => ({ open: !!document.querySelector('[role="dialog"]'), focus: document.activeElement.getAttribute("aria-label") }));
      add(`${route} [phone] Escape closes the assistant and focus returns to the launcher`, !after.open && after.focus === "Open AI assistant", after);
      await ctx.close();
    });
  }

  // Sidebar #anchors must not land under the fixed header.
  if (states.holder) {
    for (const href of [...new Set(navLinks.member.filter((h) => h.includes("#")))]) {
      for (const vp of ["phone", "desktop"]) {
        await safely(`anchor ${href} [${vp}]`, async () => {
          const { ctx, page } = await open("holder", vp, href);
          await page.waitForTimeout(900); // smooth scroll
          const st = await page.evaluate((id) => {
            const t = document.getElementById(id);
            if (!t) return { found: false };
            const bars = [...document.querySelectorAll("body *")].filter((e) => getComputedStyle(e).position === "fixed" && e.getBoundingClientRect().top <= 0 && e.getBoundingClientRect().width > innerWidth * 0.8 && e.getBoundingClientRect().height < 300);
            const barBottom = Math.max(0, ...bars.map((b) => b.getBoundingClientRect().bottom));
            return { found: true, top: Math.round(t.getBoundingClientRect().top), barBottom: Math.round(barBottom) };
          }, href.split("#")[1]);
          add(`${href} [${vp}] anchor target exists and is not hidden under the fixed header`, st.found && st.top >= st.barBottom - 1 && st.top < 844, st);
          await ctx.close();
        });
      }
    }
  }

  // Native-dialog staff actions on a phone: the prompt must appear; it is cancelled, so nothing is decided.
  // Only buttons whose handler calls window.prompt BEFORE doing anything are listed here:
  //   Reject on /admin/documents and /admin/ceus -> components/admin/review-actions.tsx
  //   Reject on /admin/approvals                 -> components/admin/account-approval-actions.tsx
  if (states.staff) {
    for (const route of ["/admin/documents", "/admin/ceus", "/admin/approvals"]) {
      await safely(`${route} Reject prompt`, async () => {
        const { ctx, page } = await open("staff", "phone", route);
        const dialogs = [];
        page.on("dialog", (d) => {
          dialogs.push(`${d.type()}: ${d.message().slice(0, 80)}`);
          d.dismiss().catch(() => {});
        });
        const posts = [];
        page.on("request", (r) => r.method() === "POST" && posts.push(r.url().replace(BASE, "")));
        const btn = page.getByRole("button", { name: "Reject", exact: true }).first();
        if (!(await btn.count())) {
          add(`${route} [phone] Reject asks for a reason (window.prompt) and Cancel changes nothing`, true, "skipped: nothing awaiting review in the seeded data");
        } else {
          await btn.scrollIntoViewIfNeeded();
          const box = await btn.boundingBox();
          const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent?.trim() ?? null, [box.x + box.width / 2, box.y + box.height / 2]);
          await btn.tap();
          await page.waitForTimeout(500);
          add(`${route} [phone] Reject asks for a reason (window.prompt) and Cancel changes nothing`, dialogs.length === 1 && /^prompt/.test(dialogs[0]) && posts.length === 0 && hit === "Reject" && box.height >= 40, { dialogs, posts: posts.length, tappable: hit === "Reject", size: `${Math.round(box.width)}x${Math.round(box.height)}` });
        }
        await ctx.close();
      });
    }
  }
  return out;
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const browser = await chromium.launch();
  const pages = [];
  const states = {};
  const notes = [];
  const unresolved = [];
  const routesByRole = {};

  for (const role of ROLES) {
    const staff = STAFF_ROLES.includes(role);
    let signed;
    try {
      signed = await signIn(browser, role);
    } catch (e) {
      notes.push(`Could not sign in as ${role}: ${String(e).slice(0, 160)}`);
      continue;
    }
    states[role] = signed.state;
    const all = staff ? adminRoutes : memberRoutes;
    const statics = all.filter((r) => !isDynamic(r.pattern)).map((r) => r.pattern).sort();
    const contexts = {};
    for (const [vp, opts] of Object.entries(VIEWPORTS)) {
      contexts[vp] = await browser.newContext({ ...opts, storageState: signed.state });
      contexts[vp].setDefaultTimeout(NAV_TIMEOUT);
    }
    const run = async (routes) => {
      const jobs = routes.filter((r) => !ONLY || ONLY.test(r)).flatMap((route) => Object.keys(VIEWPORTS).map((vp) => ({ route, vp })));
      const recs = await pool(jobs, CONCURRENCY, async ({ route, vp }) => {
        let rec = await visit(contexts[vp], role, route, vp);
        if (rec.error && /Timeout|net::ERR/.test(rec.error)) rec = await visit(contexts[vp], role, route, vp); // one retry: cold compile
        process.stderr.write(`  ${role} ${vp} ${route} -> ${rec.status}${rec.redirected ? " => " + rec.finalUrl : ""}${rec.error ? " ERR" : ""}\n`);
        return rec;
      });
      pages.push(...recs);
      return recs;
    };
    process.stderr.write(`== ${role} (landed on ${signed.landed}): ${statics.length} static routes\n`);
    const variants = queryVariants().filter((v) => all.some((r) => patternRe(r.pattern).test(v.split("?")[0])));
    const first = await run([...statics, ...variants]);
    // ...and any query-string link the pages themselves show (e.g. a checkout link for one request).
    const shown = new Set(first.flatMap((r) => r.links || []).map((l) => l.split("#")[0]).filter((l) => l.includes("?") && statics.includes(l.split("?")[0]) && !variants.includes(l)));
    const perPath = new Map();
    const extra = [...shown].filter((l) => {
      const k = l.split("?")[0];
      perPath.set(k, (perPath.get(k) || 0) + 1);
      return perPath.get(k) <= 2;
    });
    if (extra.length) first.push(...(await run(extra)));
    // Fill dynamic segments from links the pages actually show.
    const seenLinks = new Set(first.flatMap((r) => r.links || []).map((l) => l.split(/[?#]/)[0]));
    const dynamics = [];
    for (const r of all.filter((x) => isDynamic(x.pattern))) {
      const re = patternRe(r.pattern);
      const hit = [...seenLinks].find((l) => re.test(l) && !statics.includes(l));
      if (hit) dynamics.push(hit);
      else unresolved.push({ role, pattern: r.pattern, file: r.file });
    }
    const second = dynamics.length ? await run(dynamics) : [];
    // One more hop: a detail page may be the only place a deeper record is linked from.
    const deeper = new Set(second.flatMap((r) => r.links || []).map((l) => l.split(/[?#]/)[0]));
    const late = [];
    for (const u of unresolved.filter((x) => x.role === role)) {
      const hit = [...deeper].find((l) => patternRe(u.pattern).test(l));
      if (hit) {
        late.push(hit);
        u.resolved = true;
      }
    }
    if (late.length) await run(late);
    routesByRole[role] = [...statics, ...variants, ...extra, ...dynamics, ...late];
    for (const c of Object.values(contexts)) await c.close();
  }

  const probeResults = ONLY && !PROBES_ONLY ? [] : await probes(browser, states);
  await browser.close();

  // ── Findings ──
  const findings = new Map(); // key -> { level, route, what, detail, where:Set }
  const add = (level, route, what, detail, where) => {
    const key = `${level}|${route}|${what}|${detail}`;
    if (!findings.has(key)) findings.set(key, { level, route, what, detail, where: new Set() });
    findings.get(key).where.add(where);
  };
  const patternOf = (route) => {
    const [p, q] = route.split("#")[0].split("?");
    const pat = [...memberRoutes, ...adminRoutes].find((r) => patternRe(r.pattern).test(p))?.pattern ?? p;
    // Keep the query (minus record ids) so /account/forms?workflow=... is its own row.
    return q ? `${pat}?${q.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "[id]")}` : pat;
  };
  const expected = (p) => EXPECTED.find((e) => e.role.test(p.role) && e.route.test(p.route));

  // Nav links must point at a real route.
  for (const [area, links] of Object.entries(navLinks)) {
    const routes = area === "member" ? memberRoutes : adminRoutes;
    for (const href of new Set(links)) {
      const p = href.split(/[?#]/)[0];
      if (!/^\/(account|admin)(\/|$)/.test(p)) continue;
      if (!routes.some((r) => patternRe(r.pattern).test(p))) add("error", href, "nav link has no page", NAV_FILES[area].join(", "), "static");
    }
  }
  for (const u of unresolved.filter((x) => !x.resolved)) add("info", u.pattern, "dynamic route not opened", `no link to a record of this kind in the seeded data (${u.file})`, u.role);

  // A pending account is held at /account/onboarding. Any link it is shown to another /account
  // page goes nowhere, so each one is a finding (this is how "Account Settings" in the pending
  // menu and top bar was caught).
  for (const p of pages) {
    if (p.role !== "pending" || p.error || p.redirected) continue;
    const held = new Set((p.links || []).map((l) => l.split(/[?#]/)[0]).filter((l) => /^\/account(\/|$)/.test(l) && l !== "/account/onboarding" && l !== "/account"));
    for (const link of held) add("error", patternOf(p.route), `link to a held page: ${link}`, "a pending account is sent back to /account/onboarding from this link", `${p.role}/${p.viewport}`);
  }

  for (const p of pages) {
    const route = patternOf(p.route);
    const where = `${p.role}/${p.viewport}`;
    if (p.error) {
      add("error", route, "page failed to load", p.error, where);
      continue;
    }
    if (p.redirected) {
      const e = expected(p);
      add(e ? "info" : "error", route, `redirected to ${p.finalUrl}`, e ? e.why : "unexpected redirect", where);
      if (/^\/login/.test(p.finalUrl)) continue;
      if (e) continue; // the page it was sent to is audited under its own route
    }
    if (p.status !== 200) add("error", route, "HTTP status", String(p.status), where);
    if (p.rawErrorText) add("error", route, "raw error text visible", p.rawErrorText, where);
    for (const c of new Set(p.console)) add(/pageerror|\[error\]/.test(c) ? "error" : "warn", route, "console", c, where);
    for (const f of new Set(p.failedRequests)) add("error", route, "request failed", f, where);
    for (const f of new Set(p.badResponses)) add("error", route, "HTTP error response", f, where);
    if (p.overflowPx > 1) add(p.viewport === "phone" ? "error" : "warn", route, "horizontal overflow", `${p.overflowPx}px; ${p.overflowCulprits.slice(0, 3).join(" ; ")}`, where);
    else if (p.viewport === "phone" && p.overflowCulprits?.length) add("error", route, "element extends past the screen", p.overflowCulprits.slice(0, 3).join(" ; "), where);
    if (p.lang !== "en") add("error", route, "html lang", String(p.lang), where);
    if (!p.hasMain) add("warn", route, "no <main> landmark", "", where);
    if (!p.title) add("error", route, "missing <title>", "", where);
    if (p.h1?.length === 0) add("error", route, "no h1", "", where);
    else if (p.h1?.length > 1) add("warn", route, "more than one h1", p.h1.join(" | "), where);
    for (const s of new Set(p.headingSkips)) add("warn", route, "heading level skipped", s, where);
    for (const k of ["emptyHeadings", "brokenImages", "imagesMissingAlt", "unnamedControls", "unlabeledFields", "offscreenFocusable", "covered", "smallPrimaryTargets", "focusNotVisible"]) {
      for (const item of new Set(p[k] || [])) add("error", route, k, item, where);
    }
    for (const item of new Set(p.smallTargets || [])) add("warn", route, "smallTargets", item, where);
    for (const item of new Set(p.clippedText || [])) add("warn", route, "clippedText", item, where);
    for (const t of p.tables || []) if (!/^(fits|scrolls)$/.test(t.state)) add("error", route, "table on phone", `${t.label}: ${t.state}`, where);
    for (const v of p.axe || []) add(v.impact === "critical" || v.impact === "serious" ? "error" : "warn", route, `axe:${v.id} (${v.impact})`, `${v.help} — ${v.sample[0] ?? ""}`, where);
  }
  for (const p of probeResults) if (!p.ok) add("error", "probe", p.name, p.detail, "probe");

  const list = [...findings.values()].map((f) => ({ ...f, where: [...f.where].sort() }));
  const errors = list.filter((f) => f.level === "error");
  const warns = list.filter((f) => f.level === "warn");
  const dialogs = nativeDialogCalls();

  // ── Report ──
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), axe: !!axeSource, roles: Object.keys(states), routesByRole, notes, unresolved, probes: probeResults, findings: list, nativeDialogs: dialogs, pages: pages.map(({ links, ...rest }) => rest) }, null, 2));

  const md = [];
  const esc = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  md.push(`# Signed-in audit — ${BASE}`, "", `${pages.length} page loads (${Object.keys(states).join(", ")}; 1280x800 and 390x844). axe-core: ${axeSource ? "on" : "not installed"}.`, "");
  for (const n of notes) md.push(`- NOTE: ${n}`);
  md.push("", "## Pages", "", "Cell = HTTP status, then E/W = error and warning findings on that page for that role and viewport; `→` = redirected.", "");
  const count = (p) => {
    const route = patternOf(p.route), where = `${p.role}/${p.viewport}`;
    const mine = list.filter((f) => f.route === route && f.where.includes(where));
    return `${p.status ?? "ERR"}${p.redirected ? "→" : ""} ${mine.filter((f) => f.level === "error").length}E/${mine.filter((f) => f.level === "warn").length}W`;
  };
  for (const [area, roles] of [["Member portal", MEMBER_ROLES], ["Staff admin", STAFF_ROLES]]) {
    const rs = roles.filter((r) => states[r]);
    if (!rs.length) continue;
    md.push(`### ${area}`, "", `| Route | ${rs.flatMap((r) => [`${r} desktop`, `${r} phone`]).join(" | ")} | Tables on phone |`, `| --- | ${rs.flatMap(() => ["---", "---"]).join(" | ")} | --- |`);
    const routes = [...new Set(pages.filter((p) => rs.includes(p.role)).map((p) => patternOf(p.route)))].sort();
    for (const route of routes) {
      const cells = rs.flatMap((r) => ["desktop", "phone"].map((vp) => {
        const p = pages.find((x) => x.role === r && x.viewport === vp && patternOf(x.route) === route);
        return p ? count(p) : "–";
      }));
      const tables = [...new Set(pages.filter((p) => p.viewport === "phone" && patternOf(p.route) === route && rs.includes(p.role)).flatMap((p) => (p.tables || []).map((t) => `${t.cols} col: ${t.state}`)))];
      md.push(`| \`${route}\` | ${cells.join(" | ")} | ${esc(tables.join("; ") || "none")} |`);
    }
    md.push("");
  }
  md.push("## Probes", "", "| Probe | Result | Detail |", "| --- | --- | --- |");
  for (const p of probeResults) md.push(`| ${esc(p.name)} | ${p.ok ? "pass" : "FAIL"} | ${esc(p.detail).slice(0, 300)} |`);
  md.push("", `## Findings (${errors.length} error, ${warns.length} warn)`, "");
  for (const level of ["error", "warn", "info"]) {
    for (const f of list.filter((x) => x.level === level).sort((a, b) => a.route.localeCompare(b.route) || a.what.localeCompare(b.what))) {
      md.push(`- **${f.level}** \`${f.route}\` — ${f.what}${f.detail ? `: ${String(f.detail).slice(0, 420)}` : ""} _(${f.where.length > 6 ? `${f.where.slice(0, 6).join(", ")} +${f.where.length - 6}` : f.where.join(", ")})_`);
    }
  }
  md.push("", "## Native dialogs (window.prompt / confirm / alert)", "", "| File:line | Kind | Code |", "| --- | --- | --- |");
  for (const d of dialogs) md.push(`| \`${d.file}:${d.line}\` | ${d.kind} | \`${esc(d.code).replace(/`/g, "'")}\` |`);
  fs.writeFileSync(path.join(OUT_DIR, "report.md"), md.join("\n") + "\n");

  console.log(`pageLoads=${pages.length} roles=${Object.keys(states).length} probes=${probeResults.filter((p) => p.ok).length}/${probeResults.length} errors=${errors.length} warnings=${warns.length}`);
  console.log(`report: ${path.join(OUT_DIR, "report.md")}`);
  process.exit(errors.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
