// ABCAC — Certification Sync refuses a member only for a cause it established.
//
// ── The defect ──────────────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query. It hands back `{ data: null, error }`
// and throws nothing, so an enclosing try/catch never sees it either, and a
// failed select yields `data: null` — NOT `[]`. (Verified against
// @supabase/postgrest-js: PostgrestBuilder.processResponse leaves `data` null
// on a non-2xx response, and the fetch-error path resolves `{ data: null,
// error }` unless `throwOnError()` was called; nothing in this repo calls it.)
//
// So in saveCertificationSync:
//
//   const { data: certs } = await admin.from("certifications")...;
//   const result = buildCertSyncPlan(certs ?? []);
//   if (result.ok) plan = result.plan;
//   else if (input.status === "submitted") return { ok: false, error: result.error };
//
// an unreadable `certifications` table became an empty selection, and the
// member — who had just ticked three credentials on a form whose Submit button
// only unlocks once the CLIENT-side plan is valid — was told:
//
//   "Select at least two active certifications with expiration dates to
//    synchronize."
//
// They select them again. It fails again. There is no wording in which that
// loop ends, because the sentence describes something they have already done.
// One read later the same shape reported a lookup that FAILED as a request
// that does not exist: "Certification Sync request not found."
//
// ── What this file proves, in both directions ───────────────────────────────
//   1. A failed read is answered with "we could not check" / "we could not
//      open", which asserts nothing about the selection or the record, and is
//      flagged `unavailable` so the form can render it as a fault.
//   2. The TRUE sentences survive. A member who really selected one credential
//      is still told to select at least two, a request that really is not on
//      the account is still reported missing, and a valid submit still saves.
//      Refusing to make a true statement is as much a bug as making a false
//      one: a form that cannot say what is actually wrong is unusable.
//   3. No Postgres text reaches the member, and the real detail IS logged.
//   4. A draft save is not refused by either change.
//
// The copy fixture and the scenario table below are written out independently
// of the source and cross-checked against it in BOTH directions, with their
// lengths pinned — narrowing the source must shorten no loop here.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// server action is invoked as the plain async function it is, against the
// chainable fake in tests/helpers/supabase-fake.ts.
//
// Every id, name and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { REVIEWED_IN_SUCCESS_TRUTH } from "./helpers/cert-sync-copy-split";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const ACTION_FILE = "src/app/(portal)/account/certification-sync/save-certification-sync.ts";
const FORM_FILE = "src/app/(portal)/account/certification-sync/certification-sync-form.tsx";
const COPY_FILE = "src/lib/cert-sync-refusal-copy.ts";

/** Synthetic signed-in member. */
const MEMBER_ID = "00000000-0000-4000-8000-0000000c5000";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER_ID }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));

import * as copyModule from "@/lib/cert-sync-refusal-copy";
import {
  saveCertificationSync,
  type CertificationSyncInput,
} from "@/app/(portal)/account/certification-sync/save-certification-sync";

// ── The copy, written out here and not imported ────────────────────────────
//
// A rewrite of any sentence has to be made twice and read twice. The two
// cross-checks below then make a DELETED or RENAMED constant fail, and an
// ADDED one fail too, so neither side can quietly shrink.

const EXPECTED_COPY = {
  CERT_SYNC_CERTIFICATIONS_UNAVAILABLE:
    "We could not check your certifications just now, so this request has not been submitted."
    + " That is not a statement about which credentials you selected, or about what ABCAC holds"
    + " for you — your selection is still on this page. Please try again in a moment, and contact"
    + " ABCAC if it keeps happening.",
  CERT_SYNC_REQUEST_UNAVAILABLE:
    "We could not open your saved Certification Sync request just now, so nothing has been"
    + " changed. That is not a statement that it is gone — your request and everything in it are"
    + " still on your record. Please try again in a moment, and contact ABCAC if it keeps"
    + " happening.",
  CERT_SYNC_SELECT_TWO: "Select at least two of your active certifications to synchronize.",
  CERT_SYNC_REQUEST_NOT_FOUND: "Certification Sync request not found.",
} as const;

// REVIEWED_IN_SUCCESS_TRUTH names the copy module's SUCCESS exports, which are
// reviewed sentence by sentence, and in both directions, in
// tests/cert-sync-success-truth.test.ts rather than here. #235 had only
// refusals to review, and every loop in this file is built on `ok: false`: a
// sentence a SUCCESSFUL save prints cannot be proved by a scenario in
// SCENARIOS, and pretending otherwise would have meant loosening them. The
// cross-check below is the UNION of the two fixtures, so this module still
// cannot grow an export that nobody has read.

