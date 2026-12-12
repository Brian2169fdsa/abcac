// ABCAC — the Approve / Reject control on the accounts page shows its own words.
//
// The reported defect was `alert("Approve failed: " + error.message)`: a raw
// Postgres/Supabase sentence in a browser dialog, on the page staff use most.
// The control now does what the other admin controls in this repo do — run the
// failure through `logAndMask` (real detail to the console, one plain sentence
// returned) and render that sentence inline under the buttons.
//
// This is a source-level guard, not a render test: the control is a client
// component and the test env is node (no jsdom, by project rule). The three
// things that matter are all visible in the source — no `alert(`, no provider
// `.message` on a path to the UI, and the inline notice is actually rendered.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { logAndMask, describeError } from "@/lib/member-safe-error";
import { ADMIN_WRITE_MISSED } from "@/lib/scoped-write";

const ROOT = path.resolve(__dirname, "..");
const FILE = path.join(ROOT, "src", "components", "admin", "account-approval-actions.tsx");
const source = readFileSync(FILE, "utf8");

describe("account-approval-actions.tsx never puts a database error in front of staff", () => {
  it("calls no alert() at all", () => {
    expect(source).not.toMatch(/\balert\s*\(/);
  });

  it("reads no .message off anything", () => {
    // Covers error.message, err.message, (error as Error).message, ?.message.
    expect(source).not.toMatch(/\.\s*message\b/);
    expect(source).not.toMatch(/\?\.\s*message\b/);
  });

  it("masks both failures through logAndMask with the component's own copy", () => {
    expect(source).toContain('logAndMask("admin-approve-account", error, APPROVE_FAILED)');
    expect(source).toContain('logAndMask("admin-reject-account", error, REJECT_FAILED)');
    expect(source).toContain('from "@/lib/member-safe-error"');
  });

  it("the copy it shows is plain English, not a database sentence", () => {
    const copy = [...source.matchAll(/^const (?:APPROVE|REJECT)_FAILED =\s*\n?\s*"([^"]+)"/gm)].map((m) => m[1]);
    expect(copy).toHaveLength(2);
    for (const line of copy) {
      expect(line).toMatch(/could not be (approved|rejected)/);
      expect(line).not.toMatch(/constraint|relation|supabase|postgres|rls|null|violates|PGRST|\bSQL\b/i);
    }
  });

  it("renders the masked sentence inline under the buttons", () => {
    expect(source).toContain("setNotice(logAndMask(");
    expect(source).toContain("{notice && <p");
    // setNotice(null) clears the previous failure when the staffer retries.
    expect(source).toContain("setNotice(null)");
  });

  it("the only thing it ever shows is state it set itself from a constant", () => {
    // Three shapes are allowed, and nothing else: `null` to clear the line, a
    // `logAndMask(...)` return, and a SCREAMING_CASE identifier — the repo's
    // convention for reviewed, module-level copy. The identifier must actually
    // be imported or declared here, so a local variable holding a provider
    // sentence cannot sneak in under a capitalised name.
    const shown = [...source.matchAll(/setNotice\(([^;]+?)\);/g)].map((m) => m[1].trim());
    expect(shown.length).toBeGreaterThan(0);
    const named = new Set<string>();
    for (const arg of shown) {
      if (arg === "null" || arg.startsWith("logAndMask(")) continue;
      expect(arg).toMatch(/^[A-Z][A-Z0-9_]*$/);
      named.add(arg);
    }
    // At least one such constant is in play — the zero-row write branch uses
    // one — so this loop is not vacuous.
    expect(named.size).toBeGreaterThan(0);
    for (const name of named) {
      const imported = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"@/lib/`).test(source);
      const declared = new RegExp(`^const ${name} =`, "m").test(source);
      expect(imported || declared).toBe(true);
    }
  });

  it("the zero-row write branch shows that reviewed copy, not a success", () => {
    // A PostgREST UPDATE that matches no row returns no error, so an RLS
    // refusal used to leave the member emailed a welcome for an account that
    // was never approved. Both writes ask for the row back and stop without it.
    expect(source).toContain('from "@/lib/scoped-write"');
    expect(source).toContain("if (!writeLanded(approved)) { setNotice(ADMIN_WRITE_MISSED); return; }");
    expect(source).toContain("if (!writeLanded(rejected)) { setNotice(ADMIN_WRITE_MISSED); return; }");
    expect(ADMIN_WRITE_MISSED).not.toMatch(/constraint|relation|supabase|postgres|PGRST|\bSQL\b/i);
  });
});

describe("logAndMask is what makes that safe", () => {
  const dbError = {
    code: "23514",
    message: 'new row for relation "profiles" violates check constraint "profiles_account_status_check"',
    details: "Failing row contains (…)",
    hint: null,
  };

  it("returns the caller's sentence, never the provider's", () => {
    const shown = logAndMask("test-approve", dbError, "This account could not be approved.");
    expect(shown).toBe("This account could not be approved.");
    expect(shown).not.toContain("constraint");
    expect(shown).not.toContain("profiles");
  });

  it("keeps the real detail available to staff in the log line", () => {
    expect(describeError(dbError)).toContain("profiles_account_status_check");
    expect(describeError(dbError)).toContain("code=23514");
  });
});
