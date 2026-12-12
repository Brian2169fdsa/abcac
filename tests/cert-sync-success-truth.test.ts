// ABCAC — Certification Sync says a save succeeded only for the parts that did.
//
// ── The two defects ─────────────────────────────────────────────────────────
// Companion to tests/cert-sync-refusal-cause.test.ts. That file is about what
// the save path REFUSES; both defects here are false SUCCESSES, which are the
// worse kind, because a refusal gets chased and a success does not.
//
// 1. THE STAFF REVIEW TASK. On a submit, the action wrote a `member_tasks` row
//    for the admin's queue and discarded its error:
//
//      await admin.from("member_tasks").insert({ … });
//
//    supabase-js RESOLVES a failed insert — `{ data: null, error }`, nothing
//    thrown, no enclosing try/catch reached — so a row that was never created
//    was indistinguishable from one that was, and nothing anywhere said so.
//
//    What this file pins is the judgement as well as the log. The member is
//    told exactly what they were told before, because it is true: the
//    `applications` row IS written with `status: "submitted"`, and
//    /admin/applications lists every non-draft row of that table, so the
//    request is in the queue staff decide from either way. A refusal here
//    would be false, and the form keeps no id for a refused submit, so it
//    would produce a second $15-a-month request — the duplicate the page's own
//    load banner already warns about. What is genuinely lost is the staff work
//    item, so that goes to the log, with the application id, for ABCAC to
//    repair. Both directions are pinned: the detail is logged when the insert
//    fails, and NOTHING is logged under that context when it succeeds.
//
// 2. THE DRAFT THAT DROPPED THE SELECTION. On a draft save whose
//    `certifications` read failed, the action returned `ok: true, plan: null`
//    and the form printed, verbatim:
//
//      "Draft saved. You can safely leave and return later."
//
//    The plan was the only record of the member's ticks, so the boxes came
//    back clear. The member acted on that sentence by closing the tab.
//
//    Two things now make it honest. The row stores the ticked ids itself, so
//    the selection survives a reload; and `incomplete` carries the sentence
//    for what did NOT land, which the form prints instead. The status alone
//    cannot decide this, and neither can `plan: null` — a draft with nothing
//    ticked has a null plan and saved perfectly well, which is the
//    over-firing case the table below pins by name.
//
// ── Both directions, deliberately ──────────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every true success is pinned too: a healthy submit, a healthy draft, a draft
// whose read SUCCEEDED and returned no rows, a draft with nothing ticked, the
// paper paths, and a submit whose review task failed. A legitimate refusal
// still reads as a refusal rather than a fault.
//
// The copy fixture and both tables are written out independently of the source
// and cross-checked against it in BOTH directions, with their lengths pinned.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// server action is invoked as the plain async function it is, the copy
// chooser as the pure function it is, and the client form is read as text.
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

/** Synthetic signed-in member. */
const MEMBER_ID = "00000000-0000-4000-8000-0000000d7000";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER_ID }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));

import * as copyModule from "@/lib/cert-sync-refusal-copy";
import { certSyncSavedNotice } from "@/lib/cert-sync-refusal-copy";
import {
  saveCertificationSync,
  type CertificationSyncInput,
} from "@/app/(portal)/account/certification-sync/save-certification-sync";

// ── The copy, written out here and not imported ────────────────────────────

const EXPECTED_COPY = {
  CERT_SYNC_DRAFT_SAVED: "Draft saved. You can safely leave and return later.",
  CERT_SYNC_SUBMITTED: "Request submitted. Continue to secure payment to complete the request.",
  CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN:
    "Your draft is saved, and so are the credentials you ticked. We could not check your"
    + " certifications just now, so ABCAC has not worked out the new expiration date or the fee"
    + " yet — that is not a statement about which credentials you selected. Reload this page in a"
    + " moment to see those before you submit, and contact ABCAC if it keeps happening.",
} as const;

/** The one non-string export in this file's remit. */
const EXPECTED_FUNCTION = "certSyncSavedNotice";

/** buildCertSyncPlan's own refusal (src/lib/cert-sync.ts) — not this module's. */
const PLAN_REFUSES_ONE =
  "Select at least two active certifications with expiration dates to synchronize.";

// ── A real PostgREST failure shape; its text must never reach a member ─────

