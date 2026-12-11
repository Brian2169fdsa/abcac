#!/usr/bin/env node
/**
 * Seed TEST accounts into the LOCAL Supabase stack (scripts/local-stack/up.sh).
 *
 *   node scripts/seed-test-data.mjs            # create / refresh the accounts
 *   node scripts/seed-test-data.mjs --clean    # remove them
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY
 * from the environment, or from .env.test.local when they are not set.
 *
 * SAFETY: refuses to run unless the URL host is localhost / 127.0.0.1. It never
 * talks to a hosted Supabase project. Everything goes through the service-role
 * admin API (auth admin + PostgREST); nothing is written with direct SQL.
 *
 * Re-running is safe: the seven seeded accounts (<role>@test.local) and the accounts the
 * browser suite registered (e2e-signup-<run>@test.local) are deleted first (their rows
 * cascade) and the seven are created again. Other accounts are left alone.
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = resolve(root, ".env.test.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "";
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!url || !key) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (scripts/local-stack/up.sh writes them to .env.test.local).");
  process.exit(1);
}
let host = "";
try { host = new URL(url).hostname; } catch { /* handled below */ }
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) {
  console.error(`REFUSING TO RUN: ${url} is not a local address. This script only seeds the local test stack.`);
  process.exit(2);
}

// Emails, password, names and the holder's seeded records match the defaults in
// e2e/fixtures/accounts.ts, so the Playwright suite runs against this seed unchanged.
const DOMAIN = "test.local";
const PASSWORD = process.env.E2E_PASSWORD || "Test-Passw0rd!";
const ROLES = ["applicant", "pending", "holder", "candidate", "expired", "staff", "superadmin"];
const SEED_EMAILS = new Set(ROLES.map((r) => `${r}@${DOMAIN}`));
const E2E_SIGNUP = /^e2e-signup-[a-z0-9]+@test\.local$/;
const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

const day = 86_400_000;
const isoDate = (offsetDays) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10);
const isoTime = (offsetDays) => new Date(Date.now() + offsetDays * day).toISOString();

function must(label, { data, error }) {
  if (error) throw new Error(`${label}: ${error.message ?? JSON.stringify(error)}`);
  return data;
}

async function listSeedUsers() {
  const found = [];
  for (let page = 1; ; page++) {
    const data = must("list users", await admin.auth.admin.listUsers({ page, perPage: 200 }));
    // The seven seeded accounts, plus the accounts the browser suite registers (journey 1).
    found.push(...data.users.filter((u) => SEED_EMAILS.has(u.email ?? "") || E2E_SIGNUP.test(u.email ?? "")));
    if (data.users.length < 200) break;
  }
  return found;
}

async function clean() {
  const users = await listSeedUsers();
  for (const u of users) {
    // Reviewed CEU records and documents refuse to be deleted by the cascade from auth.users
    // (guards in migration 053 only let staff or the service role through), so remove them first.
    must(`delete CEUs of ${u.email}`, await admin.from("ceu_records").delete().eq("member_id", u.id));
    must(`delete documents of ${u.email}`, await admin.from("documents").delete().eq("member_id", u.id));
    // What a staff account did is kept on purpose: these columns reference the staff profile
    // without ON DELETE CASCADE, so a staff user who has ever acted cannot be deleted. On the
    // local test stack the trail is disposable; clear it so the staff accounts can be re-created.
    must(`audit log of ${u.email}`, await admin.from("admin_audit_log").delete().eq("admin_id", u.id));
    must(`tasks by ${u.email}`, await admin.from("member_tasks").delete().eq("created_by", u.id));
    must(`reminders by ${u.email}`, await admin.from("reminder_log").update({ sent_by: null }).eq("sent_by", u.id));
    must(`reviews by ${u.email}`, await admin.from("reciprocity_requests").update({ reviewed_by: null }).eq("reviewed_by", u.id));
    must(`contact messages handled by ${u.email}`, await admin.from("contact_messages").update({ handled_by: null }).eq("handled_by", u.id));
    must(`delete ${u.email}`, await admin.auth.admin.deleteUser(u.id));
  }
  return users.length;
}

/** Create a confirmed auth user; the on_auth_user_created trigger makes the profile (as "pending"). */
async function createAccount({ email, first, last, certStatus = "applying", profile = {}, certNumbers }) {
  const data = must(`create ${email}`, await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: {
      first_name: first, last_name: last, phone: "(480) 555-0100", cert_status: certStatus,
      ...(certNumbers ? { cert_numbers: certNumbers } : {}),
    },
  }));
  const id = data.user.id;
  const patch = {
    address_line1: "100 Test Street", city: "Phoenix", state: "Arizona", zip_code: "85001",
    date_of_birth: "1985-06-15",
    ...profile,
  };
  must(`profile ${email}`, await admin.from("profiles").update(patch).eq("id", id).select("id").single());
  return id;
}

const approved = () => ({ account_status: "approved", account_submitted_at: isoTime(-30), account_reviewed_at: isoTime(-29) });

