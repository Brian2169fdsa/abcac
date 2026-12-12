// ABCAC — the review queues record what they changed, and ask for the
// member-facing reason in the page rather than in a browser dialog.
//
// ── DEFECT 1: A NATIVE PROMPT COLLECTING TEXT A MEMBER READS ────────────────
// src/components/admin/review-actions.tsx decided documents and ceu_records
// with
//
//   reason = (window.prompt("Reason (optional, shared with the member):") ?? "") || null;
//
// That string is stored in `admin_notes` AND becomes the BODY of the member's
// in-app notification (documentDecisionNotification / ceuDecisionNotification).
// A native prompt cannot trim it, cannot bound it, cannot show it back before
// it is sent, and blocks the page while it is open. Worse, Chrome suppresses
// `prompt` in a cross-origin iframe and several embedded webviews refuse it
// outright: `prompt` then returns null, `?? ""` turns that into the empty
// string, `|| null` into null, and the rejection goes through with NO reason —
// the member is told their document was not accepted and nothing else, and
// nobody in the console can tell that from a deliberate bare rejection.
//
// ── DEFECT 2: AN AUDIT ROW WITH NO BEFORE AND NO AFTER ──────────────────────
// The same control wrote an admin_audit_log row carrying `details: { status }`
// and nothing else. admin_audit_log has had payload_before / payload_after
// since migration 032, the run detail page RENDERS them, and six other write
// paths fill them. So a certification board could see that somebody rejected a
// document and not what the row held before or after — the audit trail failing
// at the one moment it is read.
//
// ── WHAT THIS FILE PROVES ───────────────────────────────────────────────────
//   1. The reason is trimmed and bounded by one pure function, and an empty
//      reason is null rather than "".
//   2. The control collects it in the page: no prompt anywhere in the file, a
//      textarea bounded by the same constant, and a preview of the exact
//      notification the member would receive — built by the same builders the
//      write uses, so the preview cannot drift from what is sent.
//   3. Every decision's audit entry carries payload_before and payload_after
//      with the SAME keys, derived from the patch that was really written.
//   4. A FAILED pre-read is not written as a null payload. supabase-js resolves
//      a failed query (`data: null`, error discarded, nothing thrown), so
//      "the row said null" and "we could not ask" are the same value — and
//      only one of them may be put in an audit log.
//   5. Every column the entry names exists on admin_audit_log, and the two
//      snapshot columns exist on both tables. PostgREST fails the WHOLE insert
//      on an unknown key, and the insert is best-effort, so a typo here would
//      mean no audit row at all, silently.
//   6. The shape really is this repo's convention — the six precedent writers
//      are read at test time, so this is matching a convention rather than
//      inventing one.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// pure functions are called directly, the client component is asserted over
// its source, and the one Supabase call is driven through a fake built in this
// file. Every id below is synthetic; no real member data appears.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";

import { hasColumn, hasTable, loadSchema } from "./helpers/db-schema";
import { blankComments } from "./helpers/supabase-queries";
import {
  ceuDecisionPatch,
  normalizeReviewReason,
  readReviewRow,
  reviewAuditEntry,
  REVIEW_REASON_MAX,
  REVIEW_SNAPSHOT_COLUMNS,
  type ReviewBefore,
} from "@/lib/review-decision";
import { documentDecisionNotification, documentDecisionPatch } from "@/lib/document-decision";
import { ceuDecisionNotification } from "@/lib/notification-events";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const CONTROL = "src/components/admin/review-actions.tsx";
const LIB = "src/lib/review-decision.ts";

/** Synthetic. Not a real row id and not a real member. */
const ROW_ID = "00000000-0000-4000-8000-0000000000aa";
const MEMBER_ID = "00000000-0000-4000-8000-0000000000bb";
const ADMIN_ID = "00000000-0000-4000-8000-0000000000cc";

