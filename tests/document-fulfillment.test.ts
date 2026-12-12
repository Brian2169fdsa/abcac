import { describe, it, expect } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import {
  normalizeDocType,
  requestMatchesUpload,
  documentFulfillsRequest,
  fulfillMatchingDocumentRequests,
  insertMemberDocument,
  isMissingRequestIdColumn,
  FULFILLED_STATUS,
  OPEN_STATUS,
} from "@/lib/document-fulfillment";

const MEMBER = "m1";

/**
 * A resultFor where the open-requests select returns `rows` and updates match
 * one row.
 *
 * The update answers `[{ id }]`, not `null`: `fulfilledIds` is the list of
 * requests this function CLOSED, and `status = open` in the write's scope means
 * a zero-row match is an ordinary outcome that PostgREST does not report as an
 * error. Pass `updateRows: []` for that case.
 */
function withOpenRequests(
  rows: Array<{ id: string; document_type: string | null }>,
  updateError?: unknown,
  updateRows: unknown[] = [{ id: "closed" }],
): ResultFor {
  return (table, op): QueryResult => {
    if (table === "document_requests" && op === "select") return { data: rows };
    if (table === "document_requests" && op === "update") {
      return updateError ? { data: null, error: updateError } : { data: updateRows };
    }
    return { data: null };
  };
}

// ── pure matching predicate ───────────────────────────────────────────────────
describe("requestMatchesUpload", () => {
  it("matches exact document types", () => {
    expect(requestMatchesUpload("Education Verification", "Education Verification")).toBe(true);
  });

  it("matches case-insensitively and trimmed", () => {
    expect(requestMatchesUpload("  education verification ", "EDUCATION VERIFICATION")).toBe(true);
  });

  it("does not match different document types", () => {
    expect(requestMatchesUpload("Education Verification", "Training Verification (Certificate)")).toBe(false);
  });

  it("never matches when either side is blank/null", () => {
    expect(requestMatchesUpload("", "Education Verification")).toBe(false);
    expect(requestMatchesUpload("Education Verification", "")).toBe(false);
    expect(requestMatchesUpload(null, null)).toBe(false);
    expect(requestMatchesUpload("   ", "Education Verification")).toBe(false);
  });

  it("normalizeDocType trims and lower-cases", () => {
    expect(normalizeDocType("  Foo Bar ")).toBe("foo bar");
    expect(normalizeDocType(null)).toBe("");
  });
});

// ── fulfillment side-effects ──────────────────────────────────────────────────
describe("fulfillMatchingDocumentRequests", () => {
  it("flips the matching open request to fulfilled with fulfilled_at, scoped to the member", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([
        { id: "req-edu", document_type: "Education Verification" },
        { id: "req-train", document_type: "Training Verification (Certificate)" },
      ]),
    );

    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "education verification");
    expect(res.fulfilledIds).toEqual(["req-edu"]);

    const upd = fake.callsFor("document_requests", "update");
    expect(upd).toHaveLength(1);
    expect(upd[0].payload).toMatchObject({ status: FULFILLED_STATUS });
    expect(upd[0].payload).toHaveProperty("fulfilled_at");
    expect((upd[0].payload as { fulfilled_at: string }).fulfilled_at).toMatch(/\d{4}-\d{2}-\d{2}T/);
    // Scoped: id + member_id + still-open guard on the update.
    expect(upd[0].filters).toContainEqual({ col: "id", val: "req-edu" });
    expect(upd[0].filters).toContainEqual({ col: "member_id", val: MEMBER });
    expect(upd[0].filters).toContainEqual({ col: "status", val: OPEN_STATUS });
  });

  it("scopes the open-requests read to the member and open status", async () => {
    const fake = makeClient({ id: MEMBER }, withOpenRequests([{ id: "req-edu", document_type: "Education Verification" }]));
    await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "Education Verification");
    const sel = fake.callsFor("document_requests", "select");
    expect(sel).toHaveLength(1);
    expect(sel[0].filters).toContainEqual({ col: "member_id", val: MEMBER });
    expect(sel[0].filters).toContainEqual({ col: "status", val: OPEN_STATUS });
  });

  it("leaves requests untouched when the uploaded type does not match", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([{ id: "req-edu", document_type: "Education Verification" }]),
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "ID / Government Photo ID");
    expect(res.fulfilledIds).toEqual([]);
    expect(fake.callsFor("document_requests", "update")).toHaveLength(0);
  });

  it("fulfills every matching open request of the same type", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([
        { id: "req-a", document_type: "Education Verification" },
        { id: "req-b", document_type: "education verification" },
        { id: "req-c", document_type: "Supervision Agreement" },
      ]),
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "Education Verification");
    expect(res.fulfilledIds.sort()).toEqual(["req-a", "req-b"]);
    expect(fake.callsFor("document_requests", "update")).toHaveLength(2);
  });

  it("only ever reads OPEN requests, so already-fulfilled rows are never modified", async () => {
    // The select is filtered to status=open; a fulfilled row simply is not returned.
    const fake = makeClient({ id: MEMBER }, withOpenRequests([]));
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "Education Verification");
    expect(res.fulfilledIds).toEqual([]);
    expect(fake.callsFor("document_requests", "update")).toHaveLength(0);
  });

  it("is a no-op for a blank uploaded type (never sweeps unrelated requests)", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([{ id: "req-edu", document_type: "Education Verification" }]),
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "   ");
    expect(res.fulfilledIds).toEqual([]);
    // Never even queries when there is nothing to match.
    expect(fake.callsFor("document_requests")).toHaveLength(0);
  });

  it("is a no-op without a member id", async () => {
    const fake = makeClient({ id: MEMBER }, withOpenRequests([{ id: "r", document_type: "Education Verification" }]));
    const res = await fulfillMatchingDocumentRequests(fake.client as never, "", "Education Verification");
    expect(res.fulfilledIds).toEqual([]);
    expect(fake.callsFor("document_requests")).toHaveLength(0);
  });

  it("best-effort: a failing update does not throw and reports nothing fulfilled", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([{ id: "req-edu", document_type: "Education Verification" }], { message: "rls denied" }),
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "Education Verification");
    expect(res.fulfilledIds).toEqual([]);
    // It attempted the update but the failure was swallowed.
    expect(fake.callsFor("document_requests", "update")).toHaveLength(1);
  });

  it("best-effort: a failing read does not throw", async () => {
    const fake = makeClient({ id: MEMBER }, (table, op): QueryResult =>
      table === "document_requests" && op === "select" ? { data: null, error: { message: "boom" } } : { data: null },
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, "Education Verification");
    expect(res.fulfilledIds).toEqual([]);
    expect(fake.callsFor("document_requests", "update")).toHaveLength(0);
  });

  it("FULFILLED_STATUS matches the admin button vocabulary", () => {
    expect(FULFILLED_STATUS).toBe("fulfilled");
    expect(OPEN_STATUS).toBe("open");
  });
});

