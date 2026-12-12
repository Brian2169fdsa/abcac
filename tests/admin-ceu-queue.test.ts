// ABCAC — the staff CEU review queue never reports a failed read as an empty
// queue, and the work still owed a decision is at the top of it.
//
// ── The class of defect ─────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query: `{ data: null, error }`, no throw. The
// nineteen bugs PR #206 fixed were all member-facing; this is the same shape on
// the staff side, and it costs the member the same thing by a longer route:
//
//   /admin/ceus  const { data } = await sb.from("ceu_records").select(...)
//
// A refused or failed read left `rows` empty and the page printed its own empty
// state — "No CEU submissions." — to a reviewer with a real backlog. Nothing
// about the screen said anything had gone wrong; the queue simply looked done.
// Unreviewed hours are never approved, `computeCompliance` counts only approved
// hours, and so those hours show on the member's own tracker as hours they
// still owe — on a page that tells them what their renewal needs.
//
// The ordering is the second half. The queue was submitted_at DESC over every
// record, decided ones included, with no count of the outstanding work
// anywhere, so the oldest member still waiting was the hardest row to find.
//
// No real member data appears here: every id, name and email is invented.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CEU_PENDING,
  CEU_QUEUE_EMPTY,
  CEU_QUEUE_LOAD_ERROR,
  CEU_QUEUE_SELECT,
  ceuQueueMemberLabel,
  ceuQueueView,
  countPendingCeus,
  isPendingCeu,
  sortCeuQueue,
} from "@/lib/admin-ceu-queue";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b/i;

let logged: string[] = [];
let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = [];
  spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => spy.mockRestore());

describe("a failed read is not an empty queue", () => {
  it("returns the load sentence, and NOT the empty state", () => {
    const view = ceuQueueView({
      data: null,
      error: { code: "42501", message: "permission denied for table ceu_records" },
    });
    expect(view.loadError).toBe(CEU_QUEUE_LOAD_ERROR);
    expect(view.loadError).not.toBe(CEU_QUEUE_EMPTY);
    expect(view.rows).toEqual([]);
    // The count must not claim a clear desk either.
    expect(view.pending).toBe(0);
  });

  it("says plainly that this is NOT an empty queue, in ABCAC's own words", () => {
    expect(CEU_QUEUE_LOAD_ERROR).toMatch(/not an empty queue/i);
    expect(CEU_QUEUE_LOAD_ERROR).toMatch(/refresh/i);
    expect(CEU_QUEUE_LOAD_ERROR).not.toMatch(DB_WORDS);
    // And the two sentences can never be confused for one another.
    expect(CEU_QUEUE_LOAD_ERROR).not.toBe(CEU_QUEUE_EMPTY);
  });

  it("keeps the provider's real words for whoever has to fix it", () => {
    ceuQueueView({
      data: null,
      error: { code: "42P01", message: 'relation "ceu_records" does not exist' },
    });
    const log = logged.join("\n");
    expect(log).toContain("admin/ceus:list");
    expect(log).toContain("42P01");
  });

  it("a genuinely empty read is still empty — the empty state is kept", () => {
    const view = ceuQueueView({ data: [], error: null });
    expect(view.loadError).toBeNull();
    expect(view.rows).toEqual([]);
    expect(view.pending).toBe(0);
    // Nothing was logged: there was no failure.
    expect(logged).toEqual([]);
  });

  it("a null data with no error reads as empty rather than crashing", () => {
    expect(ceuQueueView({ data: null, error: null })).toEqual({ rows: [], pending: 0, loadError: null });
  });
});

describe("a record nobody has decided is pending, including a null status", () => {
  it("treats a null status as pending — it is migration 001's own default", () => {
    expect(isPendingCeu({ status: null })).toBe(true);
    expect(isPendingCeu({ status: undefined })).toBe(true);
    expect(isPendingCeu({ status: "PENDING" })).toBe(true);
    expect(isPendingCeu({ status: " pending " })).toBe(true);
    expect(isPendingCeu({ status: "approved" })).toBe(false);
    expect(isPendingCeu({ status: "rejected" })).toBe(false);
  });

  it("counts exactly the submissions still owed a decision", () => {
    expect(
      countPendingCeus([
        { status: "pending" },
        { status: null },
        { status: "approved" },
        { status: "rejected" },
      ]),
    ).toBe(2);
    expect(countPendingCeus([])).toBe(0);
  });
});

