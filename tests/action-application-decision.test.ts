import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient } from "./helpers/supabase-fake";

// The decision + "note to the member" half of setApplicationStatus. The
// gate / draft / compare-and-set cases live in action-staff-forms.test.ts.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { setApplicationStatus } from "@/app/(admin)/admin/applications/actions";

function setup(app: Record<string, unknown>) {
  serverRef.current = makeClient({ id: "staff-1" }, (table) => (table === "profiles" ? { data: { portal_role: "admin" } } : { data: null }));
  adminRef.current = makeClient({ id: "staff-1" }, (table, op) => {
    if (table === "applications" && op === "select") return { data: { id: "app1", member_id: "m1", app_type: "initial_certification", admin_notes: null, ...app } };
    if (table === "applications" && op === "update") return { data: [{ id: "app1" }] };
    return { data: null };
  });
}
const updates = () => adminRef.current!.callsFor("applications", "update");
const audit = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);

beforeEach(() => revalidatePath.mockClear());

describe("setApplicationStatus — note to the member", () => {
  it("saves the note in the same write as the status, so the notification carries it", async () => {
    setup({ status: "submitted" });
    expect(await setApplicationStatus("app1", "under_review", "  We are checking your supervised hours.  ")).toEqual({ ok: true });
    expect(updates()).toHaveLength(1);
    expect(updates()[0].payload).toMatchObject({ status: "under_review", admin_notes: "We are checking your supervised hours." });
    expect(updates()[0].filters).toContainEqual({ col: "status", val: "submitted" });
    expect(audit()[0].details).toMatchObject({ previous_status: "submitted", status: "under_review", note_to_member: "We are checking your supervised hours." });
    expect(revalidatePath).toHaveBeenCalledWith("/account/applications");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/applications/app1");
  });

  it("leaves the saved note alone when none is passed", async () => {
    setup({ status: "submitted", admin_notes: "Earlier note" });
    expect(await setApplicationStatus("app1", "approved")).toEqual({ ok: true });
    expect(updates()[0].payload).not.toHaveProperty("admin_notes");
    expect(audit()[0].details).not.toHaveProperty("note_to_member");
  });

  it("an empty note clears the saved one", async () => {
    setup({ status: "submitted", admin_notes: "Earlier note" });
    expect(await setApplicationStatus("app1", "approved", "")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ admin_notes: null });
  });

  it("refuses to reject without telling the member why", async () => {
    setup({ status: "under_review" });
    const res = await setApplicationStatus("app1", "rejected");
    expect(res).toMatchObject({ ok: false, error: "note_required" });
    expect(await setApplicationStatus("app1", "rejected", "   ")).toMatchObject({ ok: false, error: "note_required" });
    expect(updates()).toHaveLength(0);
    expect(audit()).toHaveLength(0);
  });

  it("a rejection may rely on the note already saved, but not on one being cleared", async () => {
    setup({ status: "under_review", admin_notes: "Transcript does not show the degree." });
    expect(await setApplicationStatus("app1", "rejected", "")).toMatchObject({ ok: false, error: "note_required" });
    expect(await setApplicationStatus("app1", "rejected")).toEqual({ ok: true });
    expect(updates()).toHaveLength(1);
    expect(updates()[0].payload).toMatchObject({ status: "rejected" });
  });

  it("saves a changed note even when the status stays the same", async () => {
    setup({ status: "under_review", admin_notes: "Old" });
    expect(await setApplicationStatus("app1", "under_review", "New")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ status: "under_review", admin_notes: "New" });
  });

  it("does nothing when neither the status nor the note changes", async () => {
    setup({ status: "under_review", admin_notes: "Same" });
    expect(await setApplicationStatus("app1", "under_review", " Same ")).toEqual({ ok: true });
    expect(updates()).toHaveLength(0);
    expect(audit()).toHaveLength(0);
  });

  it("rejects an over-long or non-text note before reading anything", async () => {
    setup({ status: "submitted" });
    expect(await setApplicationStatus("app1", "approved", "x".repeat(2001))).toMatchObject({ ok: false, error: "bad_request" });
    // @ts-expect-error deliberately the wrong type
    expect(await setApplicationStatus("app1", "approved", 5)).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });
});

// Approving a Certification Sync from the status control would only flip the
// status: no expiration date moves. The apply action is the one way to approve.
describe("setApplicationStatus — certification sync", () => {
  it("refuses 'approved' for a cert_sync application and points staff to Apply sync", async () => {
    for (const status of ["submitted", "under_review", "rejected"]) {
      setup({ app_type: "cert_sync", status, admin_notes: "Earlier note" });
      const res = await setApplicationStatus("app1", "approved");
      expect(res).toMatchObject({ ok: false, error: "use_apply_sync" });
      if (res.ok) continue;
      expect(res.message).toMatch(/Apply sync/);
      expect(res.message).toMatch(/Apply synchronized dates/);
      expect(res.message).toMatch(/move no dates/);
      expect(updates()).toHaveLength(0);
      expect(audit()).toHaveLength(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    }
  });

  it("still lets staff move a cert_sync application to under review or reject it with a note", async () => {
    setup({ app_type: "cert_sync", status: "submitted" });
    expect(await setApplicationStatus("app1", "under_review")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ status: "under_review" });

    setup({ app_type: "cert_sync", status: "under_review" });
    expect(await setApplicationStatus("app1", "rejected", "The payment does not match the plan.")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ status: "rejected" });
  });

  it("an already-approved cert_sync application can still have its note edited", async () => {
    setup({ app_type: "cert_sync", status: "approved", admin_notes: null });
    expect(await setApplicationStatus("app1", "approved", "Dates aligned to December 2028.")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ status: "approved", admin_notes: "Dates aligned to December 2028." });
  });

  it("approving any other application type is unchanged", async () => {
    setup({ app_type: "renewal", status: "under_review" });
    expect(await setApplicationStatus("app1", "approved")).toEqual({ ok: true });
    expect(updates()[0].payload).toMatchObject({ status: "approved" });
  });
});
