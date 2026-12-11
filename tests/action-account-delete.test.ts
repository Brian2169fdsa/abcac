import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const MEMBER = "member-1";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const removed: Array<{ bucket: string; paths: string[] }> = [];
let removeError: { message: string } | null = null;
let adminThrows = false;
const adminClient = {
  storage: {
    from: (bucket: string) => ({
      remove: vi.fn(async (paths: string[]) => {
        removed.push({ bucket, paths });
        return { data: [], error: removeError };
      }),
    }),
  },
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => {
    if (adminThrows) throw new Error("service role key missing");
    return adminClient;
  },
}));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { deleteOwnDocument } from "@/app/(portal)/account/documents/actions";
import { deleteOwnCeuRecord } from "@/app/(portal)/account/ceus/actions";

function setup(resultFor: ResultFor) {
  serverRef.current = makeClient({ id: MEMBER }, resultFor);
}

beforeEach(() => {
  removed.length = 0;
  removeError = null;
  adminThrows = false;
  revalidatePath.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("deleteOwnDocument", () => {
  const doc = { id: "d1", file_path: `${MEMBER}/1700_id.pdf`, status: "pending" };
  const happy: ResultFor = (table, op) => {
    if (table === "documents" && op === "select") return { data: doc };
    if (table === "applications") return { data: [{ id: "a1", member_notes: '{"paperDocumentPath":null}' }] };
    if (table === "documents" && op === "delete") return { data: [{ id: "d1" }] };
    return { data: null };
  };

  it("deletes the member's own pending row, then removes the file from the private bucket", async () => {
    setup(happy);
    expect(await deleteOwnDocument("d1")).toEqual({ ok: true });
    const del = serverRef.current!.callsFor("documents", "delete");
    expect(del).toHaveLength(1);
    // Scoped to this document AND this member, through the member's own client.
    expect(del[0].filters).toEqual([{ col: "id", val: "d1" }, { col: "member_id", val: MEMBER }]);
    expect(removed).toEqual([{ bucket: "member-documents", paths: [doc.file_path] }]);
    expect(revalidatePath).toHaveBeenCalledWith("/account/documents");
  });

  it("reads the document scoped to the member before doing anything", async () => {
    setup(happy);
    await deleteOwnDocument("d1");
    expect(serverRef.current!.callsFor("documents", "select")[0].filters).toEqual([{ col: "id", val: "d1" }, { col: "member_id", val: MEMBER }]);
  });

  it("refuses when the document is not the member's (or does not exist)", async () => {
    setup(() => ({ data: null }));
    expect(await deleteOwnDocument("someone-elses")).toEqual({ ok: false, error: "Document not found." });
    expect(serverRef.current!.callsFor("documents", "delete")).toHaveLength(0);
    expect(removed).toHaveLength(0);
  });

  it("refuses an empty id without touching the database", async () => {
    setup(happy);
    expect((await deleteOwnDocument("  ")).ok).toBe(false);
    expect(serverRef.current!.calls).toHaveLength(0);
  });

  it("refuses once ABCAC has reviewed the document", async () => {
    for (const status of ["approved", "rejected", "needs_revision"]) {
      setup((table, op) => (table === "documents" && op === "select" ? { data: { ...doc, status } } : { data: null }));
      const result = await deleteOwnDocument("d1");
      expect(result.ok).toBe(false);
      expect(serverRef.current!.callsFor("documents", "delete")).toHaveLength(0);
      expect(removed).toHaveLength(0);
    }
  });

  it("refuses to delete the paper packet of one of the member's applications", async () => {
    setup((table, op) => {
      if (table === "documents" && op === "select") return { data: doc };
      if (table === "applications") return { data: [{ id: "a1", member_notes: JSON.stringify({ paperDocumentPath: doc.file_path }) }] };
      return { data: null };
    });
    const result = await deleteOwnDocument("d1");
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/application packet you have submitted/);
    expect(serverRef.current!.callsFor("documents", "delete")).toHaveLength(0);
    expect(removed).toHaveLength(0);
  });

  it("keeps the file when the database refuses the delete (guard trigger)", async () => {
    setup((table, op) => {
      if (table === "documents" && op === "select") return { data: doc };
      if (table === "applications") return { data: [] };
      if (table === "documents" && op === "delete") return { error: { message: "This document has already been reviewed and can no longer be deleted." } };
      return { data: null };
    });
    expect(await deleteOwnDocument("d1")).toEqual({ ok: false, error: "This document has already been reviewed and can no longer be deleted." });
    expect(removed).toHaveLength(0);
  });

  it("keeps the file when no row was actually deleted", async () => {
    setup((table, op) => {
      if (table === "documents" && op === "select") return { data: doc };
      if (table === "applications") return { data: [] };
      if (table === "documents" && op === "delete") return { data: [] };
      return { data: null };
    });
    expect((await deleteOwnDocument("d1")).ok).toBe(false);
    expect(removed).toHaveLength(0);
  });

  it("never removes a file outside the member's own folder", async () => {
    for (const file_path of ["other-member/secret.pdf", `${MEMBER}/../other-member/secret.pdf`, `${MEMBER}x/file.pdf`]) {
      setup((table, op) => {
        if (table === "documents" && op === "select") return { data: { ...doc, file_path } };
        if (table === "applications") return { data: [] };
        if (table === "documents" && op === "delete") return { data: [{ id: "d1" }] };
        return { data: null };
      });
      expect(await deleteOwnDocument("d1")).toEqual({ ok: true });
      expect(removed).toHaveLength(0);
    }
  });

  it("still reports success when only the file removal fails (the record is gone)", async () => {
    setup(happy);
    removeError = { message: "storage down" };
    expect(await deleteOwnDocument("d1")).toEqual({ ok: true });
    setup(happy);
    adminThrows = true;
    expect(await deleteOwnDocument("d1")).toEqual({ ok: true });
  });
});

describe("deleteOwnCeuRecord", () => {
  const record = { id: "c1", certificate_url: `${MEMBER}/1700_cert.pdf`, status: "pending" };
  const happy: ResultFor = (table, op) => {
    if (table === "ceu_records" && op === "select") return { data: record };
    if (table === "ceu_records" && op === "delete") return { data: [{ id: "c1" }] };
    return { data: null };
  };

  it("deletes the member's own pending record and its certificate file", async () => {
    setup(happy);
    expect(await deleteOwnCeuRecord("c1")).toEqual({ ok: true });
    expect(serverRef.current!.callsFor("ceu_records", "delete")[0].filters).toEqual([{ col: "id", val: "c1" }, { col: "member_id", val: MEMBER }]);
    expect(removed).toEqual([{ bucket: "ceu-certificates", paths: [record.certificate_url] }]);
    expect(revalidatePath).toHaveBeenCalledWith("/account/ceus");
  });

  it("works for a record with no certificate", async () => {
    setup((table, op) => (table === "ceu_records" && op === "select" ? { data: { ...record, certificate_url: null } } : happy(table, op)));
    expect(await deleteOwnCeuRecord("c1")).toEqual({ ok: true });
    expect(removed).toHaveLength(0);
  });

  it("refuses a record that is not the member's, or already reviewed", async () => {
    setup(() => ({ data: null }));
    expect(await deleteOwnCeuRecord("nope")).toEqual({ ok: false, error: "CEU record not found." });
    for (const status of ["approved", "rejected"]) {
      setup((table, op) => (table === "ceu_records" && op === "select" ? { data: { ...record, status } } : { data: null }));
      expect((await deleteOwnCeuRecord("c1")).ok).toBe(false);
      expect(serverRef.current!.callsFor("ceu_records", "delete")).toHaveLength(0);
    }
    expect(removed).toHaveLength(0);
  });

  it("keeps the certificate when the database refuses the delete", async () => {
    setup((table, op) => {
      if (table === "ceu_records" && op === "select") return { data: record };
      if (table === "ceu_records" && op === "delete") return { error: { message: "This CEU record has already been reviewed and can no longer be deleted." } };
      return { data: null };
    });
    expect((await deleteOwnCeuRecord("c1")).ok).toBe(false);
    expect(removed).toHaveLength(0);
  });

  it("never removes a certificate outside the member's own folder", async () => {
    setup((table, op) => (table === "ceu_records" && op === "select" ? { data: { ...record, certificate_url: "other-member/cert.pdf" } } : happy(table, op)));
    expect(await deleteOwnCeuRecord("c1")).toEqual({ ok: true });
    expect(removed).toHaveLength(0);
  });
});
