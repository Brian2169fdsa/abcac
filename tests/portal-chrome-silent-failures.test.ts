// ABCAC — the PORTAL CHROME never tells a member something false about their
// own account, and the data-export control never saves a refusal as data.
//
// ── The class of defect ─────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query: it hands back `{ data: null, error }`
// and throws nothing. So `const { data: profile } = await supabase.from(...)`
// discards the failure completely, and an enclosing try/catch never sees it —
// the `catch` in src/app/(portal)/layout.tsx was dead code for exactly this.
// PR #206 closed 19 page-level instances. The layout was not one of them, and
// it is the component EVERY member page renders inside:
//
//   * a failed profile read made `profile` null;
//   * `accountApprovalState(null, …)` applied its `?? "approved"` default —
//     which is correct for a real row whose account_status column is empty
//     legacy data, and a lie about a read that never came back;
//   * so `restricted` was false and `approval` was null, and a member whose
//     registration was PENDING, REJECTED or ON HOLD was shown the complete
//     sidebar and no status banner at all. The one piece of chrome that tells
//     them where their registration stands disappeared precisely when the
//     portal could not answer, and every link in that sidebar was one the
//     middleware gate would bounce them out of.
//
// And /account/profile offered "Download my data (JSON)" as a plain
// `<a download>`. PR #206 made /api/account/export answer 503 — no member
// data, a filename carrying UNAVAILABLE — rather than export a hole as `[]`,
// but a browser saves whatever an anchor is pointed at: the member was handed
// a .json file that looks like the export of their ABCAC record, is really the
// refusal, and is the one file they forward to an employer or another board.
//
// ── What this file proves ──────────────────────────────────────────────────
//   1. "the row says nothing" and "the read said nothing" reach different
//      member-facing outcomes, and neither is "approved" by accident.
//   2. An unreadable profile keeps navigation OPEN (a transient read error must
//      not shut an approved member out of their own portal) and says plainly
//      that the status could not be loaded.
//   3. A readable profile is unaffected — pending still restricts, rejected
//      still asks for changes, a legacy null column still reads as approved.
//   4. The benign chrome reads (message badge, bell) stop claiming a zero they
//      did not read, without inventing alarming chrome.
//   5. No Postgres text reaches the chrome.
//   6. The export control saves a file ONLY for a response that carries one.
//
// There is no jsdom and no react-testing-library here (project rule): the
// layout is an async server component, so it is invoked as the plain function
// it is and the element it RETURNS is inspected — the same harness as
// tests/member-silent-failures.test.ts.
//
// Every id, name and row below is synthetic. No real member data appears.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** The signed-in member for every layout test. Synthetic; no real member id. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000007";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import PortalLayout from "@/app/(portal)/layout";
import {
  accountApprovalState,
  approvalRestrictsNavigation,
  describeAccountApproval,
} from "@/lib/account-approval";
import {
  describeExportResponse,
  exportFilename,
  performExportDownload,
  EXPORT_ERROR_MESSAGE,
  EXPORT_FALLBACK_FILENAME,
  EXPORT_SIGNED_OUT_MESSAGE,
  EXPORT_UNAVAILABLE_CODE,
  EXPORT_UNAVAILABLE_MESSAGE,
} from "@/lib/account-export";

// ── The sentinel ───────────────────────────────────────────────────────────
// A real PostgREST failure shape. Its `message` is the string that must never
// reach a member, distinctive enough that finding it in the chrome can only
// mean a leak.
const PG_MESSAGE = 'relation "profiles" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select account_status from profiles",
  hint: null,
});

/** Words only a database writes. */
const DB_WORDS = /relation "|does not exist|constraint|PGRST|42P01|Failing statement|account_status/i;

// ── Harness ────────────────────────────────────────────────────────────────

/** Every string the returned element tree would print. */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined || given.count !== undefined) {
      return given;
    }
    return { data: [] };
  });
}

