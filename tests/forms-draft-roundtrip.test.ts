import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { landedPacketRow } from "./helpers/packet-write-echo";

// ---------------------------------------------------------------------------
// Draft save + restore round trip for /account/forms?workflow=initial:cac.
//
// Test 2 in docs/05-live-test-results.md: a member types a Last name, presses
// "Save draft", reloads, and the field is empty with "0 fields entered". These
// tests drive the real write path (saveDigitalApplication) and then the real
// read path (the helpers the forms page and the workspace use) over the exact
// member_notes JSON the write produced, so the two can never drift apart again.
// ---------------------------------------------------------------------------

const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => adminRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => "m1" }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import { saveDigitalApplication } from "@/app/(portal)/account/forms/actions";
import { choosePacket, packetCandidates } from "@/lib/digital-packet-rows";
import type { DigitalFormDocument } from "@/lib/digital-form-types";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import { getNativeFormSchema, makeNativeAnnotation } from "@/lib/native-form-schemas";

const WORKFLOW = getFormWorkflow("initial:cac")!;
const PACKET = getWorkflowForms(WORKFLOW);
const GENERAL = getNativeFormSchema("initial-general")!;
const LAST_NAME = GENERAL.sections.flatMap((section) => section.fields ?? []).find((field) => field.id === "name-last")!;

/** The packet a member has typed one Last name into, as the workspace holds it. */
function typedPacket(value = "Reinhart"): DigitalFormDocument[] {
  return PACKET.map((form) => ({
    formKey: form.key,
    annotations: form.key === "initial-general" ? [makeNativeAnnotation(GENERAL, LAST_NAME, 1, value, "applicant")] : [],
  }));
}

function setup(adminResult: ResultFor) {
  adminRef.current = makeClient({ id: "m1" }, adminResult);
}

/** Only the applications row is interesting; everything else is empty. */
const savesCleanly =
  (rowId = "app-1"): ResultFor =>
  (table, op) =>
    table === "applications" && (op === "insert" || op === "update")
      // The row a database that STORED this write would hand back: the save
      // asks its own columns back in the writing statement and reports "saved"
      // only when they come back holding it.
      ? landedPacketRow(adminRef.current, op, rowId)
      : { data: null };

/**
 * The read path: what the forms page would hand the workspace for a member
 * whose only row is the one just written, and what the workspace then shows in
 * a given field. This is the page's and NativeFormEditor's own logic.
 */
function restore(memberNotes: string, rowId = "app-1") {
  const candidates = packetCandidates([{ id: rowId, status: "draft", member_notes: memberNotes, submitted_at: null }]);
  const { packet } = choosePacket({ candidates });
  const initialDocuments = packet?.details.documents ?? [];
  const documents = PACKET.map((form) => initialDocuments.find((document) => document.formKey === form.key) ?? { formKey: form.key, annotations: [] });
  return {
    packet,
    documents,
    valueOf: (formKey: string, fieldId: string) =>
      documents.find((document) => document.formKey === formKey)?.annotations.find((annotation) => annotation.fieldId === fieldId)?.value ?? "",
    fieldsEntered: (formKey: string) =>
      (documents.find((document) => document.formKey === formKey)?.annotations ?? []).filter((annotation) => annotation.value.trim()).length,
  };
}

beforeEach(() => {
  revalidatePath.mockClear();
  vi.restoreAllMocks();
});

