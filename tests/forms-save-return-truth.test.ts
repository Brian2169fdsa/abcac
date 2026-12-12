// ABCAC — SAVE AND RETURN, on the server side of /account/forms.
//
// The owner's requirement, in their words: "we need to make sure all of the
// forms work not only in flow but in saving thier data so they can come back".
// Members test this flow tomorrow. This file is the half of that which lives in
// the server action and the page: a save that is reported as saved was saved,
// and a read that did not answer is never rendered as "you have nothing here".
//
// ── THE ONE FACT ALL OF IT TURNS ON ─────────────────────────────────────────
// supabase-js RESOLVES a failed query. `const { data } = await
// sb.from("x").select()` throws NOTHING and discards `error` entirely —
// postgrest-js only throws under `throwOnError`, which this repo never sets, so
// an enclosing try/catch never sees it either. Four shapes follow:
//
//   * a failed `select` returns `data: null`, NOT `[]`, so `data ?? []` turns a
//     refused read into "there is nothing saved";
//   * `maybeSingle()` with zero rows sets BOTH `data` and `error` to null, so
//     only a bound error separates "nothing there" from "could not read";
//   * a zero-row UPDATE reports no error at all;
//   * and a BEFORE trigger that rewrites NEW still counts as an affected row,
//     so a returned row is not a landed save. Migration 029's
//     `guard_application_write()` pins `status` to OLD on UPDATE and to
//     'submitted' on INSERT for any caller that is not `is_admin()` or the
//     service role.
//
// ── WHAT IS PROVED, IN BOTH DIRECTIONS ──────────────────────────────────────
//   1. The packet write asks its own columns back in the SAME statement and
//      compares them, so "Draft saved" and "Application submitted" are only
//      ever printed over a record that holds them.
//   2. A packet with NO answers on it is never written over a draft that has
//      them through the no-id draft reuse — which is how a failed page read
//      became a cleared draft — while a first-time filer's empty first save
//      still goes through.
//   3. The three reads that used to refuse a member in the member's own name
//      ("select one of your own...", "save the application first") now say
//      "we could not look it up" when that is what happened, and still say the
//      original sentence when it is true.
//   4. The page renders NO writable form over a packet read that did not
//      answer, and renders the ordinary blank one for a member who genuinely
//      has no packet.
//
// Every "it refuses" test here has the matching "it says the ordinary thing"
// test next to it. Refusing to make a true statement is as much a bug as
// making a false one, and a guard that fires on every empty state would be
// worse than the defect it replaces.
//
// No real member data: every id, name and row below is synthetic.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { landedPacketRow } from "./helpers/packet-write-echo";
import { deepCollapsedStrictAsync, deepCollapsed, findElement } from "./helpers/element-walk";

