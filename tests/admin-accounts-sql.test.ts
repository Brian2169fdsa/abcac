import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
// CREATE-ADMIN-ACCOUNTS.sql — safety properties.
//
// That file is pasted whole into the Supabase SQL editor against the LIVE
// database, by hand, probably late at night. Production holds 288 real member
// profiles and 260 real certifications. These tests read the file as text and
// hold it to the promises its own header makes, so a careless edit cannot turn
// an account-creation script into something that touches member data.
//
// The four addresses below are ABCAC board/staff accounts the owner supplied
// for this purpose. They are not member data, and no real member record is
// named, read or written anywhere in this test.
//
// This is a text test, not a database test. It proves the SQL says what it is
// supposed to say; it cannot prove what Postgres does with it.
// ---------------------------------------------------------------------------

const SQL_PATH = path.join(__dirname, "..", "CREATE-ADMIN-ACCOUNTS.sql");
const raw = readFileSync(SQL_PATH, "utf8");

/**
 * The file with comments removed — i.e. only the SQL that actually runs.
 * The header is mostly prose about what the script refuses to do, and the
 * final section is a commented-out password UPDATE, so every "is this
 * dangerous statement absent" assertion has to look at executable SQL only.
 */
const executable = raw
  .replace(/\/\*[\s\S]*?\*\//g, " ") // block comments
  .replace(/^\s*--.*$/gm, "") // whole-line comments
  .replace(/--.*$/gm, "") // trailing comments
  .replace(/\n{2,}/g, "\n")
  .trim();

const ACCOUNTS = [
  { email: "knisbet5@gmail.com", first: "Katherine", last: "Nisbet" },
  { email: "eperry618@gmail.com", first: "Eric", last: "Perry" },
  { email: "carole0315@aol.com", first: "Carole", last: null },
  { email: "tonyrenello@gmail.com", first: "Anthony", last: "Renello" },
];

describe("CREATE-ADMIN-ACCOUNTS.sql — the file itself", () => {
  it("exists and is not a stub", () => {
    expect(raw.length).toBeGreaterThan(2000);
    expect(executable.length).toBeGreaterThan(500);
  });

  it("stripping comments leaves real SQL behind", () => {
    // Guards the stripper itself: if this ever matched everything, every
    // "dangerous statement absent" test below would pass vacuously.
    expect(executable).toMatch(/INSERT INTO auth\.users/i);
    expect(executable).toMatch(/UPDATE public\.profiles/i);
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — destructive statements", () => {
  it("contains no DELETE", () => {
    expect(executable).not.toMatch(/\bDELETE\b/i);
  });

  it("contains no TRUNCATE", () => {
    expect(executable).not.toMatch(/\bTRUNCATE\b/i);
  });

  it("contains no DROP", () => {
    // Covers DROP TABLE / COLUMN / CONSTRAINT / POLICY / TRIGGER / FUNCTION and
    // temp tables declared ON COMMIT DROP.
    expect(executable).not.toMatch(/\bDROP\b/i);
  });

  it("alters no table except to toggle the role guard trigger", () => {
    const alters = executable.match(/ALTER\s+TABLE[^;]*/gi) ?? [];
    expect(alters.length).toBeGreaterThan(0);
    for (const statement of alters) {
      expect(statement).toMatch(
        /ALTER\s+TABLE\s+public\.profiles\s+(DISABLE|ENABLE)\s+TRIGGER\s+tr_guard_profile_update/i,
      );
    }
    // Disabled and re-enabled the same number of times.
    const disables = alters.filter((s) => /DISABLE/i.test(s)).length;
    const enables = alters.filter((s) => /ENABLE/i.test(s)).length;
    expect(disables).toBe(1);
    expect(enables).toBe(disables);
  });

  it("adds, alters or removes no column, constraint, policy or function", () => {
    expect(executable).not.toMatch(/ADD\s+COLUMN/i);
    expect(executable).not.toMatch(/ADD\s+CONSTRAINT/i);
    expect(executable).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|POLICY|TABLE|VIEW|TRIGGER)/i);
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — every write is scoped to the four accounts", () => {
  it("scopes every UPDATE by id or by one of the four emails", () => {
    const updates = executable.match(/UPDATE\s+[\s\S]*?;/gi) ?? [];
    expect(updates.length).toBeGreaterThan(0);
    for (const statement of updates) {
      expect(statement).toMatch(/\bWHERE\b/i);
      // Either keyed on the per-account uid resolved from one of the four
      // emails, or on the literal email list.
      const scoped =
        /WHERE\s+id\s*=\s*uid/i.test(statement) ||
        ACCOUNTS.every((a) => statement.toLowerCase().includes(a.email));
      expect(scoped, `unscoped UPDATE: ${statement.slice(0, 120)}`).toBe(true);
    }
  });

  it("never writes to a member-data table", () => {
    const forbidden = [
      "certifications",
      "ceu_records",
      "documents",
      "applications",
      "invoices",
      "payments",
      "legacy_members",
      "employment_records",
      "other_certifications",
      "supervision_records",
    ];
    for (const table of forbidden) {
      expect(executable, `writes to ${table}`).not.toMatch(
        new RegExp(`(INSERT\\s+INTO|UPDATE)\\s+(public\\.)?${table}\\b`, "i"),
      );
    }
  });

  it("names no email address other than the four", () => {
    const emails = new Set(
      (executable.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).map((e) =>
        e.toLowerCase(),
      ),
    );
    expect([...emails].sort()).toEqual(ACCOUNTS.map((a) => a.email).sort());
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — the four accounts", () => {
  for (const account of ACCOUNTS) {
    it(`creates ${account.email}`, () => {
      expect(executable.toLowerCase()).toContain(account.email);
      expect(executable).toContain(account.first);
      if (account.last) expect(executable).toContain(account.last);
    });
  }

  it("has an auth.identities insert covering every account", () => {
    // One parameterised insert inside the per-account loop is what covers all
    // four: assert the insert exists, carries provider 'email', a provider_id
    // and the identity_data keys sign-in needs, and runs once per account.
    expect(executable).toMatch(/INSERT\s+INTO\s+auth\.identities/i);
    expect(executable).toMatch(/provider_id/i);
    expect(executable).toMatch(/'email'/);
    expect(executable).toMatch(/'sub'/);
    expect(executable).toMatch(/'email_verified'/);

    const identityInsert = executable.match(/INSERT\s+INTO\s+auth\.identities[\s\S]*?;/i)?.[0] ?? "";
    expect(identityInsert).toMatch(/user_id/i);
    expect(identityInsert).toMatch(/identity_data/i);

    // The insert sits inside the loop over the four seeded accounts, so it
    // runs for each of them rather than for one hard-coded address.
    const loopStart = executable.search(/FOR\s+acct\s+IN/i);
    const loopEnd = executable.search(/END\s+LOOP/i);
    const identityAt = executable.search(/INSERT\s+INTO\s+auth\.identities/i);
    expect(loopStart).toBeGreaterThan(-1);
    expect(identityAt).toBeGreaterThan(loopStart);
    expect(identityAt).toBeLessThan(loopEnd);

    // And so does the auth.users insert it has to pair with.
    const usersAt = executable.search(/INSERT\s+INTO\s+auth\.users/i);
    expect(usersAt).toBeGreaterThan(loopStart);
    expect(usersAt).toBeLessThan(loopEnd);
  });

  it("confirms the email so nobody has to click a link first", () => {
    expect(executable).toMatch(/email_confirmed_at/);
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — role and approval", () => {
  it("sets portal_role to 'admin'", () => {
    expect(executable).toMatch(/portal_role\s*=\s*'admin'/);
  });

  it("never grants superadmin", () => {
    expect(executable).not.toMatch(/'superadmin'/);
    expect(executable.toLowerCase()).not.toContain("portal_role = 'superadmin'");
  });

  it("never grants the read-only staff tier as the portal role", () => {
    // 'staff' appears as a cert_status value (these are board/staff, not
    // credential holders) — it must never be the portal_role.
    expect(executable).not.toMatch(/portal_role\s*=\s*'staff'/);
    expect(executable).not.toMatch(/portal_role\s*=\s*'member'/);
  });

  it("approves the accounts so they skip the Approvals queue", () => {
    // src/lib/account-approval.ts: anything other than 'approved' sends the
    // account to /account/onboarding and into the admin Approvals list.
    expect(executable).toMatch(/account_status\s*=\s*'approved'/);
    expect(executable).not.toMatch(/account_status\s*=\s*'pending'/);
    expect(executable).not.toMatch(/account_status\s*=\s*'rejected'/);
  });

  it("handles the role-immutability guard instead of being silently reverted", () => {
    // guard_profile_update() pins portal_role for any caller that is not a
    // superadmin or the service_role, and the SQL editor is neither. Without
    // this the paste "succeeds" and leaves four members.
    expect(executable).toMatch(/DISABLE\s+TRIGGER\s+tr_guard_profile_update/i);
    expect(executable).toMatch(/ENABLE\s+TRIGGER\s+tr_guard_profile_update/i);
    // The disable has to come before the role is set, and the re-enable after.
    const disableAt = executable.search(/DISABLE\s+TRIGGER\s+tr_guard_profile_update/i);
    const enableAt = executable.search(/ENABLE\s+TRIGGER\s+tr_guard_profile_update/i);
    const roleAt = executable.search(/portal_role\s*=\s*'admin'/);
    expect(disableAt).toBeLessThan(roleAt);
    expect(roleAt).toBeLessThan(enableAt);
    // And the header has to explain it, because the next person to read this
    // file needs to know why a trigger is being switched off.
    expect(raw).toMatch(/tr_guard_profile_update/);
    expect(raw.toLowerCase()).toContain("role-immutability");
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — the password", () => {
  it("hashes the password with bcrypt via crypt()", () => {
    expect(executable).toMatch(/extensions\.crypt\(\s*'ABCAC123'\s*,\s*extensions\.gen_salt\(\s*'bf'\s*\)\s*\)/);
  });

  it("never stores a plain-text password in a password column", () => {
    // Any assignment to a *password column must go through crypt().
    const assignments = executable.match(/\b[a-z_]*password[a-z_]*\s*(=|:=)\s*[^,;)]+/gi) ?? [];
    for (const assignment of assignments) {
      expect(assignment, `plain-text password: ${assignment}`).toMatch(/crypt\(/i);
    }
    // And the literal must never appear as a bare column value.
    expect(executable).not.toMatch(/encrypted_password\s*=\s*'ABCAC123'/i);
    expect(executable).not.toMatch(/\bpassword\s*=\s*'ABCAC123'/i);
  });

  it("keeps the forced password reset commented out", () => {
    // The file ends with the UPDATE that overwrites a password. It must be
    // documentation, not something a stray Run executes.
    expect(raw).toMatch(/--\s*UPDATE auth\.users/);
    expect(executable).not.toMatch(/UPDATE\s+auth\.users/i);
    // ...and it must point at the dashboard route as the proper way.
    expect(raw).toMatch(/Authentication\s*->\s*Users/);
  });
});

describe("CREATE-ADMIN-ACCOUNTS.sql — the header's own promises", () => {
  it("says it is idempotent", () => {
    expect(raw.toLowerCase()).toContain("idempotent");
  });

  it("says what it does not touch", () => {
    expect(raw).toMatch(/DOES \*?NOT\*? TOUCH/i);
    expect(raw.toLowerCase()).toContain("no member record is created, changed or deleted");
  });

  it("says it creates four new accounts", () => {
    expect(raw.toLowerCase()).toContain("creates four new accounts");
  });

  it("ends with a SELECT that shows the owner the four accounts and their roles", () => {
    const statements = executable
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    const last = statements[statements.length - 1];
    expect(last).toMatch(/^SELECT/i);
    expect(last).toMatch(/portal_role/);
    expect(last).toMatch(/account_status/);
    for (const account of ACCOUNTS) expect(last.toLowerCase()).toContain(account.email);
  });
});
