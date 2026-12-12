// ABCAC — every SCOPED write in src/ asks for the rows it touched.
//
// ── Why this is an enumeration and not a list of filenames ──────────────────
// A PostgREST UPDATE or DELETE that matches zero rows returns no error, so a
// caller that reports success from `!error` alone tells a human the record
// moved when it may not have — and several of those call sites then wrote an
// `admin_audit_log` row saying the change happened. The thirty-odd sites that
// were wrong in December 2026 are fixed and pinned one by one in
// tests/scoped-write.test.ts. A hardcoded list of them would pass for ever
// while the next unguarded scoped write shipped beside it, so this test
// DISCOVERS the population instead: it parses every supabase-js chain under
// src/ and requires each scoped write to carry a `.select(...)`.
//
// ── What "scoped" means here, and what it deliberately misses ───────────────
// A write is scoped when it filters on something other than the primary key —
// an ownership column (`member_id`, `supervisor_id`, `claimed_by`) or a state
// precondition (`status`, `account_status`, `read_at`). Those are the filters
// whose whole purpose is to match nothing when the premise is wrong, which is
// what makes a zero-row result ordinary rather than hypothetical.
//
// Two shapes are outside the net, stated so nobody mistakes a pass for a proof:
//
//   • a primary-key-only write. Its window is narrower (the row has to have
//     been deleted since the page read it) but it is not zero, and under RLS
//     it is a refusal rather than an error, so several of them were fixed too.
//     They are not REQUIRED here because "scoped" is the class being closed.
//   • a chain built up in a variable across several statements —
//     `let q = sb.from(t).update(p).eq(…); q = cond ? q.is(…) : q.eq(…);
//      const { data } = await q.select("id");` — which this parser reads only
//     as far as the first statement's end. checkout-settle.ts and
//     invoice-actions.ts both write that way. A chain in that shape whose first
//     statement carries no non-id filter is simply not seen.
//
// ── Vacuity ────────────────────────────────────────────────────────────────
// A scanning test is the easiest kind to write so that it proves nothing: if
// the file inventory comes back empty, or the parser matches nothing, it
// passes. So the counts below are asserted as positive controls, and one real
// chain is parsed end to end to show the parser is reading what it claims.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import { extractWriteChains, type WriteChain } from "./helpers/supabase-queries";

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

const FILES = walk(SRC);
const ALL_WRITES: WriteChain[] = FILES.flatMap((f) => extractWriteChains(f));

/** A write filtered on something other than the primary key. */
function isScoped(w: WriteChain): boolean {
  return w.filters.some((col) => col !== "id");
}

const SCOPED = ALL_WRITES.filter(isScoped);

const key = (w: WriteChain) => `${rel(w.file)}:${w.line}`;

/**
 * The scoped writes that deliberately do NOT read their row count, each with
 * the reason. Three kinds, and nothing else belongs here:
 *
 *   • IDEMPOTENT / ROUTINELY-EMPTY — a zero-row match is an ordinary outcome
 *     with a correct meaning ("nothing was unread", "this member has no
 *     pending certifications"), and no human is told otherwise. Adding a
 *     row-count check buys nothing and costs a reader's attention.
 *   • FOLLOW-ON — a second write against a row whose existence the statement
 *     just before it already confirmed by row count.
 *   • NOT SEEN BY THIS PARSER — a chain built across statements, whose
 *     `.select()` is on a later line (see the header).
 *
 * "Another agent owns the file" is NOT a reason to sit here permanently; those
 * entries say so and are for whoever picks the file up next.
 */
