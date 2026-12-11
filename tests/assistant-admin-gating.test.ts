import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Tests for the per-write admin re-check in src/lib/assistant/admin-tools.ts.
 *
 * Every WRITE executor (approve_account, reject_account, approve_ceu, …) calls
 * assertAdmin() first: it re-reads auth.getUser() + the caller's profile on the
 * RLS-scoped cookie client and throws "Forbidden — admin role required." unless
 * portal_role is admin/superadmin. This guards against a privilege change
 * mid-conversation even though the route already gated read access.
 *
 * We supply fake `sb` (cookie) and `admin` (service-role) clients directly to
 * getAdminExecutors — no network. @/lib/supabase/server is mocked only to keep
 * the transitive import (decideVerification) inert.
 */

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => ({}),
  createSupabaseAdminClient: () => ({}),
}));

// Every write hands off to the server action the staff screens use; those are
// mocked here so we can assert what the assistant asks of them.
const actions = vi.hoisted(() => ({
  approveMemberAccount: vi.fn(),
  rejectMemberAccount: vi.fn(),
  reviewSubmission: vi.fn(),
  issueCertification: vi.fn(),
  sendMemberMessage: vi.fn(),
  createMemberInvoice: vi.fn(),
  decideVerification: vi.fn(),
  getAdminAnalytics: vi.fn(),
}));
vi.mock("@/app/(admin)/admin/members/actions", () => ({
  approveMemberAccount: actions.approveMemberAccount,
  rejectMemberAccount: actions.rejectMemberAccount,
}));
vi.mock("@/app/(admin)/admin/documents/review-submission", () => ({ reviewSubmission: actions.reviewSubmission }));
vi.mock("@/app/(admin)/admin/members/[id]/cert-actions", () => ({ issueCertification: actions.issueCertification }));
vi.mock("@/app/(admin)/admin/members/[id]/cockpit-actions", () => ({ sendMemberMessage: actions.sendMemberMessage }));
vi.mock("@/app/(admin)/admin/members/[id]/billing-actions", () => ({ createMemberInvoice: actions.createMemberInvoice }));
vi.mock("@/app/(admin)/admin/requests/decide-verification", () => ({ decideVerification: actions.decideVerification }));
vi.mock("@/lib/admin-analytics", () => ({ getAdminAnalytics: actions.getAdminAnalytics }));

import { getAdminExecutors } from "@/lib/assistant/admin-tools";

interface FakeOpts {
  /** The user returned by sb.auth.getUser(); null = not signed in. */
  user: { id: string } | null;
  /** portal_role returned by the profiles lookup. */
  role: string | null;
  /** Rows returned when a read chain is awaited (list reads). */
  rows?: Record<string, unknown[]>;
  /** Row returned by maybeSingle() on a table other than the role lookup. */
  single?: Record<string, unknown>;
}

/** A chainable fake Supabase client whose terminal calls resolve to {data,error}. */
function makeSb(opts: FakeOpts) {
  // Records every write so we can assert a forbidden caller never wrote.
  const writes: Array<{ table: string; op: string }> = [];

  const client = {
    writes,
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: opts.user } }),
    },
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        select: vi.fn(self),
        eq: vi.fn(self),
        in: vi.fn(self),
        not: vi.fn(self),
        gte: vi.fn(self),
        lte: vi.fn(self),
        order: vi.fn(self),
        or: vi.fn(self),
        limit: vi.fn(self),
        maybeSingle: vi
          .fn()
          .mockResolvedValue({ data: opts.single ?? { portal_role: opts.role }, error: null }),
        then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
          resolve({ data: opts.rows?.[table] ?? [], error: null }),
        update: vi.fn((..._a: unknown[]) => {
          writes.push({ table, op: "update" });
          return chain;
        }),
        insert: vi.fn((..._a: unknown[]) => {
          writes.push({ table, op: "insert" });
          return Promise.resolve({ data: null, error: null });
        }),
      });
      (client.chains[table] ??= []).push(chain);
      return chain;
    }),
    chains: {} as Record<string, Record<string, ReturnType<typeof vi.fn>>[]>,
  };
  return client;
}

function makeAdminClient() {
  // Service-role client. Query builders are both chainable AND awaitable: each
  // method returns a thenable chain that resolves to {data,error}, so single or
  // multi-.eq() update chains and plain inserts all work.
  return {
    from: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        update: vi.fn(self),
        eq: vi.fn(self),
        insert: vi.fn(self),
        // Makes the chain awaitable wherever a terminal call is awaited.
        then: (resolve: (v: { data: null; error: null }) => unknown) =>
          resolve({ data: null, error: null }),
      });
      return chain;
    }),
  };
}