describe("saveDigitalApplication — draft save", () => {
  it("creates the member's draft row when they have none, on the keys the page reads back", async () => {
    setup(savesCleanly());
    const result = await saveDigitalApplication({
      workflowKey: "initial:cac",
      submissionMode: "digital",
      status: "draft",
      documents: typedPacket(),
    });
    expect(result).toMatchObject({ ok: true, id: "app-1" });
    expect(result.ok && result.savedAt).toBeTruthy();

    const insert = adminRef.current!.callsFor("applications", "insert");
    expect(insert).toHaveLength(1);
    const payload = insert[0].payload as Record<string, unknown>;
    // The page finds a packet by member_id + app_type + cert_type and keeps
    // drafts unsubmitted, so all four must be exactly these.
    expect(payload).toMatchObject({
      member_id: "m1",
      app_type: WORKFLOW.appType,
      cert_type: WORKFLOW.certType,
      status: "draft",
      submitted_at: null,
      attested: false,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/account/forms");
  });

  it("restores the typed Last name after a reload", async () => {
    setup(savesCleanly());
    await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket() });
    const payload = adminRef.current!.callsFor("applications", "insert")[0].payload as { member_notes: string };

    const reloaded = restore(payload.member_notes);
    expect(reloaded.packet?.row.id).toBe("app-1");
    expect(reloaded.valueOf("initial-general", "name-last")).toBe("Reinhart");
    expect(reloaded.fieldsEntered("initial-general")).toBe(1);
    // Every required form of the workflow comes back, and the untouched one stays empty.
    expect(reloaded.documents.map((document) => document.formKey)).toEqual(PACKET.map((form) => form.key));
    expect(reloaded.fieldsEntered("initial-cac-supplement")).toBe(0);
    // The restored draft is still a draft: no false "submitted" timestamp.
    expect(reloaded.packet?.details.submissionMode).toBe("digital");
    expect(reloaded.packet?.details.savedAt).toBeTruthy();
  });

  it("round-trips several fields, a checkbox and a signature", async () => {
    setup(savesCleanly());
    const fields = GENERAL.sections.flatMap((section) => (section.fields ?? []).map((field) => ({ field, page: section.pdfPage })));
    const picked = [
      fields.find((entry) => entry.field.id === "name-last")!,
      fields.find((entry) => entry.field.type === "date")!,
      fields.find((entry) => entry.field.type === "signature")!,
    ];
    const annotations = picked.map((entry, index) => makeNativeAnnotation(GENERAL, entry.field, entry.page, index === 1 ? "2026-12-11" : index === 2 ? "Brian Reinhart" : "Reinhart", "applicant"));
    await saveDigitalApplication({
      workflowKey: "initial:cac",
      submissionMode: "digital",
      status: "draft",
      documents: [{ formKey: "initial-general", annotations }, { formKey: "initial-cac-supplement", annotations: [] }],
    });
    const payload = adminRef.current!.callsFor("applications", "insert")[0].payload as { member_notes: string; signature_name: string | null };
    const reloaded = restore(payload.member_notes);
    for (const [index, entry] of picked.entries()) {
      expect(reloaded.valueOf("initial-general", entry.field.id)).toBe(index === 1 ? "2026-12-11" : index === 2 ? "Brian Reinhart" : "Reinhart");
    }
    expect(payload.signature_name).toBe("Brian Reinhart");
  });

  it("reuses the member's existing draft instead of filing a second one", async () => {
    // The workspace sends no id (e.g. the page's own read failed, or the member
    // reached a blank workspace). Two drafts for one workflow both carry
    // submitted_at = null, and the page can then reopen the empty one — which is
    // exactly how a saved draft looks lost.
    const existing = {
      id: "app-existing",
      status: "draft",
      submitted_at: null,
      member_notes: JSON.stringify({ version: 1, requestKind: "digital_application_packet", submissionMode: "digital", workflowKey: "initial:cac", workflowTitle: "CAC Initial Certification", credential: "CAC", documents: [], savedAt: "2026-12-11T20:00:00.000Z" }),
    };
    setup((table, op) => {
      if (table === "applications" && op === "select") return { data: [existing] };
      if (table === "applications" && op === "update") return landedPacketRow(adminRef.current, op, "app-existing");
      return { data: null };
    });

    const result = await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket("Reinhart") });
    expect(result).toMatchObject({ ok: true, id: "app-existing" });
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(0);
    const update = adminRef.current!.callsFor("applications", "update")[0];
    expect(update.filters).toEqual(expect.arrayContaining([{ col: "id", val: "app-existing" }, { col: "member_id", val: "m1" }]));
    expect(restore((update.payload as { member_notes: string }).member_notes, "app-existing").valueOf("initial-general", "name-last")).toBe("Reinhart");
  });

  it("does not touch a legacy draft row that holds the member's own free-text notes", async () => {
    setup((table, op) => {
      if (table === "applications" && op === "select") return { data: [{ id: "legacy", status: "draft", submitted_at: null, member_notes: "I called the office about my transcript." }] };
      if (table === "applications" && op === "insert") return landedPacketRow(adminRef.current, op, "app-new");
      return { data: null };
    });
    const result = await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket() });
    expect(result).toMatchObject({ ok: true, id: "app-new" });
    expect(adminRef.current!.callsFor("applications", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(1);
  });

  it("updates the packet the page opened, matching both app_type spellings", async () => {
    setup((table, op) => {
      if (table === "applications" && op === "select") return { data: { id: "app-1", status: "draft" } };
      if (table === "applications" && op === "update") return landedPacketRow(adminRef.current, op, "app-1");
      return { data: null };
    });
    const result = await saveDigitalApplication({ id: "app-1", workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket("Updated") });
    expect(result).toMatchObject({ ok: true, id: "app-1" });
    // Legacy/imported rows carry app_type "initial_certification"; the lookup
    // must accept both or the member's own packet reads as "not found".
    const lookup = adminRef.current!.callsFor("applications", "select")[0];
    expect(lookup.filters).toEqual(expect.arrayContaining([{ col: "app_type", val: ["initial", "initial_certification"] }]));
    const update = adminRef.current!.callsFor("applications", "update")[0];
    expect(restore((update.payload as { member_notes: string }).member_notes).valueOf("initial-general", "name-last")).toBe("Updated");
  });

  it("keeps refusing to edit a packet ABCAC already has", async () => {
    setup((table, op) => (table === "applications" && op === "select" ? { data: { id: "app-1", status: "under_review" } } : { data: null }));
    expect(await saveDigitalApplication({ id: "app-1", workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket() })).toEqual({
      ok: false,
      error: "This application is already being reviewed.",
    });
    expect(adminRef.current!.callsFor("applications", "update")).toHaveLength(0);
  });

  it("still blocks a submit until every form is confirmed", async () => {
    setup(savesCleanly());
    const result = await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "submitted", documents: typedPacket() });
    expect(result.ok).toBe(false);
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(0);
  });
});

