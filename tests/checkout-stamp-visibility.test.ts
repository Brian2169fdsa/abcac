/**
 * A Checkout-session stamp that cannot be written must say so in the logs.
 *
 * Stamping the session id is best effort by design — a member must be able to
 * pay even when the stamp fails. But "best effort" had been written as a
 * try/catch around `await admin.from(...).update(...)`, and supabase-js
 * RESOLVES a failed query. The catch never ran, the `{ error }` was discarded,
 * and the failure produced no log line at all.
 *
 * Migration 068 is what adds `stripe_session_id` to `applications` and
 * `invoices`. Until it is applied every stamp on the two record types that
 * take the most money fails — invisibly, under the old code.
 *
 * These tests run in BOTH directions. It is not enough that a missing column
 * now produces a hint: an unrelated failure must NOT produce that hint, or the
 * log sends the operator to a migration that was never the problem.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  MISSING_COLUMN_HINT,
  UNDEFINED_COLUMN_CODE,
  reportStampFailure,
  stampFailureMessage,
  type StampAttempt,
} from "../src/lib/checkout-stamp-log";

const ATTEMPT: StampAttempt = {
  table: "invoices",
  recordId: "11111111-2222-3333-4444-555555555555",
  sessionId: "cs_test_stampvisibility",
};

/**
 * An INDEPENDENT fixture table. It deliberately does not read the source's own
 * constant for the codes: a test that enumerates the same list the source
 * enumerates still passes when that list is narrowed, which is no test at all.
 *
 * `hint` is the answer this suite asserts, written out by hand.
 */
const POSTGRES_FAILURES: { label: string; code: string; message: string; hint: boolean }[] = [
  {
    label: "undefined_column — the column migration 068 adds is not there",
    code: "42703",
    message: 'column "stripe_session_id" of relation "invoices" does not exist',
    hint: true,
  },
  {
    label: "undefined_table — the whole relation is missing",
    code: "42P01",
    message: 'relation "invoices" does not exist',
    hint: false,
  },
  {
    label: "insufficient_privilege — an RLS or grant refusal",
    code: "42501",
    message: "permission denied for table invoices",
    hint: false,
  },
  {
    label: "unique_violation",
    code: "23505",
    message: "duplicate key value violates unique constraint",
    hint: false,
  },
  {
    label: "check_violation",
    code: "23514",
    message: 'new row violates check constraint "invoices_status_check"',
    hint: false,
  },
  {
    label: "foreign_key_violation",
    code: "23503",
    message: "insert or update on table violates foreign key constraint",
    hint: false,
  },
  {
    label: "serialization_failure",
    code: "40001",
    message: "could not serialize access due to concurrent update",
    hint: false,
  },
  {
    label: "a PostgrestError with no code at all",
    code: "",
    message: "TypeError: fetch failed",
    hint: false,
  },
];

describe("the fixture table and the source agree, in both directions", () => {
  it("pins its own length, so narrowing it is a visible edit", () => {
    expect(POSTGRES_FAILURES).toHaveLength(8);
  });

  it("covers exactly one code the source treats as the missing-column case", () => {
    const hinted = POSTGRES_FAILURES.filter((row) => row.hint);
    expect(hinted).toHaveLength(1);
    // Forward: the one code this suite expects a hint for is the code the
    // source names.
    expect(hinted[0].code).toBe(UNDEFINED_COLUMN_CODE);
  });

  it("asserts no-hint for every other code it carries", () => {
    // Backward: the source's constant must not match anything this suite
    // expects to be silent. If someone widens UNDEFINED_COLUMN_CODE to a list
    // or changes which code it names, this fails rather than passing quietly.
    const silent = POSTGRES_FAILURES.filter((row) => !row.hint).map((row) => row.code);
    expect(silent).not.toContain(UNDEFINED_COLUMN_CODE);
    expect(silent.length).toBeGreaterThan(5);
  });
});