/** buildCertSyncPlan's own refusals (src/lib/cert-sync.ts) — not this module's. */
const PLAN_REFUSES_ONE =
  "Select at least two active certifications with expiration dates to synchronize.";
const PLAN_REFUSES_SAME_DATE = "These certifications already share the same expiration date.";

/** The two fault sentences: these are the ones that may assert nothing. */
const FAULT_SENTENCES = [
  EXPECTED_COPY.CERT_SYNC_CERTIFICATIONS_UNAVAILABLE,
  EXPECTED_COPY.CERT_SYNC_REQUEST_UNAVAILABLE,
] as const;

// ── A real PostgREST failure shape; its text must never reach a member ─────

const PG_MESSAGE = "permission denied for table certifications";
const dbError = () => ({
  code: "42501",
  message: PG_MESSAGE,
  details: "Failing statement: select id,cert_type from certifications",
  hint: null,
});
const DB_WORDS = /42501|permission denied|Failing statement|PGRST|relation "/i;

// ── Synthetic rows ─────────────────────────────────────────────────────────

const CERT_A = {
  id: "00000000-0000-4000-8000-0000000c5a01",
  cert_type: "CAC",
  cert_number: "SYN-0001",
  expiration_date: "2027-06-30",
  status: "active",
};
const CERT_B = {
  id: "00000000-0000-4000-8000-0000000c5b02",
  cert_type: "LISAC",
  cert_number: "SYN-0002",
  expiration_date: "2028-01-31",
  status: "active",
};
const CERT_C = {
  id: "00000000-0000-4000-8000-0000000c5c03",
  cert_type: "CPRS",
  cert_number: "SYN-0003",
  expiration_date: "2027-11-30",
  status: "active",
};
const THREE_SELECTED = [CERT_A.id, CERT_B.id, CERT_C.id];
const REQUEST_ID = "00000000-0000-4000-8000-0000000c5e04";

/** A complete, valid digital submission; scenarios override one thing at a time. */
function submission(over: Partial<CertificationSyncInput> = {}): CertificationSyncInput {
  return {
    id: null,
    status: "submitted",
    submissionMode: "digital",
    fullName: "Synthetic Member",
    phone: "555-0100",
    certificationIds: THREE_SELECTED,
    signatureName: "Synthetic Member",
    paperDocumentPath: null,
    paperFileName: null,
    ...over,
  };
}

/** What each table/op answers; anything unnamed succeeds with an empty read. */
type Resolve = (table: string, op: Op) => QueryResult;

function run(input: CertificationSyncInput, resolve: Resolve) {
  active = makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
  return saveCertificationSync(input);
}

/** The reads a successful save needs, so a scenario can override just one. */
const healthy: Resolve = (table, op) => {
  if (table === "certifications") return { data: [CERT_A, CERT_B, CERT_C] };
  if (table === "applications" && op === "select") return { data: { id: REQUEST_ID, status: "draft" } };
  if (table === "applications") return { data: { id: REQUEST_ID } };
  return {};
};

/** Compose: `healthy` everywhere except what `over` answers. */
const except = (over: Resolve): Resolve => (table, op) => {
  const given = over(table, op);
  return given.data !== undefined || given.error !== undefined ? given : healthy(table, op);
};

// ── The scenario table, independent of the source's branches ───────────────

interface Scenario {
  name: string;
  input: CertificationSyncInput;
  resolve: Resolve;
  /** The exact sentence the member must be given. */
  says: string;
  /** True only where the cause is ABCAC's — a read or write that did not run. */
  unavailable: boolean;
}

