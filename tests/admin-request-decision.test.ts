// ABCAC — the request queues' denial reason, and what their audit row records.
//
// Two defects in src/components/admin/request-review-actions.tsx, both of them
// about information that goes somewhere permanent:
//
//  1. The denial reason for name_change_requests / reciprocity_requests is
//     EMAILED to the member and stored on the row. It was collected with
//     `window.prompt`, which a browser or embedded webview may suppress —
//     returning `null`, which the component coerced to "" and then to
//     `undefined`. The denial went out with no reason at all, and afterwards
//     was indistinguishable from a denial by a reviewer who chose to give none.
//
//  2. The fallback branch's admin_audit_log insert wrote `details: null` and
//     neither payload_before nor payload_after, while five other writers in
//     this repo fill both columns (migration 032_audit_log_automation_columns
//     .sql:19-20).
//
// These are source-level and unit tests: the control is a client component and
// the test environment is node (no jsdom, by project rule), so the parts worth
// pinning were lifted into src/lib/request-decision.ts and the rest is checked
// in the source, which is where all of it is visible.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DENIAL_NOTE_LABEL,
  DENIAL_REASON_MAX,
  REQUEST_SNAPSHOT_COLUMNS,
  denialNoteLine,
  normalizeDenialReason,
  readRequestRow,
  requestAuditPayloads,
} from "@/lib/request-decision";
import { REVOKE_REASON_MAX } from "@/lib/cert-revocation";
import { adminActionMessage, ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";
import { makeClient } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const CONTROL = "src/components/admin/request-review-actions.tsx";
const ACTION = "src/app/(admin)/admin/requests/decide-request.ts";

/**
 * The control with its comments blanked. The header prose names both defects
 * verbatim — "window.prompt", "details: null" — so a scan of the raw file
 * would find the bug in the explanation of the fix.
 */
const CONTROL_CODE = blankComments(read(CONTROL));

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. The reason is collected where it can be read back
// ---------------------------------------------------------------------------

describe("the denial reason is no longer collected in a browser dialog", () => {
  it("the control calls no window.prompt at all", () => {
    // The defect in one line: a suppressed dialog returns null, and null was
    // coerced into "no reason given" with nothing recording that it happened.
    expect(CONTROL_CODE).not.toMatch(/window\s*\.\s*prompt/);
  });

  it("collects it in a bounded textarea with a character count", () => {
    const source = read(CONTROL);
    expect(source).toContain("<textarea");
    expect(source).toContain("maxLength={DENIAL_REASON_MAX}");
    expect(source).toContain("of {DENIAL_REASON_MAX} characters");
  });

  it("shows the reviewer what the member will read before anything is sent", () => {
    const source = read(CONTROL);
    expect(source).toContain("What the member will read");
    expect(source).toContain("denialNoteLine(reason)");
    // And says so explicitly when there is no note, so sending without one is
    // a choice somebody made rather than an outcome nobody saw.
    expect(source).toContain("PREVIEW_NO_NOTE");
    expect(source).toContain("Deny with no reason");
  });

  it("opens a panel rather than deciding on the first click", () => {
    const source = read(CONTROL);
    expect(source).toContain("setDenying(true)");
    expect(source).toContain("Deny…");
  });
});

describe("DENIAL_REASON_MAX", () => {
  it("is the same bound as the other staff-written reason on a row", () => {
    expect(DENIAL_REASON_MAX).toBe(2000);
    expect(DENIAL_REASON_MAX).toBe(REVOKE_REASON_MAX);
  });
});

describe("normalizeDenialReason", () => {
  it("trims, and turns an empty or absent reason into null", () => {
    expect(normalizeDenialReason("  Missing the court order.  ")).toEqual({
      ok: true,
      reason: "Missing the court order.",
    });
    expect(normalizeDenialReason("   ")).toEqual({ ok: true, reason: null });
    expect(normalizeDenialReason("")).toEqual({ ok: true, reason: null });
    expect(normalizeDenialReason(null)).toEqual({ ok: true, reason: null });
    expect(normalizeDenialReason(undefined)).toEqual({ ok: true, reason: null });
  });

  it("accepts a reason exactly at the bound and refuses one past it", () => {
    expect(normalizeDenialReason("x".repeat(DENIAL_REASON_MAX))).toEqual({
      ok: true,
      reason: "x".repeat(DENIAL_REASON_MAX),
    });
    expect(normalizeDenialReason("x".repeat(DENIAL_REASON_MAX + 1))).toEqual({
      ok: false,
      error: "reason_too_long",
    });
  });

  it("measures the TRIMMED length, so trailing whitespace cannot fail a valid reason", () => {
    const padded = `${"x".repeat(DENIAL_REASON_MAX)}     `;
    expect(normalizeDenialReason(padded).ok).toBe(true);
  });

  it("the token it returns is one the console already has English for", () => {
    const shown = adminActionMessage("reason_too_long");
    expect(shown).not.toBe("reason_too_long");
    expect(shown).not.toBe(ADMIN_ACTION_FAILED);
    expect(shown).not.toMatch(/_/);
  });
});

describe("denialNoteLine", () => {
  it("is the line the member reads, labelled as the email labels it", () => {
    expect(denialNoteLine("  We need the court order.  ")).toBe(
      `${DENIAL_NOTE_LABEL} We need the court order.`,
    );
  });

  it("is null when there is no note — the preview must not invent one", () => {
    expect(denialNoteLine("")).toBeNull();
    expect(denialNoteLine("   ")).toBeNull();
    expect(denialNoteLine(null)).toBeNull();
    expect(denialNoteLine(undefined)).toBeNull();
  });

  it("still previews an over-long draft rather than going blank mid-typing", () => {
    // The send is refused by normalizeDenialReason; the preview keeps showing
    // what is in the box so the reviewer can see what to cut.
    const long = "y".repeat(DENIAL_REASON_MAX + 10);
    expect(denialNoteLine(long)).toBe(`${DENIAL_NOTE_LABEL} ${long}`);
  });
});

describe("the preview label matches the email the server action actually sends", () => {
  // The email body is built inside a "use server" module and cannot be
  // imported into a client component, so the label is the one shared piece.
  // This is the test that stops the two drifting apart.
  it("decide-request.ts still interpolates the note under that exact label", () => {
    const action = read(ACTION);
    expect(action).toContain(`${DENIAL_NOTE_LABEL} \${escapeHtml(note)}`);
  });

  it("the note reaches the email only on the denial branch of each table", () => {
    const action = read(ACTION);
    const occurrences = [...action.matchAll(new RegExp(DENIAL_NOTE_LABEL, "g"))];
    // One for name_change_requests, one for reciprocity_requests.
    expect(occurrences).toHaveLength(2);
    // The note reaches the audit details only when there IS one. The spelling
    // moved when a second, independent marker joined it there —
    // `profile_name_write`, set when an approved name change did not reach the
    // member's profile — so `details` became a pair of spreads with a null
    // when neither applies. tests/person-name.test.ts pins the payload itself.
    expect(action).toContain("...(note ? { note } : {})");
    expect(action).toContain("note || nameWriteFailed");
    // Still null, not an empty object, when there is nothing to record.
    expect(action).toMatch(/:\s*null,\n\s*\}\);/);
  });

  it("and the control hands the normalized reason to that action", () => {
    const source = read(CONTROL);
    expect(source).toContain("normalizeDenialReason(reason)");
    expect(source).toContain("decideRequest(table, id, decision, note)");
  });
});

