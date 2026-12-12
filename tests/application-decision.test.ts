import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { adminActionMessage, KNOWN_ACTION_TOKENS } from "@/lib/admin-action-error";
import { ADMIN_WRITE_MISSED } from "@/lib/scoped-write";
import {
  APPLICATION_DECISION_NOT_NOTIFIED,
  APPLICATION_DECISION_NOT_RECORDED,
  APPLICATION_DECISION_PROOF_COLUMNS,
  applicationDecisionAudit,
  applicationDecisionPatch,
  applicationDecisionProof,
  decideApplication,
  normalizeReviewerNote,
  rejectingWithoutNote,
  sameReviewerNote,
} from "@/lib/application-decision";

/**
 * D1 — an admin decision reported as saved without proof, with the member
 * notified first.
 *
 * `/admin/applications` approves and rejects certification packets. The UPDATE
 * behind it reported success from `!error` alone, and a PostgREST UPDATE that
 * matches ZERO rows is not an error — so the member got "your application was
 * approved" for a decision that might not be in the database, and the audit log
 * recorded it. Three things are pinned here, and all three have to hold at once
 * because fixing one by breaking another is the easy mistake:
 *
 *   1. AN UNPROVED DECISION REACHES NOBODY. No notification, no audit row.
 *   2. A PROVED DECISION STILL REACHES EVERYONE. Refusing to record a decision
 *      that DID land is the same defect wearing the other hat, so every failure
 *      test below has a landed twin.
 *   3. A PROVED DECISION WHOSE NOTIFICATION FAILED IS ITS OWN OUTCOME. The
 *      reviewer is the only person who can tell the member, and they are still
 *      looking at the screen. Reporting that as success, or as a missed write,
 *      is a lie in either direction.
 *
 * The fake client's `writesLand` is deliberately NOT used for the `applications`
 * update: it answers an unanswered write with `{ data: [{ id }] }`, which is a
 * row with no status in it, and the proof here reads the STATUS the row came
 * back holding. Each test therefore says exactly what the database handed back.
 */

const ADMIN = { id: "admin-1" };
const APP = "app-0001";
const MEMBER = "member-0001";
const ROOT = path.join(__dirname, "..");

/** Source with comments blanked, so prose cannot satisfy an assertion. */
function code(relative: string): string {
  return blankComments(readFileSync(path.join(ROOT, relative), "utf8"));
}

/** The same, with runs of whitespace folded — how JSX actually reads. */
function collapsed(relative: string): string {
  return code(relative).replace(/\s+/g, " ");
}

/** The row an `applications` UPDATE hands back when the write really landed. */
function recorded(status: string, admin_notes: string | null = null): QueryResult {
  return { data: [{ id: APP, status, admin_notes }] };
}

/**
 * A client whose `applications` update answers `app`, whose notification
 * look-up finds `existing`, and whose inserts fail where asked.
 */
function client(
  app: QueryResult,
  opts: { existing?: unknown; notifyError?: unknown; auditError?: unknown } = {},
) {
  const resultFor: ResultFor = (table, op): QueryResult => {
    if (table === "applications" && op === "update") return app;
    if (table === "notifications" && op === "select") return { data: opts.existing ?? null };
    if (table === "notifications" && op === "insert") {
      return opts.notifyError ? { error: opts.notifyError } : { data: null };
    }
    if (table === "admin_audit_log" && op === "insert") {
      return opts.auditError ? { error: opts.auditError } : { data: null };
    }
    return { data: null };
  };
  return makeClient(ADMIN, resultFor);
}

