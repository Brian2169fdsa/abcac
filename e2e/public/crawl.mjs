#!/usr/bin/env node
/**
 * Public-site crawl. Re-runnable, read-only, no test framework required.
 *
 *   BASE_URL=http://localhost:3100 node e2e/public/crawl.mjs
 *
 * Optional env:
 *   OUT_DIR   where report.json / report.md are written   (default: ./crawl-out)
 *   SHOT_DIR  if set, a full-page screenshot per page+viewport is saved there
 *   MAX_PAGES safety cap on pages crawled                 (default: 200)
 *
 * What it does
 *   1. Seeds from /, /sitemap.xml and a short list of public routes that are
 *      deliberately not in the sitemap, then follows every internal link.
 *   2. Opens each page in Chromium at desktop (1280x800) and phone (390x844)
 *      and records: HTTP status, console errors/warnings, failed requests,
 *      broken images, missing alt, horizontal overflow, empty headings, heading
 *      order, <title>/meta description, broken #anchors, malformed external /
 *      tel: / mailto: links, unlabeled form controls, unnamed buttons/links,
 *      any card-entry field, and (if axe-core is installed) axe violations.
 *   3. Resolves every internal link target without a browser (status + first
 *      redirect) so hand-offs into the portal can be checked.
 *   4. Runs a handful of interaction probes: 404 page, /verify and /directory
 *      with odd input, contact-form validation, mobile menu keyboard use,
 *      skip link.
 *
 * It never follows external links and never submits anything except the
 * contact form (to BASE_URL only), so it is safe against a build that points at
 * a dummy backend. Do not point it at production.
 *
 * Exit code: 1 if any "error"-level finding is present, else 0.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:3100").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR || path.resolve("crawl-out");
const SHOT_DIR = process.env.SHOT_DIR || "";
const MAX_PAGES = Number(process.env.MAX_PAGES || 200);

// Public routes that are intentionally absent from the sitemap.
const EXTRA_SEEDS = [
  "/portal",
  "/login",
  "/signup",
  "/forgot",
  "/privacy",
  "/terms",
  "/code-of-ethics",
  "/checkout/success",
  "/checkout/cancel",
];
// Never opened in the browser crawl: gated areas, APIs, sign-out.
const NO_CRAWL = [/^\/account(\/|$|\?)/, /^\/admin(\/|$|\?)/, /^\/api\//, /^\/logout/, /^\/auth\//, /^\/sign\//, /^\/_next\//];
// Hosts whose request failures are expected when the app runs on dummy env.
const EXPECTED_FAIL_HOSTS = [/\.supabase\.co$/];

const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { ...devices["iPhone 13"] },
};

let axeSource = "";
try {
  axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js", { paths: [process.cwd(), import.meta.dirname] }), "utf8");
} catch {
  /* axe-core is optional */
}

const norm = (href) => {
  try {
    const u = new URL(href, BASE);
    if (u.origin !== new URL(BASE).origin) return null;
    return u.pathname.replace(/(.)\/$/, "$1") + u.search;
  } catch {
    return null;
  }
};
const isAsset = (p) => /\.(pdf|png|jpe?g|svg|webp|ico|xml|txt|docx?|csv|json)(\?|$)/i.test(p);
// Sign-in pages render the same for every ?next=; open each path once and
// check the ?next= variants as link targets (see "Hand-offs" in the report).
const AUTH_VARIANT = /^\/(login|signup|portal|forgot)\?/;
const crawlable = (p) => p && !isAsset(p) && !AUTH_VARIANT.test(p) && !NO_CRAWL.some((re) => re.test(p));

async function seedFromSitemap() {
  try {
    const xml = await (await fetch(`${BASE}/sitemap.xml`)).text();
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => {
      // The sitemap is written with the production origin; map it onto BASE.
      const u = new URL(m[1]);
      return u.pathname.replace(/(.)\/$/, "$1") + u.search;
    });
  } catch {
    return [];
  }
}

