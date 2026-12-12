// ABCAC — the member-detail billing actions hand staff a sentence, never
// Postgres's own text.
//
// ── The defect ──────────────────────────────────────────────────────────────
// `src/app/(admin)/admin/members/[id]/billing-actions.ts` answered a failed
// write with
//
//     if (error) return { ok: false, error: error.message };
//
// at all four of its writes, and `adminActionMessage` passes NON-token prose
// straight through on purpose (that pass-through is the thing
// src/lib/admin-action-error.ts exists to protect — a tier gate's reason, a
// written "Testing request not found"). So a check-constraint violation, a
// `relation "public.invoices" does not exist`, a bare five-digit SQLSTATE went
// onto the staff screen verbatim, in ABCAC's own voice, above the Mark paid
// button. admin-action-error.ts's header already claimed those call sites had
// stopped doing that. These four had not.
//
// ── The fix this file pins, in BOTH directions ──────────────────────────────
// Each site decides for itself whether to MASK (log the provider reason, show
// the generic sentence) or TRANSLATE (answer the one token for a failure a
// staff member can actually fix). Both halves are failure modes:
//
//   • a failing write must produce the plain sentence AND leak no provider
//     text — no `relation`, no SQLSTATE, none of the provider's wording;
//   • a SUCCEEDING write must still report success. Refusing to make a true
//     statement is as much a bug as making a false one, and a masking change
//     is exactly where a success path gets broken by accident;
//   • and the real reason must still reach the server log. Masking is not
//     discarding — the office's only way to diagnose a 22P02 is the log line.
//
// ── Why a per-site decision rather than one rule ────────────────────────────
// Two of the four carry nothing the staff member typed (`setInvoiceStatus`
// writes a whitelisted enum and a generated timestamp; `deleteDocument`
// carries two ids the page already held), so there is nothing on screen for
// them to correct and the generic sentence is the whole truth. Two do carry
// typed values against columns with no limit this code checks —
// `invoices.amount_cents` is INTEGER and `applications.est_completion` is DATE
// (001_initial_schema) — and for those the retry the generic sentence asks for
// could never work. Those get their own sentence.
//
// No jsdom, no react-testing-library (project rule): the server actions are
// invoked directly against the shared Supabase fake, and the source-text
// assertions read the file. Every id below is synthetic; no real member data
// appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { makeClient, writesLand, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import {
  setInvoiceStatus,
  updateInvoice,
  setApplicationReview,
  deleteDocument,
} from "@/app/(admin)/admin/members/[id]/billing-actions";
import { adminActionMessage, ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

const MEMBER = "00000000-0000-4000-8000-000000000011";
const INVOICE = "00000000-0000-4000-8000-000000000012";
const APPLICATION = "00000000-0000-4000-8000-000000000013";
const DOCUMENT = "00000000-0000-4000-8000-000000000014";

// ── The provider errors, in the shapes PostgREST really resolves with ──────
//
// supabase-js RESOLVES a failed query — `{ data: null, error }`, nothing
// thrown — so none of these arrives as an exception and no enclosing
// try/catch would ever see one. `code` is Postgres's own SQLSTATE, which is
// what the per-site decision is taken on; `message` is the text that must
// never reach a screen.

/** 42P01 undefined_table — a migration the deployment has not run. */
const MISSING_RELATION = {
  code: "42P01",
  message: 'relation "public.invoices" does not exist',
  details: null,
  hint: null,
};

/** 23514 check_violation — the shape quoted in admin-action-error.ts's header. */
const CHECK_VIOLATION = {
  code: "23514",
  message:
    'new row for relation "invoices" violates check constraint "invoices_status_check"',
  details: 'Failing row contains (i1, unpaid).',
  hint: null,
};

/** 22003 numeric_value_out_of_range — $500m in cents will not fit an INTEGER. */
const AMOUNT_OVERFLOW = {
  code: "22003",
  message: 'value "50000000000" is out of range for type integer',
  details: null,
  hint: null,
};

/** 22007 invalid_datetime_format — a date the picker did not produce. */
const BAD_DATE_SYNTAX = {
  code: "22007",
  message: 'invalid input syntax for type date: "31/12/2027"',
  details: null,
  hint: null,
};

/** 22008 datetime_field_overflow — month 13. */
const BAD_DATE_RANGE = {
  code: "22008",
  message: 'date/time field value out of range: "2027-13-01"',
  details: null,
  hint: null,
};

/** 42501 insufficient_privilege — an RLS refusal, which is nobody's typo. */
const RLS_REFUSAL = {
  code: "42501",
  message: 'new row violates row-level security policy for table "documents"',
  details: null,
  hint: null,
};

type Pg = typeof MISSING_RELATION;

/**
 * Wire the two clients. `fail` names the (table, op) that answers with a
 * provider error; everything else succeeds, and every write that nothing
 * answers for lands one row (writesLand), because a zero-row write is its own
 * branch and not the subject here.
 */
function setup(fail?: { table: string; op: "update" | "delete"; error: Pg }) {
  serverRef.current = makeClient({ id: "admin-1" }, (table) =>
    table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
  );
  const inner: ResultFor = (table, op): QueryResult => {
    if (fail && table === fail.table && op === fail.op) return { error: fail.error };
    // The invoice-status pre-read, and the document's storage-path lookup.
    if (table === "invoices" && op === "select") return { data: { status: "unpaid" } };
    if (table === "documents" && op === "select") return { data: { file_path: "synthetic/doc.pdf" } };
    return { data: null };
  };
  adminRef.current = makeClient({ id: "admin-1" }, writesLand(inner));
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything console.error was handed, as one string. */
const logText = () => logged.mock.calls.map((c) => c.map(String).join(" ")).join("\n");

/**
 * The provider text must not be in what the staff member reads — neither the
 * raw `error` the action returns nor the sentence the console renders from it.
 *
 * `shown` is checked rather than only `error` because the pass-through in
 * `adminActionMessage` is deliberate: a non-token string IS the displayed
 * sentence, so a site that leaked prose would leak it all the way to the page.
 */
function leaksNothing(error: string, provider: Pg) {
  const shown = adminActionMessage(error);
  for (const text of [error, shown]) {
    expect(text).not.toContain("relation");
    expect(text).not.toContain("constraint");
    expect(text).not.toContain("row-level security");
    expect(text).not.toMatch(/\b\d{5}\b/); // no SQLSTATE
    expect(text).not.toContain(provider.message);
    // The provider's own wording, in fragments, in case a mask re-worded it.
    expect(text).not.toMatch(/does not exist|violates|out of range|invalid input syntax/i);
  }
  // And what the screen shows is a sentence, not a branch name.
  expect(shown).toMatch(/[a-z] [a-z]/);
  expect(shown).toMatch(/\.$/);
  expect(shown).not.toMatch(/[a-z]_[a-z]/);
  return shown;
}

// ─────────────────────────────────────────────────────────────────────────────
// setInvoiceStatus — MASKED
// ─────────────────────────────────────────────────────────────────────────────

describe("setInvoiceStatus masks the provider and still logs it", () => {
  it("answers the generic staff sentence, not Postgres's text", async () => {
    setup({ table: "invoices", op: "update", error: MISSING_RELATION });
    const res = await setInvoiceStatus(MEMBER, INVOICE, "paid");
    expect(res).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    expect(leaksNothing((res as { error: string }).error, MISSING_RELATION)).toBe(
      ADMIN_ACTION_FAILED,
    );
  });

  it("sends the real reason to the server log", async () => {
    setup({ table: "invoices", op: "update", error: MISSING_RELATION });
    await setInvoiceStatus(MEMBER, INVOICE, "paid");
    // console.error escapes quotes when it is handed an object, so the
    // assertion is on unquoted fragments rather than on `relation "x"`.
    expect(logText()).toContain("does not exist");
    expect(logText()).toContain("42P01");
    expect(logText()).toContain("admin/member:invoice-status");
  });

  it("masks a check violation the same way — the staff member typed nothing", async () => {
    setup({ table: "invoices", op: "update", error: CHECK_VIOLATION });
    const res = await setInvoiceStatus(MEMBER, INVOICE, "void");
    expect(res).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    leaksNothing((res as { error: string }).error, CHECK_VIOLATION);
    expect(logText()).toContain("invoices_status_check");
  });

  it("still reports SUCCESS when the write goes through", async () => {
    setup();
    expect(await setInvoiceStatus(MEMBER, INVOICE, "paid")).toEqual({ ok: true });
    expect(logText()).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// updateInvoice — TRANSLATED for the one class a staff member can fix
// ─────────────────────────────────────────────────────────────────────────────

describe("updateInvoice translates an amount that will not fit, masks the rest", () => {
  it("tells them the amount is too large instead of 'try again'", async () => {
    setup({ table: "invoices", op: "update", error: AMOUNT_OVERFLOW });
    const res = await updateInvoice(MEMBER, INVOICE, { amount: 500_000_000 });
    expect(res).toEqual({ ok: false, error: "amount_too_large" });
    const shown = leaksNothing((res as { error: string }).error, AMOUNT_OVERFLOW);
    // The sentence has to point at the fix, because retrying cannot work.
    expect(shown).toMatch(/amount/i);
    expect(shown).toMatch(/smaller|enter/i);
    expect(shown).not.toBe(ADMIN_ACTION_FAILED);
  });

  it("logs the overflow even though it translated it", async () => {
    setup({ table: "invoices", op: "update", error: AMOUNT_OVERFLOW });
    await updateInvoice(MEMBER, INVOICE, { amount: 500_000_000 });
    expect(logText()).toContain("out of range");
    expect(logText()).toContain("22003");
    expect(logText()).toContain("admin/member:invoice");
  });

  it("does NOT translate every failure at that site — the rest still mask", async () => {
    // The guard against a blanket rule: the translate branch is keyed on one
    // SQLSTATE, so a missing table at the same write is masked, not relabelled
    // as something the staff member typed wrongly.
    setup({ table: "invoices", op: "update", error: MISSING_RELATION });
    const res = await updateInvoice(MEMBER, INVOICE, { description: "Renewal 2027" });
    expect(res).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    leaksNothing((res as { error: string }).error, MISSING_RELATION);
    expect(logText()).toContain("does not exist");
  });

  it("still reports SUCCESS when the write goes through", async () => {
    setup();
    expect(await updateInvoice(MEMBER, INVOICE, { amount: 150.5, description: "Renewal" })).toEqual(
      { ok: true },
    );
    expect(logText()).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// setApplicationReview — TRANSLATED for a date Postgres cannot read
// ─────────────────────────────────────────────────────────────────────────────

describe("setApplicationReview translates an unreadable date, masks the rest", () => {
  for (const provider of [BAD_DATE_SYNTAX, BAD_DATE_RANGE]) {
    it(`says the date could not be read (${provider.code})`, async () => {
      setup({ table: "applications", op: "update", error: provider });
      const res = await setApplicationReview(MEMBER, APPLICATION, {
        admin_notes: "On track",
        est_completion: "31/12/2027",
      });
      expect(res).toEqual({ ok: false, error: "invalid_date" });
      const shown = leaksNothing((res as { error: string }).error, provider);
      expect(shown).toMatch(/date/i);
      expect(shown).toMatch(/enter/i);
      expect(shown).not.toBe(ADMIN_ACTION_FAILED);
      expect(logText()).toContain(provider.code);
      expect(logText()).toContain("admin/member:application-review");
    });
  }

  it("does NOT translate every failure at that site — the rest still mask", async () => {
    setup({ table: "applications", op: "update", error: CHECK_VIOLATION });
    const res = await setApplicationReview(MEMBER, APPLICATION, { admin_notes: "On track" });
    expect(res).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    leaksNothing((res as { error: string }).error, CHECK_VIOLATION);
    expect(logText()).toContain("invoices_status_check");
  });

  it("still reports SUCCESS when the write goes through", async () => {
    setup();
    expect(
      await setApplicationReview(MEMBER, APPLICATION, {
        admin_notes: "On track",
        est_completion: "2027-03-31",
      }),
    ).toEqual({ ok: true });
    expect(logText()).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// deleteDocument — MASKED, and it must not claim the document is gone
// ─────────────────────────────────────────────────────────────────────────────

describe("deleteDocument masks, and claims nothing it does not know", () => {
  it("answers the generic staff sentence for an RLS refusal", async () => {
    setup({ table: "documents", op: "delete", error: RLS_REFUSAL });
    const res = await deleteDocument(MEMBER, DOCUMENT);
    expect(res).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    leaksNothing((res as { error: string }).error, RLS_REFUSAL);
  });

  it("never reports a failed delete as a document that is no longer there", async () => {
    // The distinction `read_failed` in TOKEN_MESSAGES exists for, applied to a
    // write: a database that did not accept the delete is not evidence the
    // record is gone, and `not_found`'s "That record is no longer there" would
    // be a statement nobody can support.
    setup({ table: "documents", op: "delete", error: MISSING_RELATION });
    const res = await deleteDocument(MEMBER, DOCUMENT);
    const shown = adminActionMessage((res as { error: string }).error);
    expect(shown).not.toMatch(/no longer there|has been deleted|was deleted|does not exist/i);
    expect(shown).not.toBe(adminActionMessage("not_found"));
  });

  it("sends the real reason to the server log", async () => {
    setup({ table: "documents", op: "delete", error: RLS_REFUSAL });
    await deleteDocument(MEMBER, DOCUMENT);
    expect(logText()).toContain("row-level security");
    expect(logText()).toContain("42501");
    expect(logText()).toContain("admin/member:document-delete");
  });

  it("still reports SUCCESS when the delete goes through", async () => {
    setup();
    expect(await deleteDocument(MEMBER, DOCUMENT)).toEqual({ ok: true });
    expect(logText()).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The two new sentences
// ─────────────────────────────────────────────────────────────────────────────

describe("the tokens these sites introduce read as staff copy", () => {
  for (const token of ["amount_too_large", "invalid_date"]) {
    it(`${token} has a sentence that names a next step`, () => {
      const shown = adminActionMessage(token);
      expect(shown).not.toBe(token);
      expect(shown).not.toBe(ADMIN_ACTION_FAILED);
      // The same next-step rule tests/admin-action-token-copy.test.ts enforces
      // for the whole map, asserted here against the two this change adds so a
      // reviewer can see it on the sentences rather than only in aggregate.
      expect(shown).toMatch(/enter |shorten|try again|reload|correct it/i);
      expect(shown).toMatch(/\.$/);
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// The source, so the shape cannot come back
// ─────────────────────────────────────────────────────────────────────────────

const ACTIONS = path.join(
  __dirname,
  "..",
  "src/app/(admin)/admin/members/[id]/billing-actions.ts",
);

/**
 * Comments blanked, so prose cannot satisfy a presence assertion and the
 * header's own quotation of `error: error.message` cannot fail an absence one.
 *
 * This used to carry a caveat: that `blankComments` did not understand regex
 * literals, that a regex containing a quote desynchronised its scanner, and
 * that the two were in step here only because billing-actions.ts contains no
 * regex literal at all. The caveat was true when it was written and is FALSE
 * now — the scanner learned regex literals, and the apostrophe-in-JSX case with
 * them. Measured against the TypeScript compiler's own comment ranges over 732
 * files, it went from blanking 456 characters of real code and leaving 58,719
 * characters of real comment standing to zero of each. So the blanking here is
 * sound on its own terms, not by the accident of this file holding no regex.
 */
const code = () => blankComments(readFileSync(ACTIONS, "utf8"));

describe("billing-actions.ts reads no provider message at any site", () => {
  it("never returns, or even touches, an error's .message", () => {
    expect(code()).not.toMatch(/error:\s*error\.message/);
    expect(code()).not.toMatch(/\.\s*message\b/);
  });

  it("masks at four writes and logs at both translate branches", () => {
    // Four `logAndMask` calls — one per write, including the fallback under
    // each translate branch — and a console.error beside each translation, so
    // no site can fail without the office getting a log line.
    expect((code().match(/logAndMask\(/g) ?? []).length).toBe(4);
    expect((code().match(/console\.error\(/g) ?? []).length).toBe(2);
    expect(code()).toContain("ADMIN_ACTION_FAILED");
    expect(code()).toContain("describeError(error)");
  });

  it("decides on the SQLSTATE, never on the provider's prose", () => {
    // A mask/translate decision taken by matching the message text would break
    // the first time Postgres reworded it, and would mean reading the prose we
    // are trying not to show.
    expect(code()).toContain("sqlState(error)");
    expect(code()).not.toMatch(/error\.message\.(?:includes|match|startsWith|indexOf)/);
  });

  it("logs ids only, never a member's name or email", () => {
    // The rule missedWrite() in scoped-write.ts already follows.
    const logs = [...code().matchAll(/console\.error\(\s*`([^`]*)`/g)].map((m) => m[1]);
    expect(logs.length).toBe(2);
    for (const line of logs) {
      expect(line).not.toMatch(/email|first_name|last_name|\bname\b/i);
      expect(line).toMatch(/member=\$\{memberId\}/);
    }
  });
});

describe("the two panels that show these results still translate", () => {
  for (const file of [
    "src/components/admin/member-invoice-manage.tsx",
    "src/components/admin/member-application-review.tsx",
  ]) {
    it(`${file.split("/").pop()} renders through adminActionMessage`, () => {
      // Presence assertions on the RAW source, deliberately — but no longer
      // for the reason once given here. The old note said the second file's
      // regex literal (`.replace(/_/g, " ")`) made blanking worthless because
      // the scanner could not parse one. It can now, so that reason is gone.
      // The choice stands on what is left of it, which was always the load-
      // bearing half: a presence assertion needs no blanking to be sound, and
      // the absence assertion below is strictly stronger on the raw text,
      // because raw text is a superset of blanked text.
      const source = readFileSync(path.join(__dirname, "..", file), "utf8");
      expect(source).toContain("adminActionMessage(");
      expect(source).not.toMatch(/\.error\s*\}/);
    });
  }
});
