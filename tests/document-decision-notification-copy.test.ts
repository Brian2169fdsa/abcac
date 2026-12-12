// ABCAC — the member-facing copy of a document decision, pinned byte-for-byte.
//
// src/lib/document-decision.ts used to carry its OWN five-minute de-duplication
// window, a second copy of the rule that already lives in
// src/lib/notification-events.ts (`ensureNotification`). Two copies of a dedupe
// window drift, and the symptom of drift is a member getting the same
// notification twice — exactly what the window exists to prevent. The decision
// module now delegates to `ensureNotification`.
//
// Members already have these notifications in their history, so the ROW the
// decision writes had to come out of that refactor unchanged. This file is the
// proof: every literal below was captured from the module BEFORE the refactor
// and must still match character for character afterwards. A change to any
// title or body fails here.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import {
  decideDocument,
  documentDecisionNotification,
  documentDecisionTitle,
  DOCUMENT_NOTIFICATION_LINK,
  type DocumentDecision,
  type DocumentDecisionTarget,
} from "@/lib/document-decision";
import { NOTIFICATION_DEDUPE_WINDOW_MS } from "@/lib/notification-events";

const ROOT = path.resolve(__dirname, "..");

/** Documents update succeeds; the notifications existence check finds nothing. */
const FRESH: ResultFor = (table, op): QueryResult => {
  if (table === "documents" && op === "update") return { data: null };
  if (table === "notifications" && op === "select") return { data: null };
  return { data: null };
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ── The golden table ─────────────────────────────────────────────────────────
//
// Captured from src/lib/document-decision.ts as it behaved before the dedupe
// window was unified. Synthetic document types and member ids only — no real
// member data (CLAUDE.md).

interface GoldenCase {
  name: string;
  decision: DocumentDecision;
  target: DocumentDecisionTarget;
  reason?: string | null;
  /** The exact row the member's notification must be, or null for "no row". */
  row: Record<string, unknown> | null;
}

const GOLDEN: GoldenCase[] = [
  {
    name: "approved, document_type wins over file_name",
    decision: "approved",
    target: { id: "d1", member_id: "m-test-1", document_type: "Education Verification (Degree/Transcript)", file_name: "transcript.pdf" },
    row: {
      member_id: "m-test-1",
      category: "documents",
      title: "Document accepted: Education Verification (Degree/Transcript)",
      body: null,
      link: "/account/documents",
    },
  },
  {
    name: "approved, falls back to the file name",
    decision: "approved",
    target: { id: "d2", member_id: "m-test-2", document_type: null, file_name: "scan.pdf" },
    row: {
      member_id: "m-test-2",
      category: "documents",
      title: "Document accepted: scan.pdf",
      body: null,
      link: "/account/documents",
    },
  },
  {
    name: "approved, falls back to the word 'document'",
    decision: "approved",
    target: { id: "d3", member_id: "m-test-3", document_type: "   ", file_name: "  " },
    row: {
      member_id: "m-test-3",
      category: "documents",
      title: "Document accepted: document",
      body: null,
      link: "/account/documents",
    },
  },
  {
    name: "approved with a reason carries it as the body",
    decision: "approved",
    target: { id: "d4", member_id: "m-test-4", document_type: "Supervision Log", file_name: null },
    reason: "  Countersigned copy received.  ",
    row: {
      member_id: "m-test-4",
      category: "documents",
      title: "Document accepted: Supervision Log",
      body: "Countersigned copy received.",
      link: "/account/documents",
    },
  },
  {
    name: "rejected with a reason",
    decision: "rejected",
    target: { id: "d5", member_id: "m-test-5", document_type: "Education Verification (Degree/Transcript)", file_name: "transcript.pdf" },
    reason: "illegible scan",
    row: {
      member_id: "m-test-5",
      category: "documents",
      title: "Document not accepted: Education Verification (Degree/Transcript)",
      body: "illegible scan",
      link: "/account/documents",
    },
  },
  {
    name: "rejected with a blank reason has no body",
    decision: "rejected",
    target: { id: "d6", member_id: "m-test-6", document_type: "Photo ID", file_name: null },
    reason: "   ",
    row: {
      member_id: "m-test-6",
      category: "documents",
      title: "Document not accepted: Photo ID",
      body: null,
      link: "/account/documents",
    },
  },
  {
    name: "Reopen notifies nobody",
    decision: "pending",
    target: { id: "d7", member_id: "m-test-7", document_type: "Photo ID", file_name: null },
    row: null,
  },
  {
    name: "a document with no member notifies nobody",
    decision: "approved",
    target: { id: "d8", member_id: null, document_type: "Photo ID", file_name: null },
    row: null,
  },
];

describe("document decision copy is byte-for-byte what it has always been", () => {
  it.each(GOLDEN)("builder: $name", ({ decision, target, reason, row }) => {
    expect(documentDecisionNotification(decision, target, reason)).toEqual(row);
  });

  it.each(GOLDEN)("the row actually written: $name", async ({ decision, target, reason, row }) => {
    const fake = makeClient({ id: "admin-1" }, FRESH);
    const res = await decideDocument(fake.client as never, { target, decision, reason });
    expect(res.ok).toBe(true);

    const inserted = fake.callsFor("notifications", "insert");
    if (row === null) {
      expect(inserted).toHaveLength(0);
      expect(res.notified).toBe(false);
      return;
    }
    expect(inserted).toHaveLength(1);
    // Strict equality, not toMatchObject: an extra or renamed column is a change
    // to what the member is shown.
    expect(inserted[0].payload).toEqual(row);
    expect(res.notified).toBe(true);
  });

  it("pins the two title templates themselves", () => {
    const target = { document_type: "X", file_name: null };
    expect(documentDecisionTitle("approved", target)).toBe("Document accepted: X");
    expect(documentDecisionTitle("rejected", target)).toBe("Document not accepted: X");
    expect(documentDecisionTitle("pending", target)).toBeNull();
    expect(DOCUMENT_NOTIFICATION_LINK).toBe("/account/documents");
  });
});

// ── One dedupe window, not two ───────────────────────────────────────────────

describe("the five-minute window has exactly one definition", () => {
  const source = readFileSync(path.join(ROOT, "src", "lib", "document-decision.ts"), "utf8");

  it("document-decision.ts writes through ensureNotification", () => {
    expect(source).toContain("ensureNotification");
    expect(source).toContain("@/lib/notification-events");
  });

  it("document-decision.ts no longer declares a window of its own", () => {
    expect(source).not.toMatch(/DEDUPE_WINDOW_MS\s*=/);
    expect(source).not.toMatch(/5\s*\*\s*60\s*\*\s*1000/);
  });

  it("document-decision.ts no longer hand-rolls the existence check", () => {
    // The look-then-insert pair belongs to ensureNotification alone.
    expect(source).not.toContain('.from("notifications")');
  });

  it("notification-events.ts is where the window lives", () => {
    expect(NOTIFICATION_DEDUPE_WINDOW_MS).toBe(5 * 60 * 1000);
    const events = readFileSync(path.join(ROOT, "src", "lib", "notification-events.ts"), "utf8");
    expect(events).toContain("NOTIFICATION_DEDUPE_WINDOW_MS");
  });

  it("still scopes the existence check to this member, this title, and a recent row", async () => {
    const fake = makeClient({ id: "admin-1" }, FRESH);
    await decideDocument(fake.client as never, {
      target: { id: "d1", member_id: "m-test-1", document_type: "Photo ID", file_name: null },
      decision: "approved",
    });
    const sel = fake.callsFor("notifications", "select");
    expect(sel).toHaveLength(1);
    expect(sel[0].filters).toContainEqual({ col: "member_id", val: "m-test-1" });
    expect(sel[0].filters).toContainEqual({ col: "title", val: "Document accepted: Photo ID" });
    expect(sel[0].filters.some((f) => f.col === "created_at")).toBe(true);
  });
});
