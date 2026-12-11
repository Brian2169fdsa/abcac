import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { decideRequest } from "@/app/(admin)/admin/requests/decide-request";
import { decideVerification, reopenVerification } from "@/app/(admin)/admin/requests/decide-verification";

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  revalidatePath.mockClear();
});

/**
 * Admin-client results for a request table: the pre-decision lookup (select)
 * returns `current`, the decision write (update) returns `updated` (defaults to
 * the same row). Every other table resolves to `other`.
 */
function requestRow(
  table: string,
  current: Record<string, unknown> | null,
  opts: { updated?: QueryResult; other?: ResultFor } = {},
): ResultFor {
  return (t, op) => {
    if (t === table && op === "select") return { data: current };
    if (t === table && op === "update") return opts.updated ?? { data: current };
    return opts.other ? opts.other(t, op) : { data: null };
  };
}

/** caller role → server client; per-table admin results → admin client. */
function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  adminResult?: ResultFor;
}) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

describe("decideRequest", () => {
  it("rejects unsupported tables", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    expect(await decideRequest("evil_table", "r1", "approve")).toEqual({ ok: false, error: "bad_request" });
  });

  it("rejects invalid decisions", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    // @ts-expect-error deliberately invalid decision
    expect(await decideRequest("name_change_requests", "r1", "nope")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({
      ok: false,
      error: "unauthorized",
    });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("approve name_change: updates row, writes profile name, audits", async () => {
    const adminResult = requestRow(
      "name_change_requests",
      { status: "pending", member_id: "m1", new_name: "Jane Q Doe" },
      // The member already has a middle name on file, so the second word of a
      // three-word new name is read as the middle name.
      { other: (table, op) => (table === "profiles" && op === "select" ? { data: { email: null, middle_name: "Ann" } } : { data: null }) },
    );
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });

    const res = await decideRequest("name_change_requests", "r1", "approve", "looks good");
    expect(res).toEqual({ ok: true });

    // Row update sets status completed + reviewed_at + admin_notes. The
    // name_change_requests table has NO reviewed_by / decided_at columns
    // (those exist only on reciprocity_requests), so they must NOT be written.
    const upd = adminRef.current!.callsFor("name_change_requests", "update")[0];
    expect(upd.payload).toMatchObject({ status: "completed", admin_notes: "looks good" });
    expect(upd.payload).toHaveProperty("reviewed_at");
    expect(upd.payload).not.toHaveProperty("reviewed_by");
    expect(upd.payload).not.toHaveProperty("decided_at");
    expect(upd.filters).toContainEqual({ col: "id", val: "r1" });

    // Canonical profile name written: "Jane Q Doe" -> first "Jane", middle "Q", last "Doe".
    const profUpd = adminRef.current!.callsFor("profiles", "update")[0];
    expect(profUpd.payload).toEqual({ first_name: "Jane", middle_name: "Q", last_name: "Doe" });
    expect(profUpd.filters).toContainEqual({ col: "id", val: "m1" });

    // Audit row written with the composed action.
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      action: "name_change_requests_completed",
      target_table: "name_change_requests",
      target_id: "r1",
    });
  });

  it("deny maps to rejected status and does not touch the profile name", async () => {
    const adminResult = requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "Jane Doe" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    const res = await decideRequest("name_change_requests", "r1", "deny");
    expect(res).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("name_change_requests", "update")[0];
    expect(upd.payload).toMatchObject({ status: "rejected" });
    expect(adminRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("reopen clears reviewer/decided fields, sets pending, no email", async () => {
    const adminResult = requestRow("name_change_requests", { status: "rejected", member_id: "m1" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    const res = await decideRequest("name_change_requests", "r1", "reopen");
    expect(res).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("name_change_requests", "update")[0];
    // name_change_requests lacks reviewed_by / decided_at, so reopen must only
    // null the reviewed_at column it actually has.
    expect(upd.payload).toMatchObject({ status: "pending", reviewed_at: null });
    expect(upd.payload).not.toHaveProperty("reviewed_by");
    expect(upd.payload).not.toHaveProperty("decided_at");
  });

  it("surfaces an update error", async () => {
    const adminResult = requestRow(
      "reciprocity_requests",
      { status: "pending", member_id: null },
      { updated: { data: null, error: { message: "boom" } } },
    );
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: false, error: "boom" });
  });

  it("superadmin caller is allowed", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "pending", member_id: null });
    setup({ user: { id: "s1" }, callerRole: "superadmin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: true });
  });

  it("approve reciprocity: writes reviewed_by + decided_at (columns exist on this table)", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "pending", member_id: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "approve", "ok")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("reciprocity_requests", "update")[0];
    expect(upd.payload).toMatchObject({
      status: "completed",
      reviewed_by: "admin1",
      admin_notes: "ok",
    });
    expect(upd.payload).toHaveProperty("reviewed_at");
    expect(upd.payload).toHaveProperty("decided_at");
  });

  it("reopen reciprocity: nulls reviewed_by + decided_at", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "completed", member_id: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "reopen")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("reciprocity_requests", "update")[0];
    expect(upd.payload).toMatchObject({
      status: "pending",
      reviewed_at: null,
      reviewed_by: null,
      decided_at: null,
    });
  });
  it("returns not_found when the request does not exist (nothing written)", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: requestRow("name_change_requests", null) });
    expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("name_change_requests", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("refuses to decide a request that is no longer pending (no second email / board notice)", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "completed", member_id: "m1" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: false, error: "already_decided" });
    expect(await decideRequest("reciprocity_requests", "r1", "deny")).toEqual({ ok: false, error: "already_decided" });
    expect(adminRef.current!.callsFor("reciprocity_requests", "update")).toHaveLength(0);
  });

  it("refuses to reopen a request that is still pending", async () => {
    const adminResult = requestRow("name_change_requests", { status: "pending", member_id: "m1" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("name_change_requests", "r1", "reopen")).toEqual({ ok: false, error: "not_decided" });
    expect(adminRef.current!.callsFor("name_change_requests", "update")).toHaveLength(0);
  });

  it("approve name_change: a failed profile update is reported and the request stays pending", async () => {
    const adminResult = requestRow(
      "name_change_requests",
      { status: "pending", member_id: "m1", new_name: "Jane Doe" },
      { other: (table, op) => (table === "profiles" && op === "update" ? { data: null, error: { message: "denied" } } : { data: null }) },
    );
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    const res = await decideRequest("name_change_requests", "r1", "approve");
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.error).toContain("denied");
    // The request row was never marked completed, so the member is not told
    // "approved" while their record still shows the old name.
    expect(adminRef.current!.callsFor("name_change_requests", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  // name_change_requests has one free-text new_name, so the split is inferred
  // from the name already on file.
  describe("approve name_change: splitting the new name", () => {
    const approve = async (newName: string, profile: QueryResult) => {
      const adminResult = requestRow(
        "name_change_requests",
        { status: "pending", member_id: "m1", new_name: newName },
        { other: (table, op) => (table === "profiles" && op === "select" ? profile : { data: null }) },
      );
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
      expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({ ok: true });
      return adminRef.current!.callsFor("profiles", "update")[0].payload;
    };

    it("keeps a multi-word surname whole when the member has no middle name on file", async () => {
      expect(await approve("Juan Del Rio", { data: { middle_name: null } })).toEqual({
        first_name: "Juan", middle_name: null, last_name: "Del Rio",
      });
      expect(await approve("Maria de la Cruz", { data: { middle_name: "  " } })).toEqual({
        first_name: "Maria", middle_name: null, last_name: "de la Cruz",
      });
      // The middle name on file was looked up for THIS member.
      const lookup = adminRef.current!.callsFor("profiles", "select")[0];
      expect(lookup.payload).toBe("middle_name");
      expect(lookup.filters).toContainEqual({ col: "id", val: "m1" });
    });

    it("reads the second word as the middle name when the member already has one", async () => {
      expect(await approve("Juan Carlos Rio", { data: { middle_name: "Pablo" } })).toEqual({
        first_name: "Juan", middle_name: "Carlos", last_name: "Rio",
      });
      expect(await approve("Ana Maria Del Rio", { data: { middle_name: "M" } })).toEqual({
        first_name: "Ana", middle_name: "Maria", last_name: "Del Rio",
      });
    });

    it("falls back to the middle-name split when the name on file cannot be read", async () => {
      expect(await approve("Juan Del Rio", { error: { message: "timeout" } })).toEqual({
        first_name: "Juan", middle_name: "Del", last_name: "Rio",
      });
      expect(await approve("Juan Del Rio", { data: null })).toEqual({
        first_name: "Juan", middle_name: "Del", last_name: "Rio",
      });
    });

    it("a two-word name is first / last with the middle name cleared, without a lookup", async () => {
      const adminResult = requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "Jane Roe" });
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
      expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({ ok: true });
      expect(adminRef.current!.callsFor("profiles", "update")[0].payload).toEqual({ first_name: "Jane", middle_name: null, last_name: "Roe" });
      expect(adminRef.current!.callsFor("profiles", "select").filter((c) => c.payload === "middle_name")).toHaveLength(0);
    });

    it("a single word is a first name only", async () => {
      const adminResult = requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "Cher" });
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
      expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({ ok: true });
      expect(adminRef.current!.callsFor("profiles", "update")[0].payload).toEqual({ first_name: "Cher", middle_name: null, last_name: "" });
    });
  });

  it("approve name_change with no new name on the request is rejected", async () => {
    const adminResult = requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "  " });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("name_change_requests", "r1", "approve")).toEqual({ ok: false, error: "missing_new_name" });
    expect(adminRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("deny trims the note, and a decision with no note clears any earlier one", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "pending", member_id: null, admin_notes: "old reason" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "deny", "  Missing transcript.  ")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("reciprocity_requests", "update")[0].payload).toMatchObject({
      status: "rejected",
      admin_notes: "Missing transcript.",
    });

    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideRequest("reciprocity_requests", "r1", "approve", "   ")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("reciprocity_requests", "update")[0].payload).toMatchObject({ admin_notes: null });
  });

  it("revalidates the admin queue and the member's Requests page", async () => {
    const adminResult = requestRow("reciprocity_requests", { status: "pending", member_id: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    await decideRequest("reciprocity_requests", "r1", "approve");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/requests");
    expect(revalidatePath).toHaveBeenCalledWith("/account/requests");
  });

  describe("reciprocity OUT approval → destination board email", () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    beforeEach(() => {
      fetchMock.mockClear();
      vi.stubGlobal("fetch", fetchMock);
      process.env.RESEND_API_KEY = "test-key";
    });

    const boardEmailBody = () => {
      const call = (fetchMock.mock.calls as unknown as Array<[string, { body: string }]>).find(
        ([, init]) => JSON.parse(init.body).to === "board@example.org",
      );
      return call ? (JSON.parse(call[1].body).html as string) : null;
    };

    it("does not claim the fee was collected when it has not been paid", async () => {
      const adminResult = requestRow("reciprocity_requests", {
        status: "pending", member_id: null, direction: "out_of_az",
        destination: "Nevada", destination_board_email: "board@example.org", payment_status: "unpaid",
      });
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
      expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: true });
      const html = boardEmailBody();
      expect(html).not.toBeNull();
      expect(html).not.toMatch(/fee has been collected/i);
      vi.unstubAllGlobals();
    });

    it("mentions the collected fee only when payment_status is paid", async () => {
      const adminResult = requestRow("reciprocity_requests", {
        status: "pending", member_id: null, direction: "out_of_az",
        destination: "Nevada", destination_board_email: "board@example.org", payment_status: "paid",
      });
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
      expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: true });
      expect(boardEmailBody()).toMatch(/fee has been collected/i);
      vi.unstubAllGlobals();
    });
  });
});