/** Runs in the page. Collects everything DOM-level in one pass. */
function collect() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  const accName = (el) =>
    (
      el.getAttribute("aria-label") ||
      (el.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .map((id) => (id && document.getElementById(id) ? text(document.getElementById(id)) : ""))
        .join(" ") ||
      text(el) ||
      [...el.querySelectorAll("img[alt]")].map((i) => i.alt).join(" ") ||
      el.getAttribute("title") ||
      (el.tagName === "INPUT" ? el.value : "") ||
      ""
    ).trim();

  const doc = document.documentElement;
  const out = {
    title: document.title,
    description: document.querySelector('meta[name="description"]')?.content ?? null,
    canonical: document.querySelector('link[rel="canonical"]')?.href ?? null,
    robots: document.querySelector('meta[name="robots"]')?.content ?? null,
    lang: doc.getAttribute("lang"),
    overflowPx: Math.max(0, doc.scrollWidth - doc.clientWidth),
    overflowCulprits: [],
    h1: [...document.querySelectorAll("h1")].map(text),
    emptyHeadings: [],
    headingSkips: [],
    brokenImages: [],
    upscaledImages: [],
    imagesMissingAlt: [],
    links: [],
    brokenAnchors: [],
    badExternal: [],
    badTel: [],
    badMailto: [],
    placeholderLinks: [],
    unnamedControls: [],
    unlabeledFields: [],
    cardFields: [],
    hasMain: !!document.querySelector("main"),
    skipLink: null,
    rawErrorText: null,
  };

  if (out.overflowPx > 1) {
    const vw = doc.clientWidth;
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width <= vw * 3) {
        // Skip elements clipped by an ancestor that hides its overflow.
        let clipped = false;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const o = getComputedStyle(p).overflowX;
          if (o !== "visible" && p.getBoundingClientRect().right <= vw + 1) {
            clipped = true;
            break;
          }
        }
        if (!clipped) {
          out.overflowCulprits.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} right=${Math.round(r.right)}`);
          if (out.overflowCulprits.length >= 5) break;
        }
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
    const src = img.currentSrc || img.src;
    // A lazy image inside a display:none parent never loads; that is not broken.
    const rendered = img.getClientRects().length > 0;
    if (src && rendered && (!img.complete || img.naturalWidth === 0)) out.brokenImages.push(src);
    // Upscaled bitmap: drawn more than 1.5x wider than the file actually is.
    if (rendered && img.naturalWidth > 0 && !/\.svg(\?|$)/.test(src) && img.getBoundingClientRect().width > img.naturalWidth * 1.5)
      out.upscaledImages.push(`${src.replace(location.origin, "")} drawn ${Math.round(img.getBoundingClientRect().width)}px wide from a ${img.naturalWidth}px image`);
    if (!img.hasAttribute("alt")) out.imagesMissingAlt.push(src);
  }

  const ids = new Set([...document.querySelectorAll("[id]")].map((e) => e.id));
  for (const a of document.querySelectorAll("a")) {
    const raw = a.getAttribute("href");
    const label = accName(a).slice(0, 80);
    if (raw === null) continue;
    if (visible(a) && !label) out.unnamedControls.push(`a[href="${raw}"]`);
    if (raw === "" || raw === "#" || /^javascript:/i.test(raw)) {
      out.placeholderLinks.push(`${raw || "(empty)"} "${label}"`);
      continue;
    }
    if (raw.startsWith("#")) {
      if (!ids.has(decodeURIComponent(raw.slice(1)))) out.brokenAnchors.push(raw);
      continue;
    }
    if (/^tel:/i.test(raw)) {
      const digits = raw.slice(4).replace(/[^\d]/g, "");
      if (!/^tel:\+?[\d\-().]+$/i.test(raw) || digits.length < 10 || digits.length > 15) out.badTel.push(raw);
      // The visible number should be the number that is dialled.
      const shown = label.replace(/[^\d]/g, "");
      if (shown.length >= 10 && !digits.endsWith(shown.slice(-10))) out.badTel.push(`${raw} shows "${label}"`);
      continue;
    }
    if (/^mailto:/i.test(raw)) {
      const addr = raw.slice(7).split("?")[0];
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(addr)) out.badMailto.push(raw);
      if (/@/.test(label) && !label.toLowerCase().includes(addr.toLowerCase())) out.badMailto.push(`${raw} shows "${label}"`);
      continue;
    }
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      out.badExternal.push(`unparseable: ${raw}`);
      continue;
    }
    if (u.origin === location.origin) {
      out.links.push({ href: u.pathname + u.search + u.hash, label, target: a.target || "" });
      if (u.pathname === location.pathname && u.hash && !ids.has(decodeURIComponent(u.hash.slice(1)))) out.brokenAnchors.push(raw);
    } else {
      const problems = [];
      if (u.protocol === "http:") problems.push("http://");
      if (!/^https?:$/.test(u.protocol)) problems.push(`scheme ${u.protocol}`);
      if (/(^|\.)example\.(com|org|net)$/.test(u.hostname) || /localhost|127\.0\.0\.1/.test(u.hostname)) problems.push("placeholder host");
      if (!u.hostname.includes(".")) problems.push("no TLD");
      if (/\s/.test(raw)) problems.push("whitespace in URL");
      if (a.target === "_blank" && !/noopener|noreferrer/.test(a.rel)) problems.push("target=_blank without rel=noopener");
      if (problems.length) out.badExternal.push(`${raw} (${problems.join(", ")})`);
      out.links.push({ href: u.href, label, external: true });
    }
  }

  for (const b of document.querySelectorAll("button, [role=button], summary")) {
    if (visible(b) && !accName(b)) out.unnamedControls.push(b.outerHTML.slice(0, 120));
  }
  for (const f of document.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea")) {
    if (!visible(f)) continue;
    const labelled =
      f.getAttribute("aria-label") ||
      f.getAttribute("aria-labelledby") ||
      f.closest("label") ||
      (f.id && document.querySelector(`label[for="${CSS.escape(f.id)}"]`)) ||
      f.getAttribute("title");
    if (!labelled) out.unlabeledFields.push(f.outerHTML.slice(0, 140));
    const sig = `${f.getAttribute("autocomplete") || ""} ${f.name || ""} ${f.id || ""} ${f.getAttribute("placeholder") || ""}`.toLowerCase();
    if (/cc-(number|exp|csc|name)|card[-_ ]?number|cardnumber|cvc|cvv|\bexpiry\b/.test(sig)) out.cardFields.push(f.outerHTML.slice(0, 140));
  }
  for (const fr of document.querySelectorAll("iframe")) {
    if (/stripe|paypal|square|braintree|authorize\.net/i.test(fr.src)) out.cardFields.push(`iframe ${fr.src}`);
  }

  const skip = document.querySelector('a[href="#main"], a[href="#content"], a[href="#main-content"]');
  if (skip) out.skipLink = { href: skip.getAttribute("href"), targetExists: ids.has(skip.getAttribute("href").slice(1)) };

  const body = document.body.innerText;
  const raw = body.match(/(TypeError|ReferenceError|Unhandled Runtime Error|Application error: a (client|server)-side exception|fetch failed|ENOTFOUND|ECONNREFUSED|PGRST\d+|Internal Server Error|\bundefined\b|\[object Object\]|\bNaN\b)/);
  if (raw) out.rawErrorText = body.slice(Math.max(0, raw.index - 60), raw.index + 100).replace(/\s+/g, " ");
  return out;
}

async function visit(context, route, vpName) {
  const page = await context.newPage();
  const rec = { route, viewport: vpName, status: null, finalUrl: null, console: [], failedRequests: [], expectedFailures: [], badResponses: [] };
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") rec.console.push(`[${m.type()}] ${m.text().slice(0, 300)}`);
  });
  page.on("pageerror", (e) => rec.console.push(`[pageerror] ${String(e).slice(0, 300)}`));
  page.on("requestfailed", (r) => {
    const u = new URL(r.url());
    const line = `${r.method()} ${u.origin}${u.pathname} (${r.failure()?.errorText})`;
    if (EXPECTED_FAIL_HOSTS.some((re) => re.test(u.hostname))) rec.expectedFailures.push(line);
    else if (!/ERR_ABORTED/.test(line)) rec.failedRequests.push(line);
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && r.url() !== `${BASE}${route}`) {
      const line = `${r.status()} ${u.origin === BASE ? "" : u.origin}${u.pathname}`;
      if (EXPECTED_FAIL_HOSTS.some((re) => re.test(u.hostname))) rec.expectedFailures.push(line);
      else rec.badResponses.push(line);
    }
  });
  try {
    const resp = await page.goto(`${BASE}${route}`, { waitUntil: "networkidle", timeout: 45000 });
    rec.status = resp?.status() ?? null;
    rec.finalUrl = norm(page.url());
    // Scroll through the page so lazy images load and reveal-on-scroll runs.
    await page.evaluate(async () => {
      const step = window.innerHeight;
      for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 80));
      }
      // Lazy images start loading as they scroll into view; give each one a
      // chance to finish (or fail) so "broken" really means broken.
      // A lazy image can be skipped by a fast scroll, so bring each
      // unfinished one into view before waiting on it.
      for (const img of document.images) {
        if (img.complete || img.getClientRects().length === 0) continue;
        img.scrollIntoView({ block: "center" });
        await new Promise((r) => {
          img.addEventListener("load", r, { once: true });
          img.addEventListener("error", r, { once: true });
          setTimeout(r, 8000);
        });
      }
      window.scrollTo(0, 0);
    });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    Object.assign(rec, await page.evaluate(collect));
    if (axeSource) {
      await page.addScriptTag({ content: axeSource });
      const res = await page.evaluate(() =>
        // eslint-disable-next-line no-undef
        // Decorative aria-hidden text (large watermark numerals) is not content.
        axe.run({ exclude: [['[aria-hidden="true"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }),
      );
      rec.axe = res.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        count: v.nodes.length,
        sample: v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} :: ${(n.any[0]?.message || n.failureSummary || "").slice(0, 160)}`),
      }));
    }
    if (SHOT_DIR) {
      const name = (route === "/" ? "home" : route.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "_")).slice(0, 80);
      await page.screenshot({ path: path.join(SHOT_DIR, `${name}.${vpName}.png`), fullPage: true }).catch(() => {});
    }
  } catch (e) {
    rec.error = String(e).slice(0, 300);
  }
  await page.close();
  return rec;
}