const MEMBER_ID = "m1";
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => adminRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER_ID }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import {
  inviteApplicationSigner,
  saveDigitalApplication,
  startPaperExtraction,
} from "@/app/(portal)/account/forms/actions";
import FormsPage from "@/app/(portal)/account/forms/page";
import { DigitalApplicationWorkspace } from "@/components/digital-application-workspace";
import { MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import type { DigitalFormDocument, FormAnnotation } from "@/lib/digital-form-types";

const WORKFLOW = getFormWorkflow("initial:cac")!;
const FORM_KEYS = getWorkflowForms(WORKFLOW).map((form) => form.key);

/**
 * A real PostgREST failure shape. `message` is the string that must never reach
 * a member, and is distinctive enough that finding it in a member sentence can
 * only mean a leak.
 */
const PG_MESSAGE = 'relation "applications" does not exist';
const dbError = () => ({ code: "42P01", message: PG_MESSAGE, details: "Failing statement: select 1", hint: null });

/** Words only a database writes. */
const DB_WORDS = /relation "|does not exist|constraint|PGRST|42P01|Failing statement/i;

function answer(value: string, label = "Last name"): FormAnnotation {
  return {
    id: `ann-${label}`,
    fieldId: "name-last",
    page: 1,
    x: 0.1,
    y: 0.2,
    width: 0.2,
    height: 0.03,
    label,
    value,
    type: "text",
    author: "applicant",
  };
}

/** The packet as the workspace holds it once one answer has been typed. */
function typedPacket(value = "Reinhart"): DigitalFormDocument[] {
  return FORM_KEYS.map((formKey, index) => ({
    formKey,
    annotations: index === 0 ? [answer(value)] : [],
  }));
}

/** Every form answered and confirmed: what Submit requires. */
function completePacket(value = "Reinhart"): DigitalFormDocument[] {
  return FORM_KEYS.map((formKey) => ({
    formKey,
    annotations: [answer(value, `Last name ${formKey}`)],
    completed: true,
    completedAt: "2026-12-01T00:00:00.000Z",
  }));
}

/** The packet the workspace builds when the page handed it `initialDocuments: []`. */
function blankPacket(): DigitalFormDocument[] {
  return FORM_KEYS.map((formKey) => ({ formKey, annotations: [] }));
}

/** One of the member's `applications` rows, with a digital packet in its notes. */
function draftRow(documents: DigitalFormDocument[], id = "app-saved", overrides: Record<string, unknown> = {}) {
  return {
    id,
    status: "draft",
    submitted_at: null,
    member_notes: JSON.stringify({
      version: 1,
      requestKind: "digital_application_packet",
      submissionMode: "digital",
      workflowKey: WORKFLOW.key,
      workflowTitle: WORKFLOW.title,
      credential: WORKFLOW.certType,
      documents,
      paperDocumentPath: null,
      paperFileName: null,
      savedAt: "2026-12-11T20:00:00.000Z",
    }),
    ...overrides,
  };
}

function setup(resultFor: ResultFor) {
  adminRef.current = makeClient({ id: MEMBER_ID }, resultFor);
  return adminRef.current;
}

/** Reads answer with `rows`; the write comes back holding what it wrote. */
function storesWhatItIsGiven(rows: unknown, writtenId = "app-written"): ResultFor {
  return (table, op) => {
    if (table !== "applications") return { data: null };
    if (op === "select") return { data: rows };
    return landedPacketRow(adminRef.current, op === "update" ? "update" : "insert", writtenId);
  };
}

let logged: string[] = [];

beforeEach(() => {
  revalidatePath.mockClear();
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const draftSave = (documents: DigitalFormDocument[], id?: string | null) =>
  saveDigitalApplication({
    id: id ?? null,
    workflowKey: WORKFLOW.key,
    submissionMode: "digital",
    status: "draft",
    documents,
  });

// ═══════════════════════════════════════════════════════════════════════════
// 1 — "Saved" is printed over a record that holds the save
// ═══════════════════════════════════════════════════════════════════════════

describe("the packet write proves itself before the member is told", () => {
  it("asks its own columns back in the statement that writes them, and compares them", () => {
    // Asserted on the source with comments BLANKED, so a comment cannot
    // satisfy any of it (tests/helpers/supabase-queries.ts).
    const code = blankComments(
      readFileSync(path.join(__dirname, "..", "src/app/(portal)/account/forms/actions.ts"), "utf8"),
    );
    expect(code).toContain('const PACKET_PROOF_COLUMNS = "id,status,member_notes"');
    // One statement: the write and the read-back cannot drift apart or be
    // separated by anything that could change the row in between.
    expect(code).toContain(".select(PACKET_PROOF_COLUMNS).single()");
    // Scoped to the packet save: the signer and extraction inserts elsewhere in
    // this file legitimately ask only for the id of the row they created.
    const save = code.slice(
      code.indexOf("export async function saveDigitalApplication"),
      code.indexOf("export async function inviteApplicationSigner"),
    );
    expect(save.length).toBeGreaterThan(500);
    expect(save).not.toContain('.select("id").single()');
    // Asked for AND compared. Asking without comparing would be the same bug
    // in a costlier query.
    expect(code).toContain("if (!packetWriteApplied(data, { status: input.status, notes }))");
  });

  it("reports the draft saved when the row comes back holding it", async () => {
    // The over-firing guard for everything below: a proof that also refused
    // the ordinary save would look green and be useless.
    setup(storesWhatItIsGiven([], "app-new"));
    const result = await draftSave(typedPacket());
    expect(result).toMatchObject({ ok: true, id: "app-new" });
    expect(result.ok === true && result.savedAt).toBeTruthy();
  });

  it("refuses when an insert comes back stamped 'submitted' — the 029 INSERT guard", async () => {
    // Migration 029 sets NEW.status := 'submitted' on INSERT for a caller that
    // is not the service role. One affected row, no error, and the member would
    // read "Draft saved. You can safely leave and return later." over a packet
    // that has been filed and that the save path will refuse to touch again.
    const client = setup((table, op) => {
      if (table !== "applications") return { data: null };
      if (op === "select") return { data: [] };
      const landed = landedPacketRow(adminRef.current, "insert", "app-new").data as Record<string, unknown>;
      return { data: { ...landed, status: "submitted" } };
    });
    const result = await draftSave(typedPacket());
    expect(result.ok).toBe(false);
    const message = result.ok === false ? result.error : "";
    expect(message).toContain("nothing was saved");
    expect(message).toContain("still on this page");
    // The sentence the member would have read over a cleared packet.
    expect(message).not.toContain("Draft saved");
    expect(message).not.toContain("You can safely leave");
    // The real shape goes to the log, in the action's own context.
    expect(logged.join("\n")).toContain("account/forms:insert-packet-not-applied");
    expect(logged.join("\n")).toContain("got status=submitted");
    expect(client.callsFor("member_tasks", "insert")).toHaveLength(0);
  });

  it("refuses a submit whose row comes back still a draft — the 029 UPDATE guard", async () => {
    const client = setup((table, op) => {
      if (table !== "applications") return { data: null };
      // The explicit-id lookup the page's packet goes through.
      if (op === "select") return { data: { id: "app-saved", status: "draft" } };
      const landed = landedPacketRow(adminRef.current, "update", "app-saved").data as Record<string, unknown>;
      return { data: { ...landed, status: "draft" } };
    });
    const result = await saveDigitalApplication({
      id: "app-saved",
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "submitted",
      documents: completePacket(),
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain("nothing was saved");
    // NOTHING downstream of the proof may run: no review task for a packet
    // that was not submitted, and no "submitted" sentence for the member.
    expect(client.callsFor("member_tasks", "insert")).toHaveLength(0);
    expect(logged.join("\n")).toContain("account/forms:update-packet-not-applied");
  });

  it("refuses when the row comes back holding someone else's answers", async () => {
    setup((table, op) => {
      if (table !== "applications") return { data: null };
      if (op === "select") return { data: [] };
      return { data: { id: "app-new", status: "draft", member_notes: JSON.stringify({ documents: [] }) } };
    });
    const result = await draftSave(typedPacket());
    expect(result.ok).toBe(false);
    expect(logged.join("\n")).toContain("answers differ");
  });

  it("refuses a bare id — a row with no proof columns is not proof", async () => {
    // The shape every stub used to return. It says a row matched and nothing
    // about what is in it, and the bias is the one in src/lib/scoped-write.ts:
    // never guess in the direction of telling a member their answers are saved.
    setup((table, op) => {
      if (table !== "applications") return { data: null };
      return op === "select" ? { data: [] } : { data: { id: "app-new" } };
    });
    const result = await draftSave(typedPacket());
    expect(result.ok).toBe(false);
  });

  it("never shows the member Postgres text when the write itself fails", async () => {
    setup((table, op) => {
      if (table !== "applications") return { data: null };
      return op === "select" ? { data: [] } : { error: dbError() };
    });
    const result = await draftSave(typedPacket());
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).not.toMatch(DB_WORDS);
    // console.error JSON-escapes quotes, so the fragment asserted on is unquoted.
    expect(logged.join("\n")).toContain("does not exist");
  });

  it("logs the review task's own failure instead of discarding it, and still tells the truth", async () => {
    // The packet IS submitted and proved submitted; `member_tasks` is the
    // admin's reminder and is never shown to the member. So the submit stands
    // and the failure is logged — but it is no longer dropped in silence.
    const client = setup((table, op) => {
      if (table === "member_tasks") return { error: dbError() };
      if (table !== "applications") return { data: null };
      if (op === "select") return { data: { id: "app-saved", status: "draft" } };
      return landedPacketRow(adminRef.current, "update", "app-saved");
    });
    const result = await saveDigitalApplication({
      id: "app-saved",
      workflowKey: WORKFLOW.key,
      submissionMode: "digital",
      status: "submitted",
      documents: completePacket(),
    });
    expect(result).toMatchObject({ ok: true, id: "app-saved" });
    expect(client.callsFor("member_tasks", "insert")).toHaveLength(1);
    expect(logged.join("\n")).toContain("account/forms:insert-review-task");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — A packet with nothing on it never clears a draft that has answers
// ═══════════════════════════════════════════════════════════════════════════

describe("a blank packet is not written over a saved draft", () => {
  it("refuses, writes nothing, and says where the member's draft is", async () => {
    // The chain this closes: the page's packets read fails, the member is
    // handed an editable blank form with `applicationId = null`, a save fires,
    // and the no-id draft reuse lands it on their REAL draft.
    const client = setup(storesWhatItIsGiven([draftRow(typedPacket("Reinhart"))]));
    const result = await draftSave(blankPacket());
    expect(result.ok).toBe(false);
    const message = result.ok === false ? result.error : "";
    expect(message).toContain("Nothing was saved");
    expect(message).toContain("Reload this page");
    expect(message).not.toMatch(/\bDraft saved\b/);
    // Not written, not inserted somewhere else either.
    expect(client.callsFor("applications", "update")).toHaveLength(0);
    expect(client.callsFor("applications", "insert")).toHaveLength(0);
    expect(logged.join("\n")).toContain("account/forms:blank-over-draft");
  });

  it("does NOT refuse a first-time filer's empty first save", async () => {
    // The over-firing direction, and the one that would make this fix worse
    // than the bug. A member filing for the first time legitimately has no
    // packet row, and an empty packet with no id is their correct normal state.
    const client = setup(storesWhatItIsGiven([], "app-first"));
    const result = await draftSave(blankPacket());
    expect(result).toMatchObject({ ok: true, id: "app-first" });
    expect(client.callsFor("applications", "insert")).toHaveLength(1);
    expect(logged.join("\n")).not.toContain("blank-over-draft");
  });

  it("does NOT refuse when the saved draft is itself empty", async () => {
    // There is nothing to lose, so the ordinary save goes through. The guard
    // keys on what is already STORED, never on the emptiness of what arrived.
    const client = setup(storesWhatItIsGiven([draftRow(blankPacket(), "app-empty")], "app-empty"));
    const result = await draftSave(blankPacket());
    expect(result).toMatchObject({ ok: true, id: "app-empty" });
    expect(client.callsFor("applications", "update")).toHaveLength(1);
  });

  it("does NOT refuse a packet that carries a paper upload", async () => {
    // Since PR #273 a click on "Paper upload" alone starts a save. A packet
    // with no digital annotations but an attached scan is work, not a blank.
    const client = setup(storesWhatItIsGiven([draftRow(typedPacket())], "app-saved"));
    const result = await saveDigitalApplication({
      workflowKey: WORKFLOW.key,
      submissionMode: "paper",
      status: "draft",
      documents: blankPacket(),
      paperDocumentPath: `${MEMBER_ID}/applications/packet.pdf`,
      paperFileName: "packet.pdf",
    });
    expect(result.ok).toBe(true);
    expect(client.callsFor("applications", "update")).toHaveLength(1);
  });

  it("does NOT refuse a blank save that names the packet by id", async () => {
    // An explicit id means the caller READ that packet, so clearing every
    // field is the member's own instruction and not a read failure in
    // disguise. The guard covers the reuse the caller did not ask for.
    const client = setup((table, op) => {
      if (table !== "applications") return { data: null };
      if (op === "select") return { data: { id: "app-saved", status: "draft" } };
      return landedPacketRow(adminRef.current, "update", "app-saved");
    });
    const result = await draftSave(blankPacket(), "app-saved");
    expect(result).toMatchObject({ ok: true, id: "app-saved" });
    expect(client.callsFor("applications", "update")).toHaveLength(1);
  });

  it("still refuses the save outright when the draft window read fails", async () => {
    // Already true before this branch, and asserted here so it stays true: a
    // read that did not answer must not become "this member has no draft".
    const client = setup((table, op) => {
      if (table !== "applications") return { data: null };
      return op === "select" ? { data: null, error: dbError() } : { data: { id: "app-new" } };
    });
    const result = await draftSave(typedPacket());
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).not.toMatch(DB_WORDS);
    expect(client.callsFor("applications", "insert")).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — "We could not look it up" is not "you have not done it"
// ═══════════════════════════════════════════════════════════════════════════

describe("the exam pre-registration check tells the member which thing went wrong", () => {
  const accommodations = getFormWorkflow("testing:accommodations")!;
  const save = () =>
    saveDigitalApplication({
      workflowKey: accommodations.key,
      submissionMode: "digital",
      status: "draft",
      documents: [],
      testingRequestId: "tr-1",
    });

  it("refuses without blaming the member's choice when the read did not answer", async () => {
    const client = setup((table) => (table === "testing_requests" ? { data: null, error: dbError() } : { data: null }));
    const result = await save();
    expect(result.ok).toBe(false);
    const message = result.ok === false ? result.error : "";
    expect(message).toContain("could not check which exam");
    expect(message).toContain("still on this page");
    // The member chose a pre-registration that may be sitting right there.
    expect(message).not.toContain("Select one of your own");
    expect(message).not.toMatch(DB_WORDS);
    expect(logged.join("\n")).toContain("account/forms:find-testing-request");
    // Nothing was written over anything.
    expect(client.callsFor("applications", "update")).toHaveLength(0);
    expect(client.callsFor("applications", "insert")).toHaveLength(0);
  });

  it("still says 'select one of your own' when the row genuinely is not theirs", async () => {
    // `maybeSingle()` answers `data: null, error: null` for zero rows, and that
    // case keeps the sentence it has always had.
    setup((table) => (table === "testing_requests" ? { data: null, error: null } : { data: null }));
    const result = await save();
    expect(result).toMatchObject({ ok: false, error: "Select one of your own exam pre-registrations." });
    expect(logged.join("\n")).not.toContain("find-testing-request");
  });
});

describe("inviting a signer tells the member which thing went wrong", () => {
  const invite = () =>
    inviteApplicationSigner({
      applicationId: "app-saved",
      formKey: FORM_KEYS[0],
      signerRole: "Supervisor",
      signerName: "A Supervisor",
      signerEmail: "supervisor@example.test",
      signatureField: { id: "sig-1", type: "signature", page: 1, x: 0.1, y: 0.8, width: 0.3, height: 0.04, label: "Signature" } as never,
    });

  it("does not tell a member who HAS saved to save, when the read did not answer", async () => {
    const client = setup((table) => (table === "applications" ? { data: null, error: dbError() } : { data: null }));
    const result = await invite();
    expect(result.ok).toBe(false);
    const message = result.ok === false ? result.error : "";
    expect(message).toContain("could not open your application");
    expect(message).not.toContain("Save the application before inviting a signer.");
    expect(message).not.toMatch(DB_WORDS);
    expect(logged.join("\n")).toContain("account/forms:invite-signer:read");
    // No invitation row, and so no email for a supervisor to act on.
    expect(client.callsFor("application_signer_requests", "insert")).toHaveLength(0);
  });

  it("still says to save first when there genuinely is no packet", async () => {
    setup((table) => (table === "applications" ? { data: null, error: null } : { data: null }));
    const result = await invite();
    expect(result).toMatchObject({ ok: false, error: "Save the application before inviting a signer." });
    expect(logged.join("\n")).not.toContain("invite-signer:read");
  });
});

describe("starting a paper reading tells the member which thing went wrong", () => {
  const start = () =>
    startPaperExtraction({
      applicationId: "app-saved",
      workflowKey: WORKFLOW.key,
      storagePath: `${MEMBER_ID}/applications/packet.pdf`,
      fileName: "packet.pdf",
    });

  it("does not tell a member who HAS saved to save, when the read did not answer", async () => {
    const client = setup((table) => (table === "applications" ? { data: null, error: dbError() } : { data: null }));
    const result = await start();
    expect(result.ok).toBe(false);
    const message = result.ok === false ? result.error : "";
    expect(message).toContain("could not open your packet");
    expect(message).toContain("Your upload is saved");
    expect(message).not.toContain("Save your packet before we read your upload into it.");
    expect(message).not.toMatch(DB_WORDS);
    expect(logged.join("\n")).toContain("account/forms:start-extraction:read");
    expect(client.callsFor("paper_extraction_jobs", "insert")).toHaveLength(0);
  });

  it("still says to save first when there genuinely is no packet", async () => {
    setup((table) => (table === "applications" ? { data: null, error: null } : { data: null }));
    const result = await start();
    expect(result).toMatchObject({ ok: false, error: "Save your packet before we read your upload into it." });
    expect(logged.join("\n")).not.toContain("start-extraction:read");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — The page never hands back a writable form it could not fill
// ═══════════════════════════════════════════════════════════════════════════

describe("/account/forms over a packet read that did not answer", () => {
  const render = (resultFor: ResultFor, searchParams: Record<string, string> = { workflow: WORKFLOW.key }) => {
    setup(resultFor);
    return FormsPage({ searchParams } as never);
  };

  it("renders no form at all, and says the member's work is still there", async () => {
    const tree = await render((table, op) =>
      table === "applications" && op === "select" ? { data: null, error: dbError() } : { data: [] },
    );
    // Positive assertion on the STRICT walk: only text a component really
    // printed counts, so this cannot be satisfied by a string the page merely
    // handed a component that never ran.
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).toContain("We have not opened a blank application in its place");
    // Negative assertions are strongest in the LENIENT walk, which also walks
    // the props of components it cannot render: no Postgres text anywhere near
    // the member, by either route.
    expect(deepCollapsed(tree)).not.toMatch(DB_WORDS);
    // And no workspace element exists to type into or save from. This is a
    // deliberate assertion about the ELEMENT, not about text: the workspace is
    // a client component that cannot run here, so its absence is the only
    // thing that can be proved and the only thing that matters.
    expect(findElement(tree, DigitalApplicationWorkspace)).toBeNull();
  });

  it("renders the ordinary blank workspace for a member who genuinely has no packet", async () => {
    // The over-firing direction. `data: null` and `[]` are different facts, and
    // a first-time filer must reach a saveable form exactly as before.
    const tree = await render((table, op) =>
      table === "applications" && op === "select" ? { data: [], error: null } : { data: [] },
    );
    const workspace = findElement(tree, DigitalApplicationWorkspace);
    expect(workspace).not.toBeNull();
    expect(workspace?.props.applicationId).toBeNull();
    expect(workspace?.props.initialDocuments).toEqual([]);
    expect(workspace?.props.loadFailed).toBe(false);
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toContain("We have not opened a blank application in its place");
  });
});

describe("/account/forms when a side read did not answer", () => {
  const packetRows = [draftRow(typedPacket(), "app-saved")];
  const render = (resultFor: ResultFor, searchParams: Record<string, string> = { workflow: WORKFLOW.key }) => {
    setup(resultFor);
    return FormsPage({ searchParams } as never);
  };

  it("says the signer list could not be read, instead of letting it pass as none", async () => {
    const tree = await render((table) => {
      if (table === "applications") return { data: packetRows };
      if (table === "application_signer_requests") return { data: null, error: dbError() };
      return { data: [] };
    });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain("the outside signers invited on this packet");
    expect(printed).toContain("do not re-invite a signer you have already invited");
    expect(deepCollapsed(tree)).not.toMatch(DB_WORDS);
    // The packet itself read fine, so the form is still there to work in.
    expect(findElement(tree, DigitalApplicationWorkspace)).not.toBeNull();
  });

  it("says nothing at all when the member simply has no signers", async () => {
    // A genuinely empty list keeps its ordinary copy. A notice that fires on
    // every empty state is the one members learn to scroll past.
    const tree = await render((table) => {
      if (table === "applications") return { data: packetRows };
      return { data: [] };
    });
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).not.toContain("could not load");
    expect(printed).not.toContain("the outside signers invited on this packet");
    expect(findElement(tree, DigitalApplicationWorkspace)).not.toBeNull();
  });

  it("names the exam pre-registrations when THAT read did not answer", async () => {
    const accommodations = getFormWorkflow("testing:accommodations")!;
    const tree = await render(
      (table) => {
        if (table === "applications") return { data: [] };
        if (table === "testing_requests") return { data: null, error: dbError() };
        return { data: [] };
      },
      { workflow: accommodations.key },
    );
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).toContain("your exam pre-registrations");
    expect(printed).not.toContain("the outside signers invited on this packet");
    expect(deepCollapsed(tree)).not.toMatch(DB_WORDS);
  });

  it("says nothing when the member simply has no exam pre-registrations", async () => {
    const accommodations = getFormWorkflow("testing:accommodations")!;
    const tree = await render(
      (table) => {
        if (table === "applications") return { data: [] };
        return { data: [] };
      },
      { workflow: accommodations.key },
    );
    const printed = await deepCollapsedStrictAsync(tree);
    expect(printed).not.toContain("your exam pre-registrations");
    expect(printed).not.toContain("could not load");
  });
});