afterEach(() => {
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. The reason is trimmed and bounded
// ─────────────────────────────────────────────────────────────────────────────

describe("normalizeReviewReason bounds the text a member will read", () => {
  it("trims, and turns nothing-but-whitespace into null rather than an empty note", () => {
    expect(normalizeReviewReason("  certificate is unreadable  ")).toEqual({
      ok: true,
      reason: "certificate is unreadable",
    });
    expect(normalizeReviewReason("   \n\t ")).toEqual({ ok: true, reason: null });
    expect(normalizeReviewReason("")).toEqual({ ok: true, reason: null });
    // The exact shape `window.prompt` produced when a browser SUPPRESSED the
    // dialog: null in, null out — but now by an explicit route, not by accident.
    expect(normalizeReviewReason(null)).toEqual({ ok: true, reason: null });
    expect(normalizeReviewReason(undefined)).toEqual({ ok: true, reason: null });
  });

  it("refuses a reason over the limit, with a token the console can translate", () => {
    const atLimit = "x".repeat(REVIEW_REASON_MAX);
    expect(normalizeReviewReason(atLimit)).toEqual({ ok: true, reason: atLimit });
    // Whitespace is trimmed BEFORE the limit is applied, so padding a
    // just-over value is not a way past it either.
    expect(normalizeReviewReason(`  ${atLimit}  `)).toEqual({ ok: true, reason: atLimit });
    const over = normalizeReviewReason("x".repeat(REVIEW_REASON_MAX + 1));
    expect(over).toEqual({ ok: false, error: "reason_too_long" });
  });

  it("has a limit that is a real number and not an afterthought", () => {
    expect(REVIEW_REASON_MAX).toBeGreaterThan(200);
    expect(Number.isInteger(REVIEW_REASON_MAX)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The control collects it in the page
// ─────────────────────────────────────────────────────────────────────────────

describe("the review control does not use a browser dialog for member-facing text", () => {
  const source = () => read(CONTROL);

  it("calls no window.prompt at all", () => {
    // Comments are blanked first: this file's own header explains the defect by
    // name, and the control's comment says why the prompt went, so prose about
    // it must not register as a call.
    const code = blankComments(source());
    expect(code).not.toMatch(/\bprompt\s*\(/);
    expect(code).not.toContain("window.prompt");
    // The positive control for the blanking: the code that replaced it is
    // still there after the comments are gone.
    expect(code).toContain("<textarea");
  });

  it("collects the reason in a textarea bounded by the shared limit", () => {
    const code = source();
    expect(code).toContain("<textarea");
    expect(code).toContain("maxLength={REVIEW_REASON_MAX}");
    expect(code).toContain('from "@/lib/review-decision"');
    // And the limit is enforced in code too, not only by the input attribute.
    expect(code).toContain("normalizeReviewReason(");
  });

  it("shows the admin the notification before it is sent, from the real builders", () => {
    const code = source();
    expect(code).toContain("documentDecisionNotification(");
    expect(code).toContain("ceuDecisionNotification(");
    expect(code).toContain("preview.title");
    expect(code).toContain("preview.body");
    // Two steps: the reason panel is opened, and nothing is written until the
    // admin presses the second button.
    expect(code).toMatch(/setRejecting\(true\)/);
    expect(code).toMatch(/onClick=\{\(\) => set\("rejected"\)\}/);
  });

  it("renders no date, so there is nothing to format outside @/lib/format", () => {
    expect(source()).not.toContain("toLocaleDateString");
  });

  it("the preview agrees with what the write actually sends", () => {
    // Same function, same arguments: a trimmed reason becomes the body, and an
    // empty one leaves the body null for documents — which is why the panel has
    // copy for that case rather than showing a blank line.
    const target = { id: ROW_ID, member_id: MEMBER_ID, document_type: "Transcript", file_name: "t.pdf" };
    expect(documentDecisionNotification("rejected", target, "  unreadable  ")?.body).toBe("unreadable");
    expect(documentDecisionNotification("rejected", target, "   ")?.body).toBeNull();
    // A row with no member cannot be notified, and the panel says so.
    expect(documentDecisionNotification("rejected", { ...target, member_id: null }, "x")).toBeNull();
    expect(ceuDecisionNotification("rejected", { member_id: MEMBER_ID }, "  not accredited  ")?.body).toBe(
      "not accredited",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Every decision records a before and an after
// ─────────────────────────────────────────────────────────────────────────────

/** The audit entry for a decision whose pre-read succeeded. */
function entryFor(
  table: "documents" | "ceu_records",
  decision: string,
  reason: string | null,
  row: { status?: string | null; admin_notes?: string | null } | null,
) {
  const patch =
    table === "documents" ? documentDecisionPatch(decision as never, reason) : ceuDecisionPatch(decision, reason);
  return reviewAuditEntry({
    table,
    id: ROW_ID,
    decision,
    adminId: ADMIN_ID,
    patch,
    before: { ok: true, row },
    reason,
  });
}

describe("reviewAuditEntry records what the row looked like on both sides", () => {
  it("a rejection carries status and the note, before and after", () => {
    const entry = entryFor("ceu_records", "rejected", "not an accredited provider", {
      status: "pending",
      admin_notes: null,
    });
    expect(entry.payload_before).toEqual({ status: "pending", admin_notes: null });
    expect(entry.payload_after).toEqual({ status: "rejected", admin_notes: "not an accredited provider" });
  });

  it("an approval carries only the column it changed", () => {
    const entry = entryFor("documents", "approved", null, { status: "pending", admin_notes: "earlier note" });
    expect(entry.payload_before).toEqual({ status: "pending" });
    expect(entry.payload_after).toEqual({ status: "approved" });
  });

  it("a reopen carries the decision it reverses", () => {
    const entry = entryFor("documents", "pending", null, { status: "rejected", admin_notes: "blurred scan" });
    expect(entry.payload_before).toEqual({ status: "rejected" });
    expect(entry.payload_after).toEqual({ status: "pending" });
  });

  it("the two payloads always name the SAME keys, so they can be compared", () => {
    for (const table of ["documents", "ceu_records"] as const) {
      for (const decision of ["approved", "rejected", "pending"]) {
        const entry = entryFor(table, decision, decision === "rejected" ? "a reason" : null, {
          status: "pending",
          admin_notes: null,
        });
        expect(Object.keys(entry.payload_before ?? {}), `${table} ${decision}`).toEqual(
          Object.keys(entry.payload_after ?? {}),
        );
        expect(Object.keys(entry.payload_after ?? {}).length).toBeGreaterThan(0);
      }
    }
  });

  it("derives the after from the patch the write really sends", () => {
    // The guard against the two drifting: if documentDecisionPatch or
    // ceuDecisionPatch ever writes a different value, the payload follows it
    // rather than describing the old behaviour.
    for (const [table, patch] of [
      ["documents", documentDecisionPatch("rejected", "  spaced  ")],
      ["ceu_records", ceuDecisionPatch("rejected", "  spaced  ")],
    ] as const) {
      expect(patch.admin_notes).toBe("spaced");
      const entry = reviewAuditEntry({
        table,
        id: ROW_ID,
        decision: "rejected",
        patch,
        before: { ok: true, row: { status: "pending", admin_notes: null } },
        reason: "spaced",
      });
      expect(entry.payload_after).toEqual({ status: patch.status, admin_notes: patch.admin_notes });
    }
  });

  it("claims no timestamp it cannot vouch for", () => {
    // reviewed_at is minted by the write; the audit row's own created_at is the
    // decision time. Putting a second, separately-minted timestamp in the
    // payload would be a value that disagrees with both.
    const entry = entryFor("ceu_records", "rejected", "x", { status: "pending" });
    expect(Object.keys(entry.payload_after ?? {})).not.toContain("reviewed_at");
    expect(Object.keys(entry.payload_before ?? {})).not.toContain("reviewed_at");
    expect(JSON.stringify(entry)).not.toContain("reviewed_at");
  });

  it("keeps the action vocabulary the console already audits by", () => {
    expect(entryFor("documents", "approved", null, { status: "pending" }).action).toBe("documents_approved");
    expect(entryFor("ceu_records", "rejected", "x", { status: "pending" }).action).toBe("ceu_records_rejected");
    const entry = entryFor("documents", "approved", null, { status: "pending" });
    expect(entry.target_table).toBe("documents");
    expect(entry.target_id).toBe(ROW_ID);
    expect(entry.admin_id).toBe(ADMIN_ID);
  });

  it("records the member-facing reason in details, as the other writers do", () => {
    expect(entryFor("documents", "rejected", "blurred scan", { status: "pending" }).details).toEqual({
      status: "rejected",
      reason: "blurred scan",
      before_source: "read",
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. A failed pre-read is never written as a fact
// ─────────────────────────────────────────────────────────────────────────────

describe("a before-read that failed is recorded as unknown, not as null", () => {
  const patch = () => ceuDecisionPatch("rejected", "a reason");

  it("omits payload_before entirely when the read failed", () => {
    const entry = reviewAuditEntry({
      table: "ceu_records",
      id: ROW_ID,
      decision: "rejected",
      patch: patch(),
      before: { ok: false },
      reason: "a reason",
    });
    // Not `payload_before: null`, and not `{ status: null }`: the key is ABSENT,
    // which is a visible gap. A null would read as "the row held null".
    expect("payload_before" in entry).toBe(false);
    expect(entry.details.before_source).toBe("unavailable");
    // The after is still known — the write succeeded before this ran.
    expect(entry.payload_after).toEqual({ status: "rejected", admin_notes: "a reason" });
  });

  it("tells a failed read apart from a row that is genuinely not there", () => {
    const missing = reviewAuditEntry({
      table: "ceu_records",
      id: ROW_ID,
      decision: "rejected",
      patch: patch(),
      before: { ok: true, row: null },
      reason: "a reason",
    });
    expect("payload_before" in missing).toBe(false);
    expect(missing.details.before_source).toBe("missing");
    // Three cases, three distinct values — the distinction is the whole point.
    const sources = new Set(
      ([{ ok: false }, { ok: true, row: null }, { ok: true, row: { status: "pending" } }] as ReviewBefore[]).map(
        (before) =>
          reviewAuditEntry({
            table: "documents",
            id: ROW_ID,
            decision: "approved",
            patch: documentDecisionPatch("approved"),
            before,
          }).details.before_source,
      ),
    );
    expect(sources).toEqual(new Set(["unavailable", "missing", "read"]));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. readReviewRow, driven through a fake client built here
// ─────────────────────────────────────────────────────────────────────────────

interface FakeCall {
  table: string;
  columns: string;
  column: string;
  value: string;
}

/**
 * The narrow slice of supabase-js this read uses. Built in this file on
 * purpose: the point being tested is that a RESOLVED failure is handled, so
 * the fake must resolve `{ data: null, error }` exactly as the real client
 * does rather than throw.
 */
function fakeClient(outcome: { data: unknown; error: unknown } | "throws") {
  const calls: FakeCall[] = [];
  const client = {
    from(table: string) {
      return {
        select(columns: string) {
          return {
            eq(column: string, value: string) {
              return {
                async maybeSingle() {
                  calls.push({ table, columns, column, value });
                  if (outcome === "throws") throw new Error("network down");
                  return outcome;
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

describe("readReviewRow keeps the three outcomes apart", () => {
  it("returns the row it read, and asks for exactly the snapshot columns", async () => {
    const fake = fakeClient({ data: { status: "pending", admin_notes: null }, error: null });
    const before = await readReviewRow(fake.client as never, "documents", ROW_ID);
    expect(before).toEqual({ ok: true, row: { status: "pending", admin_notes: null } });
    expect(fake.calls).toEqual([
      { table: "documents", columns: REVIEW_SNAPSHOT_COLUMNS, column: "id", value: ROW_ID },
    ]);
  });

  it("reports a RESOLVED failure as a failure, not as an empty row", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeClient({
      data: null,
      error: { code: "42703", message: 'column documents.admin_notes does not exist' },
    });
    const before = await readReviewRow(fake.client as never, "documents", ROW_ID);
    // This is the swallow the project rule is about: `data` is null and nothing
    // was thrown, so only `error` distinguishes it from an empty result.
    expect(before).toEqual({ ok: false });
    // The real reason goes to the console, never to a screen.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain("42703");
  });

  it("reports a genuinely absent row as read-but-empty", async () => {
    const fake = fakeClient({ data: null, error: null });
    expect(await readReviewRow(fake.client as never, "ceu_records", ROW_ID)).toEqual({
      ok: true,
      row: null,
    });
  });

  it("survives a client that throws, and still does not claim a row", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeClient("throws");
    expect(await readReviewRow(fake.client as never, "documents", ROW_ID)).toEqual({ ok: false });
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. The columns exist, and the shape is this repo's convention
// ─────────────────────────────────────────────────────────────────────────────

describe("every column the audit entry names exists in supabase/migrations", () => {
  const entry = entryFor("documents", "rejected", "blurred scan", { status: "pending", admin_notes: null });

  it("finds admin_audit_log and every key of the entry on it", () => {
    expect(hasTable("admin_audit_log")).toBe(true);
    const missing = Object.keys(entry).filter((key) => !hasColumn("admin_audit_log", key));
    expect(
      missing,
      "PostgREST fails the WHOLE insert on an unknown key, and this insert is\n"
        + "best-effort — so a column that is not there means NO audit row at all,\n"
        + "silently. Add it in a migration or stop naming it.",
    ).toEqual([]);
    // Positive control: the parser is reading a real table, not an empty one.
    expect(loadSchema().tables.get("admin_audit_log")!.size).toBeGreaterThan(8);
  });

  it("finds the snapshot columns on both review tables", () => {
    for (const table of ["documents", "ceu_records"]) {
      for (const column of REVIEW_SNAPSHOT_COLUMNS.split(",")) {
        expect(hasColumn(table, column.trim()), `${table}.${column}`).toBe(true);
      }
      expect(hasColumn(table, "status")).toBe(true);
    }
    // …and a column that is NOT there, so "contains everything" is not how
    // this passes. documents tracks its upload time as uploaded_at.
    expect(hasColumn("documents", "created_at")).toBe(false);
  });

  it("matches the before/after convention the rest of the console already writes", () => {
    // Read at test time rather than listed from memory: if the convention
    // moves, this says so instead of pinning a shape nobody else uses.
    const precedents = [
      "src/app/(admin)/admin/change-requests/actions.ts",
      "src/app/(admin)/admin/invoices/invoice-actions.ts",
      "src/app/(admin)/admin/finance/payments/[id]/refund-actions.ts",
      "src/app/(admin)/admin/content/actions.ts",
      "src/lib/automation/dispatch.ts",
    ];
    for (const file of precedents) {
      expect(read(file), file).toContain("payload_before");
      expect(read(file), file).toContain("payload_after");
    }
    // And the screen that reads them back, so these are not write-only columns.
    expect(read("src/app/(admin)/admin/automation/runs/[id]/page.tsx")).toContain("payload_before");
    // Our own module names them too — the assertion above is on the built
    // object's keys, this is on the source that must keep naming them.
    expect(read(LIB)).toContain("payload_before");
    expect(read(LIB)).toContain("payload_after");
  });

  it("the control writes the entry rather than hand-rolling its own", () => {
    const code = read(CONTROL);
    expect(code).toContain('.from("admin_audit_log").insert(');
    expect(code).toContain("reviewAuditEntry({");
    // The pre-read happens before the write, where the old value still exists.
    const before = code.indexOf("readReviewRow(");
    const write = code.indexOf("decideDocument(supabase");
    expect(before).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(-1);
    expect(before).toBeLessThan(write);
  });
});
