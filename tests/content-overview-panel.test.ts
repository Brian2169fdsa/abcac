import { describe, it, expect } from "vitest";
import { isMissingTable } from "@/app/(admin)/admin/content/overview-panel";

// The content engine's panel sits on /admin, the first screen staff see, but
// its tables arrive in migrations 070-072 which the owner applies by hand. So
// until that happens every query behind the panel fails. This predicate is what
// turns that into a setup notice instead of taking the command center down, so
// it needs to recognise the real wording of both errors a missing table
// produces — and not swallow a genuine failure.

describe("isMissingTable", () => {
  it("recognises the Postgres 42P01 wording", () => {
    expect(isMissingTable('relation "public.content_items" does not exist')).toBe(true);
    expect(isMissingTable('relation "content_items" does not exist')).toBe(true);
    expect(isMissingTable('relation "public.abcac_facts" does not exist')).toBe(true);
  });

  it("recognises the PostgREST schema-cache wording", () => {
    // PostgREST answers PGRST205 when the table is absent from its cache.
    expect(
      isMissingTable("Could not find the table 'public.content_items' in the schema cache"),
    ).toBe(true);
    expect(isMissingTable("could not find the table")).toBe(true);
  });

  it("does NOT swallow a real failure that deserves showing", () => {
    for (const message of [
      "permission denied for table content_items",
      "new row violates row-level security policy",
      'column "topic" does not exist',
      "canceling statement due to statement timeout",
      "JWT expired",
      "duplicate key value violates unique constraint",
    ]) {
      expect(isMissingTable(message), message).toBe(false);
    }
  });

  it("handles a missing message without throwing", () => {
    expect(isMissingTable(undefined)).toBe(false);
    expect(isMissingTable("")).toBe(false);
  });

  it("is case-insensitive, since the two sources differ in casing", () => {
    expect(isMissingTable('RELATION "content_items" DOES NOT EXIST')).toBe(true);
    expect(isMissingTable("COULD NOT FIND THE TABLE")).toBe(true);
  });
});