// ── request_id linking (migration 058) ───────────────────────────────────────
describe("documentFulfillsRequest", () => {
  const request = { id: "req-1", document_type: "TEST Claude review - sample document" };

  it("matches on request_id, whatever the two document_types say", () => {
    expect(documentFulfillsRequest(request, { request_id: "req-1", document_type: "Other" })).toBe(true);
  });

  it("does not match another request's id", () => {
    expect(documentFulfillsRequest(request, { request_id: "req-2", document_type: "Other" })).toBe(false);
  });

  it("ignores document_type entirely once a request_id is present", () => {
    // Same label, wrong link — the explicit link wins.
    expect(
      documentFulfillsRequest(request, { request_id: "req-2", document_type: request.document_type }),
    ).toBe(false);
  });

  it("falls back to document_type equality for rows with no request_id", () => {
    expect(documentFulfillsRequest(request, { document_type: request.document_type })).toBe(true);
    expect(documentFulfillsRequest(request, { request_id: null, document_type: "  test claude review - sample document " })).toBe(true);
    expect(documentFulfillsRequest(request, { document_type: "Other" })).toBe(false);
    expect(documentFulfillsRequest(request, {})).toBe(false);
  });
});

describe("fulfillMatchingDocumentRequests — request_id path", () => {
  it("fulfills exactly the request the upload answers, without reading the label", async () => {
    const fake = makeClient({ id: MEMBER }, withOpenRequests([]));
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, {
      requestId: "req-1",
      documentType: "Other",
    });
    expect(res.fulfilledIds).toEqual(["req-1"]);
    // No open-requests SELECT: the link is explicit, nothing is matched by text.
    expect(fake.callsFor("document_requests", "select")).toHaveLength(0);
    const upd = fake.callsFor("document_requests", "update");
    expect(upd).toHaveLength(1);
    expect(upd[0].payload).toMatchObject({ status: FULFILLED_STATUS });
    expect(upd[0].filters).toContainEqual({ col: "id", val: "req-1" });
    expect(upd[0].filters).toContainEqual({ col: "member_id", val: MEMBER });
    expect(upd[0].filters).toContainEqual({ col: "status", val: OPEN_STATUS });
  });

  it("reports nothing fulfilled when the scoped update is refused", async () => {
    const fake = makeClient({ id: MEMBER }, (table, op): QueryResult =>
      table === "document_requests" && op === "update" ? { error: { message: "rls denied" } } : { data: null },
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, { requestId: "req-1" });
    expect(res.fulfilledIds).toEqual([]);
  });

  it("reports nothing fulfilled when the request was no longer open", async () => {
    // The `status = open` scope lost its match — another upload, or the admin
    // Fulfill button, closed the request first. That is not a database error:
    // the UPDATE simply touched nothing, so the id must not be reported closed.
    const fake = makeClient({ id: MEMBER }, withOpenRequests([], undefined, []));
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, { requestId: "req-1" });
    expect(res.fulfilledIds).toEqual([]);
    // It still TRIED — this is a row-count read, not a skipped write.
    expect(fake.callsFor("document_requests", "update")).toHaveLength(1);
  });

  it("drops only the requests whose update matched nothing, in the fallback path", async () => {
    const fake = makeClient({ id: MEMBER }, withOpenRequests(
      [
        { id: "req-a", document_type: "Education Verification" },
        { id: "req-b", document_type: "Education Verification" },
      ],
      undefined,
      [],
    ));
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, {
      documentType: "Education Verification",
    });
    expect(res.fulfilledIds).toEqual([]);
    expect(fake.callsFor("document_requests", "update")).toHaveLength(2);
  });

  it("still matches on document_type when the upload carries no request id", async () => {
    const fake = makeClient(
      { id: MEMBER },
      withOpenRequests([{ id: "req-edu", document_type: "Education Verification" }]),
    );
    const res = await fulfillMatchingDocumentRequests(fake.client as never, MEMBER, {
      requestId: null,
      documentType: "Education Verification",
    });
    expect(res.fulfilledIds).toEqual(["req-edu"]);
    expect(fake.callsFor("document_requests", "select")).toHaveLength(1);
  });
});