describe("decideVerification", () => {
  it("rejects bad input", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    // @ts-expect-error invalid result value
    expect(await decideVerification("v1", "maybe")).toEqual({ ok: false, error: "bad_request" });
    // @ts-expect-error missing id
    expect(await decideVerification("", "verified")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("verified: updates verification_requests with completed status + audits", async () => {
    const adminResult = requestRow("verification_requests", { status: "pending", requester_email: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    const res = await decideVerification("v1", "verified");
    expect(res).toEqual({ ok: true });

    const upd = adminRef.current!.callsFor("verification_requests", "update")[0];
    expect(upd.payload).toMatchObject({ verification_result: "verified", status: "completed" });
    expect(upd.payload).toHaveProperty("verified_at");
    expect(upd.payload).toHaveProperty("completed_at");
    expect(upd.filters).toContainEqual({ col: "id", val: "v1" });

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      action: "verification_requests_verified",
      target_table: "verification_requests",
      target_id: "v1",
    });
  });

  it("not_verified maps to rejected status", async () => {
    const adminResult = requestRow("verification_requests", { status: "pending", requester_email: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideVerification("v1", "not_verified")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("verification_requests", "update")[0];
    expect(upd.payload).toMatchObject({ verification_result: "not_verified", status: "rejected" });
  });

  it("surfaces an update error", async () => {
    const adminResult = requestRow(
      "verification_requests",
      { status: "pending" },
      { updated: { data: null, error: { message: "db down" } } },
    );
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: false, error: "db down" });
  });

  it("stores the staff note with a not-verified decision and audits it", async () => {
    const adminResult = requestRow("verification_requests", { status: "pending", requester_email: null });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideVerification("v1", "not_verified", "  No record under that name.  ")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("verification_requests", "update")[0];
    expect(upd.payload).toMatchObject({ status: "rejected", admin_notes: "No record under that name." });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      action: "verification_requests_not_verified",
      details: { note: "No record under that name." },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/requests");
    expect(revalidatePath).toHaveBeenCalledWith("/account/requests");
  });

  it("a decision without a note clears a note left by an earlier decision", async () => {
    const adminResult = requestRow("verification_requests", { status: "pending", admin_notes: "old" });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("verification_requests", "update")[0].payload).toMatchObject({ admin_notes: null });
  });

  it("still records the decision when migration 059 is not applied (no admin_notes column)", async () => {
    let updates = 0;
    const adminResult: ResultFor = (table, op) => {
      if (table === "verification_requests" && op === "select") return { data: { status: "pending" } };
      if (table === "verification_requests" && op === "update") {
        updates += 1;
        return updates === 1
          ? { data: null, error: { code: "PGRST204", message: "Could not find the 'admin_notes' column of 'verification_requests' in the schema cache" } }
          : { data: { member_id: null } };
      }
      return { data: null };
    };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    // The decision is saved; the caller is told the note was not.
    expect(await decideVerification("v1", "not_verified", "No record.")).toEqual({ ok: true, noteSaved: false });
    const calls = adminRef.current!.callsFor("verification_requests", "update");
    expect(calls).toHaveLength(2);
    expect(calls[0].payload).toHaveProperty("admin_notes", "No record.");
    expect(calls[1].payload).not.toHaveProperty("admin_notes");
    expect(calls[1].payload).toMatchObject({ verification_result: "not_verified", status: "rejected" });
  });

  it("without the column and without a note the result is a plain ok", async () => {
    let updates = 0;
    const adminResult: ResultFor = (table, op) => {
      if (table === "verification_requests" && op === "select") return { data: { status: "pending" } };
      if (table === "verification_requests" && op === "update") {
        updates += 1;
        return updates === 1 ? { data: null, error: { code: "42703", message: "column \"admin_notes\" does not exist" } } : { data: {} };
      }
      return { data: null };
    };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: true });
  });

  it("returns not_found / already_decided without writing", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: requestRow("verification_requests", null) });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("verification_requests", "update")).toHaveLength(0);

    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("verification_requests", { status: "completed" }),
    });
    expect(await decideVerification("v1", "not_verified", "x")).toEqual({ ok: false, error: "already_decided" });
    expect(adminRef.current!.callsFor("verification_requests", "update")).toHaveLength(0);
  });

  it("includes the staff note in the member's email but not the third-party requester's", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    process.env.RESEND_API_KEY = "test-key";
    const adminResult = requestRow(
      "verification_requests",
      { status: "pending", member_id: "m1", recipient_email: "employer@example.org", recipient_name: "Employer" },
      {
        other: (table, op) =>
          table === "profiles" && op === "select" ? { data: { email: "member@example.org", first_name: "Jane" } } : { data: null },
      },
    );
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    // The fake admin client has no storage; the letter upload is best-effort.
    expect(await decideVerification("v1", "not_verified", "Credential lapsed in 2019.")).toEqual({ ok: true });
    const sent = (fetchMock.mock.calls as unknown as Array<[string, { body: string }]>).map(([, init]) => JSON.parse(init.body));
    const toMember = sent.find((m) => m.to === "member@example.org");
    const toRequester = sent.find((m) => m.to === "employer@example.org");
    expect(toMember?.html).toContain("Credential lapsed in 2019.");
    expect(toRequester).toBeTruthy();
    expect(toRequester.html).not.toContain("Credential lapsed in 2019.");
    vi.unstubAllGlobals();
  });
});

