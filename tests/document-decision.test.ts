import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import {
  decideDocument,
  documentDecisionNotification,
  documentDecisionPatch,
  documentDecisionTitle,
  DOCUMENT_NOTIFICATION_LINK,
} from "@/lib/document-decision";

const ADMIN = { id: "admin-1" };
const TARGET = {
  id: "doc-1",
  member_id: "m1",
  document_type: "Education Verification (Degree/Transcript)",
  file_name: "transcript.pdf",
};

/** Documents update succeeds; notifications read returns `existing`. */
function withNotifications(existing: unknown, opts: { updateError?: unknown; insertError?: unknown } = {}): ResultFor {
  return (table, op): QueryResult => {
    if (table === "documents" && op === "update") return opts.updateError ? { error: opts.updateError } : { data: null };
    if (table === "notifications" && op === "select") return { data: existing };
    if (table === "notifications" && op === "insert") return opts.insertError ? { error: opts.insertError } : { data: null };
    return { data: null };
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ── pure pieces ──────────────────────────────────────────────────────────────
describe("documentDecisionTitle", () => {
  it("matches migration 048's wording exactly", () => {
    expect(documentDecisionTitle("approved", TARGET)).toBe(
      "Document accepted: Education Verification (Degree/Transcript)",
    );
    expect(documentDecisionTitle("rejected", TARGET)).toBe(
      "Document not accepted: Education Verification (Degree/Transcript)",
    );
  });

  it("falls back to the file name, then to 'document'", () => {
    expect(documentDecisionTitle("approved", { document_type: null, file_name: "scan.pdf" })).toBe("Document accepted: scan.pdf");
    expect(documentDecisionTitle("approved", { document_type: "  ", file_name: null })).toBe("Document accepted: document");
  });

  it("has no title for Reopen", () => {
    expect(documentDecisionTitle("pending", TARGET)).toBeNull();
  });
});

describe("documentDecisionPatch", () => {
  it("writes the status and a review timestamp", () => {
    const patch = documentDecisionPatch("approved", null, new Date("2026-12-12T17:00:00.000Z"));
    expect(patch).toEqual({ status: "approved", reviewed_at: "2026-12-12T17:00:00.000Z" });
  });

  it("stores the rejection reason so the member can read it", () => {
    expect(documentDecisionPatch("rejected", " illegible scan ")).toMatchObject({
      status: "rejected",
      admin_notes: "illegible scan",
    });
  });

  it("clears admin_notes when no reason is given", () => {
    expect(documentDecisionPatch("rejected", "")).toMatchObject({ admin_notes: null });
  });

  it("never touches admin_notes on approve", () => {
    expect(documentDecisionPatch("approved")).not.toHaveProperty("admin_notes");
  });
});

describe("documentDecisionNotification", () => {
  it("is addressed to the member and links to their documents page", () => {
    expect(documentDecisionNotification("approved", TARGET)).toEqual({
      member_id: "m1",
      category: "documents",
      title: "Document accepted: Education Verification (Degree/Transcript)",
      body: null,
      link: DOCUMENT_NOTIFICATION_LINK,
    });
  });

  it("carries the rejection reason as the body", () => {
    expect(documentDecisionNotification("rejected", TARGET, "illegible scan")).toMatchObject({
      title: "Document not accepted: Education Verification (Degree/Transcript)",
      body: "illegible scan",
    });
  });

  it("is null for Reopen and for a row with no member", () => {
    expect(documentDecisionNotification("pending", TARGET)).toBeNull();
    expect(documentDecisionNotification("approved", { ...TARGET, member_id: null })).toBeNull();
  });
});

// ── the decision itself ──────────────────────────────────────────────────────
describe("decideDocument", () => {
  it("persists Approve and notifies the member", async () => {
    const fake = makeClient(ADMIN, withNotifications(null));
    const res = await decideDocument(fake.client as never, { target: TARGET, decision: "approved" });
    expect(res).toMatchObject({ ok: true, notified: true });

    const upd = fake.callsFor("documents", "update");
    expect(upd).toHaveLength(1);
    expect(upd[0].payload).toMatchObject({ status: "approved" });
    expect(upd[0].payload).toHaveProperty("reviewed_at");
    expect(upd[0].filters).toContainEqual({ col: "id", val: "doc-1" });

    const ins = fake.callsFor("notifications", "insert");
    expect(ins).toHaveLength(1);
    expect(ins[0].payload).toMatchObject({
      member_id: "m1",
      category: "documents",
      title: "Document accepted: Education Verification (Degree/Transcript)",
      link: "/account/documents",
    });
  });

  it("persists Reject with its reason and notifies the member with that reason", async () => {
    const fake = makeClient(ADMIN, withNotifications(null));
    const res = await decideDocument(fake.client as never, {
      target: TARGET,
      decision: "rejected",
      reason: "illegible scan",
    });
    expect(res).toMatchObject({ ok: true, notified: true });
    expect(fake.callsFor("documents", "update")[0].payload).toMatchObject({
      status: "rejected",
      admin_notes: "illegible scan",
    });
    expect(fake.callsFor("notifications", "insert")[0].payload).toMatchObject({
      title: "Document not accepted: Education Verification (Degree/Transcript)",
      body: "illegible scan",
    });
  });

  it("does not double-notify when migration 048's trigger already wrote the row", async () => {
    const fake = makeClient(ADMIN, withNotifications({ id: "n-1" }));
    const res = await decideDocument(fake.client as never, { target: TARGET, decision: "approved" });
    expect(res).toMatchObject({ ok: true, notified: true });
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
    // The existence check is scoped to this member, this title, and recent rows.
    const sel = fake.callsFor("notifications", "select");
    expect(sel[0].filters).toContainEqual({ col: "member_id", val: "m1" });
    expect(sel[0].filters).toContainEqual({
      col: "title",
      val: "Document accepted: Education Verification (Degree/Transcript)",
    });
    expect(sel[0].filters.some((f) => f.col === "created_at")).toBe(true);
  });

  it("reports a refused status write and never notifies on it", async () => {
    const fake = makeClient(ADMIN, withNotifications(null, { updateError: { code: "23514", message: "violates check constraint \"documents_status_check\"" } }));
    const res = await decideDocument(fake.client as never, { target: TARGET, decision: "approved" });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("documents_status_check");
    expect(res.notified).toBe(false);
    expect(fake.callsFor("notifications", "insert")).toHaveLength(0);
  });

  it("still succeeds when the notification cannot be written", async () => {
    const fake = makeClient(ADMIN, withNotifications(null, { insertError: { message: "rls denied" } }));
    const res = await decideDocument(fake.client as never, { target: TARGET, decision: "approved" });
    expect(res).toMatchObject({ ok: true, notified: false });
  });

  it("Reopen persists without notifying the member", async () => {
    const fake = makeClient(ADMIN, withNotifications(null));
    const res = await decideDocument(fake.client as never, { target: TARGET, decision: "pending" });
    expect(res).toMatchObject({ ok: true, notified: false });
    expect(fake.callsFor("documents", "update")[0].payload).toMatchObject({ status: "pending" });
    expect(fake.callsFor("notifications")).toHaveLength(0);
  });
});
