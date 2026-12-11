import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { memberVisibleReviewNote } from "@/app/(portal)/account/onboarding/review-note";

describe("memberVisibleReviewNote — staff note is member-visible only when rejected", () => {
  it("returns the note for a rejected registration", () => {
    expect(memberVisibleReviewNote({ account_status: "rejected", account_review_notes: "  Upload your ID  " })).toBe("Upload your ID");
  });

  it("returns null for every other status, even when a note exists", () => {
    for (const status of ["pending", "approved", "deactivated", "incomplete", "", null, undefined, "REJECTED"]) {
      expect(memberVisibleReviewNote({ account_status: status, account_review_notes: "duplicate account" }), String(status)).toBeNull();
    }
  });

  it("returns null when there is no note or no profile", () => {
    expect(memberVisibleReviewNote({ account_status: "rejected", account_review_notes: null })).toBeNull();
    expect(memberVisibleReviewNote({ account_status: "rejected", account_review_notes: "   " })).toBeNull();
    expect(memberVisibleReviewNote(null)).toBeNull();
  });
});

describe("onboarding page", () => {
  const page = readFileSync(path.resolve(__dirname, "../src/app/(portal)/account/onboarding/page.tsx"), "utf8");

  it("labels the note and never hands the raw column to the client form", () => {
    expect(page).toContain("Note from ABCAC");
    expect(page).toContain("memberVisibleReviewNote(profile)");
    expect(page).toContain("account_review_notes: null");
    expect(page).toContain("<OnboardingFlow profile={flowProfile} />");
  });
});