// ---------------------------------------------------------------------------
// 2. The audit row's before and after
// ---------------------------------------------------------------------------

const BEFORE_ERROR = { code: "42501", message: "permission denied for table name_change_requests" };

describe("readRequestRow keeps three outcomes apart, not two", () => {
  it("reports the row it read", async () => {
    const fake = makeClient({ id: "admin-1" }, () => ({ data: { status: "pending" } }));
    const before = await readRequestRow(
      fake.client as unknown as SupabaseClient,
      "name_change_requests",
      "00000000-0000-4000-8000-000000000001",
    );
    expect(before).toEqual({ ok: true, row: { status: "pending" } });
    const [call] = fake.callsFor("name_change_requests", "select");
    expect(call.payload).toBe(REQUEST_SNAPSHOT_COLUMNS);
    expect(call.filters).toEqual([{ col: "id", val: "00000000-0000-4000-8000-000000000001" }]);
  });

  it("reports an absent row as read-but-empty", async () => {
    const fake = makeClient({ id: "admin-1" }, () => ({ data: null }));
    const before = await readRequestRow(
      fake.client as unknown as SupabaseClient,
      "name_change_requests",
      "00000000-0000-4000-8000-000000000002",
    );
    expect(before).toEqual({ ok: true, row: null });
  });

  it("reports a FAILED read as a failure, though supabase-js resolves it", async () => {
    // The whole point: `const { data } = await …` gives null here too, and a
    // try/catch never fires. The error is on the resolved result.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = makeClient({ id: "admin-1" }, () => ({ data: null, error: BEFORE_ERROR }));
    const before = await readRequestRow(
      fake.client as unknown as SupabaseClient,
      "name_change_requests",
      "00000000-0000-4000-8000-000000000003",
    );
    expect(before).toEqual({ ok: false });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("never throws, whatever the client does", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const exploding = {
      from: () => {
        throw new Error("client gone");
      },
    };
    await expect(
      readRequestRow(exploding as unknown as SupabaseClient, "name_change_requests", "x"),
    ).resolves.toEqual({ ok: false });
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe("requestAuditPayloads", () => {
  const patch = { status: "rejected", reviewed_at: "2026-12-12T00:00:00.000Z" };

  it("records the same keys on both sides, so the two are comparable", () => {
    const payloads = requestAuditPayloads({
      patch,
      before: { ok: true, row: { status: "pending" } },
    });
    expect(payloads.before).toEqual({ status: "pending" });
    expect(payloads.after).toEqual({ status: "rejected" });
    expect(Object.keys(payloads.before!)).toEqual(Object.keys(payloads.after));
  });

  it("leaves reviewed_at out — the audit row's own created_at is that timestamp", () => {
    const payloads = requestAuditPayloads({
      patch,
      before: { ok: true, row: { status: "pending" } },
    });
    expect(payloads.after).not.toHaveProperty("reviewed_at");
    expect(payloads.before).not.toHaveProperty("reviewed_at");
  });

  it("OMITS payload_before when the read failed, rather than writing null", () => {
    // `payload_before: null` reads as "the row held null", which would be a
    // claim nothing checked. An absent key is a gap somebody can see.
    const payloads = requestAuditPayloads({ patch, before: { ok: false } });
    expect("before" in payloads).toBe(false);
    expect(payloads.details.before_source).toBe("unavailable");
    expect(payloads.after).toEqual({ status: "rejected" });
  });

  it("omits payload_before when the row is genuinely not there, and says which", () => {
    const payloads = requestAuditPayloads({ patch, before: { ok: true, row: null } });
    expect("before" in payloads).toBe(false);
    expect(payloads.details.before_source).toBe("missing");
  });

  it("marks a successful read as such", () => {
    const payloads = requestAuditPayloads({
      patch,
      before: { ok: true, row: { status: "pending" } },
    });
    expect(payloads.details.before_source).toBe("read");
  });

  it("writes a real details object, never the null the insert used to carry", () => {
    const payloads = requestAuditPayloads({
      patch,
      before: { ok: true, row: { status: "pending" } },
      reason: "Missing the court order.",
    });
    expect(payloads.details).toEqual({
      status: "rejected",
      reason: "Missing the court order.",
      before_source: "read",
    });
  });

  it("carries a null status through rather than dropping the key", () => {
    const payloads = requestAuditPayloads({
      patch: { status: null },
      before: { ok: true, row: {} },
    });
    expect(payloads.after).toEqual({ status: null });
    expect(payloads.before).toEqual({ status: null });
  });
});

describe("the control's audit insert fills the columns migration 032 added", () => {
  const source = read(CONTROL);

  it("no longer writes details: null", () => {
    expect(blankComments(source)).not.toMatch(/details:\s*null/);
    expect(source).toContain("details: payloads.details");
  });

  it("writes payload_after, and payload_before only when it has one", () => {
    expect(source).toContain("payload_after: payloads.after");
    expect(source).toContain("...(payloads.before ? { payload_before: payloads.before } : {})");
    expect(blankComments(source)).not.toMatch(/payload_before:\s*null/);
  });

  it("takes the snapshot BEFORE the update, not after it", () => {
    const snapshot = source.indexOf("readRequestRow(supabase, table, id)");
    const update = source.indexOf(".update(patch)");
    expect(snapshot).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(-1);
    expect(snapshot).toBeLessThan(update);
  });

  it("reads the insert's own failure off the result instead of only catching", () => {
    expect(source).toContain("const { error: auditError }");
    expect(source).toContain("if (auditError) console.error(");
  });

  it("names only columns the migrations actually have", () => {
    const columns = ["payload_before", "payload_after"];
    const migration = read("supabase/migrations/032_audit_log_automation_columns.sql");
    for (const column of columns) {
      expect(migration).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
  });
});

describe("the other five writers really do set the precedent", () => {
  // Quoted in the module header; checked here so the claim cannot go stale.
  const writers = [
    "src/app/(admin)/admin/change-requests/actions.ts",
    "src/app/(admin)/admin/invoices/invoice-actions.ts",
    "src/app/(admin)/admin/finance/payments/[id]/refund-actions.ts",
    "src/app/(admin)/admin/content/actions.ts",
    "src/lib/automation/dispatch.ts",
  ];

  it.each(writers)("%s writes both payload columns", (file) => {
    const source = read(file);
    expect(source).toContain("payload_before");
    expect(source).toContain("payload_after");
  });
});