// ── the documents insert (item 2: no silent "Uploaded") ──────────────────────
describe("insertMemberDocument", () => {
  const row = {
    member_id: MEMBER,
    document_type: "Other",
    file_name: "scan.pdf",
    file_path: `${MEMBER}/1_scan.pdf`,
    file_size_kb: 12,
    related_cert: null,
  };

  it("writes request_id and a pending status when the upload answers a request", async () => {
    const fake = makeClient({ id: MEMBER }, () => ({ data: null }));
    const res = await insertMemberDocument(fake.client as never, { ...row, request_id: "req-1" }, "Staff wording");
    expect(res.ok).toBe(true);
    const ins = fake.callsFor("documents", "insert");
    expect(ins).toHaveLength(1);
    expect(ins[0].payload).toMatchObject({
      member_id: MEMBER,
      document_type: "Other",
      request_id: "req-1",
      status: "pending",
    });
  });

  it("omits request_id entirely for a plain upload", async () => {
    const fake = makeClient({ id: MEMBER }, () => ({ data: null }));
    await insertMemberDocument(fake.client as never, row);
    expect(fake.callsFor("documents", "insert")[0].payload).not.toHaveProperty("request_id");
  });

  it("returns the real error instead of reporting a clean upload", async () => {
    const fake = makeClient({ id: MEMBER }, (table, op): QueryResult =>
      table === "documents" && op === "insert" ? { error: { code: "23514", message: "violates check constraint" } } : { data: null },
    );
    const res = await insertMemberDocument(fake.client as never, row);
    expect(res.ok).toBe(false);
    expect(res.error).toMatchObject({ code: "23514" });
  });

  it("retries without request_id (keeping the request's label) when 058 is not applied", async () => {
    let inserts = 0;
    const fake = makeClient({ id: MEMBER }, (table, op): QueryResult => {
      if (table === "documents" && op === "insert") {
        inserts += 1;
        return inserts === 1
          ? { error: { code: "PGRST204", message: "Could not find the 'request_id' column of 'documents' in the schema cache" } }
          : { data: null };
      }
      return { data: null };
    });
    const res = await insertMemberDocument(fake.client as never, { ...row, request_id: "req-1" }, "Staff wording");
    expect(res).toMatchObject({ ok: true, degraded: true });
    const ins = fake.callsFor("documents", "insert");
    expect(ins).toHaveLength(2);
    expect(ins[1].payload).not.toHaveProperty("request_id");
    // Falls back to the label so document_type matching can still close it.
    expect(ins[1].payload).toMatchObject({ document_type: "Staff wording" });
  });

  it("only treats a missing request_id column as retryable", () => {
    expect(isMissingRequestIdColumn({ code: "PGRST204", message: "Could not find the 'request_id' column" })).toBe(true);
    expect(isMissingRequestIdColumn({ code: "42703", message: 'column "request_id" of relation "documents" does not exist' })).toBe(true);
    expect(isMissingRequestIdColumn({ code: "23514", message: "violates check constraint documents_document_type_check" })).toBe(false);
    expect(isMissingRequestIdColumn({ message: "new row violates row-level security policy" })).toBe(false);
    expect(isMissingRequestIdColumn(null)).toBe(false);
  });
});
