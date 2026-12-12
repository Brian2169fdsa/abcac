/**
 * Purge the seeded demo member accounts (@demo.abcac.org) and everything that
 * hangs off them, from both public.profiles and auth.users.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx scripts/purge-demo-accounts.ts [--apply] [--domain @demo.abcac.org]
 *       [--max 60] [--verbose]
 *
 * --dry-run is the DEFAULT. Nothing is written without an explicit --apply.
 *
 * ── Why this does not just delete the auth users and let CASCADE sort it out ──
 *
 * profiles.id REFERENCES auth.users(id) ON DELETE CASCADE, so deleting the
 * auth user does cascade all the way down. Two things make that unsafe here:
 *
 *  1. Migration 053 puts BEFORE DELETE triggers on ceu_records and documents
 *     (guard_ceu_delete / guard_document_delete). They RAISE on any row whose
 *     status is not 'pending', and they only exempt `public.is_admin()` or
 *     `auth.role() = 'service_role'`. The GoTrue admin API deletes a user over
 *     its own database connection, where auth.uid() and auth.role() are both
 *     unset — so the cascade would hit the guard and the delete would fail.
 *     57 of the 80 demo CEU records are 'approved', so this is not theoretical.
 *     We therefore delete those children ourselves, through PostgREST with the
 *     service-role key, where the guards exempt us.
 *
 *  2. Four columns reference profiles(id) with NO action clause, i.e. NO ACTION
 *     (restrict). They do not cascade and they do not null out — they BLOCK the
 *     delete:
 *         admin_audit_log.admin_id        (002)
 *         reciprocity_requests.reviewed_by (017)
 *         member_tasks.created_by          (027)
 *         reminder_log.sent_by             (028)
 *     One of the demo accounts has portal_role = 'admin' and has acted as an
 *     admin, so admin_audit_log rows do point at it. Those references are set
 *     to NULL first (the columns are nullable, and the audit trail is worth
 *     keeping), otherwise the whole purge fails.
 *
 * Everything else is deleted explicitly anyway, leaf-first, so that the final
 * auth.users delete has nothing left to cascade into and no trigger to trip.
 *
 * ── What this deliberately does NOT delete ──
 *
 * Columns declared ON DELETE SET NULL are the schema's own statement that the
 * row should outlive the member (payments, payment_submissions, automation_runs,
 * legacy_members.claimed_by, ...). Those rows are listed in the manifest as
 * "will be orphaned" and left in place. Read that section: most of the
 * `payments` table points at demo accounts and those rows will survive with a
 * NULL member_id.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadEnvConfig } from "@next/env";
import * as https from "node:https";

loadEnvConfig(process.cwd());

// ─────────────────────────────────────────────────────────────────────────────
// Proxy-aware fetch. Node's global fetch (undici) ignores HTTPS_PROXY, so
// stock supabase-js bypasses a proxied egress path entirely — which silently
// drops the injected Authorization header and leaves the client on anon rights
// (reads come back empty under RLS instead of erroring). Same shim as
// scripts/import-stripe-history.ts.
// ─────────────────────────────────────────────────────────────────────────────
let proxyAgent: https.Agent | undefined;

async function initProxy(): Promise<void> {
  const proxy =
    process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.ALL_PROXY ?? process.env.all_proxy;
  if (!proxy) return;
  try {
    const mod = (await import("https-proxy-agent")) as {
      HttpsProxyAgent: new (p: string) => https.Agent;
    };
    proxyAgent = new mod.HttpsProxyAgent(proxy);
  } catch {
    console.warn("! HTTPS_PROXY is set but https-proxy-agent is unavailable — going direct.");
  }
}

function httpRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  return new Promise((res, rej) => {
    const req = https.request(url, { method, headers, agent: proxyAgent }, (r) => {
      let chunks = "";
      r.on("data", (c) => (chunks += c));
      r.on("end", () =>
        res({
          status: r.statusCode ?? 0,
          body: chunks,
          headers: Object.fromEntries(
            Object.entries(r.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")]),
          ),
        }),
      );
    });
    req.on("error", rej);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const proxyFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method =
    init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET") ?? "GET";
  const headers: Record<string, string> = {};
  new Headers(
    init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined),
  ).forEach((v, k) => {
    headers[k] = v;
  });
  const body =
    typeof init?.body === "string"
      ? init.body
      : init?.body === undefined || init?.body === null
        ? undefined
        : String(init.body);
  if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
  const r = await httpRequest(url, method, headers, body);
  const hasBody = ![204, 205, 304].includes(r.status);
  return new Response(hasBody ? r.body : null, { status: r.status, headers: r.headers });
};

/** Safety rails. A match outside this range means the query is wrong. */
const DEFAULT_MAX_PROFILES = 60;
const MIN_PROFILES = 1;

