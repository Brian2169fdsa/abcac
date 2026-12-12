/**
 * Create the four ABCAC board/staff admin accounts via the Supabase Admin API.
 *
 * This is the alternative to CREATE-ADMIN-ACCOUNTS.sql at the repository root.
 * Same four accounts, same end state. The SQL file is the recommended route
 * (nothing to install, nothing to configure); this exists for whoever would
 * rather run a script than paste SQL, and because it reports what it found
 * before it writes anything.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx scripts/create-admin-accounts.ts [--apply] [--verbose]
 *
 * --dry-run is the DEFAULT. Nothing is written without an explicit --apply.
 *
 * ── What it writes ──────────────────────────────────────────────────────────
 *
 * For each of the four addresses in ACCOUNTS below:
 *   • auth.users + auth.identities, through admin.auth.admin.createUser() with
 *     email_confirm: true, so the account is usable immediately and nobody has
 *     to click a confirmation link. Going through the Admin API rather than
 *     raw SQL means GoTrue writes the identity row itself — there is no way to
 *     end up with a user that exists but cannot sign in.
 *   • public.profiles.portal_role = 'admin' and account_status = 'approved'.
 *
 * `admin` is deliberately not `superadmin`: superadmin additionally mints and
 * demotes admins. It is also not `staff`, which is read-only and cannot act.
 *
 * ── The role-immutability guard ─────────────────────────────────────────────
 *
 * public.profiles carries tr_guard_profile_update (migration 025, hardened in
 * 036). On UPDATE it silently reverts portal_role unless the caller is a
 * superadmin or the service role:
 *
 *     IF public.is_superadmin() OR (SELECT auth.role()) = 'service_role'
 *       THEN RETURN NEW; END IF;
 *     NEW.portal_role := OLD.portal_role;
 *
 * This script writes with SUPABASE_SERVICE_ROLE_KEY through PostgREST, so
 * auth.role() IS 'service_role' and the guard returns the row unchanged. That
 * is why this script, unlike the SQL file, does not have to disable anything.
 * It also verifies the role after writing it and fails loudly if it did not
 * stick — a silent revert is the one failure mode worth checking for.
 *
 * ── Idempotent and narrow ───────────────────────────────────────────────────
 *
 * Safe to re-run. An address that already has an account is updated to admin,
 * never duplicated, and its name and cert_status are left exactly as they are.
 * Every read and write is keyed on one of the four addresses; the script has no
 * code path that can reach any other account, and it never deletes anything.
 * A re-run does not reset a password that someone has since changed.
 *
 * If reads come back suspiciously empty behind an HTTPS proxy, see the
 * proxy-aware fetch shim at the top of scripts/purge-demo-accounts.ts — Node's
 * global fetch ignores HTTPS_PROXY and supabase-js inherits that.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

/** The shared starter password the owner asked for. See docs/ADMIN-ACCOUNTS.md. */
const INITIAL_PASSWORD = "ABCAC123";

/** The only four accounts this script will ever read or write. */
const ACCOUNTS: { email: string; firstName: string; lastName: string | null }[] = [
  { email: "knisbet5@gmail.com", firstName: "Katherine", lastName: "Nisbet" },
  { email: "eperry618@gmail.com", firstName: "Eric", lastName: "Perry" },
  // Surname not given.
  { email: "carole0315@aol.com", firstName: "Carole", lastName: null },
  { email: "tonyrenello@gmail.com", firstName: "Anthony", lastName: "Renello" },
];

const TARGET_EMAILS = ACCOUNTS.map((a) => a.email.toLowerCase());

type AuthUser = { id: string; email?: string | null };