/** Status + first redirect hop for an internal path, without a browser. */
async function resolveLink(p) {
  try {
    const r = await fetch(`${BASE}${p.split("#")[0]}`, { redirect: "manual" });
    const loc = r.headers.get("location");
    return { status: r.status, location: loc ? norm(loc) ?? loc : null };
  } catch (e) {
    return { status: 0, location: null, error: String(e).slice(0, 120) };
  }
}

async function probes(browser) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail });
  const desktop = await browser.newContext(VIEWPORTS.desktop);
  const phone = await browser.newContext(VIEWPORTS.phone);
  const bodyText = async (page) => (await page.locator("body").innerText()).replace(/\s+/g, " ");
  const looksRaw = (t) => /(TypeError|ReferenceError|Application error|fetch failed|ENOTFOUND|PGRST\d+|Internal Server Error|\[object Object\])/.test(t);

  // 404
  {
    const page = await desktop.newPage();
    const r = await page.goto(`${BASE}/this-route-does-not-exist-xyz`, { waitUntil: "networkidle" });
    const t = await bodyText(page);
    const home = await page.locator('a[href="/"]').count();
    add("404 page: status 404, friendly copy, link home", r.status() === 404 && !looksRaw(t) && home > 0, `status=${r.status()} title="${await page.title()}" h1="${await page.locator("h1").first().innerText().catch(() => "")}"`);
    await page.close();
  }
  // Old/removed routes
  for (const [from, expect] of [
    ["/portal/index.html", [404]],
    ["/portal/admin", [308, 307]],
    ["/portal/admin.html", [404, 308, 307]],
    ["/contact-us", [308]],
    ["/newpage", [308]],
    ["/product/printed-certificate-copy", [308]],
    ["/home", [308]],
    ["/choose-your-cert-path", [308]],
    ["/initial-or-renewal-of-cert", [308]],
    ["/board-application", [200]],
  ]) {
    const r = await resolveLink(from);
    add(`legacy route ${from}`, expect.includes(r.status), `status=${r.status}${r.location ? ` -> ${r.location}` : ""}`);
  }
  // /verify with odd input
  for (const q of ["", "?cert=", "?cert=%27%3B%20DROP%20TABLE--", "?cert=%3Cscript%3Ealert(1)%3C%2Fscript%3E", "?cert=" + "9".repeat(400), "?cert=CAC-0001&type=NOPE", "?q=%F0%9F%98%80"]) {
    const page = await desktop.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("dialog", (d) => {
      errs.push("dialog opened (XSS?)");
      d.dismiss();
    });
    const r = await page.goto(`${BASE}/verify${q}`, { waitUntil: "networkidle" }).catch((e) => ({ status: () => `ERR ${e}` }));
    const t = await bodyText(page).catch(() => "");
    add(`/verify${q.slice(0, 50)}`, r.status() === 200 && !looksRaw(t) && errs.length === 0, `status=${r.status()} ${errs.join("; ")} :: ${t.match(/(temporarily unavailable|Too many lookups|No publicly listed[^.]*|Enter more of the name|Confirm a credential in seconds)/i)?.[0] ?? ""}`);
    await page.close();
  }
  // /verify form: empty submit
  {
    const page = await desktop.newPage();
    await page.goto(`${BASE}/verify`, { waitUntil: "networkidle" });
    const form = page.locator("main form").first();
    if (await form.count()) {
      await form.locator('button[type="submit"], button:not([type])').first().click().catch(() => {});
      await page.waitForTimeout(600);
      const invalid = await page.evaluate(() => !!document.querySelector("main form :invalid"));
      const t = await bodyText(page);
      add("/verify empty submit is blocked or explained", (invalid || /enter|required|please/i.test(t)) && !looksRaw(t), `nativeInvalid=${invalid} url=${page.url().replace(BASE, "")}`);
    } else add("/verify has a form", false, "no form found in <main>");
    await page.close();
  }
  // /directory odd input
  for (const q of ["", "?q=%27%20OR%201%3D1--", "?q=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E", "?q=" + "a".repeat(500), "?page=-1", "?page=abc", "?page=999999", "?type=NOPE&city=%25%25%25", "?q=%2C%28%29%2A"]) {
    const page = await desktop.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("dialog", (d) => {
      errs.push("dialog opened (XSS?)");
      d.dismiss();
    });
    const r = await page.goto(`${BASE}/directory${q}`, { waitUntil: "networkidle" }).catch((e) => ({ status: () => `ERR ${e}` }));
    const t = await bodyText(page).catch(() => "");
    add(`/directory${q.slice(0, 50)}`, r.status() === 200 && !looksRaw(t) && errs.length === 0, `status=${r.status()} ${errs.join("; ")} :: ${t.match(/(temporarily unavailable|Too many requests|No counselors match[^.]*|Showing [^.]*)/i)?.[0] ?? ""}`);
    await page.close();
  }
  // Sign-in gateway must not carry an off-site return path.
  for (const gate of ["/portal", "/login", "/signup"]) {
    for (const bad of ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "javascript:alert(1)"]) {
      const page = await desktop.newPage();
      await page.goto(`${BASE}${gate}?next=${encodeURIComponent(bad)}`, { waitUntil: "networkidle" });
      const leaked = await page.evaluate(() => [...document.querySelectorAll("a[href], form[action]")].map((e) => e.getAttribute("href") || e.getAttribute("action")).filter((h) => /evil|javascript:/i.test(decodeURIComponent(h))));
      add(`${gate}?next=${bad} is not carried into any link`, leaked.length === 0, leaked.join(" ").slice(0, 200));
      await page.close();
    }
  }
  // Contact form
  {
    const page = await desktop.newPage();
    const posts = [];
    page.on("request", (r) => r.method() === "POST" && posts.push(r.url().replace(BASE, "")));
    await page.goto(`${BASE}/contact`, { waitUntil: "networkidle" });
    const form = page.locator("main form").first();
    const submit = form.locator('button[type="submit"]').first();
    await submit.click();
    await page.waitForTimeout(400);
    const invalidEmpty = await page.evaluate(() => [...document.querySelectorAll("main form :invalid")].map((e) => e.name || e.id));
    add("contact: empty submit blocked, nothing POSTed", invalidEmpty.length > 0 && posts.length === 0, `invalid=[${invalidEmpty}] posts=${posts.length}`);
    await form.locator('input[name="name"]').fill("Crawl Test");
    await form.locator('input[type="email"]').fill("not-an-email");
    await form.locator("textarea").fill("Automated public-site crawl. Please ignore.");
    await submit.click();
    await page.waitForTimeout(400);
    const invalidEmail = await page.evaluate(() => !!document.querySelector('main form input[type="email"]:invalid'));
    add("contact: bad email blocked, nothing POSTed", invalidEmail && posts.length === 0, `emailInvalid=${invalidEmail} posts=${posts.length}`);
    await form.locator('input[type="email"]').fill("crawl-test@abcac.invalid");
    await submit.click();
    await page.waitForTimeout(4000);
    const t = await bodyText(page);
    const msg = await page.locator("main form [role=alert], main form [role=status], main [role=alert], main [role=status]").allInnerTexts().catch(() => []);
    add("contact: valid submit shows a sane message (success, or a plain-language failure on a dummy backend)", !looksRaw(t) && msg.join("").trim().length > 0, `posts=${posts.join(",")} message="${msg.join(" | ").replace(/\s+/g, " ").slice(0, 200)}"`);
    await page.close();
  }
  // Skip link
  {
    const page = await desktop.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.keyboard.press("Tab");
    const first = await page.evaluate(() => {
      const a = document.activeElement;
      const r = a.getBoundingClientRect();
      return { text: a.textContent.trim(), href: a.getAttribute("href"), onScreen: r.width > 1 && r.height > 1 && r.left >= 0 && r.top >= 0 };
    });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    await page.keyboard.press("Tab");
    const inMain = await page.evaluate(() => !!document.activeElement.closest("main"));
    add("skip link: first Tab stop, visible on focus, moves focus into <main>", /skip/i.test(first.text) && first.onScreen && inMain, JSON.stringify({ ...first, nextFocusInMain: inMain }));
    await page.close();
  }
  // Focus-visible on a primary CTA + its contrast
  {
    const page = await desktop.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    const res = await page.evaluate(() => {
      const lum = (c) => {
        const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => {
          v = Number(v) / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const a = document.querySelector('header a[href="/account"]');
      const s = getComputedStyle(a);
      const l1 = lum(s.color), l2 = lum(s.backgroundColor);
      return { color: s.color, bg: s.backgroundColor, ratio: Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2)) };
    });
    add("primary button (header Member Portal) contrast >= 4.5:1", res.ratio >= 4.5, JSON.stringify(res));
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(() => {
      const a = document.activeElement;
      const s = getComputedStyle(a);
      return { el: `${a.tagName} ${a.textContent.trim().slice(0, 30)}`, outline: `${s.outlineStyle} ${s.outlineWidth}`, shadow: s.boxShadow.slice(0, 60) };
    });
    add("keyboard focus is visible (outline or ring)", (ring.outline !== "none 0px" && !/^none/.test(ring.outline)) || ring.shadow !== "none", JSON.stringify(ring));
    await page.close();
  }
  // Mobile menu by keyboard
  {
    const page = await phone.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    const toggle = page.locator('header button[aria-label="Open menu"]');
    await toggle.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const dialog = page.locator('[role="dialog"]');
    const isDialog = (await dialog.count()) > 0;
    const state = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return {
        modal: d?.getAttribute("aria-modal"),
        label: d?.getAttribute("aria-label") || d?.getAttribute("aria-labelledby"),
        focusInside: !!(d && d.contains(document.activeElement)),
        links: d ? d.querySelectorAll("a").length : 0,
      };
    });
    add("mobile menu: opens with Enter as a labelled modal dialog and takes focus", isDialog && state.modal === "true" && !!state.label && state.focusInside, JSON.stringify(state));
    // Tab many times: focus must stay inside the drawer.
    let escaped = false;
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      if (!(await page.evaluate(() => !!document.activeElement.closest('[role="dialog"]')))) {
        escaped = true;
        break;
      }
    }
    add("mobile menu: Tab stays inside the open drawer", isDialog && !escaped, `escaped=${escaped}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ open: !!document.querySelector('[role="dialog"]'), focus: document.activeElement.getAttribute("aria-label") }));
    add("mobile menu: Escape closes it and returns focus to the menu button", !after.open && after.focus === "Open menu", JSON.stringify(after));
    // Open again, expand a group, follow a link.
    await toggle.click();
    const groupBtn = page.locator('[role="dialog"] button[aria-controls]').nth(1);
    if (await groupBtn.count()) {
      await groupBtn.focus();
      await page.keyboard.press("Enter");
      const expanded = await groupBtn.getAttribute("aria-expanded");
      const link = page.locator('[role="dialog"] a[href="/testing"]');
      const vis = await link.isVisible().catch(() => false);
      if (vis) {
        await link.focus();
        await page.keyboard.press("Enter");
        await page.waitForURL("**/testing", { timeout: 10000 }).catch(() => {});
      }
      await page.waitForTimeout(300);
      const closed = (await page.locator('[role="dialog"]').count()) === 0;
      add("mobile menu: group expands by keyboard, link navigates, drawer closes", expanded === "true" && vis && page.url().endsWith("/testing") && closed, `expanded=${expanded} linkVisible=${vis} url=${page.url().replace(BASE, "")} closed=${closed}`);
    } else add("mobile menu: group expands by keyboard", false, "no group buttons found in dialog");
    await page.close();
  }
  await desktop.close();
  await phone.close();
  return out;
}

async function main() {
  const browser = await chromium.launch();
  const queue = [...new Set(["/", ...(await seedFromSitemap()), ...EXTRA_SEEDS])];
  const seen = new Set(queue);
  const pages = [];
  const linkSources = new Map(); // internal target -> Set(source routes)
  const linkLabels = new Map(); // internal target -> Set(labels)
  const contexts = {};
  for (const [name, opts] of Object.entries(VIEWPORTS)) contexts[name] = await browser.newContext(opts);

  while (queue.length && pages.length / 2 < MAX_PAGES) {
    const batch = queue.splice(0, 4);
    const results = await Promise.all(batch.flatMap((route) => Object.keys(VIEWPORTS).map((vp) => visit(contexts[vp], route, vp))));
    for (const rec of results) {
      pages.push(rec);
      for (const l of rec.links || []) {
        if (l.external) continue;
        const target = l.href;
        if (!linkSources.has(target)) linkSources.set(target, new Set());
        linkSources.get(target).add(rec.route);
        if (!linkLabels.has(target)) linkLabels.set(target, new Set());
        if (l.label) linkLabels.get(target).add(l.label);
        const p = norm(target.split("#")[0]);
        if (crawlable(p) && !seen.has(p)) {
          seen.add(p);
          queue.push(p);
        }
      }
    }
    process.stderr.write(`crawled ${pages.length / 2} pages, ${queue.length} queued\r`);
  }
  process.stderr.write("\n");

  // Resolve every internal link target (assets and gated routes included).
  const linkChecks = [];
  const targets = [...linkSources.keys()].sort();
  const pageIds = new Map(); // route -> Set(ids), fetched lazily for cross-page anchors
  for (const t of targets) {
    const r = await resolveLink(t);
    const rec = { target: t, ...r, from: [...linkSources.get(t)].slice(0, 6), fromCount: linkSources.get(t).size, labels: [...linkLabels.get(t)].slice(0, 5) };
    const [p, hash] = t.split("#");
    if (hash && r.status === 200 && !isAsset(p)) {
      if (!pageIds.has(p)) {
        const html = await (await fetch(`${BASE}${p}`)).text();
        pageIds.set(p, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
      }
      rec.anchorExists = pageIds.get(p).has(decodeURIComponent(hash));
    }
    linkChecks.push(rec);
  }

  const probeResults = await probes(browser);
  await browser.close();

  // ── Findings ──
  const findings = [];
  const add = (level, route, what, detail) => findings.push({ level, route, what, detail });
  const byRoute = new Map();
  for (const p of pages) {
    if (!byRoute.has(p.route)) byRoute.set(p.route, {});
    byRoute.get(p.route)[p.viewport] = p;
  }
  for (const [route, vps] of byRoute) {
    const d = vps.desktop, m = vps.phone;
    for (const p of [d, m]) {
      const tag = `${route} [${p.viewport}]`;
      if (p.error) add("error", tag, "page failed to load", p.error);
      if (p.status !== 200) add("error", tag, "HTTP status", String(p.status));
      if (p.rawErrorText) add("error", tag, "raw error text visible", p.rawErrorText);
      if (p.cardFields?.length) add("error", tag, "card-entry field on public site", p.cardFields.join(" | "));
      for (const c of new Set(p.console)) add(/pageerror|\[error\]/.test(c) ? "error" : "warn", tag, "console", c);
      for (const f of new Set(p.failedRequests)) add("error", tag, "request failed", f);
      for (const f of new Set(p.badResponses)) add("error", tag, "HTTP error response", f);
    }
    if (m.overflowPx > 1) add("error", `${route} [phone]`, "horizontal overflow", `${m.overflowPx}px; ${m.overflowCulprits.join(" ; ")}`);
    if (d.overflowPx > 1) add("warn", `${route} [desktop]`, "horizontal overflow", `${d.overflowPx}px; ${d.overflowCulprits.join(" ; ")}`);
    if (!d.title) add("error", route, "missing <title>", "");
    if (!d.description) add("warn", route, "missing meta description", "");
    if (d.lang !== "en") add("error", route, "html lang", String(d.lang));
    if (d.h1?.length !== 1) add("warn", route, "h1 count", `${d.h1?.length}: ${d.h1?.join(" | ")}`);
    if (!d.hasMain) add("warn", route, "no <main> landmark", "");
    for (const k of ["emptyHeadings", "upscaledImages", "brokenImages", "imagesMissingAlt", "brokenAnchors", "badExternal", "badTel", "badMailto", "placeholderLinks", "unnamedControls", "unlabeledFields"]) {
      const all = [...new Set([...(d[k] || []), ...(m[k] || [])])];
      if (all.length) add(["brokenImages", "brokenAnchors", "badTel", "badMailto", "placeholderLinks"].includes(k) ? "error" : "warn", route, k, all.slice(0, 8).join(" | "));
    }
    const skips = [...new Set([...(d.headingSkips || []), ...(m.headingSkips || [])])];
    if (skips.length) add("warn", route, "heading order", skips.slice(0, 6).join(" | "));
    const axe = new Map();
    for (const p of [d, m]) for (const v of p.axe || []) axe.set(v.id, { ...v, viewport: axe.has(v.id) ? "both" : p.viewport });
    for (const v of axe.values()) add(v.impact === "critical" || v.impact === "serious" ? "error" : "warn", route, `axe:${v.id} (${v.impact}, ${v.count} node(s), ${v.viewport})`, `${v.help} — ${v.sample[0] ?? ""}`);
  }
  // Duplicate titles / descriptions (canonical desktop pass)
  for (const key of ["title", "description"]) {
    const groups = new Map();
    for (const [route, vps] of byRoute) {
      const v = vps.desktop[key];
      if (!v) continue;
      if (!groups.has(v)) groups.set(v, []);
      groups.get(v).push(route);
    }
    for (const [v, routes] of groups) if (routes.length > 1) add("warn", routes.join(", "), `duplicate ${key}`, v.slice(0, 120));
  }
  for (const l of linkChecks) {
    if (l.status === 404 || l.status === 0 || l.status >= 500) add("error", l.from.join(", "), "internal link target broken", `${l.target} -> ${l.status}`);
    if (l.anchorExists === false) add("error", l.from.join(", "), "cross-page anchor missing", l.target);
  }
  for (const p of probeResults) if (!p.ok) add("error", "probe", p.name, p.detail);

  // ── Report ──
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const handoffs = linkChecks.filter((l) => /^\/(account|admin|login|signup|portal|forgot|logout)/.test(l.target));
  const supabasePages = [...byRoute].filter(([, v]) => v.desktop.expectedFailures?.length || v.phone.expectedFailures?.length).map(([r]) => r);
  const report = { base: BASE, generatedAt: new Date().toISOString(), axe: !!axeSource, pageCount: byRoute.size, pages, linkChecks, handoffs, probes: probeResults, findings, clientSideSupabasePages: supabasePages };
  fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));

  const md = [];
  md.push(`# Public-site crawl — ${BASE}`, "", `${byRoute.size} pages x 2 viewports. axe-core: ${axeSource ? "on" : "not installed"}.`, "");
  md.push("## Pages", "", "| Route | Status | Title | Meta description | h1 | Phone overflow | Console (d/p) | axe (d/p) |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const [route, v] of [...byRoute].sort()) {
    const d = v.desktop, m = v.phone;
    md.push(`| \`${route}\` | ${d.status}${m.status !== d.status ? `/${m.status}` : ""} | ${(d.title || "MISSING").replace(/\|/g, "\\|")} | ${d.description ? `${d.description.length} chars` : "MISSING"} | ${d.h1?.length ?? "?"} | ${m.overflowPx > 1 ? `${m.overflowPx}px` : "none"} | ${d.console.length}/${m.console.length} | ${d.axe ? `${d.axe.length}/${m.axe?.length ?? "?"}` : "n/a"} |`);
  }
  md.push("", "## Hand-offs into the portal / sign-in", "", "| Link target | Status | Redirects to | Link text | Linked from |", "| --- | --- | --- | --- | --- |");
  for (const h of handoffs) md.push(`| \`${h.target}\` | ${h.status} | ${h.location ? `\`${h.location}\`` : ""} | ${h.labels.join("; ").replace(/\|/g, "\\|")} | ${h.from.join(", ")}${h.fromCount > h.from.length ? ` (+${h.fromCount - h.from.length})` : ""} |`);
  md.push("", "## Probes", "", "| Probe | Result | Detail |", "| --- | --- | --- |");
  for (const p of probeResults) md.push(`| ${p.name.replace(/\|/g, "\\|")} | ${p.ok ? "pass" : "FAIL"} | ${String(p.detail).replace(/\|/g, "\\|").slice(0, 260)} |`);
  md.push("", `## Findings (${findings.filter((f) => f.level === "error").length} error, ${findings.filter((f) => f.level === "warn").length} warn)`, "");
  for (const f of findings) md.push(`- **${f.level}** \`${f.route}\` — ${f.what}${f.detail ? `: ${String(f.detail).slice(0, 400)}` : ""}`);
  fs.writeFileSync(path.join(OUT_DIR, "report.md"), md.join("\n") + "\n");

  const errors = findings.filter((f) => f.level === "error").length;
  console.log(`pages=${byRoute.size} internalLinkTargets=${linkChecks.length} probes=${probeResults.filter((p) => p.ok).length}/${probeResults.length} errors=${errors} warnings=${findings.length - errors}`);
  console.log(`report: ${path.join(OUT_DIR, "report.md")}`);
  process.exit(errors ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