async function seed() {
  const removed = await clean();
  if (removed) console.log(`Removed ${removed} existing seeded account(s).`);

  // 1. New applicant: approved account, no certifications.
  await createAccount({ email: `applicant@${DOMAIN}`, first: "Avery", last: "Applicant", profile: approved() });

  // 2. Pending-approval sign-up: confirmed email, onboarding submitted, waiting for staff.
  await createAccount({
    email: `pending@${DOMAIN}`, first: "Parker", last: "Pending", certStatus: "active_holder", certNumbers: "55501 (CAC)",
    profile: { account_status: "pending", account_submitted_at: isoTime(-1) },
  });

  // 3. Active certificate holder: one active cert expiring in ~60 days, CEUs, one unpaid invoice.
  const holder = await createAccount({
    email: `holder@${DOMAIN}`, first: "Harper", last: "Holder", certStatus: "active_holder", profile: approved(),
  });
  const holderCert = must("holder cert", await admin.from("certifications").insert({
    member_id: holder, cert_type: "CADAC", cert_number: "E2E-CADAC-0001", ic_rc_level: "Level II",
    issued_date: isoDate(60 - 730), expiration_date: isoDate(60), status: "active",
  }).select("id").single());
  const ceu = (course, provider, hours, category, daysAgo, status) => ({
    member_id: holder, cert_id: holderCert.id, course_name: course, provider, hours, category,
    completion_date: isoDate(-daysAgo), status,
    reviewed_at: status === "pending" ? null : isoTime(-daysAgo + 7),
  });
  must("holder CEUs", await admin.from("ceu_records").insert([
    ceu("Motivational Interviewing Intensive", "NAADAC", 12, "General", 300, "approved"),
    ceu("Co-Occurring Disorders Update", "Arizona State University", 8, "General", 220, "approved"),
    ceu("Ethics for Addiction Professionals", "NAADAC", 3, "Ethics", 180, "approved"),
    ceu("Cultural Humility in Treatment", "Southwest Behavioral Health", 3, "Cultural Diversity", 150, "approved"),
    ceu("Trauma-Informed Care", "Relias", 6, "General", 20, "pending"),
    ceu("Telehealth Ethics Refresher", "Relias", 2, "Ethics", 10, "pending"),
  ]));
  must("holder invoice", await admin.from("invoices").insert({
    member_id: holder, invoice_number: "INV-E2E-0001", description: "E2E seeded records fee", amount_cents: 15000, status: "unpaid",
  }));
  must("holder message", await admin.from("messages").insert({
    member_id: holder, from_name: "ABCAC Admin", sender_role: "admin", subject: "E2E seeded welcome message",
    body: "Welcome to the ABCAC member portal. This message was created by the local test seed.",
  }));
  must("holder employment", await admin.from("employment_records").insert({
    member_id: holder, employer_name: "Desert Recovery Center", position_title: "Counselor", start_date: isoDate(-900), is_current: true,
  }));

  // 4. Exam candidate: testing request saved and awaiting payment.
  const candidate = await createAccount({ email: `candidate@${DOMAIN}`, first: "Casey", last: "Candidate", profile: approved() });
  must("candidate testing request", await admin.from("testing_requests").insert({
    member_id: candidate,
    purchaser_first_name: "Casey", purchaser_last_name: "Candidate", purchaser_email: `candidate@${DOMAIN}`,
    purchaser_phone: "(480) 555-0100", purchaser_address: "100 Test Street, Phoenix, Arizona 85001",
    purchaser_date_of_birth: "1985-06-15",
    exam_code: "ADC", testing_mode: "in_person", testing_location: "Phoenix",
    seeks_abcac_credential: true, credential_level: "CAC", azbbhe_approved: false, paying_for_other: false,
    tester_first_name: "Casey", tester_last_name: "Candidate", tester_email: `candidate@${DOMAIN}`,
    tester_address: "100 Test Street, Phoenix, Arizona 85001", tester_date_of_birth: "1985-06-15",
    accommodations_requested: false, status: "awaiting_payment", payment_status: "unpaid",
  }));

  // 5. Expired holder: one certification that lapsed ~90 days ago.
  const expired = await createAccount({ email: `expired@${DOMAIN}`, first: "Emery", last: "Expired", certStatus: "active_holder", profile: approved() });
  must("expired cert", await admin.from("certifications").insert({
    member_id: expired, cert_type: "CAC", cert_number: "E2E-CAC-0002",
    issued_date: isoDate(-90 - 730), expiration_date: isoDate(-90), status: "expired",
  }));

  // 6 + 7. Staff admin and superadmin (service role may set portal_role; see guard_profile_update).
  await createAccount({ email: `staff@${DOMAIN}`, first: "Sam", last: "Staff", profile: { ...approved(), portal_role: "admin" } });
  await createAccount({ email: `superadmin@${DOMAIN}`, first: "Sasha", last: "Superadmin", profile: { ...approved(), portal_role: "superadmin" } });

  const rows = must("verify", await admin.from("profiles").select("email,portal_role,account_status").in("email", [...SEED_EMAILS]).order("email"));
  console.log(`\nSeeded ${rows.length} test accounts on ${url} — password for all: ${PASSWORD}\n`);
  for (const r of rows) console.log(`  ${r.email.padEnd(28)} role=${r.portal_role.padEnd(10)} account=${r.account_status}`);
}

try {
  if (process.argv.includes("--clean")) console.log(`Removed ${await clean()} seeded account(s).`);
  else await seed();
} catch (err) {
  console.error("Seed failed:", err.message);
  process.exit(1);
}