const ALLOWED_WITHOUT_ROW_COUNT: Record<string, string> = {
  // ── idempotent / routinely empty ──
  "src/lib/notifications.ts:142":
    "mark-as-read scoped by member_id and read_at IS NULL: zero rows means nothing was unread. Idempotent, and the member is told nothing either way.",
  "src/lib/notifications.ts:157":
    "mark-ALL-as-read for the member, scoped by member_id and read_at IS NULL: same reasoning as :142, zero rows means nothing was unread.",
  "src/components/admin/account-approval-actions.tsx:51":
    "activates the member's self-reported certifications on approval, scoped member_id + status=pending. A member with nothing pending matches zero rows as a matter of course; the approval itself (the write above it) IS row-count checked.",
  "src/lib/assistant/admin-tools.ts:408":
    "the assistant's approve_account activating pending certifications — same routinely-empty shape as account-approval-actions.tsx:51. NOTE: the profiles write above it is primary-key only and is NOT checked; see the hand-back.",
  "src/app/(admin)/admin/testing/actions.ts:109":
    "closes the SMT pre-registration staff task by title; zero rows means no such task is open. Owned by the exam work — leave the file alone.",
  "src/app/api/stripe/invoice-checkout/route.ts:144":
    "stamps the Checkout session id on the invoice, documented best-effort inside try/catch: the member gets their Checkout URL regardless and the webhook rewrites the same value. Nobody is told it happened.",
  "src/app/api/stripe/webhook/route.ts:499":
    "payment_submissions status reconciliation inside the webhook; the webhook's answer to Stripe does not depend on it and no human reads a claim about it. Do-not-change file.",
  "src/app/api/stripe/webhook/route.ts:685":
    "idempotency stamp keyed by stripe_event_id. Do-not-change file.",
  "src/app/api/stripe/webhook/route.ts:863":
    "marks an admin-issued invoice refunded, scoped stripe_payment_intent + status=paid. Zero rows is the COMMON case (no invoice settled that charge) — it is a 'does this apply' filter, not a lost race, and the staff alert states the refund facts without claiming anything about an invoice. Do-not-change file.",
  "src/lib/checkout-settle.ts:358":
    "best-effort detail line on a staff task, after a transition the statement above it already row-count checked. Do-not-change file.",

  // ── follow-on writes ──
  "src/app/(admin)/admin/members/[id]/cert-actions.ts:178":
    "clears the revocation stamp after setCertStatus's own status write, which IS row-count checked, so the row is known to exist and belong to the member. Kept separate and failure-tolerant on purpose: the three revoked_* columns arrive with migration 062 and PostgREST rejects a whole statement naming a column the deployed database lacks.",

  // ── not seen by this parser (chain built across statements) ──
  "src/lib/checkout-settle.ts:275":
    "PR #207's compare-and-set. The `.is`/`.eq` on status and the `.select(\"id\")` are on the following statements, which this parser does not follow, and the result IS read via rowCount(). Already correct. Do-not-change file.",

  // ── other agents' files, to be picked up with that work ──
  "src/app/(portal)/account/testing/actions.ts:125":
    "member-side testing_requests write, owned by the exam work. Same defect shape; left for whoever owns that file.",
  "src/app/(portal)/account/testing/actions.ts:145":
    "a second member-side testing_requests write in the same file, owned by the exam work. Same defect shape; left for whoever owns that file.",
  "src/components/account/ceu-record-actions.tsx:64":
    "member-side ceu_records edit, owned by the CEU work. Same defect shape; left for whoever owns that file.",
  "src/components/account/ceu-record-actions.tsx:117":
    "member-side ceu_records delete, owned by the CEU work. Same defect shape as the edit at :64; left for whoever owns that file.",
};

describe("the inventory this guard is built on", () => {
  it("found the source tree", () => {
    expect(FILES.length).toBeGreaterThanOrEqual(300);
  });

  it("parsed a substantial number of supabase writes", () => {
    expect(ALL_WRITES.length).toBeGreaterThanOrEqual(100);
    expect(SCOPED.length).toBeGreaterThanOrEqual(60);
  });

  it("read filters and select off a real chain, end to end", () => {
    // A positive control for the parser: if it silently stopped understanding
    // chains, the guard below would pass with nothing to check.
    const sample = extractWriteChains(
      path.join(SRC, "app", "(admin)", "admin", "members", "[id]", "cert-actions.ts"),
    );
    expect(sample.length).toBeGreaterThanOrEqual(4);
    const revoke = sample.find((w) => w.text.includes('status: "revoked"'));
    expect(revoke).toBeTruthy();
    expect(revoke!.table).toBe("certifications");
    expect(revoke!.op).toBe("update");
    expect(revoke!.filters).toEqual(expect.arrayContaining(["id", "member_id"]));
    expect(revoke!.hasSelect).toBe(true);
  });

  it("sees a DELETE as well as an UPDATE", () => {
    expect(ALL_WRITES.some((w) => w.op === "delete")).toBe(true);
    expect(ALL_WRITES.some((w) => w.op === "update")).toBe(true);
  });

  it("ignores storage buckets, which are not tables", () => {
    expect(ALL_WRITES.some((w) => w.table.includes("-"))).toBe(false);
  });
});

