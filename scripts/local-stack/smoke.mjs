#!/usr/bin/env node
/**
 * Smoke test of the app against the LOCAL stack (run after up.sh, the seed, and dev.sh).
 *
 *   node scripts/local-stack/smoke.mjs
 *
 * Signs in as seeded accounts in a real browser, walks the portal and admin pages, signs a new
 * person up through the form, and follows the confirmation / reset emails out of the mail catcher.
 * Prints PASS / FAIL per check and exits non-zero when anything failed. Local addresses only.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch { ({ chromium } = require("/opt/node-tools/node_modules/playwright")); }

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const env = {};
for (const line of readFileSync(resolve(root, ".env.test.local"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2];
}
const BASE = process.env.E2E_BASE_URL || "http://localhost:3000";
const MAILPIT = process.env.MAILPIT_URL || "http://127.0.0.1:54324";
const PASSWORD = process.env.E2E_PASSWORD || "Test-Passw0rd!";
for (const u of [BASE, env.NEXT_PUBLIC_SUPABASE_URL, MAILPIT]) {
  if (!["localhost", "127.0.0.1"].includes(new URL(u).hostname)) { console.error(`Refusing: ${u} is not local.`); process.exit(2); }
}
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
async function session() {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message.split("\n")[0]}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url().replace(BASE, "")}`); });
  return { context, page, problems };
}
async function signIn(page, email, next = "/account", password = PASSWORD) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 }).catch(() => {});
  await page.waitForLoadState("networkidle").catch(() => {});
}
/** Visit each path; a page fails on a 5xx, an error boundary, a redirect away, or a browser error. */
async function walk(label, s, paths) {
  for (const p of paths) {
    s.problems.length = 0;
    let status = 0, text = "";
    try {
      const res = await s.page.goto(p, { waitUntil: "networkidle", timeout: 90_000 });
      status = res?.status() ?? 0;
      text = await s.page.locator("body").innerText();
    } catch (e) { s.problems.push(`navigation: ${e.message.split("\n")[0]}`); }
    const landed = new URL(s.page.url()).pathname;
    const boundary = /something went wrong|critical error|application error|we hit a problem/i.test(text);
    const ok = status > 0 && status < 400 && landed === p.split("?")[0] && !boundary && s.problems.length === 0;
    const bits = [];
    if (status >= 400 || status === 0) bits.push(`status ${status}`);
    if (landed !== p.split("?")[0]) bits.push(`landed on ${landed}`);
    if (boundary) bits.push("error boundary shown");
    bits.push(...s.problems.slice(0, 3));
    check(`${label} ${p}`, ok, bits.join("; "));
  }
}
async function mailLink(to, pattern, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent("to:" + to)}&limit=1`)).json();
    if (list.messages?.length) {
      const full = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json();
      const link = ((full.HTML || "") + " " + (full.Text || "")).replace(/&amp;/g, "&").match(/https?:\/\/[^\s"'<>)]+/g)?.find((l) => pattern.test(l));
      if (link) return { link, subject: full.Subject };
    }
    await sleep(500);
  }
  return null;
}

// ── 1. Signed-out gates ─────────────────────────────────────────────────────────────────
{
  const s = await session();
  await s.page.goto("/account");
  check("signed-out /account goes to /portal", new URL(s.page.url()).pathname === "/portal", s.page.url());
  await s.page.goto("/admin");
  check("signed-out /admin goes to /login", new URL(s.page.url()).pathname === "/login", s.page.url());
  await s.context.close();
}

// ── 2. Member (active holder) ───────────────────────────────────────────────────────────
{
  const s = await session();
  await signIn(s.page, "holder@test.local");
  check("holder signs in and lands on /account", new URL(s.page.url()).pathname === "/account", s.page.url());
  const home = await s.page.locator("body").innerText();
  check("holder dashboard greets by seeded name", /Harper/.test(home));
  check("holder dashboard shows the seeded credential", /CADAC/.test(home));
  await walk("holder", s, [
    "/account", "/account/certifications", "/account/ceus", "/account/invoices", "/account/payments", "/account/messages",
    "/account/documents", "/account/profile", "/account/settings", "/account/renewals", "/account/certification", "/account/requests",
    "/account/applications", "/account/testing", "/account/notifications", "/account/activity",
    "/account/experience", "/account/certification-sync",
  ]);
  await s.page.goto("/account/certifications"); const certs = await s.page.locator("body").innerText();
  check("holder sees seeded certificate number", certs.includes("E2E-CADAC-0001"));
  await s.page.goto("/account/ceus"); const ceus = await s.page.locator("body").innerText();
  check("holder sees seeded CEUs (approved + pending)", ceus.includes("Motivational Interviewing Intensive") && ceus.includes("Trauma-Informed Care"));
  await s.page.goto("/account/invoices"); const inv = await s.page.locator("body").innerText();
  check("holder sees seeded unpaid invoice", inv.includes("INV-E2E-0001"));
  check("payments are switched off (no Stripe pay path)", !/pay now/i.test(inv) || /opens shortly|check or money order/i.test(inv));
  for (const legacy of ["/account/renew", "/account/apply", "/account/forms"]) {
    await s.page.goto(legacy);
    // These pages redirect after the layout has started streaming, so the browser follows a moment later.
    await s.page.waitForURL((u) => u.pathname === "/account/certification", { timeout: 15_000 }).catch(() => {});
    check(`retired page ${legacy} forwards to the Certification hub`, new URL(s.page.url()).pathname === "/account/certification", s.page.url());
  }
  await s.page.goto("/admin");
  check("member cannot reach /admin (sent to /account)", new URL(s.page.url()).pathname === "/account", s.page.url());
  const api = await s.context.request.get("/api/admin/does-not-exist").catch(() => null);
  check("member /api/admin/* is not served", !api || api.status() >= 400, api ? `status ${api.status()}` : "");

  // Storage through the real storage service, as the signed-in member (RLS on storage.objects).
  const cookies = await s.context.cookies();
  const raw = cookies.filter((c) => c.name.includes("-auth-token")).sort((a, b) => a.name.localeCompare(b.name)).map((c) => c.value).join("");
  let token = "";
  try { token = JSON.parse(raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64").toString() : decodeURIComponent(raw)).access_token; } catch { /* reported below */ }
  if (token) {
    const me = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
    const uid = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub;
    const pdf = new Blob(["%PDF-1.4\n% smoke\n"], { type: "application/pdf" });
    const own = await me.storage.from("member-documents").upload(`${uid}/smoke-${Date.now()}.pdf`, pdf);
    check("storage: member uploads into own folder", !own.error, own.error?.message);
    const other = await me.storage.from("member-documents").upload(`00000000-0000-0000-0000-000000000000/smoke-${Date.now()}.pdf`, pdf);
    check("storage: member cannot upload into another folder", !!other.error, other.error ? "" : "upload was accepted");
    if (own.data) { const signed = await me.storage.from("member-documents").createSignedUrl(own.data.path, 60); check("storage: member gets a signed URL for own file", !signed.error, signed.error?.message); }
  } else check("storage: could not read the session cookie to test uploads", false);
  await s.context.close();
}

// ── 3. Other member states ──────────────────────────────────────────────────────────────
for (const [email, paths] of [
  ["applicant@test.local", ["/account", "/account/certification", "/account/certifications", "/account/testing"]],
  ["candidate@test.local", ["/account", "/account/testing", "/account/invoices"]],
  ["expired@test.local", ["/account", "/account/certifications", "/account/certification", "/account/renewals"]],
]) {
  const s = await session();
  await signIn(s.page, email);
  await walk(email.split("@")[0], s, paths);
  await s.context.close();
}
{
  const s = await session();
  await signIn(s.page, "pending@test.local");
  check("pending account is held at /account/onboarding", new URL(s.page.url()).pathname === "/account/onboarding", s.page.url());
  await s.page.goto("/account/certifications");
  check("pending account cannot open portal pages", new URL(s.page.url()).pathname === "/account/onboarding", s.page.url());
  await s.context.close();
}

// ── 4. Staff and superadmin ─────────────────────────────────────────────────────────────
const ADMIN_PAGES = ["/admin", "/admin/approvals", "/admin/members", "/admin/applications", "/admin/ceus", "/admin/documents", "/admin/renewals",
  "/admin/requests", "/admin/testing", "/admin/invoices", "/admin/finance", "/admin/inbox", "/admin/messaging", "/admin/announcements",
  "/admin/compliance", "/admin/reports", "/admin/schedules", "/admin/legacy", "/admin/audit", "/admin/automation", "/admin/agent", "/admin/search?q=Holder"];
for (const who of ["staff", "superadmin"]) {
  const s = await session();
  await signIn(s.page, `${who}@test.local`, "/admin");
  check(`${who} signs in and lands on /admin`, new URL(s.page.url()).pathname === "/admin", s.page.url());
  await walk(who, s, who === "staff" ? ADMIN_PAGES : ["/admin", "/admin/members", "/admin/automation", "/admin/audit"]);
  if (who === "staff") {
    await s.page.goto("/admin/approvals"); const t = await s.page.locator("body").innerText();
    check("staff approvals queue lists the pending sign-up", /Parker|pending@test\.local/.test(t));
    await s.page.goto("/admin/members"); const m = await s.page.locator("body").innerText();
    check("staff member list shows seeded members", /Holder/.test(m) && /Applicant/.test(m));
  }
  await s.context.close();
}

// ── 5. Sign-up through the form, confirmation email, approval gate ──────────────────────
{
  const email = `smoke-${Date.now().toString(36)}@signup.test`;
  const s = await session();
  await s.page.goto("/signup");
  await s.page.fill('input[name="first"]', "Smoke"); await s.page.fill('input[name="last"]', "Signup");
  await s.page.fill('input[name="email"]', email); await s.page.fill('input[name="phone"]', "(480) 555-0199");
  await s.page.fill('input[name="pw"]', PASSWORD); await s.page.fill('input[name="pw2"]', PASSWORD);
  await s.page.check('input[name="terms"]');
  await s.page.click('button[type="submit"]');
  const done = await s.page.getByText("Check your email").waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
  check("signup form reaches 'Check your email'", done, done ? "" : (await s.page.locator("body").innerText()).slice(0, 300).replace(/\s+/g, " "));
  const { data: profile } = await admin.from("profiles").select("id,first_name,last_name,account_status,portal_role,cert_status").eq("email", email).maybeSingle();
  check("signup created a profile row (pending, member)", !!profile && profile.account_status === "pending" && profile.portal_role === "member", JSON.stringify(profile));
  const { data: prefs } = profile ? await admin.from("notification_preferences").select("member_id").eq("member_id", profile.id).maybeSingle() : { data: null };
  check("signup created notification preferences", !!prefs);

  s.problems.length = 0;
  await s.page.goto("/login"); await s.page.fill("#email", email); await s.page.fill("#password", PASSWORD); await s.page.click('button[type="submit"]');
  const refused = await s.page.getByText(/not confirmed/i).waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
  check("unconfirmed sign-up cannot sign in yet", refused);

  const mail = await mailLink(email, /\/auth\/(confirm|callback)|\/auth\/v1\/verify/);
  check("confirmation email arrived in the mail catcher", !!mail, mail ? `${mail.subject} → ${mail.link}` : "no message");
  if (mail) {
    check("confirmation link uses the app's /auth/confirm template", mail.link.startsWith("http://localhost:3000/auth/confirm?token_hash="), mail.link);
    s.problems.length = 0;
    await s.page.goto(mail.link);
    const cont = s.page.getByRole("button", { name: /continue/i });
    const hasContinue = await cont.waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
    check("confirmation link shows the Continue page", hasContinue, s.page.url());
    if (hasContinue) { await cont.click(); await s.page.waitForLoadState("networkidle").catch(() => {}); }
    await s.page.waitForURL((u) => u.pathname.startsWith("/account"), { timeout: 30_000 }).catch(() => {});
    check("confirmed sign-up is signed in and held at onboarding", new URL(s.page.url()).pathname === "/account/onboarding", `${s.page.url()} ${s.problems.slice(0, 2).join("; ")}`);
    await walk("new sign-up", s, ["/account/onboarding"]);
  }
  await s.context.close();

  // ── 6. Forgot password → email → set a new password → sign in with it ──────────────────
  const r = await session();
  await r.page.goto("/forgot"); await r.page.fill('input[name="email"]', "expired@test.local"); await r.page.click('button[type="submit"]');
  await sleep(1500);
  const reset = await mailLink("expired@test.local", /type=recovery/);
  check("password reset email arrived", !!reset, reset ? reset.link : "no message");
  if (reset) {
    await r.page.goto(reset.link);
    const cont = r.page.getByRole("button", { name: /continue/i });
    if (await cont.waitFor({ timeout: 15_000 }).then(() => true).catch(() => false)) await cont.click();
    await r.page.waitForURL((u) => u.pathname === "/reset-password", { timeout: 30_000 }).catch(() => {});
    check("reset link lands on /reset-password", new URL(r.page.url()).pathname === "/reset-password", r.page.url());
    const newPw = PASSWORD + "x";
    await r.page.fill('input[name="pw"]', newPw).catch(() => {}); await r.page.fill('input[name="pw2"]', newPw).catch(() => {});
    await r.page.click('button[type="submit"]').catch(() => {});
    await r.page.waitForURL((u) => u.pathname !== "/reset-password", { timeout: 30_000 }).catch(() => {});
    const fresh = await session();
    await signIn(fresh.page, "expired@test.local", "/account", newPw);
    check("new password signs in", new URL(fresh.page.url()).pathname.startsWith("/account"), fresh.page.url());
    await fresh.context.close();
    // Put the seeded password back so the account matches the seed again.
    const { data: p } = await admin.from("profiles").select("id").eq("email", "expired@test.local").single();
    await admin.auth.admin.updateUserById(p.id, { password: PASSWORD });
  }
  await r.context.close();
  // Remove the throwaway sign-up.
  if (profile) await admin.auth.admin.deleteUser(profile.id);
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