/**
 * Children deleted explicitly, leaf-first. Order matters where a column
 * references another child with NO ACTION or where a trigger guards deletes:
 *   - application_signer_requests -> applications
 *   - ceu_records.cert_id         -> certifications   (NO ACTION)
 *   - verification_requests.cert_id -> certifications (NO ACTION)
 *   - ceu_records / documents carry the 053 BEFORE DELETE guards
 */
const CASCADE_CHILDREN: { table: string; column: string; why?: string }[] = [
  { table: "application_signer_requests", column: "member_id", why: "references applications" },
  { table: "ceu_records", column: "member_id", why: "053 delete guard; references certifications (NO ACTION)" },
  { table: "verification_requests", column: "member_id", why: "references certifications (NO ACTION)" },
  { table: "documents", column: "member_id", why: "053 delete guard" },
  { table: "certifications", column: "member_id", why: "must follow ceu_records + verification_requests" },
  { table: "applications", column: "member_id", why: "must follow application_signer_requests" },
  { table: "employment_records", column: "member_id" },
  { table: "other_certifications", column: "member_id" },
  { table: "supervision_records", column: "supervisor_id" },
  { table: "name_change_requests", column: "member_id" },
  { table: "reciprocity_requests", column: "member_id" },
  { table: "messages", column: "member_id" },
  { table: "invoices", column: "member_id" },
  { table: "notification_preferences", column: "member_id" },
  { table: "member_tasks", column: "member_id" },
  { table: "reminder_log", column: "member_id" },
  { table: "supervision_authorizations", column: "member_id" },
  { table: "notifications", column: "member_id" },
  { table: "document_requests", column: "member_id" },
  { table: "testing_requests", column: "member_id" },
];

/** NO ACTION references — these BLOCK the delete and must be nulled first. */
const BLOCKING_REFS: { table: string; column: string; pk: string }[] = [
  { table: "admin_audit_log", column: "admin_id", pk: "id" },
  { table: "reciprocity_requests", column: "reviewed_by", pk: "id" },
  { table: "member_tasks", column: "created_by", pk: "id" },
  { table: "reminder_log", column: "sent_by", pk: "id" },
];

/** ON DELETE SET NULL references — rows survive, pointer is cleared. */
const SET_NULL_REFS: { table: string; column: string; pk: string }[] = [
  { table: "payments", column: "member_id", pk: "id" },
  { table: "payment_submissions", column: "member_id", pk: "id" },
  { table: "payment_events", column: "member_id", pk: "id" },
  { table: "supervision_records", column: "supervisee_member_id", pk: "id" },
  { table: "automation_runs", column: "member_id", pk: "id" },
  { table: "automation_runs", column: "resolved_by", pk: "id" },
  { table: "automation_config", column: "updated_by", pk: "workflow" },
  { table: "admin_audit_log", column: "approved_by", pk: "id" },
  { table: "legacy_members", column: "claimed_by", pk: "id" },
];

type Counted = { table: string; column: string; count: number | null; note?: string };