function executorsFor(opts: FakeOpts) {
  const sb = makeSb(opts);
  const admin = makeAdminClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exec = getAdminExecutors({ sb: sb as any, admin: admin as any, uid: "admin-uid" });
  return { exec, sb, admin };
}

// The write tools that must be admin-gated.
const WRITE_TOOLS = [
  "get_analytics_trends",
  "decide_verification",
  "approve_account",
  "reject_account",
  "approve_ceu",
  "reject_ceu",
  "issue_certification",
  "send_message_to_member",
  "create_invoice",
];

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(actions)) fn.mockResolvedValue({ ok: true });
  actions.createMemberInvoice.mockResolvedValue({ ok: true, invoiceId: "inv-1", invoiceNumber: "INV-2026-0042" });
});

const UUID = "11111111-1111-4111-8111-111111111111";

describe("admin write executors — per-write role re-check", () => {
  it.each(WRITE_TOOLS)("%s throws Forbidden when session role is member", async (tool) => {
    const { exec, sb } = executorsFor({ user: { id: "u1" }, role: "member" });
    await expect(exec[tool]({})).rejects.toThrow(/Forbidden/);
    // No write ever reached the service-role client / cookie client, and no
    // staff action (or service-role read) was started.
    expect(sb.writes).toHaveLength(0);
    for (const fn of Object.values(actions)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(WRITE_TOOLS)("%s throws when there is no session", async (tool) => {
    const { exec } = executorsFor({ user: null, role: null });
    await expect(exec[tool]({})).rejects.toThrow(/Not signed in/);
  });

  it("a missing profile (null role) is treated as non-admin and forbidden", async () => {
    const { exec } = executorsFor({ user: { id: "u1" }, role: null });
    await expect(exec.approve_account({ member_id: "m1" })).rejects.toThrow(/Forbidden/);
  });

  it("approve_account proceeds past the gate for an admin role", async () => {
    const { exec, admin } = executorsFor({ user: { id: "a1" }, role: "admin" });
    const out = await exec.approve_account({ member_id: "m1" });
    expect(out).toMatch(/approved/i);
    // It hands off to the staff action — pending accounts only — and never
    // writes with the service-role client itself.
    expect(actions.approveMemberAccount).toHaveBeenCalledWith("m1", { expectStatus: "pending" });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("approve_account proceeds for a superadmin role", async () => {
    const { exec } = executorsFor({ user: { id: "s1" }, role: "superadmin" });
    const out = await exec.approve_account({ member_id: "m1" });
    expect(out).toMatch(/approved/i);
  });

  it("an admin-gated write still validates its own arguments after the gate", async () => {
    const { exec } = executorsFor({ user: { id: "a1" }, role: "admin" });
    // Passes the admin gate but missing member_id → argument error, not Forbidden.
    await expect(exec.approve_account({})).rejects.toThrow(/member_id is required/);
  });
});

describe("admin read executors — no role re-check required", () => {
  it("find_member validates input without an admin re-check", async () => {
    const { exec, sb } = executorsFor({ user: { id: "a1" }, role: "admin" });
    await expect(exec.find_member({ query: "" })).rejects.toThrow(/query is required/);
    // find_member never calls auth.getUser (no per-write re-check on reads).
    expect(sb.auth.getUser).not.toHaveBeenCalled();
  });
});

describe("admin write executors — hand off to the staff-screen actions", () => {
  const asAdmin = () => executorsFor({ user: { id: "a1" }, role: "admin" });

  it("no write tool touches the database directly", async () => {
    const { exec, sb, admin } = asAdmin();
    await exec.approve_account({ member_id: "m1" });
    await exec.reject_account({ member_id: "m1", reason: "Missing ID" });
    await exec.approve_ceu({ id: UUID });
    await exec.reject_ceu({ id: UUID, reason: "No certificate" });
    await exec.issue_certification({ member_id: "m1", type: "CAC", number: "A-1", expires: "2028-01-01" });
    await exec.send_message_to_member({ member_id: "m1", subject: "Hi", body: "Body" });
    await exec.create_invoice({ member_id: "m1", description: "Renewal", amount_cents: 15000 });
    await exec.decide_verification({ id: UUID, decision: "verified" });
    expect(admin.from).not.toHaveBeenCalled();
    expect(sb.writes).toHaveLength(0);

    expect(actions.rejectMemberAccount).toHaveBeenCalledWith("m1", "Missing ID");
    expect(actions.reviewSubmission).toHaveBeenCalledWith("ceu_records", UUID, "approved", "pending");
    expect(actions.reviewSubmission).toHaveBeenCalledWith("ceu_records", UUID, "rejected", "pending", "No certificate");
    expect(actions.issueCertification).toHaveBeenCalledWith("m1", {
      credential: "CAC",
      certNumber: "A-1",
      icRcLevel: null,
      issuedDate: null,
      expirationDate: "2028-01-01",
    });
    expect(actions.sendMemberMessage).toHaveBeenCalledWith("m1", "Hi", "Body");
    // The action takes dollars; the tool takes cents.
    expect(actions.createMemberInvoice).toHaveBeenCalledWith("m1", { description: "Renewal", amount: 150 });
    expect(actions.decideVerification).toHaveBeenCalledWith(UUID, "verified");
  });

  it("create_invoice reports the database-assigned invoice number", async () => {
    const { exec } = asAdmin();
    expect(await exec.create_invoice({ member_id: "m1", description: "Renewal", amount_cents: 15000 })).toBe(
      "Created invoice INV-2026-0042 for $150.00.",
    );
  });

  it.each([
    ["approve_account", "approveMemberAccount", { member_id: "m1" }, { ok: false, error: "already_decided", message: "Someone already decided this account." }, /already decided/],
    ["approve_account", "approveMemberAccount", { member_id: "m1" }, { ok: false, error: "staff_account_protected", message: "This is a staff account." }, /staff account/],
    ["reject_account", "rejectMemberAccount", { member_id: "m1", reason: "x" }, { ok: false, error: "already_decided" }, /already decided/],
    ["approve_ceu", "reviewSubmission", { id: UUID }, { ok: false, error: "stale", message: "This record was already reviewed." }, /already reviewed/],
    ["issue_certification", "issueCertification", { member_id: "m1", type: "CAC" }, { ok: false, error: "duplicate_cert_number", message: "A CAC certification with number A-1 already exists." }, /already exists/],
    ["send_message_to_member", "sendMemberMessage", { member_id: "m1", subject: "s", body: "b" }, { ok: false, error: "too_long" }, /too long/],
    ["create_invoice", "createMemberInvoice", { member_id: "m1", description: "d", amount_cents: 100 }, { ok: false, error: "not_found", message: "That member no longer exists." }, /no longer exists/],
  ] as const)("%s surfaces the staff action's refusal (%s)", async (tool, action, input, refusal, expected) => {
    actions[action].mockResolvedValue(refusal);
    const { exec } = asAdmin();
    await expect(exec[tool]({ ...input })).rejects.toThrow(expected);
  });
});

describe("admin read executors — safe filters and readable output", () => {
  it("find_member strips filter syntax from the search text", async () => {
    const { exec, sb } = executorsFor({ user: { id: "a1" }, role: "admin" });
    await exec.find_member({ query: "smith,portal_role.eq.superadmin)%*" });
    const or = sb.chains.profiles[0].or;
    const filter = String(or.mock.calls[0][0]);
    expect(filter).toBe(
      "first_name.ilike.%smith portal_role.eq.superadmin%,last_name.ilike.%smith portal_role.eq.superadmin%,email.ilike.%smith portal_role.eq.superadmin%",
    );
    await expect(exec.find_member({ query: "(),%*" })).rejects.toThrow(/query is required/);
  });

  it("find_member keeps what a real name or email contains", async () => {
    const { exec, sb } = executorsFor({ user: { id: "a1" }, role: "admin" });
    await exec.find_member({ query: "jo_ann.o'neil+test@example.org" });
    expect(String(sb.chains.profiles[0].or.mock.calls[0][0])).toContain("email.ilike.%jo_ann.o'neil+test@example.org%");
  });

  it("get_member_overview hides identifiers and returns readable statuses", async () => {
    const { exec } = executorsFor({
      user: { id: "a1" },
      role: "admin",
      single: { id: "m1", first_name: "Ann", account_status: "deactivated", ssn_last4: "1234", stripe_customer_id: "cus_1" },
      rows: {
        invoices: [
          { invoice_number: "INV-1", status: "partially_refunded" },
          { invoice_number: "INV-2", status: "disputed" },
          { invoice_number: "INV-3", status: "dispute_lost" },
          { invoice_number: "INV-4", status: "paid" },
        ],
        documents: [{ id: "d1", status: "under_review" }],
      },
    });
    const out = JSON.parse(await exec.get_member_overview({ member_id: "m1" }));
    expect(out.profile).toEqual({ id: "m1", first_name: "Ann", account_status: "deactivated" });
    expect(JSON.stringify(out)).not.toMatch(/1234|cus_1/);
    expect(out.invoices.map((i: { status: string }) => i.status)).toEqual([
      "Partially refunded",
      "In dispute",
      "Dispute lost",
      "Paid",
    ]);
    expect(out.documents[0].status).toBe("under review");
  });
});