/** The props the layout hands the portal shell, plus everything it would print. */
interface Chrome {
  memberName: string;
  messageCount: number;
  isAdmin: boolean;
  restricted: boolean;
  approval: { state: string; label: string; headline: string; detail: string } | null;
  notificationCount: number;
  notifications: unknown[];
  notificationsUnavailable: boolean;
  printed: string;
}

async function chrome(c: FakeClient): Promise<Chrome> {
  active = c;
  const element = (await PortalLayout({ children: null })) as { props: Record<string, unknown> };
  return {
    ...(element.props as unknown as Omit<Chrome, "printed">),
    printed: printedStrings(element).join("\u0000"),
  };
}

/** A profile row as the layout selects it. Synthetic. */
const profileRow = (over: Record<string, unknown> = {}) => ({
  first_name: "Test",
  last_name: "Member",
  portal_role: "member",
  account_status: "approved",
  account_submitted_at: null,
  account_review_notes: null,
  ...over,
});

const withProfile = (row: unknown) => client((t) => (t === "profiles" ? { data: row } : {}));

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE RULE. A row that says nothing is not a read that said nothing.
// ═══════════════════════════════════════════════════════════════════════════

describe("accountApprovalState — the two cases stay distinguishable", () => {
  const on = { approvalRequired: true };

  it("still reads an existing row with an empty status as approved (legacy data)", () => {
    // Not a bug to fix: a null account_status on a real profile predates
    // migration 021 and those accounts are open. The caller is what had to
    // change — it could not tell this case from a failed read.
    expect(accountApprovalState({ account_status: null }, on)).toBe("approved");
    expect(accountApprovalState({}, on)).toBe("approved");
    expect(accountApprovalState(null, on)).toBe("approved");
  });

  it("answers `unknown` — not `approved` — when the caller says the read failed", () => {
    expect(accountApprovalState(null, { ...on, profileReadFailed: true })).toBe("unknown");
    // Even with a row in hand, a failed read is a failed read.
    expect(accountApprovalState(profileRow(), { ...on, profileReadFailed: true })).toBe("unknown");
  });

  it("has nothing to say when the approval gate is off, read or no read", () => {
    expect(
      accountApprovalState(null, { approvalRequired: false, profileReadFailed: true }),
    ).toBe("approved");
  });

  it("keeps navigation open for `unknown` and closed for every real restriction", () => {
    expect(approvalRestrictsNavigation("unknown")).toBe(false);
    expect(approvalRestrictsNavigation("approved")).toBe(false);
    for (const state of ["registration_incomplete", "under_review", "changes_requested", "on_hold"] as const) {
      expect(approvalRestrictsNavigation(state)).toBe(true);
    }
  });
});

