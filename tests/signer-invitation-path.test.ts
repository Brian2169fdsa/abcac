// ABCAC — the application signer-invitation path: withdraw and re-send.
//
// A member invites a supervisor or employer to sign one form of their
// application packet. The signer never gets portal access; they get
// /sign/application/<token> by email, and that page finds their request ONLY by
// sha256(token) = application_signer_requests.token_hash, then notFound().
//
// Both member-side controls lied, for the two supabase-js reasons:
//
//  1. A FAILED QUERY RESOLVES. Both ownership reads were
//     `const { data: request } = await admin.from(…).select(…)`, so an
//     unreachable database, a timeout or an RLS change arrived as `data: null`
//     and the member read "Signer request not found." — their invitation
//     reported as non-existent because it could not be looked up.
//
//  2. AN UPDATE THAT MATCHES ZERO ROWS RETURNS NO ERROR. Both writes were
//     scoped `.eq("id", requestId)` alone and judged by `error` alone. On the
//     re-send that is the serious one: a new token was minted, its hash
//     "stored" against nothing, the member told "New invitation emailed." and
//     the signer emailed a link that can never validate — a dead page for the
//     supervisor and an invitation the member believes is live.
//
// Node environment, no jsdom (project rule): the decision functions are called
// directly and the two server actions run against the chainable Supabase fake.
// Every name, email and id below is invented.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

const MEMBER_ID = "00000000-0000-4000-8000-0000000005a1";
const OTHER_MEMBER_ID = "00000000-0000-4000-8000-0000000005a2";
const REQUEST_ID = "00000000-0000-4000-8000-0000000005b7";
const TABLE = "application_signer_requests";

let active: FakeClient;
const emails: Array<{ to: string; subject: string; html: string }> = [];
let emailAccepted = true;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER_ID }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({
  sendEmail: async (opts: { to: string; subject: string; html: string }) => {
    emails.push(opts);
    return emailAccepted;
  },
}));

import {
  SIGNER_ALREADY_SIGNED,
  SIGNER_REQUEST_NOT_FOUND,
  SIGNER_REQUEST_UNREADABLE,
  SIGNER_RESEND_NOT_SENT,
  SIGNER_REVOKED_MESSAGE,
  SIGNER_REVOKE_NOT_SAVED,
  SIGNER_SIGNED_DURING_RESEND,
  SIGNER_SIGNED_DURING_REVOKE,
  matchedRowCount,
  signerRequestLookup,
  signerWriteMiss,
} from "@/lib/signer-invitation";
import { resendApplicationSigner, revokeApplicationSigner } from "@/app/(portal)/account/forms/actions";

// ── harness ────────────────────────────────────────────────────────────────

const PG_MESSAGE = 'canceling statement due to statement timeout';
const dbError = () => ({ code: "57014", message: PG_MESSAGE, details: null, hint: null });

/** The signer row as the ownership read returns it. Invented people only. */
const SIGNER_ROW = {
  id: REQUEST_ID,
  status: "invited",
  signer_name: "Dana Okonkwo",
  signer_email: "dana.okonkwo@example.invalid",
  signer_role: "Clinical Supervisor",
};

/**
 * A fake whose signer-table answers are ordered the way the actions ask for
 * them: the ownership read first, then the write, then the re-read that
 * explains a zero-row write.
 *
 * `write` defaults to ONE affected row — `{ data: [{ id }] }`, the shape a
 * PostgREST `.select("id")` returns for a write that landed. The shared fake's
 * own default is `{ data: null }`, which IS the matched-nothing shape, so a
 * write that is meant to have gone through must say so here.
 */
function signerClient(opts: { read?: QueryResult; write?: QueryResult; recheck?: QueryResult } = {}): FakeClient {
  let selects = 0;
  return makeClient({ id: MEMBER_ID }, (table: string, op: Op) => {
    if (table !== TABLE) return { data: [] };
    if (op === "update") return opts.write ?? { data: [{ id: REQUEST_ID }] };
    if (op === "select") {
      selects += 1;
      if (selects === 1) return opts.read ?? { data: SIGNER_ROW };
      return opts.recheck ?? { data: null };
    }
    return { data: [] };
  });
}

function logged(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return lines;
}

