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

/**
 * 08006 connection_failure — the database did not answer at all.
 *
 * The shape behind both findings here. It is deliberately NOT a constraint or
 * a typo: there is nothing for a staff member to correct and nothing it says
 * about whether the row, or the caller's role, is what they think it is.
 */
const CONNECTION_LOST = {
  code: "08006",
  message: "could not connect to server: Connection refused",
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
 *
 * `op` includes "select" because the READS are a subject too: the
 * invoice-status pre-read and the caller's role read each used to discard
 * their error, and the only way to pin that is to make the read fail.
 *
 * `caller` overrides the cookie-session side. `role` is what the `profiles`
 * read answers with; `roleError` makes that read fail instead, which is the
 * case `role_check_failed` exists for. `user: null` is no session at all.
 */
function setup(
  fail?: { table: string; op: "select" | "update" | "delete"; error: Pg },
  caller: { user?: { id: string } | null; role?: string | null; roleError?: Pg } = {},
) {
  const user = caller.user === undefined ? { id: "admin-1" } : caller.user;
  const role = caller.role === undefined ? "admin" : caller.role;
  serverRef.current = makeClient(user, (table) => {
    if (table !== "profiles") return { data: null };
    if (caller.roleError) return { error: caller.roleError };
    return { data: { portal_role: role } };
  });
  const inner: ResultFor = (table, op): QueryResult => {
    if (fail && table === fail.table && op === fail.op) return { error: fail.error };
    // The invoice-status pre-read, and the document's storage-path lookup.
    if (table === "invoices" && op === "select") return { data: { status: "unpaid" } };
    if (table === "documents" && op === "select") return { data: { file_path: "synthetic/doc.pdf" } };
    return { data: null };
  };
  adminRef.current = makeClient(user, writesLand(inner));
}

/** The invoice-status pre-read answering "no such row for this member". */
function setupNoInvoice() {
  serverRef.current = makeClient({ id: "admin-1" }, (table) =>
    table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
  );
  adminRef.current = makeClient(
    { id: "admin-1" },
    writesLand((table, op) =>
      table === "invoices" && op === "select" ? { data: null } : { data: null },
    ),
  );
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
// The invoice-status pre-read — a read that did not answer is not a missing row
//
// supabase-js RESOLVES a failed query, so readInvoiceStatus's
// `const { data } = await ...` saw no error and returned the same `undefined`
// it returns for "no such row". Both callers map that to `invoice_not_found`,
// whose sentence is "That invoice is no longer there. Reload the page." — a
// claim about a row nobody had looked at, made to the one person whose job is
// to correct the office's billing.
//
// Both directions below: the read-failure case must NOT say the invoice is
// gone, and a genuinely missing invoice must STILL say so. A fix that made
// every miss read as a database failure would be the same bug facing the other
// way, and it is the one a careless `if (!current.ok) return read_failed`
// would introduce.
// ─────────────────────────────────────────────────────────────────────────────

describe("a failed invoice read is never reported as an invoice that is gone", () => {
  for (const [name, run] of [
    ["setInvoiceStatus", () => setInvoiceStatus(MEMBER, INVOICE, "paid")],
    ["updateInvoice", () => updateInvoice(MEMBER, INVOICE, { amount: 25 })],
  ] as const) {
    it(`${name} answers read_failed, not invoice_not_found`, async () => {
      setup({ table: "invoices", op: "select", error: CONNECTION_LOST });
      const res = await run();
      expect(res).toEqual({ ok: false, error: "read_failed" });
      const shown = leaksNothing((res as { error: string }).error, CONNECTION_LOST);
      // The sentence staff actually read must make no claim about the row.
      expect(shown).not.toBe(adminActionMessage("invoice_not_found"));
      expect(shown).not.toBe(adminActionMessage("not_found"));
      expect(shown).not.toMatch(/no longer there|has been deleted|was deleted|does not exist/i);
    });

    it(`${name} writes nothing when the pre-read did not answer`, async () => {
      // Fail closed. The whole point of the pre-read is to refuse a write it
      // could not check, so a read failure must not fall through to the update.
      setup({ table: "invoices", op: "select", error: CONNECTION_LOST });
      await run();
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
      expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
    });

    it(`${name} sends the real read failure to the server log`, async () => {
      setup({ table: "invoices", op: "select", error: CONNECTION_LOST });
      await run();
      // Unquoted fragments: console.error escapes quotes in an object.
      expect(logText()).toContain("could not connect");
      expect(logText()).toContain("08006");
      expect(logText()).toContain("admin/member:invoice-read");
    });

    it(`${name} STILL reports a genuinely missing invoice as missing`, async () => {
      // The over-firing twin. `data: null` with NO error is the real "no such
      // row for this member", and that sentence is the correct one there.
      setupNoInvoice();
      expect(await run()).toEqual({ ok: false, error: "invoice_not_found" });
      expect(adminActionMessage("invoice_not_found")).toMatch(/no longer there/i);
      expect(logText()).toBe("");
    });

    it(`${name} STILL goes through when the pre-read answers`, async () => {
      // The other over-firing twin: a read branch added in front of a write is
      // exactly where a working action gets broken by accident.
      setup();
      expect(await run()).toEqual({ ok: true });
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(1);
      expect(logText()).toBe("");
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// The caller's role read — "we could not check" is not "you are not allowed"
//
// requireCaller discarded the `profiles` error the same way, so a role lookup
// that did not answer left `role` null, `isAdminRole(null)` false, and every
// one of the four actions answered `forbidden`: "Your access level cannot make
// this change. Ask an administrator." Said to an administrator, about their
// own account, with the wrong next step attached.
//
// Failing closed is correct and is pinned below. Only the sentence moves.
// ─────────────────────────────────────────────────────────────────────────────

describe("a failed role read is not reported as a refusal", () => {
  const CALLS = [
    ["setInvoiceStatus", () => setInvoiceStatus(MEMBER, INVOICE, "paid")],
    ["updateInvoice", () => updateInvoice(MEMBER, INVOICE, { amount: 25 })],
    ["setApplicationReview", () => setApplicationReview(MEMBER, APPLICATION, { admin_notes: "x" })],
    ["deleteDocument", () => deleteDocument(MEMBER, DOCUMENT)],
  ] as const;

  for (const [name, run] of CALLS) {
    it(`${name} answers role_check_failed, not forbidden`, async () => {
      setup(undefined, { roleError: CONNECTION_LOST });
      const res = await run();
      expect(res).toEqual({ ok: false, error: "role_check_failed" });
      const shown = leaksNothing((res as { error: string }).error, CONNECTION_LOST);
      expect(shown).not.toBe(adminActionMessage("forbidden"));
      // `forbidden` sends them to find a colleague; this one must not, because
      // nobody has established that their access is the problem.
      expect(shown).not.toMatch(/ask an administrator/i);
      expect(shown).toMatch(/try again/i);
    });

    it(`${name} still fails CLOSED when the role read did not answer`, async () => {
      setup(undefined, { roleError: CONNECTION_LOST });
      await run();
      // Not one call on the service-role client: the action returns before it
      // is even constructed.
      expect(adminRef.current!.calls).toHaveLength(0);
    });

    it(`${name} sends the real role-read failure to the server log`, async () => {
      setup(undefined, { roleError: CONNECTION_LOST });
      await run();
      expect(logText()).toContain("could not connect");
      expect(logText()).toContain("08006");
      expect(logText()).toContain("admin/member:caller-role");
    });

    it(`${name} STILL forbids a caller whose role really is too low`, async () => {
      // The over-firing twin. The role read ANSWERS, and it answers "member" —
      // that is a refusal, and it must keep saying so.
      setup(undefined, { role: "member" });
      expect(await run()).toEqual({ ok: false, error: "forbidden" });
      expect(adminRef.current!.calls).toHaveLength(0);
      expect(logText()).toBe("");
    });

    it(`${name} STILL answers unauthorized with no session at all`, async () => {
      setup(undefined, { user: null, role: null });
      expect(await run()).toEqual({ ok: false, error: "unauthorized" });
      expect(logText()).toBe("");
    });
  }

  it("a real admin is still let through", async () => {
    setup(undefined, { role: "admin" });
    expect(await setInvoiceStatus(MEMBER, INVOICE, "paid")).toEqual({ ok: true });
    expect(logText()).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The four new sentences
// ─────────────────────────────────────────────────────────────────────────────

describe("the tokens these sites introduce read as staff copy", () => {
  for (const token of ["amount_too_large", "invalid_date", "read_failed", "role_check_failed"]) {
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

describe("the read-failure sentences are not the sentences they used to be", () => {
  it("read_failed and invoice_not_found are different sentences", () => {
    // If these ever collapse into one, the defect is back whatever the token
    // says: the staff member is told the invoice is gone on a read nobody
    // completed.
    expect(adminActionMessage("read_failed")).not.toBe(adminActionMessage("invoice_not_found"));
    expect(adminActionMessage("invoice_not_found")).toMatch(/no longer there/i);
    expect(adminActionMessage("read_failed")).not.toMatch(/no longer there/i);
  });

  it("role_check_failed and forbidden are different sentences", () => {
    expect(adminActionMessage("role_check_failed")).not.toBe(adminActionMessage("forbidden"));
    expect(adminActionMessage("forbidden")).toMatch(/ask an administrator/i);
    expect(adminActionMessage("role_check_failed")).not.toMatch(/ask an administrator/i);
  });

  it("neither of them is the generic sentence either", () => {
    // The generic copy would be a regression in the other direction: it says
    // "That change could not be saved", which is true but drops the one fact
    // staff need — that nothing was established about the record or the caller.
    for (const token of ["read_failed", "role_check_failed"]) {
      expect(adminActionMessage(token), token).not.toBe(ADMIN_ACTION_FAILED);
    }
  });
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

  it("masks at four writes and logs at every translate branch", () => {
    // Four `logAndMask` calls — one per write, including the fallback under
    // each translate branch — and a console.error beside each translation, so
    // no site can fail without the office getting a log line.
    //
    // Was `toBe(2)`: the two SQLSTATE translations at the writes
    // (`amount_too_large`, `invalid_date`). It is four now because the two
    // READS translate as well — `read_failed` in readInvoiceStatus and
    // `role_check_failed` in requireCaller — and each logs the provider reason
    // the same way. The count is the point: a translate branch that returned a
    // token without logging would leave the office nothing to diagnose.
    expect((code().match(/logAndMask\(/g) ?? []).length).toBe(4);
    expect((code().match(/console\.error\(/g) ?? []).length).toBe(4);
    expect(code()).toContain("ADMIN_ACTION_FAILED");
    expect(code()).toContain("describeError(error)");
  });

  /**
   * One function's text, so an absence assertion can be scoped to the read it
   * is about.
   *
   * File-wide absence would be wrong here: deleteDocument's storage-path
   * lookup is a THIRD `const { data } = await ...`, and that one is deliberate
   * — it is wrapped in try/catch, marked best-effort, and its result only
   * decides whether an object is cleaned out of the bucket. It makes no
   * statement to a staff member, so it is not this change's subject and must
   * not be banned by a rule aimed at the two reads that did.
   */
  function fnBody(name: string): string {
    const src = code();
    const at = src.indexOf(`async function ${name}(`);
    expect(at, `${name} is no longer in this file`).toBeGreaterThan(-1);
    const rest = src.slice(at + 1);
    const end = rest.search(/\n(?:export async function|async function|function|type |const )/);
    return rest.slice(0, end === -1 ? rest.length : end);
  }

  it("binds the error on BOTH reads, which is what made them lie", () => {
    // The defect in one line each: `const { data } = await ...` resolves with
    // `{ data: null, error }` on failure and binds nothing, so the failure was
    // indistinguishable from an absent row / an absent role. Pinned as the
    // destructures themselves, because that is where it has to be fixed — a
    // later `if (error)` is unreachable if the error was never bound.
    const invoiceRead = fnBody("readInvoiceStatus");
    expect(invoiceRead).toContain("const { data, error } = await admin");
    expect(invoiceRead).toContain('return { ok: false, error: "read_failed" }');
    expect(invoiceRead).toContain('return { ok: false, error: "invoice_not_found" }');
    // And it may not go back to dropping it.
    expect(invoiceRead).not.toContain("const { data } = await admin");

    const callerRead = fnBody("requireCaller");
    expect(callerRead).toContain("const { data: profile, error } = await sb");
    expect(callerRead).toContain('return { ok: false, error: "role_check_failed" }');
    expect(callerRead).not.toContain("const { data: profile } = await sb");
  });

  it("still fails closed on a role read that did not answer", () => {
    // The refusal has to come BEFORE the role gate, not instead of it: the
    // sentence changed, the authorization did not. `isAdminRole` must still be
    // the only thing that lets a caller past.
    const roleCheck = code().indexOf('error: "role_check_failed"');
    const adminClient = code().indexOf("createSupabaseAdminClient()", roleCheck);
    expect(roleCheck).toBeGreaterThan(-1);
    // Every gate still reads the role through isAdminRole.
    expect((code().match(/isAdminRole\(caller\.role\)/g) ?? []).length).toBe(4);
    // and the role-check refusal is inside requireCaller, above every action.
    expect(adminClient).toBeGreaterThan(roleCheck);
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
    //
    // Was two lines, both at the writes, and both required to carry
    // `member=${memberId}`. There are four now, and the fourth is the caller's
    // role read, which happens before any member is in scope — it identifies
    // the SIGNED-IN STAFF MEMBER instead, as `caller=${user.id}`. So the
    // requirement is "names a subject by id", which is the rule that was
    // actually meant, and the name/email ban below is unchanged and applies to
    // all four.
    const logs = [...code().matchAll(/console\.error\(\s*`([^`]*)`/g)].map((m) => m[1]);
    expect(logs.length).toBe(4);
    for (const line of logs) {
      expect(line).not.toMatch(/email|first_name|last_name|\bname\b/i);
      expect(line, line).toMatch(/(?:member=\$\{memberId\}|caller=\$\{user\.id\})/);
    }
    // Three of the four are about a member's record and still say which member.
    expect(logs.filter((l) => /member=\$\{memberId\}/.test(l))).toHaveLength(3);
    expect(logs.filter((l) => /caller=\$\{user\.id\}/.test(l))).toHaveLength(1);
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