/** Count rows in `table` whose `column` is one of `ids`. */
async function countRefs(
  admin: SupabaseClient,
  table: string,
  column: string,
  pk: string,
  ids: string[],
): Promise<Counted> {
  const { count, error } = await admin.from(table).select(pk, { count: "exact", head: true }).in(column, ids);
  if (error) {
    const missing = error.code === "PGRST205" || /Could not find the table/i.test(error.message);
    return { table, column, count: null, note: missing ? "table not present in this database" : `error: ${error.message || error.code}` };
  }
  return { table, column, count: count ?? 0 };
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const verbose = args.includes("--verbose");
  const domainIndex = args.indexOf("--domain");
  const domain = domainIndex >= 0 ? args[domainIndex + 1] : "@demo.abcac.org";
  const maxIndex = args.indexOf("--max");
  const maxProfiles = maxIndex >= 0 ? Number(args[maxIndex + 1]) : DEFAULT_MAX_PROFILES;

  if (args.includes("--dry-run") && apply) {
    console.error("Refusing to run: --dry-run and --apply are mutually exclusive.");
    process.exit(1);
  }
  if (!Number.isFinite(maxProfiles) || maxProfiles <= 0) {
    console.error(`--max must be a positive number (got "${args[maxIndex + 1]}").`);
    process.exit(1);
  }

  await initProxy();

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
    process.exit(1);
  }
  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false },
    ...(proxyAgent ? { global: { fetch: proxyFetch } } : {}),
  });

  console.log("=".repeat(78));
  console.log(`ABCAC demo-account purge — ${apply ? "APPLY (WILL DELETE)" : "DRY RUN (no writes)"}`);
  console.log(`Match:   profiles.email ILIKE '%${domain}'`);
  console.log(`Guard:   abort unless ${MIN_PROFILES} <= matches <= ${maxProfiles}`);
  console.log("=".repeat(78));

  // ── 1. Find the demo profiles ───────────────────────────────────────────
  const { data: profiles, error: profileError } = await admin
    .from("profiles")
    .select("id, first_name, last_name, email, portal_role, account_status, cert_status, created_at")
    .ilike("email", `%${domain}`)
    .order("email");
  if (profileError) { console.error("Could not read profiles:", profileError.message); process.exit(1); }

  const { count: totalProfiles } = await admin.from("profiles").select("id", { count: "exact", head: true });
  const demo = profiles ?? [];
  const ids = demo.map((p) => p.id as string);

  console.log(`\nprofiles in database: ${totalProfiles}`);
  console.log(`matching '%${domain}': ${demo.length}`);

  // ── 2. Sanity guard — refuse to run on an implausible match set ─────────
  if (demo.length < MIN_PROFILES) {
    console.error(`\nABORT: matched ${demo.length} profiles. Nothing to do, or the query is wrong.`);
    process.exit(1);
  }
  if (demo.length > maxProfiles) {
    console.error(`\nABORT: matched ${demo.length} profiles, which exceeds the --max of ${maxProfiles}.`);
    console.error("That looks like a query that would delete real members. Refusing to proceed.");
    console.error("If the demo set really is that large, re-run with an explicit, deliberate --max.");
    process.exit(1);
  }
  // A match set that is most of the table is never right, whatever --max says.
  if (totalProfiles && demo.length > Number(totalProfiles) * 0.5) {
    console.error(`\nABORT: ${demo.length} of ${totalProfiles} profiles matched (over half the table). Refusing to proceed.`);
    process.exit(1);
  }
  const nonDemo = demo.filter((p) => !String(p.email ?? "").toLowerCase().endsWith(domain.toLowerCase()));
  if (nonDemo.length) {
    console.error(`\nABORT: ${nonDemo.length} matched row(s) do not actually end in "${domain}":`);
    for (const p of nonDemo) console.error(`  ${p.id} ${p.email}`);
    process.exit(1);
  }
  console.log(`Guard OK: ${demo.length} profile(s), all ending in "${domain}".`);

  // ── 3. Manifest: every profile ──────────────────────────────────────────
  console.log("\n" + "-".repeat(78));
  console.log(`MANIFEST — ${demo.length} profile(s) to delete`);
  console.log("-".repeat(78));
  console.log(`  ${pad("email", 42)} ${pad("name", 24)} ${pad("role", 10)} ${pad("acct", 10)} created`);
  for (const p of demo) {
    console.log(
      `  ${pad(String(p.email ?? ""), 42)} ${pad(`${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(), 24)} ` +
      `${pad(String(p.portal_role ?? "-"), 10)} ${pad(String(p.account_status ?? "-"), 10)} ${String(p.created_at ?? "").slice(0, 10)}`,
    );
    if (verbose) console.log(`      id=${p.id} cert_status=${p.cert_status ?? "-"}`);
  }
  const privileged = demo.filter((p) => ["admin", "superadmin"].includes(String(p.portal_role)));
  if (privileged.length) {
    console.log(`\n  NOTE: ${privileged.length} of these hold a privileged portal_role:`);
    for (const p of privileged) console.log(`        ${p.email} -> ${p.portal_role} (id ${p.id})`);
  }

  // ── 4. Manifest: dependent rows ─────────────────────────────────────────
  console.log("\n" + "-".repeat(78));
  console.log("DEPENDENT ROWS — deleted explicitly, leaf-first");
  console.log("-".repeat(78));
  const children: Counted[] = [];
  for (const child of CASCADE_CHILDREN) {
    const counted = await countRefs(admin, child.table, child.column, "id", ids);
    children.push(counted);
    const { count: total } = await admin.from(child.table).select("id", { count: "exact", head: true });
    const label = `${child.table}.${child.column}`;
    const value = counted.count === null ? counted.note! : `${counted.count} of ${total ?? "?"} row(s)`;
    console.log(`  ${pad(label, 42)} ${pad(value, 22)}${child.why ? " [" + child.why + "]" : ""}`);
  }
  const childTotal = children.reduce((sum, c) => sum + (c.count ?? 0), 0);
  console.log(`  ${pad("TOTAL dependent rows to delete", 42)} ${childTotal}`);

  console.log("\n" + "-".repeat(78));
  console.log("BLOCKING REFERENCES (NO ACTION) — set to NULL first, or the purge fails");
  console.log("-".repeat(78));
  const blocking: Counted[] = [];
  for (const ref of BLOCKING_REFS) {
    const counted = await countRefs(admin, ref.table, ref.column, ref.pk, ids);
    blocking.push(counted);
    console.log(`  ${pad(`${ref.table}.${ref.column}`, 42)} ${counted.count === null ? counted.note! : `${counted.count} row(s)`}`);
  }
  const blockingTotal = blocking.reduce((sum, c) => sum + (c.count ?? 0), 0);
  console.log(`  ${pad("TOTAL references to clear", 42)} ${blockingTotal}`);

  console.log("\n" + "-".repeat(78));
  console.log("ORPHANED, NOT DELETED (ON DELETE SET NULL) — rows survive with a NULL pointer");
  console.log("-".repeat(78));
  const orphans: Counted[] = [];
  for (const ref of SET_NULL_REFS) {
    const counted = await countRefs(admin, ref.table, ref.column, ref.pk, ids);
    orphans.push(counted);
    if (counted.count === null) { console.log(`  ${pad(`${ref.table}.${ref.column}`, 42)} ${counted.note}`); continue; }
    const { count: total } = await admin.from(ref.table).select(ref.pk, { count: "exact", head: true });
    console.log(`  ${pad(`${ref.table}.${ref.column}`, 42)} ${counted.count} of ${total ?? "?"} row(s) will be orphaned`);
  }
  const orphanTotal = orphans.reduce((sum, c) => sum + (c.count ?? 0), 0);
  console.log(`  ${pad("TOTAL rows left behind", 42)} ${orphanTotal}`);
  if (orphanTotal) console.log("\n  Review this list — these rows stay in the database with member_id NULL.");

  // ── 5. auth.users ───────────────────────────────────────────────────────
  console.log("\n" + "-".repeat(78));
  console.log("auth.users — profiles.id REFERENCES auth.users(id), so these need the admin API");
  console.log("-".repeat(78));
  const authIds = new Set<string>();
  let authListed = 0;
  let authReadable = true;
  for (let page = 1; page <= 50; page++) {
    const response = await (proxyAgent ? proxyFetch : fetch)(
      `${url}/auth/v1/admin/users?page=${page}&per_page=200`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!response.ok) {
      console.log(`  Could not list auth users (HTTP ${response.status}). Cannot confirm auth.users state.`);
      authReadable = false;
      break;
    }
    const body = (await response.json()) as { users?: { id: string; email?: string }[] };
    const users = body.users ?? [];
    authListed += users.length;
    for (const user of users) if (ids.includes(user.id)) authIds.add(user.id);
    if (users.length < 200) break;
  }
  if (authReadable) {
    console.log(`  auth users listed ................ ${authListed}`);
    console.log(`  demo profiles with an auth user ... ${authIds.size} of ${ids.length}`);
    const profileOnly = ids.filter((id) => !authIds.has(id));
    if (profileOnly.length) {
      console.log(`  profile rows with NO auth user .... ${profileOnly.length} (deleted directly from profiles)`);
      for (const id of profileOnly) console.log(`      ${id} ${demo.find((p) => p.id === id)?.email}`);
    }
  }

  // ── 6. Plan summary ─────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(78));
  console.log("SUMMARY");
  console.log("=".repeat(78));
  console.log(`  Profiles to delete ................ ${demo.length}`);
  console.log(`  auth.users to delete ............. ${authReadable ? authIds.size : "unknown"}`);
  console.log(`  Dependent rows to delete ......... ${childTotal}`);
  console.log(`  References to NULL out ........... ${blockingTotal}`);
  console.log(`  Rows orphaned, left in place ..... ${orphanTotal}`);
  console.log(`  Total rows deleted ............... ${childTotal + demo.length}`);

  if (!apply) {
    console.log("\nDRY RUN — nothing was written. Re-run with --apply to perform the purge.");
    return;
  }

  // ── 7. Apply ────────────────────────────────────────────────────────────
  console.log("\nApplying...");

  console.log("  step 1 — clearing NO ACTION references");
  for (const ref of BLOCKING_REFS) {
    const counted = blocking.find((b) => b.table === ref.table && b.column === ref.column);
    if (!counted || !counted.count) continue;
    const { error } = await admin.from(ref.table).update({ [ref.column]: null }).in(ref.column, ids);
    if (error) { console.error(`    FAILED ${ref.table}.${ref.column}: ${error.message}`); process.exit(1); }
    console.log(`    ${ref.table}.${ref.column}: ${counted.count} row(s) set to NULL`);
  }

  console.log("  step 2 — deleting dependent rows (leaf-first, as service_role so the 053 guards exempt us)");
  for (const child of CASCADE_CHILDREN) {
    const counted = children.find((c) => c.table === child.table && c.column === child.column);
    if (!counted || counted.count === null || counted.count === 0) continue;
    const { error } = await admin.from(child.table).delete().in(child.column, ids);
    if (error) { console.error(`    FAILED ${child.table}: ${error.message}`); process.exit(1); }
    console.log(`    ${child.table}: ${counted.count} row(s) deleted`);
  }

  console.log("  step 3 — deleting profile rows");
  const { error: profileDeleteError } = await admin.from("profiles").delete().in("id", ids);
  if (profileDeleteError) { console.error(`    FAILED profiles: ${profileDeleteError.message}`); process.exit(1); }
  console.log(`    profiles: ${ids.length} row(s) deleted`);

  console.log("  step 4 — deleting auth users");
  let authDeleted = 0;
  const authFailures: string[] = [];
  for (const id of ids) {
    if (authReadable && !authIds.has(id)) continue;
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) { authFailures.push(`${id}: ${error.message}`); continue; }
    authDeleted += 1;
  }
  console.log(`    auth.users: ${authDeleted} deleted`);
  for (const failure of authFailures) console.error(`    auth delete FAILED ${failure}`);

  // ── 8. Verify ───────────────────────────────────────────────────────────
  const { count: remaining } = await admin.from("profiles").select("id", { count: "exact", head: true }).ilike("email", `%${domain}`);
  const { count: nowTotal } = await admin.from("profiles").select("id", { count: "exact", head: true });
  console.log(`\nPurge complete. profiles matching '%${domain}': ${remaining}. profiles total: ${nowTotal}.`);
  if (remaining) { console.error("WARNING: demo profiles remain. Re-run to finish."); process.exit(1); }
  if (authFailures.length) process.exit(1);
}

void main();