/** Every auth user whose email is one of the four. Paged; GoTrue has no lookup-by-email. */
async function findExistingAuthUsers(admin: SupabaseClient): Promise<Map<string, AuthUser>> {
  const found = new Map<string, AuthUser>();
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list auth users: ${error.message}`);
    const users = (data?.users ?? []) as AuthUser[];
    for (const user of users) {
      const email = (user.email ?? "").toLowerCase();
      if (TARGET_EMAILS.includes(email)) found.set(email, user);
    }
    if (users.length < 200) break;
  }
  return found;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const verbose = args.includes("--verbose");

  if (args.includes("--dry-run") && apply) {
    console.error("Refusing to run: --dry-run and --apply are mutually exclusive.");
    process.exit(1);
  }

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
    process.exit(1);
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  console.log("=".repeat(78));
  console.log(`ABCAC admin accounts — ${apply ? "APPLY (WILL WRITE)" : "DRY RUN (no writes)"}`);
  console.log(`Accounts: ${ACCOUNTS.length}. Target role: admin (not superadmin, not staff).`);
  console.log("This script reads and writes these four addresses and nothing else.");
  console.log("=".repeat(78));

  // ── 1. What is already there? ─────────────────────────────────────────────
  const existingUsers = await findExistingAuthUsers(admin);

  const { data: existingProfiles, error: profileError } = await admin
    .from("profiles")
    .select("id, email, first_name, last_name, portal_role, account_status")
    .in("email", TARGET_EMAILS);
  if (profileError) {
    console.error(`Could not read profiles: ${profileError.message}`);
    process.exit(1);
  }
  const profilesByEmail = new Map(
    (existingProfiles ?? []).map((p) => [String(p.email ?? "").toLowerCase(), p]),
  );

  console.log("\n" + "-".repeat(78));
  console.log("PLAN");
  console.log("-".repeat(78));
  console.log(`  ${pad("email", 26)} ${pad("name", 20)} ${pad("auth user", 11)} ${pad("role now", 11)} action`);
  for (const account of ACCOUNTS) {
    const email = account.email.toLowerCase();
    const user = existingUsers.get(email);
    const profile = profilesByEmail.get(email);
    const roleNow = profile ? String(profile.portal_role ?? "-") : "-";
    const action = !user
      ? "create account + set role admin"
      : roleNow === "admin"
        ? "already admin — ensure approved"
        : "promote existing account to admin";
    console.log(
      `  ${pad(email, 26)} ${pad(`${account.firstName} ${account.lastName ?? ""}`.trim(), 20)} ` +
        `${pad(user ? "exists" : "none", 11)} ${pad(roleNow, 11)} ${action}`,
    );
    if (verbose && profile) console.log(`      id=${profile.id} account_status=${profile.account_status ?? "-"}`);
  }

  const preexisting = ACCOUNTS.filter((a) => existingUsers.has(a.email.toLowerCase()));
  if (preexisting.length) {
    console.log(
      `\n  NOTE: ${preexisting.length} of these addresses already has an account. It will be` +
        "\n  promoted to admin and approved; its name and cert_status are left untouched," +
        "\n  and no second account is created. Its password is NOT reset.",
    );
  }

  if (!apply) {
    console.log("\nDRY RUN — nothing was written. Re-run with --apply to create the accounts.");
    console.log("Or paste CREATE-ADMIN-ACCOUNTS.sql into the Supabase SQL editor instead.");
    return;
  }

  // ── 2. Apply ──────────────────────────────────────────────────────────────
  console.log("\nApplying...");
  let created = 0;
  let promoted = 0;
  const failures: string[] = [];

  for (const account of ACCOUNTS) {
    const email = account.email.toLowerCase();
    let userId = existingUsers.get(email)?.id;
    const isNew = !userId;

    if (isNew) {
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: INITIAL_PASSWORD,
        email_confirm: true, // usable now; no confirmation link to click
        user_metadata: {
          first_name: account.firstName,
          last_name: account.lastName,
          cert_status: "staff", // board/staff, not a credential holder
        },
      });
      if (error || !data?.user) {
        failures.push(`${email}: could not create auth user — ${error?.message ?? "no user returned"}`);
        continue;
      }
      userId = data.user.id;
      created += 1;
      console.log(`  created auth user ${email} (${userId})`);
    } else {
      promoted += 1;
      console.log(`  ${email} already exists (${userId}) — promoting only`);
    }

    // The handle_new_user trigger (migration 021) creates the profile row from
    // the auth user, so by here it exists. Build the patch narrowly: a
    // pre-existing account gets the role and the status and nothing else.
    const patch: Record<string, unknown> = { portal_role: "admin", account_status: "approved" };
    if (isNew) {
      patch.first_name = account.firstName;
      patch.last_name = account.lastName;
      patch.cert_status = "staff";
    }

    const { error: updateError } = await admin.from("profiles").update(patch).eq("id", userId);
    if (updateError) {
      failures.push(`${email}: could not set portal_role — ${updateError.message}`);
      continue;
    }

    // Read it back. The guard trigger reverts portal_role silently for any
    // caller that is not a superadmin or the service role, so "the UPDATE
    // returned no error" is not proof that the role stuck.
    const { data: check, error: checkError } = await admin
      .from("profiles")
      .select("portal_role, account_status")
      .eq("id", userId)
      .maybeSingle();
    if (checkError || !check) {
      failures.push(`${email}: could not verify the profile — ${checkError?.message ?? "no row"}`);
      continue;
    }
    if (check.portal_role !== "admin") {
      failures.push(
        `${email}: portal_role is "${check.portal_role}", not "admin". The role-immutability guard ` +
          "(tr_guard_profile_update) reverted it — this key is not being seen as the service role. " +
          "Use CREATE-ADMIN-ACCOUNTS.sql instead.",
      );
      continue;
    }
    if (check.account_status !== "approved") {
      failures.push(`${email}: account_status is "${check.account_status}" — it will sit in the Approvals queue.`);
      continue;
    }
    console.log(`  ${email} -> portal_role=admin, account_status=approved`);
  }

  // ── 3. Verify ─────────────────────────────────────────────────────────────
  const { data: final } = await admin
    .from("profiles")
    .select("email, first_name, last_name, portal_role, account_status")
    .in("email", TARGET_EMAILS)
    .order("email");

  console.log("\n" + "=".repeat(78));
  console.log("RESULT");
  console.log("=".repeat(78));
  for (const row of final ?? []) {
    console.log(
      `  ${pad(String(row.email ?? ""), 26)} ${pad(`${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(), 20)} ` +
        `${pad(String(row.portal_role ?? "-"), 11)} ${row.account_status ?? "-"}`,
    );
  }
  console.log(`\n  created: ${created}   promoted: ${promoted}   of ${ACCOUNTS.length} requested`);

  if (failures.length) {
    console.error("\nFAILURES:");
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }

  const good = (final ?? []).filter(
    (r) => r.portal_role === "admin" && r.account_status === "approved",
  ).length;
  if (good !== ACCOUNTS.length) {
    console.error(`\nExpected ${ACCOUNTS.length} approved admin accounts, found ${good}. Re-run to finish.`);
    process.exit(1);
  }
  console.log(
    `\nAll ${ACCOUNTS.length} accounts are admin and approved. They sign in at /login with the` +
      "\nshared starter password. Read the security note in docs/ADMIN-ACCOUNTS.md.",
  );
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
