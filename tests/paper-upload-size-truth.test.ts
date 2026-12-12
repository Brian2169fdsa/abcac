import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_PAPER_UPLOAD_BYTES,
  PAPER_UPLOAD_TOO_LARGE,
  isPacketReadyToSubmit,
  paperUploadRejection,
} from "@/lib/digital-form-progress";
import { blankComments } from "./helpers/supabase-queries";

const WORKSPACE = join(process.cwd(), "src/components/digital-application-workspace.tsx");

/**
 * The paper-packet upload had NO size check, and it is the one member upload
 * form in this repo that did not. Migration 054 sets `file_size_limit` to 10MB
 * on `member-documents`, so Storage answered 413 and the member read a masked
 * sentence with no number in it — while `isPacketReadyToSubmit` kept Submit
 * dead, because paper mode requires the upload. BOTH DIRECTIONS throughout: a
 * guard that refuses an ordinary file is as much a bug as one that lets an
 * oversized one through.
 */
describe("the paper packet upload names the size limit before trying", () => {
  it("matches the bucket's own file_size_limit from migration 054", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/054_storage_upload_limits.sql"),
      "utf8",
    );
    // The browser constant and the bucket's limit must not drift: if they do,
    // the member is told a number Storage does not actually enforce.
    expect(MAX_PAPER_UPLOAD_BYTES).toBe(10485760);
    expect(sql).toContain("file_size_limit = 10485760");
    expect(sql).toContain("member-documents");
  });

  it("refuses a file over the limit, and says the number and that nothing was uploaded", () => {
    const refusal = paperUploadRejection({ size: MAX_PAPER_UPLOAD_BYTES + 1 });
    expect(refusal).toBe(PAPER_UPLOAD_TOO_LARGE);
    expect(refusal).toContain("10MB");
    // The guard runs before any network call, so this claim has to stay true.
    expect(refusal).toContain("nothing has been uploaded");
    // And it must give the member something to do about it.
    expect(refusal).toMatch(/lower resolution|in parts|black and white/);
  });

  it("refuses a 32-page-scan-sized file, which is the real case", () => {
    // 17 + 15 pages for a CAC initial packet; a colour scan of that is ~25MB.
    expect(paperUploadRejection({ size: 25 * 1024 * 1024 })).toBe(PAPER_UPLOAD_TOO_LARGE);
  });

  // ---- the other direction: it must not refuse what Storage would accept ----
  it("lets an ordinary file through", () => {
    expect(paperUploadRejection({ size: 1 })).toBeNull();
    expect(paperUploadRejection({ size: 2 * 1024 * 1024 })).toBeNull();
  });

  it("lets a file EXACTLY at the limit through", () => {
    // `file_size_limit` is the largest accepted size, not the first rejected
    // one. Refusing this would block an upload Storage would have taken.
    expect(paperUploadRejection({ size: MAX_PAPER_UPLOAD_BYTES })).toBeNull();
  });

  it("says nothing when there is no file at all", () => {
    expect(paperUploadRejection(null)).toBeNull();
    expect(paperUploadRejection(undefined)).toBeNull();
  });

  it("is wired into the upload path before the upload is attempted", () => {
    const source = blankComments(readFileSync(WORKSPACE, "utf8"));
    const guard = source.indexOf("paperUploadRejection(paperFile)");
    const upload = source.indexOf('storage.from("member-documents").upload');
    expect(guard).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    // Order matters: after the upload call the sentence "nothing has been
    // uploaded" would be false.
    expect(guard).toBeLessThan(upload);
    // And the component must not carry its own copy of the limit.
    expect(source).not.toMatch(/MAX_PAPER_BYTES/);
  });

  it("still leaves Submit dead in paper mode until something is uploaded", () => {
    // The guard changes which sentence the member reads, not the submit rule —
    // so the rule it explains must be unchanged in both directions.
    expect(
      isPacketReadyToSubmit({ mode: "paper", documents: [], requiredFormKeys: ["a"], hasPaperUpload: false }),
    ).toBe(false);
    expect(
      isPacketReadyToSubmit({ mode: "paper", documents: [], requiredFormKeys: ["a"], hasPaperUpload: true }),
    ).toBe(true);
  });

  it("names the accepted types and the limit in the failed-upload sentence too", () => {
    const source = readFileSync(WORKSPACE, "utf8");
    // Storage can still refuse for a reason the browser cannot see (a MIME the
    // bucket rejects), so the masked fallback has to be actionable on its own.
    expect(source).toContain("It must be a PDF, JPG or PNG under 10MB");
    expect(source).not.toContain("under the size limit and try again");
  });
});