const PG_MESSAGE = "permission denied for table member_tasks";
const dbError = (message = PG_MESSAGE) => ({
  code: "42501",
  message,
  details: "Failing statement: insert into member_tasks",
  hint: null,
});
const DB_WORDS = /42501|permission denied|Failing statement|PGRST|relation "/i;

/** The log line staff have to be able to find the orphaned request by. */
const TASK_LOG_CONTEXT = "account/certification-sync:review-task";

// ── Synthetic rows ─────────────────────────────────────────────────────────

const CERT_A = {
  id: "00000000-0000-4000-8000-0000000d7a01",
  cert_type: "CAC",
  cert_number: "SYN-1001",
  expiration_date: "2027-06-30",
  status: "active",
};
const CERT_B = {
  id: "00000000-0000-4000-8000-0000000d7b02",
  cert_type: "LISAC",
  cert_number: "SYN-1002",
  expiration_date: "2028-01-31",
  status: "active",
};
const CERT_C = {
  id: "00000000-0000-4000-8000-0000000d7c03",
  cert_type: "CPRS",
  cert_number: "SYN-1003",
  expiration_date: "2027-11-30",
  status: "active",
};
const THREE_SELECTED = [CERT_A.id, CERT_B.id, CERT_C.id];
const REQUEST_ID = "00000000-0000-4000-8000-0000000d7e04";

/** A complete, valid digital submission; scenarios override one thing at a time. */
function submission(over: Partial<CertificationSyncInput> = {}): CertificationSyncInput {
  return {
    id: null,
    status: "submitted",
    submissionMode: "digital",
    fullName: "Synthetic Member",
    phone: "555-0199",
    certificationIds: THREE_SELECTED,
    signatureName: "Synthetic Member",
    paperDocumentPath: null,
    paperFileName: null,
    ...over,
  };
}

type Resolve = (table: string, op: Op) => QueryResult;

const logged: string[] = [];

function run(input: CertificationSyncInput, resolve: Resolve) {
  active = makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
  return saveCertificationSync(input);
}

/** The reads and writes a successful save needs, so a scenario overrides one. */
const healthy: Resolve = (table, op) => {
  if (table === "certifications") return { data: [CERT_A, CERT_B, CERT_C] };
  if (table === "applications" && op === "select") return { data: { id: REQUEST_ID, status: "draft" } };
  if (table === "applications") return { data: { id: REQUEST_ID } };
  if (table === "member_tasks") return { data: [{ id: "task-synthetic" }] };
  return {};
};

/** Compose: `healthy` everywhere except what `over` answers. */
const except = (over: Resolve): Resolve => (table, op) => {
  const given = over(table, op);
  return given.data !== undefined || given.error !== undefined ? given : healthy(table, op);
};

const certsFail = except((table) => (table === "certifications" ? { error: dbError("permission denied for table certifications") } : {}));
const certsSilent = except((table) => (table === "certifications" ? { data: null, error: null } : {}));
const certsEmpty = except((table) => (table === "certifications" ? { data: [] } : {}));
const certsOne = except((table) => (table === "certifications" ? { data: [CERT_A] } : {}));
const taskFails = except((table, op) => (table === "member_tasks" && op === "insert" ? { error: dbError() } : {}));

/** The request exists and is ALREADY submitted, so `previousStatus` is "submitted". */
const alreadySubmitted = except((table, op) =>
  table === "applications" && op === "select" ? { data: { id: REQUEST_ID, status: "submitted" } } : {},
);

