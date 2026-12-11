import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const sendEmail = vi.fn(async (_opts: { to: string; subject: string; html: string }) => true);
vi.mock("@/lib/email", () => ({ sendEmail: (opts: { to: string; subject: string; html: string }) => sendEmail(opts) }));

import { updateTestingRequest } from "@/app/(admin)/admin/testing/actions";

const REQUEST = {
  id: "t1",
  member_id: "m1",
  status: "paid",
  payment_status: "paid",
  exam_code: "ADC",
  tester_first_name: "Jane",
  tester_email: "jane@example.org",
  purchaser_email: "payer@example.org",
  purchaser_first_name: "Pat",
  smt_candidate_id: null,
};

function setup(opts: {
  user?: { id: string } | null;
  callerRole?: string | null;
  request?: Record<string, unknown> | null;
  adminResult?: ResultFor;
}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.callerRole === undefined ? "admin" : opts.callerRole;
  serverRef.current = makeClient(user, (table) => (table === "profiles" ? { data: { portal_role: role } } : { data: null }));
  const request = opts.request === undefined ? REQUEST : opts.request;
  adminRef.current = makeClient(
    user,
    opts.adminResult ?? ((table, op) => (table === "testing_requests" && op === "select" ? { data: request } : { data: null })),
  );
}

beforeEach(() => {
  revalidatePath.mockClear();
  sendEmail.mockClear();
});

describe("updateTestingRequest", () => {
  it("is staff-only", async () => {
    setup({ user: null });
    expect(await updateTestingRequest("t1", "processing", "", "")).toEqual({ ok: false, error: "Not authorized." });
    setup({ callerRole: "member" });
    expect(await updateTestingRequest("t1", "processing", "", "")).toEqual({ ok: false, error: "Not authorized." });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("rejects an unknown status and a missing id", async () => {
    setup({});
    // @ts-expect-error deliberately invalid status
    expect((await updateTestingRequest("t1", "paid", "", "")).ok).toBe(false);
    expect((await updateTestingRequest("", "processing", "", "")).ok).toBe(false);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("requires the SMT reference to mark pre-registered", async () => {
    setup({});
    const res = await updateTestingRequest("t1", "pre_registered", "  ", "");
    expect(res.ok).toBe(false);
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("requires a note when asking the candidate for information", async () => {
    setup({});
    const res = await updateTestingRequest("t1", "on_hold", "", "   ");
    expect(res.ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("reports a request that does not exist", async () => {
    setup({ request: null });
    expect(await updateTestingRequest("t1", "processing", "", "")).toEqual({ ok: false, error: "Testing request not found." });
  });

  it("will not process or pre-register an unpaid request", async () => {
    setup({ request: { ...REQUEST, status: "awaiting_payment", payment_status: "unpaid" } });
    expect((await updateTestingRequest("t1", "processing", "", "")).ok).toBe(false);
    expect((await updateTestingRequest("t1", "pre_registered", "SMT-1", "")).ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("an unpaid request can still be cancelled or put on hold", async () => {
    setup({ request: { ...REQUEST, status: "awaiting_payment", payment_status: "unpaid" } });
    expect(await updateTestingRequest("t1", "cancelled", "", "Duplicate request.")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("testing_requests", "update")[0].payload).toMatchObject({
      status: "cancelled",
      admin_notes: "Duplicate request.",
    });
  });

  it("does not repeat a step the request is already in (no duplicate emails)", async () => {
    setup({ request: { ...REQUEST, status: "pre_registered" } });
    expect((await updateTestingRequest("t1", "pre_registered", "SMT-1", "")).ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("pre-registered: saves the reference, notifies, messages, emails the tester, closes the task, audits", async () => {
    setup({});
    expect(await updateTestingRequest("t1", "pre_registered", " SMT-42 ", "")).toEqual({ ok: true });

    const upd = adminRef.current!.callsFor("testing_requests", "update")[0];
    expect(upd.payload).toMatchObject({ status: "pre_registered", smt_candidate_id: "SMT-42", admin_notes: null });
    expect(upd.payload).toHaveProperty("preregistered_at");
    expect(upd.filters).toContainEqual({ col: "id", val: "t1" });

    expect(adminRef.current!.callsFor("notifications", "insert")[0].payload).toMatchObject({
      member_id: "m1",
      category: "application",
      link: "/account/testing",
    });
    expect(adminRef.current!.callsFor("messages", "insert")[0].payload).toMatchObject({ member_id: "m1", sender_role: "admin" });

    const task = adminRef.current!.callsFor("member_tasks", "update")[0];
    expect(task.payload).toEqual({ status: "done" });
    expect(task.filters).toContainEqual({ col: "title", val: "Pre-register ADC exam candidate with SMT" });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe("jane@example.org");
    expect(sendEmail.mock.calls[0][0].html).toContain("SMT-42");
    // Shared template (examRegistrationStatusEmail): subject, text alternative, absolute portal link.
    const sent = sendEmail.mock.calls[0][0] as unknown as { subject: string; html: string; text: string };
    expect(sent.subject).toBe("ABCAC completed your IC&RC exam pre-registration");
    expect(sent.text).toContain("SMT candidate reference: SMT-42");
    expect(sent.html).toMatch(/href="https?:\/\/[^"]+\/account\/testing"/);

    expect(adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      admin_id: "admin1",
      action: "testing_request_pre_registered",
      target_table: "testing_requests",
      target_id: "t1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/testing");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/testing/t1");
    expect(revalidatePath).toHaveBeenCalledWith("/account/testing");
  });

  it("on hold: the note is what the candidate is sent", async () => {
    setup({});
    expect(await updateTestingRequest("t1", "on_hold", "", "Please upload your photo ID.")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("notifications", "insert")[0].payload).toMatchObject({ body: "Please upload your photo ID." });
    expect(sendEmail.mock.calls[0][0].html).toContain("Please upload your photo ID.");
    // The pre-registration to-do stays open while information is outstanding.
    expect(adminRef.current!.callsFor("member_tasks", "update")).toHaveLength(0);
  });

  it("refuses to put an unpaid request on hold, because a request on hold cannot take a payment", async () => {
    setup({ request: { ...REQUEST, status: "awaiting_payment", payment_status: "unpaid" } });
    const res = await updateTestingRequest("t1", "on_hold", "", "Please upload your photo ID.");
    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toMatch(/has not been paid yet/);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("cancelling closes the staff to-do as cancelled", async () => {
    setup({});
    expect(await updateTestingRequest("t1", "cancelled", "", "")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("member_tasks", "update")[0].payload).toEqual({ status: "cancelled" });
  });

  it("surfaces a failed status write and sends nothing", async () => {
    setup({
      adminResult: (table, op) => {
        if (table === "testing_requests" && op === "select") return { data: REQUEST };
        if (table === "testing_requests" && op === "update") return { data: null, error: { message: "constraint" } };
        return { data: null };
      },
    });
    expect(await updateTestingRequest("t1", "processing", "", "")).toEqual({ ok: false, error: "constraint" });
    expect(adminRef.current!.callsFor("notifications", "insert")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
