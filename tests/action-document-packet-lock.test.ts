import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

// A document that is the paper packet of a SUBMITTED application is locked
// with that application: the member can neither rename nor delete it. A
// standalone pending upload can still be edited and deleted.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const storageRemove = vi.fn(async (_paths: string[]) => ({ error: null }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => ({ storage: { from: () => ({ remove: storageRemove }) } }),
}));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => "member-1" }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { deleteOwnDocument, updateOwnDocumentType } from "@/app/(portal)/account/documents/actions";
import { LOCKED_PACKET_MESSAGE, DRAFT_PACKET_DELETE_MESSAGE, isApplicationLocked, packetLinkFor } from "@/app/(portal)/account/documents/packet-lock";

const PATH = "member-1/applications/1700000000000_packet.pdf";
const notes = (path: string) => JSON.stringify({ requestKind: "digital_application_packet", submissionMode: "paper", paperDocumentPath: path, paperFileName: "packet.pdf" });

interface World {
  doc?: Record<string, unknown> | null;
  applications?: unknown[];
  errors?: Partial<Record<string, unknown>>;
  written?: unknown[];
}

function setup(world: World = {}) {
  serverRef.current = makeClient({ id: "member-1" }, (table: string, op: Op): QueryResult => {
    const error = world.errors?.[`${table}:${op}`];
    if (error) return { data: null, error };
    if (table === "documents" && op === "select") return { data: world.doc === undefined ? { id: "d1", file_path: PATH, status: "pending" } : world.doc };
    if (table === "documents") return { data: world.written ?? [{ id: "d1" }] };
    if (table === "applications") return { data: world.applications ?? [] };
    return { data: null };
  });
}
const calls = (op: Op) => serverRef.current!.callsFor("documents", op);

beforeEach(() => {
  storageRemove.mockClear();
  revalidatePath.mockClear();
});

describe("packetLinkFor", () => {
  it("is null for a standalone upload", () => {
    expect(packetLinkFor(PATH, [])).toBeNull();
    expect(packetLinkFor(PATH, [{ id: "a1", status: "submitted", member_notes: notes("member-1/applications/other.pdf") }])).toBeNull();
    expect(packetLinkFor(null, [{ id: "a1", status: "submitted", member_notes: notes(PATH) }])).toBeNull();
    expect(packetLinkFor(PATH, [{ id: "a1", status: "submitted", member_notes: null }])).toBeNull();
  });
  it("locks with the application from the moment it leaves draft", () => {
    expect(packetLinkFor(PATH, [{ id: "a1", status: "draft", member_notes: notes(PATH) }])).toEqual({ applicationId: "a1", status: "draft", locked: false });
    for (const status of ["submitted", "under_review", "approved", "rejected", null]) {
      expect(packetLinkFor(PATH, [{ id: "a1", status, member_notes: notes(PATH) }])?.locked).toBe(true);
      expect(isApplicationLocked(status)).toBe(true);
    }
  });
  it("a locked application wins over a draft that refers to the same file", () => {
    const link = packetLinkFor(PATH, [
      { id: "draft", status: "draft", member_notes: notes(PATH) },
      { id: "sent", status: "submitted", member_notes: notes(PATH) },
    ]);
    expect(link).toMatchObject({ applicationId: "sent", locked: true });
  });
});

describe("deleteOwnDocument", () => {
  it("deletes a standalone pending upload and its file", async () => {
    setup();
    expect(await deleteOwnDocument("d1")).toEqual({ ok: true });
    expect(calls("delete")).toHaveLength(1);
    expect(calls("delete")[0].filters).toEqual([{ col: "id", val: "d1" }, { col: "member_id", val: "member-1" }]);
    expect(storageRemove).toHaveBeenCalledWith([PATH]);
  });

  it("refuses the packet of a submitted application, pending or not", async () => {
    for (const status of ["submitted", "under_review", "approved", "rejected"]) {
      setup({ applications: [{ id: "a1", status, member_notes: notes(PATH) }] });
      expect(await deleteOwnDocument("d1")).toEqual({ ok: false, error: LOCKED_PACKET_MESSAGE });
      expect(calls("delete")).toHaveLength(0);
    }
    expect(storageRemove).not.toHaveBeenCalled();
  });

  it("refuses a draft's packet too (the draft would point at nothing), with its own message", async () => {
    setup({ applications: [{ id: "a1", status: "draft", member_notes: notes(PATH) }] });
    expect(await deleteOwnDocument("d1")).toEqual({ ok: false, error: DRAFT_PACKET_DELETE_MESSAGE });
    expect(calls("delete")).toHaveLength(0);
  });

  it("refuses when the applications could not be checked, and a reviewed document", async () => {
    setup({ errors: { "applications:select": { message: "timeout" } } });
    expect(await deleteOwnDocument("d1")).toMatchObject({ ok: false });
    expect(calls("delete")).toHaveLength(0);
    setup({ doc: { id: "d1", file_path: PATH, status: "approved" } });
    expect(await deleteOwnDocument("d1")).toMatchObject({ ok: false });
    expect(calls("delete")).toHaveLength(0);
  });
});

describe("updateOwnDocumentType", () => {
  it("renames a standalone pending upload — only the type, only the member's own row", async () => {
    setup();
    expect(await updateOwnDocumentType("d1", "  Transcript  ")).toEqual({ ok: true });
    expect(calls("update")).toHaveLength(1);
    expect(calls("update")[0].payload).toEqual({ document_type: "Transcript" });
    expect(calls("update")[0].filters).toEqual([{ col: "id", val: "d1" }, { col: "member_id", val: "member-1" }]);
    expect(revalidatePath).toHaveBeenCalledWith("/account/documents");
  });

  it("refuses the packet of a submitted application", async () => {
    setup({ applications: [{ id: "a1", status: "submitted", member_notes: notes(PATH) }] });
    expect(await updateOwnDocumentType("d1", "Something else")).toEqual({ ok: false, error: LOCKED_PACKET_MESSAGE });
    expect(calls("update")).toHaveLength(0);
  });

  it("allows a draft application's packet (the draft is still the member's to change)", async () => {
    setup({ applications: [{ id: "a1", status: "draft", member_notes: notes(PATH) }] });
    expect(await updateOwnDocumentType("d1", "Packet")).toEqual({ ok: true });
  });

  it("refuses an empty or over-long type, a reviewed document, a missing one, and an unreadable check", async () => {
    setup();
    expect(await updateOwnDocumentType("d1", "  ")).toMatchObject({ ok: false });
    expect(await updateOwnDocumentType("d1", "x".repeat(121))).toMatchObject({ ok: false });
    expect(await updateOwnDocumentType("", "Transcript")).toMatchObject({ ok: false });
    setup({ doc: { id: "d1", file_path: PATH, status: "rejected" } });
    expect(await updateOwnDocumentType("d1", "Transcript")).toMatchObject({ ok: false });
    setup({ doc: null });
    expect(await updateOwnDocumentType("d1", "Transcript")).toMatchObject({ ok: false, error: "Document not found." });
    setup({ errors: { "applications:select": { message: "timeout" } } });
    expect(await updateOwnDocumentType("d1", "Transcript")).toMatchObject({ ok: false });
    setup({ written: [] });
    expect(await updateOwnDocumentType("d1", "Transcript")).toMatchObject({ ok: false });
    expect(serverRef.current!.callsFor("documents", "update")).toHaveLength(1);
  });
});