describe("describeAccountApproval('unknown') — what the member reads", () => {
  const notice = describeAccountApproval("unknown")!;

  it("says the status could not be checked, and claims nothing about it", () => {
    expect(notice.state).toBe("unknown");
    const copy = `${notice.headline} ${notice.detail}`;
    expect(copy).toMatch(/could not check your account status/i);
    expect(copy).toMatch(/nothing on your account has changed/i);
    // Must not borrow any of the real states' wording.
    expect(copy).not.toMatch(/awaiting|approved|rejected|under review|needs changes/i);
  });

  it("points the member at ABCAC rather than at a dead end", () => {
    expect(notice.actionHref).toBe("/contact");
    expect(notice.actionLabel).toBeTruthy();
  });

  it("is not alarming, and never shows a database word or a status value", () => {
    expect(notice.tone).toBe("info");
    expect(`${notice.headline} ${notice.detail} ${notice.label}`).not.toMatch(DB_WORDS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE LAYOUT. Every portal page renders inside it.
// ═══════════════════════════════════════════════════════════════════════════

describe("the portal shell when the profile read FAILS", () => {
  const failing = () => client((t) => (t === "profiles" ? { error: dbError() } : {}));

  it("does not present the account as approved", async () => {
    const c = await chrome(failing());
    expect(c.approval).not.toBeNull();
    expect(c.approval?.state).toBe("unknown");
  });

  it("prints the could-not-check sentence, and none of the status copy it is not entitled to", async () => {
    const c = await chrome(failing());
    expect(c.printed).toMatch(/could not check your account status/i);
    expect(c.printed).not.toMatch(/awaiting ABCAC approval/i);
    expect(c.printed).not.toMatch(/Finish your registration/i);
    expect(c.printed).not.toMatch(/needs changes before approval/i);
  });

  it("keeps the member's navigation available", async () => {
    // The opposite guess is its own harm: an approved member locked out of
    // their own portal by a transient read error. The middleware gate is what
    // enforces the restriction, and it re-reads the row next request.
    expect((await chrome(failing())).restricted).toBe(false);
  });

  it("hides the admin shortcuts rather than offering a role it could not read", async () => {
    expect((await chrome(failing())).isAdmin).toBe(false);
  });

  it("leaks no Postgres text into the chrome", async () => {
    const c = await chrome(failing());
    expect(c.printed).not.toContain(PG_MESSAGE);
    expect(c.printed).not.toMatch(DB_WORDS);
  });

  it("falls back to the neutral name, which asserts nothing", async () => {
    expect((await chrome(failing())).memberName).toBe("Member");
  });
});

describe("the portal shell when the profile read SUCCEEDS", () => {
  it("shows an approved account the full portal and no banner", async () => {
    const c = await chrome(withProfile(profileRow()));
    expect(c.approval).toBeNull();
    expect(c.restricted).toBe(false);
    expect(c.memberName).toBe("Test Member");
  });

  it("still reads a legacy row with an empty status as approved", async () => {
    const c = await chrome(withProfile(profileRow({ account_status: null })));
    expect(c.approval).toBeNull();
    expect(c.restricted).toBe(false);
  });

  it("still restricts a submitted pending account and says it is under review", async () => {
    const c = await chrome(
      withProfile(
        profileRow({ account_status: "pending", account_submitted_at: "2026-11-02T18:00:00Z" }),
      ),
    );
    expect(c.approval?.state).toBe("under_review");
    expect(c.restricted).toBe(true);
    expect(c.printed).toMatch(/awaiting ABCAC approval/i);
    expect(c.printed).not.toMatch(/could not check your account status/i);
  });

  it("still restricts a rejected account and asks for changes", async () => {
    const c = await chrome(withProfile(profileRow({ account_status: "rejected" })));
    expect(c.approval?.state).toBe("changes_requested");
    expect(c.restricted).toBe(true);
  });

  it("still treats an unexpected status as on hold", async () => {
    const c = await chrome(withProfile(profileRow({ account_status: "suspended" })));
    expect(c.approval?.state).toBe("on_hold");
    expect(c.restricted).toBe(true);
  });
});

describe("the benign chrome reads — handled, and not dressed up as alarms", () => {
  it("passes a message count it actually read", async () => {
    const c = await chrome(client((t) => (t === "messages" ? { count: 3 } : {})));
    expect(c.messageCount).toBe(3);
  });

  it("shows no message badge when that count could not be read, and claims nothing else", async () => {
    // The count arrives BESIDE the error here on purpose: a number that came
    // back with a failure is not a number of unread messages, and the badge
    // must not print it.
    const c = await chrome(
      client((t) =>
        t === "messages"
          ? { count: 7, error: dbError() }
          : t === "profiles"
            ? { data: profileRow() }
            : {},
      ),
    );
    expect(c.messageCount).toBe(0);
    // A failed message count is not a statement about the account.
    expect(c.approval).toBeNull();
    expect(c.printed).not.toMatch(DB_WORDS);
  });

  it("tells the bell when the notifications read failed, so it cannot say 'all caught up'", async () => {
    const c = await chrome(client((t) => (t === "notifications" ? { error: dbError() } : {})));
    expect(c.notificationsUnavailable).toBe(true);
    expect(c.notificationCount).toBe(0);
    expect(c.notifications).toEqual([]);
    expect(c.printed).not.toMatch(DB_WORDS);
  });

  it("does not claim a failure when the member genuinely has no notifications", async () => {
    const c = await chrome(client());
    expect(c.notificationsUnavailable).toBe(false);
    expect(c.notifications).toEqual([]);
  });

  it("passes the unread notification count through when it reads", async () => {
    const c = await chrome(client((t) => (t === "notifications" ? { data: [], count: 4 } : {})));
    expect(c.notificationCount).toBe(4);
    expect(c.notificationsUnavailable).toBe(false);
  });
});

describe("the chrome's own source", () => {
  const layout = blankComments(read(path.join("src", "app", "(portal)", "layout.tsx")));

  it("binds the error on the profile read instead of discarding it", () => {
    expect(layout).toMatch(/data:\s*profile,\s*error:\s*profileError/);
    expect(layout).toContain("profileReadFailed");
  });

  it("routes its failures through the member-safe helper", () => {
    expect(layout).toContain('"@/lib/member-safe-error"');
    expect(layout).toContain("logAndMask");
  });

  it("uses the {rows,failed} notification readers rather than a third variant", () => {
    expect(layout).toContain("readNotifications");
    expect(layout).toContain("readUnreadCount");
    expect(layout).not.toContain("fetchNotifications");
    expect(layout).not.toContain("fetchUnreadCount");
  });

  it("carries the notifications failure all the way to the bell", () => {
    for (const file of ["portal-shell.tsx", "portal-topbar.tsx"]) {
      expect(read(path.join("src", "components", "portal", file))).toContain("notificationsUnavailable");
    }
    const bell = read(path.join("src", "components", "portal", "notification-bell.tsx"));
    expect(bell).toContain("unavailable");
    // The bell has the sentence for a failed read …
    expect(bell).toMatch(/notifications could not be loaded/i);
    // … and "all caught up" is now the ALTERNATIVE to it rather than the only
    // thing an empty list can mean.
    expect(bell).toMatch(/:\s*"You.{0,8}re all caught up/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE EXPORT CONTROL. A refusal is never saved as the member's data.
// ═══════════════════════════════════════════════════════════════════════════

const DISPOSITION_OK = 'attachment; filename="abcac-my-data-2026-12-12.json"';
const DISPOSITION_REFUSAL = 'attachment; filename="abcac-my-data-UNAVAILABLE-2026-12-12.json"';

describe("describeExportResponse — what may be written to disk", () => {
  it("refuses the 503 the route answers when a section could not be read", () => {
    const outcome = describeExportResponse(503, EXPORT_UNAVAILABLE_CODE, DISPOSITION_REFUSAL);
    expect(outcome.kind).toBe("refused");
    expect(outcome).toMatchObject({ message: EXPORT_UNAVAILABLE_MESSAGE });
  });

  it("refuses a 503 whose body could not be parsed at all", () => {
    expect(describeExportResponse(503, null, null).kind).toBe("refused");
  });

  it("refuses on the code alone, even if the status were rewritten in transit", () => {
    const outcome = describeExportResponse(200, EXPORT_UNAVAILABLE_CODE, DISPOSITION_REFUSAL);
    expect(outcome).toEqual({ kind: "refused", message: EXPORT_UNAVAILABLE_MESSAGE });
  });

  it("tells a signed-out member to sign in again", () => {
    expect(describeExportResponse(401, null, null)).toEqual({
      kind: "refused",
      message: EXPORT_SIGNED_OUT_MESSAGE,
    });
  });

  it("has copy for the other failures too", () => {
    expect(describeExportResponse(500, null, null)).toEqual({
      kind: "refused",
      message: EXPORT_ERROR_MESSAGE,
    });
  });

  it("saves a real export under the name the route gave it", () => {
    expect(describeExportResponse(200, null, DISPOSITION_OK)).toEqual({
      kind: "save",
      filename: "abcac-my-data-2026-12-12.json",
    });
  });

  it("never writes a file called UNAVAILABLE, and never a path", () => {
    expect(exportFilename(DISPOSITION_REFUSAL)).toBe(EXPORT_FALLBACK_FILENAME);
    expect(exportFilename(null)).toBe(EXPORT_FALLBACK_FILENAME);
    expect(exportFilename('attachment; filename="../../etc/passwd"')).toBe("....etcpasswd");
  });

  it("says nothing a database wrote, whatever the failure", () => {
    for (const status of [401, 403, 500, 502, 503]) {
      const outcome = describeExportResponse(status, null, null);
      expect(outcome.kind).toBe("refused");
      expect("message" in outcome ? outcome.message : "").not.toMatch(DB_WORDS);
    }
  });
});

describe("performExportDownload — the attempt, end to end", () => {
  const json = (status: number, body: unknown, disposition?: string) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        ...(disposition ? { "Content-Disposition": disposition } : {}),
      },
    });

  it("saves nothing when the route refuses, and hands back the plain sentence", async () => {
    const saved: string[] = [];
    const message = await performExportDownload({
      fetch: async () =>
        json(
          503,
          {
            error: EXPORT_UNAVAILABLE_CODE,
            message: EXPORT_UNAVAILABLE_MESSAGE,
            sections_unavailable: ["certifications"],
            exported_at: null,
          },
          DISPOSITION_REFUSAL,
        ),
      save: (_blob, filename) => saved.push(filename),
    });
    expect(saved).toEqual([]);
    expect(message).toBe(EXPORT_UNAVAILABLE_MESSAGE);
  });

  it("saves the file, and says nothing, when the route produced one", async () => {
    const saved: { filename: string; blob: Blob }[] = [];
    const message = await performExportDownload({
      fetch: async () => json(200, { exported_at: "2026-12-12T00:00:00Z", certifications: [] }, DISPOSITION_OK),
      save: (blob, filename) => {
        saved.push({ filename, blob });
      },
    });
    expect(message).toBeNull();
    expect(saved).toHaveLength(1);
    expect(saved[0].filename).toBe("abcac-my-data-2026-12-12.json");
    expect(JSON.parse(await saved[0].blob.text()).exported_at).toBe("2026-12-12T00:00:00Z");
  });

  it("saves nothing and says so when the request never arrives", async () => {
    const saved: string[] = [];
    const message = await performExportDownload({
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
      save: (_blob, filename) => saved.push(filename),
    });
    expect(saved).toEqual([]);
    expect(message).toBe(EXPORT_ERROR_MESSAGE);
    expect(message).not.toMatch(/Failed to fetch/);
  });
});

describe("the export control's own source", () => {
  // Comments blanked first: this file's own header quotes the `<a download>` it
  // replaced and the alert() rule it follows, and neither is code.
  const button = blankComments(read(path.join("src", "components", "account", "export-button.tsx")));

  it("is no longer an anchor the browser can save a refusal from", () => {
    expect(button).not.toMatch(/<a\b/);
    expect(button).not.toMatch(/href=\{?["']\/api\/account\/export/);
  });

  it("asks the route and decides, rather than handing the URL to the browser", () => {
    expect(button).toContain("performExportDownload");
    expect(button).toContain('fetch("/api/account/export"');
  });

  it("says it in the page, not in an alert the member cannot read again", () => {
    expect(button).not.toContain("alert(");
    expect(button).toContain('role="alert"');
  });

  it("keeps a pending state on the control", () => {
    expect(button).toContain("aria-busy");
    expect(button).toContain("disabled={pending}");
  });

  it("does not keep a second copy of the member-facing copy", () => {
    // The sentences live in @/lib/account-export; this file imports the one
    // function that chooses between them.
    expect(button).not.toContain("could not read every part");
    expect(button).toContain('from "@/lib/account-export"');
  });
});