/** The filters one recorded call applied, as `[["col", value], …]`. */
function filtersOf(call: { filters: Array<{ col: string; val: unknown }> }) {
  return call.filters.map((filter) => [filter.col, filter.val]);
}

beforeEach(() => {
  active = signerClient();
  emails.length = 0;
  emailAccepted = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. The decisions, as pure functions.
// ═══════════════════════════════════════════════════════════════════════════

describe("signerRequestLookup", () => {
  it("separates a read that failed from an invitation that is not on the account", () => {
    const unreadable = signerRequestLookup({ readFailed: true, request: null });
    const missing = signerRequestLookup({ readFailed: false, request: null });
    expect(unreadable.kind).toBe("unreadable");
    expect(missing.kind).toBe("missing");
    expect(unreadable.kind !== "ok" && unreadable.error).not.toBe(missing.kind !== "ok" && missing.error);
  });

  it("a failed read wins even when a row came back with it", () => {
    // "We could not ask" must never be reported as a fact about the row.
    expect(signerRequestLookup({ readFailed: true, request: SIGNER_ROW }).kind).toBe("unreadable");
  });

  it("refuses a signed request before anything else may touch it", () => {
    const lookup = signerRequestLookup({ readFailed: false, request: { status: "signed" } });
    expect(lookup.kind).toBe("signed");
    expect(lookup.kind !== "ok" && lookup.error).toBe(SIGNER_ALREADY_SIGNED);
  });

  it("carries the row back on the happy path, with its status", () => {
    const lookup = signerRequestLookup({ readFailed: false, request: SIGNER_ROW });
    expect(lookup).toEqual({ kind: "ok", status: "invited", request: SIGNER_ROW });
  });
});

describe("matchedRowCount", () => {
  it("counts both zero-row shapes as zero", () => {
    // `.select("id")` resolves { data: [] }; `.maybeSingle()` resolves
    // { data: null }. `[]` is truthy, so `!data` would pass it as a success.
    expect(matchedRowCount([])).toBe(0);
    expect(matchedRowCount(null)).toBe(0);
    expect(matchedRowCount(undefined)).toBe(0);
  });

  it("counts a returned row as one", () => {
    expect(matchedRowCount([{ id: REQUEST_ID }])).toBe(1);
    expect(matchedRowCount({ id: REQUEST_ID })).toBe(1);
  });
});

describe("signerWriteMiss", () => {
  it("calls a miss expected only when the re-read shows the signer signed", () => {
    const signed = signerWriteMiss({ action: "resend", recheckFailed: false, status: "signed" });
    expect(signed).toEqual({ expected: true, error: SIGNER_SIGNED_DURING_RESEND });
  });

  it("calls every other miss a fault, including one it could not explain", () => {
    expect(signerWriteMiss({ action: "resend", recheckFailed: false, status: "invited" }).expected).toBe(false);
    expect(signerWriteMiss({ action: "resend", recheckFailed: false, status: null }).expected).toBe(false);
    // A re-read that failed cannot license the reassuring sentence.
    expect(signerWriteMiss({ action: "resend", recheckFailed: true, status: "signed" }).expected).toBe(false);
  });

  it("says the right thing for each action", () => {
    expect(signerWriteMiss({ action: "revoke", recheckFailed: false, status: "signed" }).error).toBe(SIGNER_SIGNED_DURING_REVOKE);
    expect(signerWriteMiss({ action: "revoke", recheckFailed: true }).error).toBe(SIGNER_REVOKE_NOT_SAVED);
    expect(signerWriteMiss({ action: "resend", recheckFailed: true }).error).toBe(SIGNER_RESEND_NOT_SENT);
  });

  it("never tells a member a failed withdraw succeeded", () => {
    for (const status of ["invited", "opened", "revoked", null, undefined]) {
      const miss = signerWriteMiss({ action: "revoke", recheckFailed: false, status });
      expect(miss.error, String(status)).toMatch(/still live|signed section/i);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. Withdrawing an invitation.
// ═══════════════════════════════════════════════════════════════════════════

describe("revokeApplicationSigner", () => {
  it("says the invitation could not be looked up, not that it does not exist", async () => {
    active = signerClient({ read: { error: dbError() } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe(SIGNER_REQUEST_UNREADABLE);
    expect(!result.ok && result.error).not.toBe(SIGNER_REQUEST_NOT_FOUND);
  });

  it("writes nothing when the ownership read failed", async () => {
    active = signerClient({ read: { error: dbError() } });
    await revokeApplicationSigner(REQUEST_ID);
    expect(active.callsFor(TABLE, "update")).toHaveLength(0);
  });

  it("logs the real failure server-side", async () => {
    const lines = logged();
    active = signerClient({ read: { error: dbError() } });
    await revokeApplicationSigner(REQUEST_ID);
    expect(lines.join("\n")).toContain(PG_MESSAGE);
  });

  it("shows the member none of the database detail", async () => {
    active = signerClient({ read: { error: dbError() } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).not.toContain(PG_MESSAGE);
    expect(!result.ok && result.error).not.toContain("57014");
  });

  it("says plainly when the invitation is not on this account", async () => {
    active = signerClient({ read: { data: null } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_REQUEST_NOT_FOUND);
  });

  it("refuses to withdraw a section the signer has already submitted", async () => {
    active = signerClient({ read: { data: { ...SIGNER_ROW, status: "signed" } } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_ALREADY_SIGNED);
    expect(active.callsFor(TABLE, "update")).toHaveLength(0);
  });

  it("reports a failure when the withdraw matched no row", async () => {
    // Zero rows, no error — the defect shape. The re-read finds the row still
    // invited, so this is a fault, not a status transition.
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "invited" } } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe(SIGNER_REVOKE_NOT_SAVED);
  });

  it("logs a withdraw that matched no row, since nothing reported it", async () => {
    const lines = logged();
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "invited" } } });
    await revokeApplicationSigner(REQUEST_ID);
    expect(lines.join("\n")).toContain("matched no row");
  });

  it("scopes the withdraw to this member's own unsigned row", async () => {
    await revokeApplicationSigner(REQUEST_ID);
    const update = active.callsFor(TABLE, "update");
    expect(update).toHaveLength(1);
    expect(filtersOf(update[0])).toEqual([
      ["id", REQUEST_ID],
      ["member_id", MEMBER_ID],
      ["status", "signed"],
    ]);
  });

  it("withdraws by setting the status, and nothing else", async () => {
    await revokeApplicationSigner(REQUEST_ID);
    expect(active.callsFor(TABLE, "update")[0].payload).toEqual({ status: "revoked" });
  });

  it("tells the member when the signer signed mid-withdraw, as its own sentence", async () => {
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "signed" } } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_SIGNED_DURING_REVOKE);
  });

  it("does not log a mid-withdraw signature as a database fault", async () => {
    const lines = logged();
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "signed" } } });
    await revokeApplicationSigner(REQUEST_ID);
    expect(lines.join("\n")).not.toContain("matched no row");
  });

  it("confirms the withdraw only when a row came back", async () => {
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(result).toEqual({ ok: true, id: REQUEST_ID, message: SIGNER_REVOKED_MESSAGE });
  });

  it("stays idempotent on an already-withdrawn invitation, writing nothing", async () => {
    // Nothing to write, so there is no row count to read and no failure to
    // manufacture: pressing Withdraw twice must not report an error.
    active = signerClient({ read: { data: { ...SIGNER_ROW, status: "revoked" } }, write: { data: [] } });
    const result = await revokeApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(true);
    expect(active.callsFor(TABLE, "update")).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Re-sending an invitation: no email for a write that did not land.
// ═══════════════════════════════════════════════════════════════════════════

describe("resendApplicationSigner", () => {
  it("says the invitation could not be looked up, not that it does not exist", async () => {
    active = signerClient({ read: { error: dbError() } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_REQUEST_UNREADABLE);
  });

  it("mints and emails nothing when the ownership read failed", async () => {
    active = signerClient({ read: { error: dbError() } });
    await resendApplicationSigner(REQUEST_ID);
    expect(active.callsFor(TABLE, "update")).toHaveLength(0);
    expect(emails).toHaveLength(0);
  });

  it("says plainly when the invitation is not on this account", async () => {
    active = signerClient({ read: { data: null } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_REQUEST_NOT_FOUND);
    expect(emails).toHaveLength(0);
  });

  it("refuses to reset a signed request back to invited", async () => {
    active = signerClient({ read: { data: { ...SIGNER_ROW, status: "signed" } } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_ALREADY_SIGNED);
    expect(active.callsFor(TABLE, "update")).toHaveLength(0);
  });

  it("sends NO email when the new token_hash matched no row", async () => {
    // The whole chunk: the link in that email can only ever validate against
    // the token_hash this update was supposed to store.
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "invited" } } });
    await resendApplicationSigner(REQUEST_ID);
    expect(emails).toHaveLength(0);
  });

  it("reports the failure when the new token_hash matched no row", async () => {
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "invited" } } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe(SIGNER_RESEND_NOT_SENT);
  });

  it("hands back no share link when the new token_hash matched no row", async () => {
    // A copyable link would be exactly as dead as the email would have been.
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "invited" } } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect("shareUrl" in result).toBe(false);
  });

  it("sends no email when the update itself errored", async () => {
    active = signerClient({ write: { error: dbError() } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(emails).toHaveLength(0);
    expect(!result.ok && result.error).toBe(SIGNER_RESEND_NOT_SENT);
  });

  it("tells the member when the signer signed mid-resend, as its own sentence", async () => {
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "signed" } } });
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(!result.ok && result.error).toBe(SIGNER_SIGNED_DURING_RESEND);
  });

  it("sends no email when the signer signed mid-resend", async () => {
    active = signerClient({ write: { data: [] }, recheck: { data: { status: "signed" } } });
    await resendApplicationSigner(REQUEST_ID);
    expect(emails).toHaveLength(0);
  });

  it("scopes the re-send to this member's own unsigned row", async () => {
    await resendApplicationSigner(REQUEST_ID);
    const update = active.callsFor(TABLE, "update");
    expect(update).toHaveLength(1);
    expect(filtersOf(update[0])).toEqual([
      ["id", REQUEST_ID],
      ["member_id", MEMBER_ID],
      ["status", "signed"],
    ]);
  });

  it("emails exactly one invitation when the row came back", async () => {
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(true);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe(SIGNER_ROW.signer_email);
  });

  it("emails a link whose hash is the one the update stored", async () => {
    // The proof that nothing is sent for a hash that did not land: the token in
    // the email hashes to the token_hash in the write that was confirmed.
    await resendApplicationSigner(REQUEST_ID);
    const token = /\/sign\/application\/([A-Za-z0-9_-]+)"/.exec(emails[0].html)?.[1];
    expect(token).toBeTruthy();
    const stored = active.callsFor(TABLE, "update")[0].payload as { token_hash: string };
    expect(createHash("sha256").update(String(token)).digest("hex")).toBe(stored.token_hash);
  });

  it("resets the invitation's own fields, and only on confirmation", async () => {
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(true);
    const payload = active.callsFor(TABLE, "update")[0].payload as Record<string, unknown>;
    expect(payload.status).toBe("invited");
    expect(payload.opened_at).toBeNull();
    expect(new Date(String(payload.expires_at)).getTime()).toBeGreaterThan(Date.now());
  });

  it("offers the copyable link when the row landed but the email did not go", async () => {
    emailAccepted = false;
    const result = await resendApplicationSigner(REQUEST_ID);
    expect(result.ok).toBe(true);
    expect(result.ok && result.shareUrl).toContain("/sign/application/");
    expect(result.ok && result.message).toMatch(/copy the secure link/i);
  });

  it("scopes every statement it makes to the signed-in member", async () => {
    // Ownership is a filter on the read, on the write, and on the re-read.
    await resendApplicationSigner(REQUEST_ID);
    for (const call of active.callsFor(TABLE)) {
      expect(filtersOf(call)).toContainEqual(["member_id", MEMBER_ID]);
      expect(filtersOf(call)).not.toContainEqual(["member_id", OTHER_MEMBER_ID]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The order of the two statements, in the source itself.
// ═══════════════════════════════════════════════════════════════════════════

describe("the re-send source", () => {
  const source = readFileSync(path.join(process.cwd(), "src/app/(portal)/account/forms/actions.ts"), "utf8");
  const resend = source.slice(source.indexOf("export async function resendApplicationSigner"));

  it("checks the affected row count before it reaches sendEmail", () => {
    const check = resend.indexOf("matchedRowCount");
    const send = resend.indexOf("sendEmail");
    expect(check).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(check);
  });
});