const SCENARIOS: Scenario[] = [
  // ── Faults: the read did not happen, so nothing about the member is known ──
  {
    name: "the certifications read FAILS while three credentials are selected",
    input: submission(),
    resolve: except((table) => (table === "certifications" ? { error: dbError() } : {})),
    says: EXPECTED_COPY.CERT_SYNC_CERTIFICATIONS_UNAVAILABLE,
    unavailable: true,
  },
  {
    name: "the certifications read returns neither rows nor an error",
    input: submission(),
    resolve: except((table) => (table === "certifications" ? { data: null, error: null } : {})),
    says: EXPECTED_COPY.CERT_SYNC_CERTIFICATIONS_UNAVAILABLE,
    unavailable: true,
  },
  {
    name: "the saved-request lookup FAILS",
    input: submission({ id: REQUEST_ID }),
    resolve: except((table, op) =>
      table === "applications" && op === "select" ? { error: dbError() } : {},
    ),
    says: EXPECTED_COPY.CERT_SYNC_REQUEST_UNAVAILABLE,
    unavailable: true,
  },
  // ── Refusals: the read ran, and these sentences are TRUE ──────────────────
  {
    name: "the read succeeds and the member really selected one credential",
    input: submission({ certificationIds: [CERT_A.id] }),
    resolve: except((table) => (table === "certifications" ? { data: [CERT_A] } : {})),
    says: PLAN_REFUSES_ONE,
    unavailable: false,
  },
  {
    // THE OVER-FIRING DIRECTION, and the one the first version of this table
    // missed. The read SUCCEEDS and returns zero rows — reachable whenever the
    // selected ids are not the member's own (a stale page after staff
    // reassigned a credential, or a tampered client), because the query is
    // scoped `.eq("member_id", memberId).in("id", certificationIds)`.
    //
    // `certs` is then `[]` with no error, and the plan's own sentence is TRUE.
    // Widening the fault test to `|| certs.length === 0` looks defensive and
    // would tell a member the portal could not check something it checked
    // perfectly well. Caught by a mutation run after the branch was pushed;
    // the eight mutations before it all left this passing.
    name: "the read succeeds but returns no rows for the selected ids",
    input: submission(),
    resolve: except((table) => (table === "certifications" ? { data: [] } : {})),
    says: PLAN_REFUSES_ONE,
    unavailable: false,
  },
  {
    name: "the member really selected nothing",
    input: submission({ certificationIds: [] }),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_SELECT_TWO,
    unavailable: false,
  },
  {
    name: "the two selected credentials really expire on the same day",
    input: submission({ certificationIds: [CERT_A.id, CERT_B.id] }),
    resolve: except((table) =>
      table === "certifications"
        ? { data: [CERT_A, { ...CERT_B, expiration_date: CERT_A.expiration_date }] }
        : {},
    ),
    says: PLAN_REFUSES_SAME_DATE,
    unavailable: false,
  },
  {
    name: "the lookup succeeds and the request really is not on the account",
    input: submission({ id: REQUEST_ID }),
    resolve: except((table, op) =>
      table === "applications" && op === "select" ? { data: null, error: null } : {},
    ),
    says: EXPECTED_COPY.CERT_SYNC_REQUEST_NOT_FOUND,
    unavailable: false,
  },
  {
    name: "the request really is past the editable statuses",
    input: submission({ id: REQUEST_ID }),
    resolve: except((table, op) =>
      table === "applications" && op === "select"
        ? { data: { id: REQUEST_ID, status: "under_review" } }
        : {},
    ),
    says: "This request is already being reviewed.",
    unavailable: false,
  },
  {
    name: "the member really left the legal name blank",
    input: submission({ fullName: "   " }),
    resolve: healthy,
    says: "Enter your full legal name.",
    unavailable: false,
  },
  {
    name: "the member really did not sign",
    input: submission({ signatureName: "" }),
    resolve: healthy,
    says: "Type your full name to sign the request.",
    unavailable: false,
  },
  {
    name: "a paper submission really has no upload",
    input: submission({ submissionMode: "paper", paperDocumentPath: null }),
    resolve: healthy,
    says: "Upload your completed paper form.",
    unavailable: false,
  },
];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ── The copy, cross-checked both ways ──────────────────────────────────────