describe("the queue opens on the work, longest wait first", () => {
  const rows = [
    { id: "decided-new", status: "approved", submitted_at: "2026-11-01T10:00:00Z" },
    { id: "pending-new", status: "pending", submitted_at: "2026-10-20T10:00:00Z" },
    { id: "decided-old", status: "rejected", submitted_at: "2026-02-01T10:00:00Z" },
    { id: "pending-old", status: null, submitted_at: "2026-01-05T10:00:00Z" },
    { id: "pending-undated", status: "pending", submitted_at: null },
  ];

  it("every pending record comes before every decided one", () => {
    const order = sortCeuQueue(rows).map((r) => r.id);
    expect(order).toEqual(["pending-old", "pending-new", "pending-undated", "decided-new", "decided-old"]);
  });

  it("oldest pending at the top — the member who has waited longest", () => {
    const sorted = sortCeuQueue(rows);
    expect(sorted[0].id).toBe("pending-old");
    // …and decided records stay newest-first, which is what an archive wants.
    const decided = sorted.filter((r) => !isPendingCeu(r)).map((r) => r.id);
    expect(decided).toEqual(["decided-new", "decided-old"]);
  });

  it("an undated record sorts last within its group, not first", () => {
    // An unknown submitted_at is not evidence of a long wait.
    const sorted = sortCeuQueue(rows).filter(isPendingCeu).map((r) => r.id);
    expect(sorted[sorted.length - 1]).toBe("pending-undated");
  });

  it("does not mutate the rows it was given", () => {
    const original = rows.map((r) => r.id);
    sortCeuQueue(rows);
    expect(rows.map((r) => r.id)).toEqual(original);
  });

  it("ceuQueueView sorts and counts the rows it returns", () => {
    const view = ceuQueueView({ data: rows, error: null });
    expect(view.rows.map((r) => r.id)).toEqual([
      "pending-old",
      "pending-new",
      "pending-undated",
      "decided-new",
      "decided-old",
    ]);
    expect(view.pending).toBe(3);
  });
});

describe("the member cell", () => {
  it("prefers the name and falls back to the email, then to a dash", () => {
    expect(ceuQueueMemberLabel({ profiles: { first_name: "Dana", last_name: "Okafor" } })).toBe("Dana Okafor");
    expect(ceuQueueMemberLabel({ profiles: { first_name: null, last_name: null, email: "dana@example.test" } })).toBe(
      "dana@example.test",
    );
    expect(ceuQueueMemberLabel({ profiles: null })).toBe("—");
    expect(ceuQueueMemberLabel({})).toBe("—");
  });

  it("the select still asks for the name columns the cell needs", () => {
    for (const col of ["first_name", "last_name", "email"]) {
      expect(CEU_QUEUE_SELECT).toContain(col);
    }
  });
});

describe("the page itself", () => {
  const source = read("src/app/(admin)/admin/ceus/page.tsx");

  it("binds the error on both reads instead of discarding it", () => {
    // The queue is now read as two bounded windows — pending oldest-first and
    // decided newest-first — and `adminListWindow` binds each read's error
    // before `ceuQueueWindows` turns the pair into the view. `ceuQueueView`
    // below is still the classifier, sorter and counter it always was.
    expect(source).toContain("ceuQueueWindows(pendingWindow, decidedWindow)");
    expect(source).toContain('context: "admin/ceus:pending"');
    expect(source).toContain('context: "admin/ceus:decided"');
    // The old shape, which is the whole defect.
    expect(source).not.toMatch(/const \{ data \} = await sb/);
  });

  it("prints the load sentence, never the empty state, when the read failed", () => {
    // Both the banner and the one row of the table are gated on loadError.
    expect(source).toMatch(/\{loadError \?/);
    expect(source).toMatch(/\{loadError \? loadError : CEU_QUEUE_EMPTY\}/);
  });

  it("shows staff how much is waiting", () => {
    expect(source).toContain("waiting for a decision");
    expect(source).toContain("pending === 0");
  });

  it("hands the review control the normalised status, so a null row is approvable", () => {
    // status={r.status} offered "Reopen" — which sets pending, the state it was
    // already in — instead of Approve and Reject.
    expect(source).toMatch(/status=\{isPendingCeu\(r\) \? CEU_PENDING : String\(r\.status\)\}/);
    expect(source).not.toMatch(/<ReviewActions[^>]*status=\{r\.status\}/);
    expect(CEU_PENDING).toBe("pending");
  });

  it("renders no date itself — @/lib/format is the only place the zone is named", () => {
    expect(source).toContain('from "@/lib/format"');
    expect(source).not.toMatch(/toLocaleDateString/);
  });

  it("still gates the write through the one write gate", () => {
    // ReviewActions is the gated wrapper (useCanWrite + ReadOnlyNotice); the
    // page must not grow a second gate of its own, which was PR #209's defect.
    expect(source).toContain('from "@/components/admin/review-actions"');
    expect(source).not.toContain("useCanWrite");
    expect(source).not.toMatch(/canWrite=/);
  });
});