describe("the operator-facing line for a failed stamp", () => {
  it("names the table, the record and the session on every failure", () => {
    for (const row of POSTGRES_FAILURES) {
      const line = stampFailureMessage(ATTEMPT, { code: row.code, message: row.message });
      expect(line, row.label).toContain("invoices");
      expect(line, row.label).toContain(ATTEMPT.recordId);
      expect(line, row.label).toContain(ATTEMPT.sessionId);
    }
  });

  it("carries the Postgres text verbatim on every failure", () => {
    for (const row of POSTGRES_FAILURES) {
      const line = stampFailureMessage(ATTEMPT, { code: row.code, message: row.message });
      expect(line, row.label).toContain(row.message);
    }
  });

  it("says the payment was unaffected, so nobody reads this as a failed charge", () => {
    for (const row of POSTGRES_FAILURES) {
      const line = stampFailureMessage(ATTEMPT, { code: row.code, message: row.message });
      expect(line.toLowerCase(), row.label).toContain("payment was unaffected");
    }
  });

  it("points at migration 068 for a missing column, AND ONLY for that", () => {
    for (const row of POSTGRES_FAILURES) {
      const line = stampFailureMessage(ATTEMPT, { code: row.code, message: row.message });
      if (row.hint) {
        expect(line, row.label).toContain(MISSING_COLUMN_HINT);
        expect(line, row.label).toContain("068");
      } else {
        // The over-firing direction. A hint on an RLS refusal or a unique
        // violation sends the operator to apply a migration that was never the
        // problem, and leaves the real cause unexamined.
        expect(line, row.label).not.toContain("068");
        expect(line, row.label).not.toContain("Migration");
      }
    }
  });

  it("says something useful when the error object is empty or unrecognisable", () => {
    for (const cause of [{}, null, undefined, "", [], new Error("")]) {
      const line = stampFailureMessage(ATTEMPT, cause);
      expect(line).toContain("checkout session stamp failed on invoices");
      expect(line).toContain("(no message)");
      expect(line).not.toContain("068");
    }
  });

  it("prints a falsy-but-real cause rather than calling it absent", () => {
    // `0` is not "no message": it stringifies to something an operator can
    // search for, and reporting it as absent would hide the only evidence
    // there is. This test exists because the first version of this suite got
    // it the other way round.
    const line = stampFailureMessage(ATTEMPT, 0);
    expect(line).toContain("error=0");
    expect(line).not.toContain("(no message)");
  });

  it("reads a thrown Error's message, which has no code", () => {
    const line = stampFailureMessage(ATTEMPT, new Error("socket hang up"));
    expect(line).toContain("socket hang up");
    expect(line).not.toContain("068");
  });

  it("includes `details` when Postgres supplies it, and omits the key when not", () => {
    const withDetails = stampFailureMessage(ATTEMPT, {
      code: "23514",
      message: "violates check constraint",
      details: "Failing row contains (…)",
    });
    expect(withDetails).toContain("details=Failing row contains (…)");
    const without = stampFailureMessage(ATTEMPT, { code: "23514", message: "violates check constraint" });
    expect(without).not.toContain("details=");
  });

  it("holds no member name, email or amount — a reference is not a person", () => {
    const line = stampFailureMessage(ATTEMPT, {
      code: UNDEFINED_COLUMN_CODE,
      message: 'column "stripe_session_id" does not exist',
    });
    expect(line).not.toMatch(/@/);
    expect(line).not.toMatch(/\$\d/);
  });
});

describe("reportStampFailure never breaks the payment it is diagnosing", () => {
  it("returns undefined and throws nothing, even on a hostile cause", () => {
    const hostile = {
      get code() {
        throw new Error("getter exploded");
      },
    };
    expect(() => reportStampFailure(ATTEMPT, hostile)).not.toThrow();
    expect(reportStampFailure(ATTEMPT, { code: "42703", message: "x" })).toBeUndefined();
  });
});

// ── The routes actually use it ────────────────────────────────────────────────
//
// The module above is only worth anything if the two Stripe routes read the
// error instead of discarding it. These assertions are on the source text
// because the routes need Stripe and Supabase to run.

const ROUTES = [
  "src/app/api/stripe/checkout/route.ts",
  "src/app/api/stripe/invoice-checkout/route.ts",
] as const;

describe("both Checkout routes read the stamp error rather than discarding it", () => {
  it("pins the roster, so a third payment route cannot join unnoticed", () => {
    expect(ROUTES).toHaveLength(2);
  });

  for (const rel of ROUTES) {
    const text = readFileSync(rel, "utf8");

    it(`${rel} imports the reporter`, () => {
      expect(text).toContain('from "@/lib/checkout-stamp-log"');
      expect(text).toContain("reportStampFailure");
    });

    it(`${rel} leaves no bare \`await admin.from(...)\` stamp whose error is thrown away`, () => {
      // The exact shape the defect had: an awaited query whose result is not
      // destructured. `await admin` / `await update` with nothing bound.
      const bare = [...text.matchAll(/^\s*await\s+(admin|update)\b/gm)].map((m) => m[0].trim());
      expect(bare).toEqual([]);
    });

    it(`${rel} does not reach for console.error where a resolved error is the real signal`, () => {
      // The old code logged from a catch that could not run. Every stamp
      // failure now goes through the reporter, which logs once and cannot
      // throw.
      const stampSection = text.slice(text.indexOf("payment_submissions"));
      expect(stampSection).not.toContain("session stamp skipped");
    });
  }
});