describe("the sentences the save path may produce", () => {
  it("every fixture sentence is the module's, verbatim", () => {
    const exported = copyModule as unknown as Record<string, string>;
    for (const [name, sentence] of Object.entries(EXPECTED_COPY)) {
      expect(exported[name], `${name} has been reworded or removed`).toBe(sentence);
    }
  });

  it("the module exports nothing either fixture has reviewed", () => {
    expect(
      Object.keys(copyModule).sort(),
      "a new member-facing sentence was added without being reviewed in this file or in "
        + "tests/cert-sync-success-truth.test.ts",
    ).toEqual([...Object.keys(EXPECTED_COPY), ...REVIEWED_IN_SUCCESS_TRUTH].sort());
  });

  it("the fixture is the size it was reviewed at", () => {
    // Pinned so that deleting a constant AND its fixture entry together still
    // fails, rather than quietly shortening every loop above.
    expect(Object.keys(EXPECTED_COPY)).toHaveLength(4);
    expect(SCENARIOS).toHaveLength(12);
    // Pinned from this side too: moving a sentence into the sibling file's
    // remit is a decision, not a way of shortening the union above.
    expect(REVIEWED_IN_SUCCESS_TRUTH).toHaveLength(4);
  });

  it("every fixture sentence is actually proved by a scenario", () => {
    const said = new Set(SCENARIOS.map((s) => s.says));
    for (const [name, sentence] of Object.entries(EXPECTED_COPY)) {
      expect(said.has(sentence), `${name} is never exercised`).toBe(true);
    }
  });

  it("a fault sentence names no action over the thing it could not check", () => {
    for (const sentence of FAULT_SENTENCES) {
      expect(sentence).toMatch(/^We could not /);
      // The claim it replaces, refused by name — the house construction from
      // REQUIREMENT_UNAVAILABLE_NOTE in src/lib/ceu-compliance.ts.
      expect(sentence).toMatch(/That is not a statement/);
      // Never the imperative the member has already obeyed.
      expect(sentence).not.toMatch(/select (at least|two|more|your)/i);
      // No figure, date or count can be real when the read failed.
      expect(sentence).not.toMatch(/\d/);
      expect(sentence).not.toMatch(DB_WORDS);
    }
    // And it says the member's work is intact, which is why it is safe to
    // leave them on the page rather than sending them back to the start.
    expect(EXPECTED_COPY.CERT_SYNC_CERTIFICATIONS_UNAVAILABLE).toMatch(/still on this page/);
    expect(EXPECTED_COPY.CERT_SYNC_REQUEST_UNAVAILABLE).toMatch(/still on your record/);
  });

  it("a fault is not worded as the refusal it replaces", () => {
    for (const sentence of FAULT_SENTENCES) {
      expect(sentence).not.toBe(EXPECTED_COPY.CERT_SYNC_SELECT_TWO);
      expect(sentence).not.toBe(EXPECTED_COPY.CERT_SYNC_REQUEST_NOT_FOUND);
      expect(sentence).not.toBe(PLAN_REFUSES_ONE);
    }
  });
});

// ── The behaviour, scenario by scenario ────────────────────────────────────

describe("saveCertificationSync answers each cause with its own sentence", () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const result = await run(scenario.input, scenario.resolve);
      expect(result.ok, `expected a refusal: ${scenario.says}`).toBe(false);
      if (result.ok) return;
      expect(result.error).toBe(scenario.says);
      // `unavailable` is what the form branches on, so it is asserted in both
      // directions: present only where the cause really is ABCAC's.
      expect(result.unavailable ?? false, scenario.name).toBe(scenario.unavailable);
    });
  }

  it("no refusal, of any cause, carries Postgres text", async () => {
    for (const scenario of SCENARIOS) {
      const result = await run(scenario.input, scenario.resolve);
      if (result.ok) continue;
      expect(result.error).not.toContain(PG_MESSAGE);
      expect(result.error).not.toMatch(DB_WORDS);
    }
  });

  it("a read that failed is still logged in full for staff", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    await run(
      submission(),
      except((table) => (table === "certifications" ? { error: dbError() } : {})),
    );
    const line = logged.join("\n");
    expect(line).toContain("account/certification-sync:certifications-read");
    expect(line).toContain(PG_MESSAGE);
    expect(line).toContain("42501");
  });
});

// ── The directions that must still work ────────────────────────────────────

describe("the save path still does its job", () => {
  it("a valid digital submission saves and returns its plan", async () => {
    const result = await run(submission(), healthy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.id).toBe(REQUEST_ID);
    expect(result.status).toBe("submitted");
    expect(result.plan?.items).toHaveLength(3);
    // CERT_B expires last, so it is the target every other credential moves to.
    expect(result.plan?.targetExpiration).toBe(CERT_B.expiration_date);
    expect(result.plan?.totalFeeCents).toBeGreaterThan(0);
  });

  it("a DRAFT is not refused by either read failure, and is not flagged a fault", async () => {
    // CHANGED DELIBERATELY. What this test pinned — `ok: true` with a null
    // plan — is still right, and #235 was right to leave the draft path
    // un-refused: refusing would throw away the name, phone and mode too. What
    // was wrong is what it did NOT pin. `ok: true` and `plan: null` is also
    // exactly what a draft with nothing ticked looks like, so the form printed
    // the same sentence for both: "Draft saved. You can safely leave and
    // return later." — over a draft whose only record of the member's ticks
    // was the plan that could not be computed. The boxes came back clear. The
    // two assertions added below are the ones that make that sentence true and
    // keep it from being printed when it is not; the original comment here
    // listed name, phone and mode as what survives and did not notice that the
    // selection was not among them.
    const draft = await run(
      submission({ status: "draft" }),
      except((table) => (table === "certifications" ? { error: dbError() } : {})),
    );
    expect(draft.ok, "a draft save must never be refused for an unreadable read").toBe(true);
    if (!draft.ok) return;
    expect(draft.plan).toBeNull();
    // The member is told what did and did not land, instead of being promised
    // the whole page is safe to leave.
    expect(draft.incomplete).toBe(copyModule.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN);
    // And the ticks themselves really are in the row, which is what that
    // sentence opens by claiming.
    const written = active.callsFor("applications", "insert").at(-1);
    const details = JSON.parse((written?.payload as { member_notes: string }).member_notes);
    expect(details.selectedCertificationIds).toEqual(THREE_SELECTED);
  });

  it("a valid paper submission saves", async () => {
    const result = await run(
      submission({ submissionMode: "paper", paperDocumentPath: "synthetic/path.pdf" }),
      healthy,
    );
    expect(result.ok).toBe(true);
  });
});