describe("every scoped write reads the rows it affected", () => {
  it("or is allowlisted with a reason", () => {
    const offenders = SCOPED.filter((w) => !w.hasSelect && !ALLOWED_WITHOUT_ROW_COUNT[key(w)]);
    expect(
      offenders.map((w) => `${key(w)}  ${w.op} ${w.table} [${w.filters.join(",")}]`),
      "A scoped UPDATE/DELETE that does not ask for its rows back cannot tell a\n"
        + "human whether anything happened: PostgREST reports no error for a zero-row\n"
        + "match. Add `.select(\"id\")` and branch on writeLanded() from\n"
        + "src/lib/scoped-write.ts — and do not write an audit row for a change that\n"
        + "did not land. If the zero-row case is genuinely ordinary and nobody is\n"
        + "misinformed, add the site to ALLOWED_WITHOUT_ROW_COUNT with the reason.",
    ).toEqual([]);
  });

  it("and the guard is actually guarding something", () => {
    // Most of the population must be in the checked set, or the allowlist has
    // quietly become the rule.
    const checked = SCOPED.filter((w) => w.hasSelect);
    expect(checked.length).toBeGreaterThanOrEqual(45);
    expect(Object.keys(ALLOWED_WITHOUT_ROW_COUNT).length).toBeLessThan(checked.length / 2);
  });
});

describe("ALLOWED_WITHOUT_ROW_COUNT has no stale entries", () => {
  const unchecked = new Set(SCOPED.filter((w) => !w.hasSelect).map(key));

  it("every entry still names a scoped write with no row-count read", () => {
    for (const entry of Object.keys(ALLOWED_WITHOUT_ROW_COUNT)) {
      expect(
        unchecked.has(entry),
        `${entry} is allowlisted but is no longer an unchecked scoped write — `
          + "it moved, was fixed, or was deleted. Drop the entry (and move its reason "
          + "to a code comment if the reason still matters).",
      ).toBe(true);
    }
  });

  it("every reason is a sentence, not a shrug", () => {
    for (const [entry, reason] of Object.entries(ALLOWED_WITHOUT_ROW_COUNT)) {
      expect(reason.length, entry).toBeGreaterThan(40);
    }
  });
});

describe("the sites this task fixed still carry their guard", () => {
  // Not a substitute for tests/scoped-write.test.ts, which pins the BEHAVIOUR.
  // This is the cheap canary for a `.select("id")` deleted in a later refactor,
  // across the files where a missed write also forged an audit row.
  const AUDIT_WRITING_FILES = [
    "src/app/(admin)/admin/members/[id]/cert-actions.ts",
    "src/app/(admin)/admin/members/[id]/billing-actions.ts",
    "src/app/(admin)/admin/members/[id]/task-actions.ts",
    "src/app/(admin)/admin/members/[id]/supervision-actions.ts",
    "src/app/(admin)/admin/members/[id]/records-actions.ts",
    "src/app/(admin)/admin/automation/config/config-actions.ts",
    "src/app/(admin)/admin/content/actions.ts",
  ];

  it("each of them writes to admin_audit_log and reads every scoped write's rows", () => {
    for (const file of AUDIT_WRITING_FILES) {
      const full = path.join(ROOT, file);
      const source = readFileSync(full, "utf8");
      expect(source, file).toContain("admin_audit_log");
      const scoped = extractWriteChains(full, source).filter(isScoped);
      expect(scoped.length, `${file} has no scoped writes — this canary went vacuous`).toBeGreaterThan(0);
      const unguarded = scoped.filter((w) => !w.hasSelect && !ALLOWED_WITHOUT_ROW_COUNT[key(w)]);
      expect(unguarded.map(key), file).toEqual([]);
    }
  });
});