describe("request decisions use the shared email layer", () => {
  const sentMail = (fetchMock: ReturnType<typeof vi.fn>) =>
    (fetchMock.mock.calls as unknown as Array<[string, { body: string }]>).map(([, init]) => JSON.parse(init.body));
  const withMember: ResultFor = (table, op) =>
    table === "profiles" && op === "select" ? { data: { email: "member@example.org", first_name: "Jane", last_name: "Doe" } } : { data: null };

  it("declined name change: the staff note is its own block and the link is absolute", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    process.env.RESEND_API_KEY = "test-key";
    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "Jane <Roe>" }, { other: withMember }),
    });
    expect(await decideRequest("name_change_requests", "r1", "deny", "Court order is missing.")).toEqual({ ok: true });
    const [mail] = sentMail(fetchMock);
    expect(mail.to).toBe("member@example.org");
    expect(mail.subject).toBe("ABCAC name change request update");
    expect(mail.html).toContain("Note from ABCAC staff:</strong><br/>Court order is missing.</p>");
    expect(mail.html).not.toMatch(/Court order is missing\. ?Please contact/);
    expect(mail.html).toContain("Jane &lt;Roe&gt;");
    expect(mail.html).toMatch(/href="https?:\/\/[^"]+\/account\/requests"/);
    expect(mail.text).toContain("Court order is missing.");
    expect(mail.reply_to).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("reciprocity emails no longer shout (\"out of Arizona\", not \"OUT of Arizona\")", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    process.env.RESEND_API_KEY = "test-key";
    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("reciprocity_requests", { status: "pending", member_id: "m1", direction: "out_of_az", credential: "CADAC" }, { other: withMember }),
    });
    expect(await decideRequest("reciprocity_requests", "r1", "approve")).toEqual({ ok: true });
    const [mail] = sentMail(fetchMock);
    expect(mail.html).toContain("out of Arizona");
    expect(mail.html).not.toMatch(/OUT of Arizona|INTO Arizona/);
    vi.unstubAllGlobals();
  });

  it("tells staff when the outcome email was not sent (email not configured)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("name_change_requests", { status: "pending", member_id: "m1", new_name: "Jane Roe" }, { other: withMember }),
    });
    const res = await decideRequest("name_change_requests", "r1", "approve");
    expect(res).toEqual({ ok: true, emailWarning: expect.stringMatching(/NOT sent to the member \(email sending is not set up/) });
    expect(fetchMock).not.toHaveBeenCalled();

    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("verification_requests", { status: "pending", requester_email: "employer@example.org" }),
    });
    expect(await decideVerification("v1", "verified")).toEqual({
      ok: true,
      emailWarning: expect.stringContaining("NOT sent to the requester"),
    });
    vi.unstubAllGlobals();
  });

  it("verification: requester email uses the shared template, with a text part and the letter attached", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    process.env.RESEND_API_KEY = "test-key";
    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: requestRow("verification_requests", {
        status: "pending", requester_email: "employer@example.org", requester_name: "Sam", subject_name: "Jane Doe", subject_cert_number: "C-1",
      }),
    });
    expect(await decideVerification("v1", "verified")).toEqual({ ok: true });
    const [mail] = sentMail(fetchMock);
    expect(mail.subject).toBe("ABCAC certification verified");
    expect(mail.text).toContain("Jane Doe");
    expect(mail.reply_to).toBeTruthy();
    expect(mail.attachments?.[0]?.filename).toBe("abcac-verification-letter.pdf");
    vi.unstubAllGlobals();
  });
});

describe("reopenVerification", () => {
  it("is staff-only", async () => {
    setup({ user: null, callerRole: null });
    expect(await reopenVerification("v1")).toEqual({ ok: false, error: "unauthorized" });
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await reopenVerification("v1")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    setup({ user: { id: "u1" }, callerRole: "admin" });
    expect(await reopenVerification("")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns the request to pending, clears the decision, and audits", async () => {
    const adminResult: ResultFor = (table, op) =>
      table === "verification_requests" && op === "update" ? { data: { id: "v1" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await reopenVerification("v1")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("verification_requests", "update")[0];
    expect(upd.payload).toEqual({ status: "pending", completed_at: null, verification_result: null, verified_at: null });
    expect(upd.filters).toContainEqual({ col: "id", val: "v1" });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload).toMatchObject({
      admin_id: "admin1",
      action: "verification_requests_reopened",
      target_id: "v1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/account/requests");
  });

  it("reports a missing row and a database error", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await reopenVerification("v1")).toEqual({ ok: false, error: "not_found" });
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "verification_requests" && op === "update" ? { data: null, error: { message: "db down" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await reopenVerification("v1")).toEqual({ ok: false, error: "db down" });
  });
});
