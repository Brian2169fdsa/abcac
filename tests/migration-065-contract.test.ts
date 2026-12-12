// Contract for migration 065, in the style of tests/db-constraint-contract.ts:
// the SQL is the fix, so the fix is pinned here rather than described in a doc.
//
// The question the fix answers: can a notification outlive its member? 034
// declares member_id REFERENCES profiles(id) ON DELETE CASCADE, but it declares
// it inside CREATE TABLE IF NOT EXISTS — which is a no-op against a database
// where the table was created by hand, leaving the column without the
// constraint and nothing to clear a deleted member's notifications. 065 makes
// the constraint true wherever it is applied, which is why it has to clear the
// rows that would violate it first.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..");

function sql(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, "")) // prose must never parse as SQL
    .join("\n");
}

const M034 = sql("supabase/migrations/034_notifications.sql");
const M065 = sql("supabase/migrations/065_notifications_reminders_requests.sql");

describe("the cause of an orphaned notification", () => {
  it("034 asks for the cascade but only inside CREATE TABLE IF NOT EXISTS", () => {
    expect(M034).toMatch(/CREATE TABLE IF NOT EXISTS public\.notifications/i);
    expect(M034).toMatch(/member_id\s+UUID NOT NULL REFERENCES public\.profiles\(id\) ON DELETE CASCADE/i);
    // Nothing in 034 would add the constraint to a table that already existed.
    expect(M034).not.toMatch(/ALTER TABLE public\.notifications[\s\S]*ADD CONSTRAINT/i);
  });

  it("065 clears only the notifications whose member no longer exists", () => {
    expect(M065).toMatch(
      /DELETE FROM public\.notifications n\s+WHERE NOT EXISTS \(SELECT 1 FROM public\.profiles p WHERE p\.id = n\.member_id\);/i,
    );
    // One bounded delete, and no unbounded one.
    expect(M065.match(/DELETE FROM public\.notifications/gi)).toHaveLength(1);
    expect(M065).not.toMatch(/DELETE FROM public\.notifications\s*;/i);
  });

  it("065 (re)creates the foreign key with ON DELETE CASCADE", () => {
    expect(M065).toMatch(
      /ADD CONSTRAINT notifications_member_id_fkey\s+FOREIGN KEY \(member_id\) REFERENCES public\.profiles\(id\) ON DELETE CASCADE/i,
    );
    // It checks confdeltype before touching anything, so a correct database is
    // left alone and the migration stays idempotent.
    expect(M065).toMatch(/confdeltype = 'c'/);
  });
});

describe("reminder send safety", () => {
  it("065 records the send mode and constrains it to the three modes", () => {
    expect(M065).toMatch(/ALTER TABLE public\.reminder_log\s+ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'live'/i);
    expect(M065).toMatch(/CHECK \(mode IN \('live', 'test', 'dry_run'\)\)/i);
  });

  it("065 indexes sent_at, which the daily cap counts on", () => {
    expect(M065).toMatch(/CREATE INDEX IF NOT EXISTS idx_reminder_log_sent_at ON public\.reminder_log \(sent_at DESC\)/i);
  });

  it("065 does not widen what reminders may send — only the console mirror", () => {
    // The `reminders` workflow is observational; enabling it adds run-history
    // rows and nothing else. The send decision lives in REMINDER_SEND_MODE.
    expect(M065).toMatch(/UPDATE public\.automation_config SET enabled = TRUE WHERE workflow = 'reminders';/i);
  });
});

describe("request integrity guards", () => {
  it("a member's name change records the name the profile holds", () => {
    expect(M065).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_name_change_write/i);
    expect(M065).toMatch(/NEW\.current_name := v_legal;/);
    // ...and a member cannot edit it afterwards.
    expect(M065).toMatch(/NEW\.current_name := OLD\.current_name;/);
  });

  it("a verification request may only name the member's own certification", () => {
    expect(M065).toMatch(/RAISE EXCEPTION 'verification_requires_own_credential'/);
    expect(M065).toMatch(/FROM public\.certifications c\s+WHERE c\.id = NEW\.cert_id AND c\.member_id = NEW\.member_id/i);
  });

  it("an out-of-Arizona transfer needs an ABCAC credential; an inbound notice does not", () => {
    expect(M065).toMatch(/NEW\.direction = 'out_of_az' AND NOT EXISTS/i);
    expect(M065).toMatch(/RAISE EXCEPTION 'reciprocity_out_requires_credential'/);
    expect(M065).not.toMatch(/into_az.*RAISE/i);
  });

  it("the replaced guards keep their existing column pinning", () => {
    // Each guard still exempts admins and the service role, and still pins the
    // decision columns 017/029 pinned — the new checks are additions.
    const guards = M065.match(/CREATE OR REPLACE FUNCTION public\.guard_\w+/g) ?? [];
    expect(guards.length).toBe(3);
    expect(M065.match(/IF public\.is_admin\(\) OR \(SELECT auth\.role\(\)\) = 'service_role' THEN/g)).toHaveLength(3);
    expect(M065).toMatch(/NEW\.verification_result := NULL;/);
    expect(M065).toMatch(/NEW\.payment_status := 'unpaid';/);
  });
});