// ── The source, so a careless revert fails here ────────────────────────────

describe("the save path's reads, at the source", () => {
  // Comments are blanked (offsets preserved) before anything is matched: the
  // source's own comments quote the defect they describe — "Deliberately NOT
  // `certs ?? []`" — and satisfied these patterns without any code doing so.
  const source = blankComments(read(ACTION_FILE));

  it("no longer turns an unreadable table into an empty selection", () => {
    expect(
      source,
      "`certs ?? []` is the defect itself: it makes a failed read indistinguishable "
        + "from a selection of nothing, and buildCertSyncPlan then refuses in the "
        + "member's own words.",
    ).not.toMatch(/certs\s*\?\?\s*\[\]/);
  });

  it("every destructured await in it binds its own error", () => {
    const destructures = source.match(/const \{[^}]*\} = await [^;]+;/g) ?? [];
    // Pinned: a read added here has to be checked against this rule by hand.
    // 3 until the member_tasks insert was made the fourth. It is a WRITE, and
    // it bound nothing at all: `await admin.from("member_tasks").insert(...)`
    // resolves for a failure exactly as it does for a success, so the staff
    // review task for a submitted request could simply not exist and no log,
    // no page and no person would ever say so.
    expect(destructures, destructures.join("\n")).toHaveLength(4);
    for (const statement of destructures) {
      expect(statement, statement.replace(/\s+/g, " ")).toMatch(/\berror\b/);
    }
  });

  it("answers the failed read BEFORE the sentence about the selection", () => {
    // Order is the whole fix: `!plan` is true in BOTH states, so whichever of
    // the two is tested first is the sentence the member gets. Compared at the
    // use sites — the import of CERT_SYNC_SELECT_TWO naturally sorts above
    // everything and would make this pass whatever the branches do.
    const fault = source.indexOf("if (certificationsUnavailable)");
    const refusal = source.indexOf("if (!plan) return");
    expect(fault, "the read-failure guard is gone").toBeGreaterThan(-1);
    expect(refusal, "the selection check is gone").toBeGreaterThan(-1);
    expect(fault, "the fault check must precede the selection check").toBeLessThan(refusal);
  });

  it("keeps the member-safe helper and names no raw Postgres", () => {
    expect(source).toContain('"@/lib/member-safe-error"');
    expect(source).toContain("logAndMask");
    expect(source).not.toMatch(/toLocaleDateString/);
  });

  it("the copy module is a plain module, not a server action", () => {
    // It must stay importable by this test and by the action: a "use server"
    // file may export only async functions.
    expect(read(COPY_FILE)).not.toMatch(/^"use server"/m);
  });
});

describe("the form tells a fault and a refusal apart", () => {
  // Blanked for the same reason: the form's comment names the `throw` it
  // replaced, and would otherwise be the thing this test found.
  const form = blankComments(read(FORM_FILE));

  it("branches on the action's flag rather than on the wording", () => {
    expect(form).toMatch(/result\.unavailable === true/);
    expect(
      form,
      "throwing the refusal flattened the flag away, which is how a database "
        + "outage came to look exactly like a form error.",
    ).not.toMatch(/throw new Error\(result\.error\)/);
  });

  it("renders the two in different elements", () => {
    expect(form).toMatch(/errorUnavailable\s*\?/);
    // Amber "we could not", as the page's own load banner already does; red
    // for something the member is being asked to correct.
    expect(form).toMatch(/bg-amber-50/);
    expect(form).toMatch(/text-red-600/);
    expect(form).not.toMatch(/toLocaleDateString/);
  });

  it("does not clear the member's selection on a refusal", () => {
    // The fault copy promises "your selection is still on this page", so the
    // error path must not touch selectedIds.
    const save = form.slice(form.indexOf("async function save("), form.indexOf("async function checkout("));
    expect(save).not.toMatch(/setSelectedIds/);
  });
});