const DECIDE = { id: APP, memberId: MEMBER, appType: "initial", previousStatus: "under_review" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. The patch
// ─────────────────────────────────────────────────────────────────────────────

describe("applicationDecisionPatch", () => {
  const NOW = new Date("2026-12-12T17:00:00.000Z");

  it("writes the status and a review timestamp", () => {
    expect(applicationDecisionPatch({ status: "approved" }, NOW)).toEqual({
      status: "approved",
      reviewed_at: "2026-12-12T17:00:00.000Z",
    });
  });

  it("carries the member-facing note in the SAME statement as the status", () => {
    // One statement is what makes one proof enough. A note written separately
    // could land without the decision that sends the member to read it.
    expect(applicationDecisionPatch({ status: "rejected", note: "Transcript missing" }, NOW)).toEqual({
      status: "rejected",
      reviewed_at: "2026-12-12T17:00:00.000Z",
      admin_notes: "Transcript missing",
    });
  });

  it("clears the note when the reviewer emptied it", () => {
    expect(applicationDecisionPatch({ status: "approved", note: null }, NOW)).toMatchObject({
      admin_notes: null,
    });
  });

  it("leaves the column alone when the surface does not offer the note", () => {
    // The member detail page has its own panel on the same column. A status
    // control that always wrote admin_notes would blank whatever was typed
    // there, which is a lost update dressed up as a status change.
    expect("admin_notes" in applicationDecisionPatch({ status: "approved" }, NOW)).toBe(false);
  });
});

describe("normalizeReviewerNote", () => {
  it("trims, and turns an empty note into null rather than an empty string", () => {
    // The member's page renders the note on `a.admin_notes &&`. An empty
    // string is a note that exists and says nothing.
    expect(normalizeReviewerNote("  Needs the 2025 transcript  ")).toEqual({
      ok: true,
      note: "Needs the 2025 transcript",
    });
    expect(normalizeReviewerNote("   ")).toEqual({ ok: true, note: null });
    expect(normalizeReviewerNote(null)).toEqual({ ok: true, note: null });
  });

  it("bounds the note at the same length as every other staff-written reason", () => {
    expect(normalizeReviewerNote("x".repeat(2000))).toEqual({ ok: true, note: "x".repeat(2000) });
    expect(normalizeReviewerNote("x".repeat(2001))).toEqual({ ok: false, error: "reason_too_long" });
  });

  it("fails with a token the console already has a sentence for", () => {
    // No new token: `reason_too_long` is in TOKEN_MESSAGES and
    // tests/admin-action-token-copy.test.ts enforces its copy both ways.
    expect(KNOWN_ACTION_TOKENS).toContain("reason_too_long");
    expect(adminActionMessage("reason_too_long")).not.toBe("reason_too_long");
  });
});

describe("sameReviewerNote", () => {
  it("reads absent, empty and blank as the same note", () => {
    expect(sameReviewerNote(null, "")).toBe(true);
    expect(sameReviewerNote(undefined, "   ")).toBe(true);
    expect(sameReviewerNote(" kept ", "kept")).toBe(true);
  });

  it("sees a real edit", () => {
    expect(sameReviewerNote("kept", "changed")).toBe(false);
    expect(sameReviewerNote(null, "added")).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The proof
// ─────────────────────────────────────────────────────────────────────────────

describe("applicationDecisionProof", () => {
  const patch = { status: "rejected", reviewed_at: "t" };

  it("calls a matching row recorded", () => {
    expect(applicationDecisionProof([{ id: APP, status: "rejected" }], patch)).toBe("recorded");
  });

  it("calls a zero-row match no_row, which is the defect shape", () => {
    expect(applicationDecisionProof([], patch)).toBe("no_row");
  });

  it("reads a failed or absent representation as no_row, never as success", () => {
    expect(applicationDecisionProof(null, patch)).toBe("no_row");
    expect(applicationDecisionProof(undefined, patch)).toBe("no_row");
  });

  it("calls a row that came back with the OLD status not_applied", () => {
    // Migration 029's guard_application_write() pins status/admin_notes to
    // their OLD values for a caller that is not is_admin(), and a BEFORE
    // UPDATE trigger that rewrites NEW still counts as an updated row. So the
    // row count alone says "landed" while the decision was discarded.
    expect(applicationDecisionProof([{ id: APP, status: "under_review" }], patch)).toBe("not_applied");
  });

  it("calls a row whose note was pinned not_applied too", () => {
    const withNote = { status: "rejected", admin_notes: "Transcript missing" };
    expect(applicationDecisionProof([{ id: APP, status: "rejected", admin_notes: null }], withNote))
      .toBe("not_applied");
    expect(applicationDecisionProof([{ id: APP, status: "rejected", admin_notes: "Transcript missing" }], withNote))
      .toBe("recorded");
  });

  it("does not take a row that cannot be read as proof", () => {
    expect(applicationDecisionProof([{ id: APP }], patch)).toBe("not_applied");
    expect(applicationDecisionProof(["row"], patch)).toBe("not_applied");
    expect(applicationDecisionProof([null], patch)).toBe("not_applied");
  });

  it("does not demand the note back when the note was not written", () => {
    expect(applicationDecisionProof([{ id: APP, status: "rejected" }], patch)).toBe("recorded");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The audit row
// ─────────────────────────────────────────────────────────────────────────────

describe("applicationDecisionAudit", () => {
  it("keeps the shape the stage history already reads", () => {
    const entry = applicationDecisionAudit({ id: APP, status: "approved", adminId: ADMIN.id });
    expect(entry).toMatchObject({
      admin_id: "admin-1",
      action: "application_status",
      target_table: "applications",
      target_id: APP,
    });
    expect(entry.details).toMatchObject({ status: "approved" });
  });

  it("records whether the member was notified, when that was established", () => {
    const told = applicationDecisionAudit({ id: APP, status: "approved", notified: true });
    expect(told.details).toMatchObject({ member_notified: true });
    const untold = applicationDecisionAudit({ id: APP, status: "approved", notified: false });
    expect(untold.details).toMatchObject({ member_notified: false });
  });

  it("omits what it does not know rather than recording a finding", () => {
    // `member_notified: false` would claim the member was not told; omitting it
    // says no notification was owed. An audit row a certification body answers
    // for must not assert either by accident.
    const none = applicationDecisionAudit({ id: APP, status: "under_review", notified: null });
    expect("member_notified" in (none.details as Record<string, unknown>)).toBe(false);
    expect("note_written" in (none.details as Record<string, unknown>)).toBe(false);
  });

  it("records that the reviewer's note went with the decision", () => {
    const entry = applicationDecisionAudit({ id: APP, status: "rejected", noteWritten: true });
    expect(entry.details).toMatchObject({ note_written: true });
  });
});

describe("rejectingWithoutNote", () => {
  it("is true only for a rejection with nothing for the member to read", () => {
    // The member's own page prints "Not approved — see reviewer notes below".
    expect(rejectingWithoutNote("rejected", "")).toBe(true);
    expect(rejectingWithoutNote("rejected", "   ")).toBe(true);
    expect(rejectingWithoutNote("rejected", "Transcript missing")).toBe(false);
    expect(rejectingWithoutNote("approved", "")).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. The copy
// ─────────────────────────────────────────────────────────────────────────────

describe("what staff are told", () => {
  it("distinguishes the three outcomes with three different sentences", () => {
    const all = [ADMIN_WRITE_MISSED, APPLICATION_DECISION_NOT_RECORDED, APPLICATION_DECISION_NOT_NOTIFIED];
    expect(new Set(all).size).toBe(3);
  });

  it("says nothing was saved when nothing was, and gives a next step", () => {
    expect(APPLICATION_DECISION_NOT_RECORDED).toMatch(/Nothing was saved/);
    expect(APPLICATION_DECISION_NOT_RECORDED).toMatch(/has not been told/);
    expect(APPLICATION_DECISION_NOT_RECORDED).toMatch(/Reload|ask an administrator/i);
  });

  it("says the decision IS saved when it is, and does not send staff to re-save it", () => {
    // The whole point of the third outcome: half of it is done. Telling the
    // reviewer to try again would invite a second decision for a recorded one.
    expect(APPLICATION_DECISION_NOT_NOTIFIED).toMatch(/was saved/);
    expect(APPLICATION_DECISION_NOT_NOTIFIED).toMatch(/not been told|have not been told/);
    expect(APPLICATION_DECISION_NOT_NOTIFIED).toMatch(/does not need saving again/);
    expect(APPLICATION_DECISION_NOT_NOTIFIED).not.toMatch(/try again/i);
  });

  it("names no database object in either sentence", () => {
    const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b|column|\brow\b/i;
    expect(APPLICATION_DECISION_NOT_RECORDED).not.toMatch(DB_WORDS);
    expect(APPLICATION_DECISION_NOT_NOTIFIED).not.toMatch(DB_WORDS);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. decideApplication — the member is told second, or not at all
// ─────────────────────────────────────────────────────────────────────────────

describe("decideApplication, when the write is proved", () => {
  it("notifies the member and writes the audit row", async () => {
    const fake = client(recorded("approved"));
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: true, notified: true, notifyFailed: false, audited: true });
    const notice = fake.callsFor("notifications", "insert");
    expect(notice).toHaveLength(1);
    expect(notice[0].payload).toMatchObject({
      member_id: MEMBER,
      category: "application",
      title: "Application approved: initial",
    });
    const audit = fake.callsFor("admin_audit_log", "insert");
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toMatchObject({
      action: "application_status",
      target_id: APP,
      details: { status: "approved", member_notified: true },
    });
  });

  it("writes the reviewer's note in the one statement the status goes in", async () => {
    const fake = client(recorded("rejected", "Transcript missing"));
    const result = await decideApplication(fake.client as never, {
      ...DECIDE,
      status: "rejected",
      note: "Transcript missing",
    });

    expect(result.ok).toBe(true);
    const writes = fake.callsFor("applications", "update");
    expect(writes).toHaveLength(1);
    expect(writes[0].payload).toMatchObject({ status: "rejected", admin_notes: "Transcript missing" });
    expect(fake.filtersFor("applications", "eq")).toEqual([{ table: "applications", method: "eq", col: "id", val: APP }]);
    expect(fake.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      details: { status: "rejected", note_written: true, member_notified: true },
    });
  });

  it("does not announce a status that did not move", async () => {
    // A reviewer fixing a typo in the note of a decision the member has already
    // been told about is not a second decision.
    const fake = client(recorded("rejected", "Transcript missing, second request"));
    const result = await decideApplication(fake.client as never, {
      ...DECIDE,
      status: "rejected",
      previousStatus: "rejected",
      note: "Transcript missing, second request",
    });

    expect(result).toMatchObject({ ok: true, notified: null, notifyFailed: false });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    const details = fake.callsFor("admin_audit_log", "insert")[0].payload as { details: Record<string, unknown> };
    expect("member_notified" in details.details).toBe(false);
  });

  it("writes one notification, not two, when one is already there", async () => {
    const fake = client(recorded("approved"), { existing: { id: "notification-1" } });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: true, notified: true, notifyFailed: false });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
  });

  it("treats a status the member is not told about as success, not as a failure", async () => {
    // applicationStatusNotification returns null for 'submitted'. No
    // notification is owed, so `notified: false` with no error is not the
    // third outcome and must not warn anybody.
    const fake = client(recorded("submitted"));
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "submitted" });

    expect(result).toMatchObject({ ok: true, notifyFailed: false, notified: false });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    expect(fake.callsFor("admin_audit_log", "insert")).toHaveLength(1);
  });

  it("reports the decision as recorded and the member as untold when the notification fails", async () => {
    const fake = client(recorded("rejected"), { notifyError: { message: "rls denied" } });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "rejected" });

    expect(result).toMatchObject({ ok: true, notified: false, notifyFailed: true });
    // The decision stands and the trail says the member does not know.
    expect(fake.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      details: { status: "rejected", member_notified: false },
    });
  });

  it("keeps the decision when the audit insert fails, and says the trail is short", async () => {
    const fake = client(recorded("approved"), { auditError: { message: "rls denied" } });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: true, audited: false, notifyFailed: false });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(1);
  });
});

describe("decideApplication, when the write is not proved", () => {
  it("tells nobody anything on a zero-row match", async () => {
    const fake = client({ data: [] });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: false, failure: "no_row", notified: null, notifyFailed: false });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    expect(fake.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("tells nobody anything when the row came back without the decision", async () => {
    // Migration 029's guard trigger, or anything else that rewrites NEW.
    const fake = client(recorded("under_review"));
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: false, failure: "not_applied" });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    expect(fake.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("tells nobody anything when the note was pinned, even though the status landed", async () => {
    const fake = client(recorded("rejected", null));
    const result = await decideApplication(fake.client as never, {
      ...DECIDE,
      status: "rejected",
      note: "Transcript missing",
    });

    expect(result).toMatchObject({ ok: false, failure: "not_applied" });
    // The rejection notification sends the member to read a note. If the note
    // did not land, sending them is the defect.
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
  });

  it("hands the provider's own text back for the caller to log and mask", async () => {
    const detail = { code: "23514", message: 'violates check constraint "applications_status_check"' };
    const fake = client({ error: detail });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: false, failure: "write_error", detail });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    expect(fake.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("reads a failed representation as unproved rather than as success", async () => {
    // supabase-js resolves a failed query to `data: null`, not `[]`.
    const fake = client({ data: null });
    const result = await decideApplication(fake.client as never, { ...DECIDE, status: "approved" });

    expect(result).toMatchObject({ ok: false, failure: "no_row" });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. The control, read as source
//
// No jsdom here, so these make no claim about what renders — only that the
// component asks for the proof columns, acts on each of the four outcomes, and
// labels the note as what it is.
// ─────────────────────────────────────────────────────────────────────────────

const CONTROL = "src/components/admin/app-status-control.tsx";
const MODULE = "src/lib/application-decision.ts";
const QUEUE = "src/app/(admin)/admin/applications/page.tsx";
const PACKET = "src/app/(admin)/admin/applications/[id]/page.tsx";
const MEMBER_PAGE = "src/app/(admin)/admin/members/[id]/page.tsx";
const MEMBER_STATUS = "src/app/(portal)/account/applications/page.tsx";

describe("the comment blanking these assertions depend on", () => {
  it("removes a sentence that appears only in a comment", () => {
    const sample = 'const a = 1; // notifyFailed\n/* APPLICATION_DECISION_NOT_NOTIFIED */\nconst b = "kept";';
    const blanked = blankComments(sample);
    expect(blanked).not.toContain("notifyFailed");
    expect(blanked).not.toContain("APPLICATION_DECISION_NOT_NOTIFIED");
    expect(blanked).toContain('"kept"');
  });

  it("is doing work on the control, not passing trivially", () => {
    // The control's own comments discuss the outcomes. If the blanking stopped
    // working, the assertions below would pass against the prose.
    expect(readFileSync(path.join(ROOT, CONTROL), "utf8")).toContain("ADMIN_WRITE_MISSED says");
    expect(code(CONTROL)).not.toContain("ADMIN_WRITE_MISSED says");
  });
});

describe("the write asks for its own columns back", () => {
  it("selects the status and the note, not just the id", () => {
    expect(APPLICATION_DECISION_PROOF_COLUMNS).toBe("id,status,admin_notes");
    const src = collapsed(MODULE);
    expect(src).toContain(".update(patch) .eq(\"id\", args.id) .select(APPLICATION_DECISION_PROOF_COLUMNS)");
  });
});

describe("the control says which of the four outcomes happened", () => {
  const src = collapsed(CONTROL);

  it("masks the provider text instead of showing it", () => {
    expect(src).toContain('logAndMask("admin-app-status", decision.detail, UPDATE_FAILED)');
  });

  it("shows the missed-write sentence for a zero-row match", () => {
    expect(src).toMatch(/decision\.failure === "no_row"\) \{ alert\(ADMIN_WRITE_MISSED\)/);
  });

  it("shows the not-recorded sentence for a row without the decision", () => {
    expect(src).toContain("alert(APPLICATION_DECISION_NOT_RECORDED)");
  });

  it("warns, on the success path, when the member was not told", () => {
    // The binding that was missing: `await ensureNotification(...)` discarded
    // its result, so a failed notification insert was silent.
    expect(src).toContain("if (decision.notifyFailed) alert(APPLICATION_DECISION_NOT_NOTIFIED)");
  });

  it("does not discard the decision result", () => {
    // The shape the defect had: `await ensureNotification(...)` as a bare
    // statement, its result dropped on the floor. A call preceded by `;` or
    // `{` rather than by `= ` is that shape.
    expect(src).not.toMatch(/[;{]\s*await decideApplication\(/);
    expect(src).toContain("const decision = await decideApplication(");
  });
});

describe("the reviewer note is offered where the packet is decided", () => {
  it("sits beside the status control in the queue and on the packet page", () => {
    for (const page of [QUEUE, PACKET]) {
      const line = collapsed(page).match(/<AppStatusControl[^/]*\/>/)?.[0] ?? "";
      expect(line, page).toContain("note={{ current:");
      expect(line, page).toContain("admin_notes");
    }
  });

  it("is NOT offered on the member detail page, which has its own panel", () => {
    // Two fields for one column on one page is a lost update.
    const line = collapsed(MEMBER_PAGE).match(/<AppStatusControl[^/]*\/>/)?.[0] ?? "";
    expect(line).toContain("<AppStatusControl");
    expect(line).not.toContain("note=");
  });
});

describe("the note's label says who reads it", () => {
  const src = collapsed(CONTROL);

  it("names the member", () => {
    expect(src).toContain("Note to the member");
    expect(src).toMatch(/they read this/i);
  });

  it("does not call it internal, and does not invent a second column", () => {
    // D10: "Internal review notes" on a field the member reads. Exposing the
    // same column on a second surface must not re-introduce that label.
    expect(src).not.toContain("Internal review notes");
    expect(src).not.toMatch(/>\s*Admin notes\s*</);
    expect(collapsed(MODULE)).toContain("patch.admin_notes = decision.note");
  });

  it("names the heading the member will actually see it under", () => {
    expect(src).toContain("Note from ABCAC");
    const member = collapsed(MEMBER_STATUS);
    expect(member).toContain("Note from ABCAC");
    expect(member).toContain("admin_notes");
  });
});