/** Pull the written `member_notes` details back out of the recorded call. */
function writtenDetails(op: Op = "insert") {
  const call = active.callsFor("applications", op).at(-1);
  const payload = call?.payload as { member_notes?: string; status?: string } | undefined;
  return {
    status: payload?.status ?? null,
    details: JSON.parse(payload?.member_notes ?? "{}") as {
      plan?: unknown;
      selectedCertificationIds?: string[];
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. The sentences, cross-checked both ways.
// ═══════════════════════════════════════════════════════════════════════════

beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});

describe("the sentences a successful save may print", () => {
  it("every fixture sentence is the module's, verbatim", () => {
    const exported = copyModule as unknown as Record<string, string>;
    for (const [name, sentence] of Object.entries(EXPECTED_COPY)) {
      expect(exported[name], `${name} has been reworded or removed`).toBe(sentence);
    }
    expect(typeof (copyModule as Record<string, unknown>)[EXPECTED_FUNCTION]).toBe("function");
  });

  it("is exactly the set the refusal file hands over to this one", () => {
    // Both directions. The sibling names the exports it does NOT review; this
    // is the proof that they are reviewed here and that neither file can
    // quietly shrink its share.
    expect([...Object.keys(EXPECTED_COPY), EXPECTED_FUNCTION].sort()).toEqual(
      [...REVIEWED_IN_SUCCESS_TRUTH].sort(),
    );
    expect(Object.keys(EXPECTED_COPY)).toHaveLength(3);
    expect(REVIEWED_IN_SUCCESS_TRUTH).toHaveLength(4);
  });

  // Asserted over the fixture AND the module's live value. The fixture alone
  // would be a shape test on this file's own string: a rewording that was
  // copied into both would keep every assertion below true of the fixture
  // while the "verbatim" test above is the only thing standing in its way.
  const QUALIFIED = [
    EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
    copyModule.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
  ];

  it("the qualified sentence opens with what IS stored", () => {
    for (const sentence of QUALIFIED) {
      // The part the member is about to rely on, first — and the ticks named,
      // because the row really does carry them now.
      expect(sentence).toMatch(/^Your draft is saved/);
      expect(sentence).toMatch(/credentials you ticked/);
      // Then the house construction: the claim it replaces, refused by name.
      expect(sentence).toMatch(/We could not check your certifications/);
      expect(sentence).toMatch(/that is not a statement/i);
    }
  });

  it("the qualified sentence does not re-make the promise it replaces", () => {
    for (const sentence of QUALIFIED) {
      expect(sentence).not.toBe(EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED);
      expect(sentence).not.toBe(copyModule.CERT_SYNC_DRAFT_SAVED);
      // The whole defect in one phrase: the member closed the tab on it.
      expect(sentence).not.toMatch(/safely leave/i);
      // It asserts nothing about the selection, for the same reason the fault
      // copy does not: the one thing this save could not do is look at it.
      expect(sentence).not.toMatch(/select (at least|two|more|your)/i);
      // No date, figure or count can be real when the read did not run.
      expect(sentence).not.toMatch(/\d/);
      expect(sentence).not.toMatch(DB_WORDS);
    }
  });

  it("no success sentence carries Postgres text", () => {
    for (const name of Object.keys(EXPECTED_COPY)) {
      expect((copyModule as unknown as Record<string, string>)[name]).not.toMatch(DB_WORDS);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. certSyncSavedNotice — the chooser, in both directions.
// ═══════════════════════════════════════════════════════════════════════════

interface NoticeCase {
  name: string;
  input: { status: "draft" | "submitted"; incomplete?: string | null };
  text: string;
  unavailable: boolean;
}

const NOTICE_CASES: NoticeCase[] = [
  {
    name: "a draft that landed in full gets the plain sentence",
    input: { status: "draft" },
    text: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    unavailable: false,
  },
  {
    name: "a submission that landed in full gets the plain sentence",
    input: { status: "submitted" },
    text: EXPECTED_COPY.CERT_SYNC_SUBMITTED,
    unavailable: false,
  },
  {
    name: "a draft that landed without its plan gets the qualified sentence",
    input: { status: "draft", incomplete: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN },
    text: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
    unavailable: true,
  },
  {
    // Not reachable from the action today — a submit with an unreadable
    // certifications table is refused before it writes — but the chooser must
    // not print "Request submitted" over a server that said part of it did not
    // happen, whichever status it carries.
    name: "a submission the server said was partial is not called complete",
    input: { status: "submitted", incomplete: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN },
    text: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
    unavailable: true,
  },
  {
    // OVER-FIRING. `incomplete` absent and `incomplete` empty are the same
    // thing: a save that landed. An amber line here would tell a member whose
    // draft is perfectly fine that something went wrong.
    name: "an absent-but-present incomplete does not flip a healthy draft to amber",
    input: { status: "draft", incomplete: null },
    text: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    unavailable: false,
  },
  {
    name: "an empty incomplete does not flip a healthy submission to amber",
    input: { status: "submitted", incomplete: "" },
    text: EXPECTED_COPY.CERT_SYNC_SUBMITTED,
    unavailable: false,
  },
];

describe("certSyncSavedNotice", () => {
  it("the table is the size it was reviewed at", () => {
    expect(NOTICE_CASES).toHaveLength(6);
    // Both registers are exercised, so neither loop below can be vacuous.
    expect(NOTICE_CASES.filter((c) => c.unavailable)).toHaveLength(2);
    expect(NOTICE_CASES.filter((c) => !c.unavailable)).toHaveLength(4);
  });

  for (const testCase of NOTICE_CASES) {
    it(testCase.name, () => {
      expect(certSyncSavedNotice(testCase.input)).toEqual({
        text: testCase.text,
        unavailable: testCase.unavailable,
      });
    });
  }

  it("every success sentence in the fixture is actually produced by it", () => {
    const produced = new Set(NOTICE_CASES.map((c) => c.text));
    for (const [name, sentence] of Object.entries(EXPECTED_COPY)) {
      expect(produced.has(sentence), `${name} is never exercised`).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. The action: what each successful save says, and what it stored.
// ═══════════════════════════════════════════════════════════════════════════

interface SaveScenario {
  name: string;
  input: CertificationSyncInput;
  resolve: Resolve;
  /** The sentence the form will print, via certSyncSavedNotice. */
  says: string;
  /** True only where part of the save really did not happen. */
  partial: boolean;
  /** Whether a priced plan was computed and stored. */
  plan: boolean;
  /** The ticks the row must carry, whatever the plan did. */
  stored: string[];
}

const SAVE_SCENARIOS: SaveScenario[] = [
  // ── Saves that landed in full: the plain sentence must survive ────────────
  {
    name: "a healthy digital submission still says the request was submitted",
    input: submission(),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_SUBMITTED,
    partial: false,
    plan: true,
    stored: THREE_SELECTED,
  },
  {
    name: "a healthy digital draft still says the draft was saved",
    input: submission({ status: "draft" }),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    partial: false,
    plan: true,
    stored: THREE_SELECTED,
  },
  {
    // OVER-FIRING, and the one a careless `|| !certs.length` would break. The
    // read SUCCEEDED and returned no rows — reachable whenever the selected
    // ids are not the member's own, because the query is scoped
    // `.eq("member_id", memberId).in("id", certificationIds)`. A read that
    // succeeded and returned [] is NOT a read that failed, so the draft is
    // whole and the plain sentence is true.
    name: "a draft whose read succeeded with no rows is not called partial",
    input: submission({ status: "draft" }),
    resolve: certsEmpty,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    partial: false,
    plan: false,
    stored: THREE_SELECTED,
  },
  {
    // OVER-FIRING. `plan` is null here for a reason that is entirely about the
    // member's record, and the draft stored everything it was given.
    name: "a draft with one eligible credential is not called partial",
    input: submission({ status: "draft", certificationIds: [CERT_A.id] }),
    resolve: certsOne,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    partial: false,
    plan: false,
    stored: [CERT_A.id],
  },
  {
    // OVER-FIRING. Nothing ticked means the read never ran, which is not the
    // same as a read that failed.
    name: "a draft with nothing ticked is not called partial",
    input: submission({ status: "draft", certificationIds: [] }),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    partial: false,
    plan: false,
    stored: [],
  },
  {
    name: "a paper draft is not called partial",
    input: submission({ status: "draft", submissionMode: "paper", certificationIds: [] }),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED,
    partial: false,
    plan: false,
    stored: [],
  },
  {
    name: "a paper submission with its upload still says the request was submitted",
    input: submission({ submissionMode: "paper", paperDocumentPath: "synthetic/path.pdf" }),
    resolve: healthy,
    says: EXPECTED_COPY.CERT_SYNC_SUBMITTED,
    partial: false,
    plan: false,
    stored: THREE_SELECTED,
  },
  {
    // THE JUDGEMENT ON DEFECT 1, pinned as a success. The staff work item was
    // not created; the request itself was, and it is listed in
    // /admin/applications like every other non-draft application. Saying it
    // failed would be false and would cost the member a duplicate $15-a-month
    // request, so the sentence does not change. The log below is what does.
    name: "a submission whose staff review task failed still says the request was submitted",
    input: submission(),
    resolve: taskFails,
    says: EXPECTED_COPY.CERT_SYNC_SUBMITTED,
    partial: false,
    plan: true,
    stored: THREE_SELECTED,
  },
  // ── The save that only partly landed ─────────────────────────────────────
  {
    name: "a draft whose certifications read FAILED says what is not in it yet",
    input: submission({ status: "draft" }),
    resolve: certsFail,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
    partial: true,
    plan: false,
    stored: THREE_SELECTED,
  },
  {
    name: "a draft whose read returned neither rows nor an error says the same",
    input: submission({ status: "draft" }),
    resolve: certsSilent,
    says: EXPECTED_COPY.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
    partial: true,
    plan: false,
    stored: THREE_SELECTED,
  },
];

describe("saveCertificationSync says only what it did", () => {
  it("the table is the size it was reviewed at, in both directions", () => {
    expect(SAVE_SCENARIOS).toHaveLength(10);
    // Eight whole saves against two partial ones: the loop below cannot pass
    // by having only the failure cases in it, which is how an over-firing
    // branch survives a suite.
    expect(SAVE_SCENARIOS.filter((s) => s.partial)).toHaveLength(2);
    expect(SAVE_SCENARIOS.filter((s) => !s.partial)).toHaveLength(8);
  });

  for (const scenario of SAVE_SCENARIOS) {
    it(scenario.name, async () => {
      const result = await run(scenario.input, scenario.resolve);
      expect(result.ok, `expected a successful save that says: ${scenario.says}`).toBe(true);
      if (!result.ok) return;
      expect(result.id).toBe(REQUEST_ID);
      expect(result.status).toBe(scenario.input.status);
      expect(Boolean(result.plan), "a plan was claimed that was not computed").toBe(scenario.plan);
      // `incomplete` is what the form branches on, asserted in both
      // directions: present only where part of the save really did not run.
      expect(Boolean(result.incomplete), scenario.name).toBe(scenario.partial);
      // The sentence the member actually reads.
      const notice = certSyncSavedNotice(result);
      expect(notice.text).toBe(scenario.says);
      expect(notice.unavailable).toBe(scenario.partial);
      expect(notice.text).not.toMatch(DB_WORDS);
      // And the ticks are in the row whatever the plan did — the claim the
      // qualified sentence opens with, and the work that used to be lost.
      expect(writtenDetails().details.selectedCertificationIds).toEqual(scenario.stored);
    });
  }

  it("the partial sentence is the module's, not one assembled at the call site", async () => {
    const result = await run(submission({ status: "draft" }), certsFail);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.incomplete).toBe(copyModule.CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN);
  });

  it("a draft saved during the failed read can be reloaded with its ticks", async () => {
    // The end-to-end of defect 2: what the row holds is what the form reads
    // back into `selectedIds` when there is no plan to read them from.
    await run(submission({ status: "draft" }), certsFail);
    const { details } = writtenDetails();
    expect(details.plan).toBeNull();
    expect(details.selectedCertificationIds).toEqual(THREE_SELECTED);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The staff review task: logged when it fails, silent when it does not.
// ═══════════════════════════════════════════════════════════════════════════

describe("the staff review task for a submitted request", () => {
  it("is attempted on a new submission and not on a draft", async () => {
    // Positive control for everything below: without it the log assertions
    // could pass because no insert is ever reached.
    await run(submission(), healthy);
    expect(active.callsFor("member_tasks", "insert")).toHaveLength(1);
    await run(submission({ status: "draft" }), healthy);
    expect(active.callsFor("member_tasks", "insert")).toHaveLength(0);
  });

  it("OVER-FIRING: re-saving an ALREADY-submitted request inserts no second task", async () => {
    // The guard is `input.status === "submitted" && previousStatus !== "submitted"`.
    // Removing the second half passed this whole suite before this test existed:
    // the control above pins submit-vs-draft, which says nothing about
    // submit-vs-RE-submit. `:155` lets a row whose status is already
    // "submitted" through, so a re-save would add a SECOND high-priority
    // "Review certification sync request" to the staff rail — and a second
    // ClickUp push, which is not idempotent either — for one member request.
    const result = await run(submission({ id: REQUEST_ID }), alreadySubmitted);
    expect(result.ok).toBe(true);
    expect(
      active.callsFor("member_tasks", "insert"),
      "a duplicate work item for one request is the thing the guard exists to stop",
    ).toHaveLength(0);
  });

  it("a task insert that FAILED is logged in full, with the application id", async () => {
    const result = await run(submission(), taskFails);
    expect(result.ok).toBe(true);
    const line = logged.join("\n");
    expect(line, "staff have no way to find the request without this").toContain(TASK_LOG_CONTEXT);
    expect(line).toContain(PG_MESSAGE);
    expect(line).toContain("42501");
    // The id is the repair: it is what the task has to be re-created against.
    expect(line).toContain(REQUEST_ID);
  });

  it("the request is still written as submitted, which is why nothing is refused", async () => {
    // The whole basis of the judgement: /admin/applications lists every
    // non-draft `applications` row, so this request is in the staff queue
    // whether or not the work item was created.
    await run(submission(), taskFails);
    expect(writtenDetails().status).toBe("submitted");
  });

  it("no Postgres text from the failed task reaches the member", async () => {
    const result = await run(submission(), taskFails);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const notice = certSyncSavedNotice(result);
    expect(notice.text).toBe(EXPECTED_COPY.CERT_SYNC_SUBMITTED);
    expect(notice.text).not.toContain(PG_MESSAGE);
    expect(notice.text).not.toMatch(DB_WORDS);
  });

  it("OVER-FIRING: a task insert that SUCCEEDED logs nothing at all", async () => {
    const result = await run(submission(), healthy);
    expect(result.ok).toBe(true);
    expect(
      logged.filter((l) => l.includes(TASK_LOG_CONTEXT)),
      "a log line for a task that was created would send staff looking for nothing",
    ).toEqual([]);
    expect(logged, logged.join("\n")).toEqual([]);
  });

  it("OVER-FIRING: a draft logs nothing under the task context either", async () => {
    await run(submission({ status: "draft" }), certsEmpty);
    expect(logged.filter((l) => l.includes(TASK_LOG_CONTEXT))).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. The refusals still read as refusals, not as faults.
// ═══════════════════════════════════════════════════════════════════════════

describe("a legitimate refusal is untouched by either change", () => {
  it("fewer than two eligible certifications still gets the selection sentence", async () => {
    const result = await run(submission({ certificationIds: [CERT_A.id] }), certsOne);
    expect(result.ok, "this submit must still be refused").toBe(false);
    if (result.ok) return;
    expect(result.error).toBe(PLAN_REFUSES_ONE);
    // Not a fault: the read ran, and this sentence is true.
    expect(result.unavailable ?? false).toBe(false);
  });

  it("nothing ticked still gets the save path's own selection sentence", async () => {
    const result = await run(submission({ certificationIds: [] }), healthy);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe(copyModule.CERT_SYNC_SELECT_TWO);
    expect(result.unavailable ?? false).toBe(false);
  });

  it("a submit with an unreadable certifications table is still a refused fault", async () => {
    // Unchanged by `incomplete`: a submission is never saved half-checked.
    const result = await run(submission(), certsFail);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe(copyModule.CERT_SYNC_CERTIFICATIONS_UNAVAILABLE);
    expect(result.unavailable).toBe(true);
    expect(active.callsFor("applications", "insert")).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. The source, so a careless revert fails here.
// ═══════════════════════════════════════════════════════════════════════════

describe("the save path's write, at the source", () => {
  // Comments are blanked (offsets preserved) before anything is matched. Both
  // files' new comments QUOTE the defects they describe — the action's result
  // type spells out "Draft saved. You can safely leave and return later." and
  // the member_tasks note names the table — so every assertion below would
  // have been satisfied by prose with no code behind it.
  const rawAction = read(ACTION_FILE);
  const action = blankComments(rawAction);

  it("the blanker is actually doing something to this file", () => {
    // The control for every assertion in this block: if blankComments were a
    // no-op, or were accidentally dropped from the line above, the negative
    // assertions below would be testing the comments. The sentence this file
    // is about is quoted inside the result type's doc comment, but broken
    // across two lines there, so the control uses a phrase that is not.
    const COMMENT_ONLY = "supabase-js RESOLVES a failed insert too";
    expect(rawAction).toContain(COMMENT_ONLY);
    expect(action, "blankComments is not being applied").not.toContain(COMMENT_ONLY);
    // And the code itself survives the blanking, so the positive assertions
    // below are not passing over an empty string.
    expect(action).toContain('.from("member_tasks")');
  });

  it("the member_tasks insert binds its own error", () => {
    expect(
      action,
      "`await admin.from(\"member_tasks\").insert(...)` RESOLVES on failure, so the staff "
        + "review task for a submitted request could simply not exist and nothing would say so.",
    ).toMatch(/const \{[^}]*\berror\b[^}]*\}\s*=\s*await admin\s*\.from\("member_tasks"\)/);
  });

  it("no bare statement-position await writes member_tasks any more", () => {
    expect(action).not.toMatch(/\n\s*await admin\s*\.from\("member_tasks"\)/);
  });

  it("logs the task failure under its own context, with the application id", () => {
    expect(action).toContain(TASK_LOG_CONTEXT);
    expect(action).toMatch(/describeError\(taskError\)/);
    expect(action).toMatch(/application \$\{data\.id\}/);
  });

  it("stores the member's ticks beside the plan, not only inside it", () => {
    expect(action).toMatch(/selectedCertificationIds:\s*certificationIds/);
  });

  it("flags a partial save only on the draft path, from the copy module", () => {
    expect(action).toContain("CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN");
    expect(action).toMatch(/input\.status !== "submitted"/);
    // `plan` is null for several honest reasons; only a read that FAILED may
    // set this, which is what `certificationsUnavailable` records.
    expect(action).toMatch(/certificationsUnavailable && input\.status !== "submitted"/);
  });

  it("keeps the member-safe helpers and names no raw Postgres", () => {
    expect(action).toContain('"@/lib/member-safe-error"');
    expect(action).toContain("logAndMask");
    expect(action).toContain("describeError");
    expect(action).not.toMatch(/toLocaleDateString/);
  });
});

describe("the form prints the server's sentence rather than choosing one", () => {
  const rawForm = read(FORM_FILE);
  // Whitespace-collapsed as well as blanked: a sentence this file asserts is
  // ABSENT could otherwise be present and simply broken over two source lines
  // by the formatter, and the assertion would pass over a form printing it.
  const form = blankComments(rawForm).replace(/\s+/g, " ");

  it("the blanker and the normalizer are both doing something", () => {
    expect(rawForm).toContain("You can safely leave and return later.");
    expect(blankComments(rawForm)).not.toContain("You can safely leave and return later.");
    // A deliberately split sentence proves the normalizer catches what a
    // raw-source `toContain` would miss.
    expect("Draft\n     saved.".replace(/\s+/g, " ")).toContain("Draft saved.");
  });

  it("no longer holds either success sentence inline", () => {
    // Both now live in src/lib/cert-sync-refusal-copy.ts, where the reasoning
    // for each one is written down beside it.
    expect(form).not.toContain("Draft saved. You can safely leave and return later.");
    expect(form).not.toContain("Request submitted. Continue to secure payment");
  });

  it("no longer picks the sentence from the status it asked for", () => {
    expect(
      form,
      "the status is what the member asked for; only the server knows what it stored.",
    ).not.toMatch(/status === "draft" \? "Draft saved/);
    expect(form).toContain("certSyncSavedNotice(result)");
    expect(form).toMatch(/setMessageUnavailable\(notice\.unavailable\)/);
  });

  it("renders a partial save in the page's amber, not the success green or the refusal red", () => {
    const notice = form.slice(form.indexOf("function messageNotice("), form.indexOf("function errorNotice("));
    expect(notice, "messageNotice is gone").not.toBe("");
    expect(notice).toMatch(/messageUnavailable \?/);
    expect(notice).toContain("bg-amber-50");
    expect(notice).toContain("bg-success/5");
    expect(notice).not.toContain("text-red-600");
  });

  it("reads the stored ticks back when there is no plan to read them from", () => {
    expect(form).toMatch(/saved\.plan\?\.items\.map\(\(item\) => item\.id\) \?\? saved\.selectedCertificationIds/);
  });

  it("still does not clear the member's selection on a refusal, or format a date itself", () => {
    const save = form.slice(form.indexOf("async function save("), form.indexOf("async function checkout("));
    expect(save).not.toMatch(/setSelectedIds/);
    expect(form).not.toMatch(/toLocaleDateString/);
  });
});