describe("saveDigitalApplication — member-facing errors", () => {
  it("shows a plain message and logs the raw constraint violation", async () => {
    const raw = 'new row for relation "applications" violates check constraint "applications_app_type_check"';
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setup((table, op) => (table === "applications" && op === "insert" ? { error: { message: raw, code: "23514" } } : { data: null }));

    const result = await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket() });
    expect(result.ok).toBe(false);
    const shown = result.ok ? "" : result.error;
    // Nothing of the database reaches the member.
    expect(shown).not.toContain("constraint");
    expect(shown).not.toContain("relation");
    expect(shown).not.toContain("23514");
    expect(shown).toMatch(/could not save your draft/i);
    // The real detail is still on the server log for staff.
    const loggedText = logged.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(loggedText).toContain(raw);
    expect(loggedText).toContain("23514");
    expect(loggedText).toContain("account/forms:insert-packet");
  });

  it("reports a submit failure as a submit, not a draft", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setup((table, op) => (table === "applications" && op === "insert" ? { error: { message: "boom" } } : { data: null }));
    const complete = PACKET.map((form) => ({
      formKey: form.key,
      annotations: [makeNativeAnnotation(GENERAL, LAST_NAME, 1, "Reinhart", "applicant")],
      completed: true,
      completedAt: "2026-12-11T21:00:00.000Z",
    }));
    const result = await saveDigitalApplication({ workflowKey: "initial:cac", submissionMode: "digital", status: "submitted", documents: complete });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/could not save your application/i);
  });

  it("masks a failed read of the packet the page opened", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setup((table, op) => (table === "applications" && op === "select" ? { error: { message: 'column "testing_request_id" does not exist' } } : { data: null }));
    const result = await saveDigitalApplication({ id: "app-1", workflowKey: "initial:cac", submissionMode: "digital", status: "draft", documents: typedPacket() });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).not.toContain("column");
    expect(logged.mock.calls.map((call) => call.join(" ")).join("\n")).toContain("testing_request_id");
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(0);
  });
});
