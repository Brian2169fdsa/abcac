import { describe, it, expect } from "vitest";
import {
  staffNote,
  ceuDecision,
  verificationOutcomeLabel,
  verificationDecision,
  testingMemberNote,
  accommodationsSummary,
  ownSupportingDocuments,
  testingPaymentSummary,
  buildDecisionActionItems,
} from "@/app/(portal)/account/staff-decisions";

const NOW = new Date("2026-12-11T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe("staffNote", () => {
  it("returns trimmed text", () => {
    expect(staffNote("  Certificate is unsigned.  ")).toBe("Certificate is unsigned.");
  });

  it("returns null for empty, whitespace-only and non-string values", () => {
    expect(staffNote("")).toBeNull();
    expect(staffNote("   \n")).toBeNull();
    expect(staffNote(null)).toBeNull();
    expect(staffNote(undefined)).toBeNull();
    expect(staffNote(42)).toBeNull();
  });

  it("passes markup through untouched as plain text (React escapes it on render)", () => {
    expect(staffNote("<b>see</b> <script>x</script>")).toBe("<b>see</b> <script>x</script>");
  });
});

describe("ceuDecision", () => {
  it("shows the reason on a rejected record", () => {
    expect(ceuDecision({ status: "rejected", admin_notes: "Not related to substance abuse." })).toEqual({
      note: "Not related to substance abuse.",
      reasonMissing: false,
    });
  });

  it("flags a rejected record with no recorded reason", () => {
    expect(ceuDecision({ status: "rejected", admin_notes: null })).toEqual({ note: null, reasonMissing: true });
    expect(ceuDecision({ status: "rejected", admin_notes: "  " })).toEqual({ note: null, reasonMissing: true });
  });

  it("shows a note on an approved record only when one exists", () => {
    expect(ceuDecision({ status: "approved", admin_notes: "Counted as 3 hrs, not 4." }).note).toBe("Counted as 3 hrs, not 4.");
    expect(ceuDecision({ status: "approved", admin_notes: null })).toEqual({ note: null, reasonMissing: false });
  });

  it("shows nothing on a pending record, even if an old note is still stored", () => {
    expect(ceuDecision({ status: "pending", admin_notes: "Earlier rejection reason" })).toEqual({ note: null, reasonMissing: false });
    expect(ceuDecision({ status: null, admin_notes: "x" })).toEqual({ note: null, reasonMissing: false });
  });
});

describe("verificationDecision", () => {
  it("shows the outcome and the staff note on a decided request", () => {
    expect(
      verificationDecision({ status: "rejected", verification_result: "not_verified", admin_notes: "  No record under that name. " }),
    ).toEqual({ outcome: "Not verified", note: "No record under that name." });
    expect(verificationDecision({ status: "completed", verification_result: "verified", admin_notes: null })).toEqual({
      outcome: "Verified",
      note: null,
    });
  });

  it("works on rows from a database without the admin_notes column (migration 059 not applied)", () => {
    expect(verificationDecision({ status: "rejected", verification_result: "not_verified" })).toEqual({
      outcome: "Not verified",
      note: null,
    });
  });

  it("shows nothing while pending, even if a note from an earlier decision is still stored", () => {
    expect(verificationDecision({ status: "pending", verification_result: null, admin_notes: "Earlier reason" })).toEqual({
      outcome: null,
      note: null,
    });
    expect(verificationDecision({ status: null, admin_notes: "x" })).toEqual({ outcome: null, note: null });
  });
});

describe("verificationOutcomeLabel", () => {
  it("labels the two recorded outcomes and nothing else", () => {
    expect(verificationOutcomeLabel("verified")).toBe("Verified");
    expect(verificationOutcomeLabel("not_verified")).toBe("Not verified");
    expect(verificationOutcomeLabel(null)).toBeNull();
    expect(verificationOutcomeLabel("pending")).toBeNull();
  });
});

describe("testingMemberNote", () => {
  it("shows the note only when the request is on hold or cancelled", () => {
    expect(testingMemberNote("on_hold", "Please send a copy of your ID.")).toBe("Please send a copy of your ID.");
    expect(testingMemberNote("cancelled", "Duplicate request.")).toBe("Duplicate request.");
  });

  it("hides the mixed staff/member note in every other state", () => {
    for (const status of ["awaiting_payment", "paid", "processing", "pre_registered", null, undefined]) {
      expect(testingMemberNote(status, "internal: called SMT twice")).toBeNull();
    }
  });

  it("returns null when there is no note", () => {
    expect(testingMemberNote("on_hold", null)).toBeNull();
    expect(testingMemberNote("on_hold", "  ")).toBeNull();
  });
});

describe("accommodationsSummary", () => {
  it("covers not requested, requested, and requested with detail", () => {
    expect(accommodationsSummary(false, null)).toBe("Not requested");
    expect(accommodationsSummary(null, "Extended Time")).toBe("Not requested");
    expect(accommodationsSummary(true, null)).toBe("Requested");
    expect(accommodationsSummary(true, "Extended Time; Separate Room")).toBe("Requested — Extended Time; Separate Room");
  });
});

describe("ownSupportingDocuments", () => {
  const member = "11111111-1111-1111-1111-111111111111";

  it("keeps well-formed entries inside the member's own folder", () => {
    const docs = ownSupportingDocuments(
      [
        { name: "AZBBHE letter.pdf", path: `${member}/testing/r1/letter.pdf` },
        { name: "  ", path: `${member}/testing/r1/id.png` },
      ],
      member,
    );
    expect(docs).toEqual([
      { name: "AZBBHE letter.pdf", path: `${member}/testing/r1/letter.pdf` },
      { name: "Document", path: `${member}/testing/r1/id.png` },
    ]);
  });

  it("drops entries that point outside the member's folder or are malformed", () => {
    const docs = ownSupportingDocuments(
      [
        { name: "other member", path: "22222222-2222-2222-2222-222222222222/testing/r9/x.pdf" },
        { name: "prefix trick", path: `${member}-evil/x.pdf` },
        { name: "no path" },
        { name: "bad path", path: 7 },
        null,
        "string",
      ],
      member,
    );
    expect(docs).toEqual([]);
  });

  it("returns an empty list for non-array values or a missing member id", () => {
    expect(ownSupportingDocuments(null, member)).toEqual([]);
    expect(ownSupportingDocuments({ name: "a", path: `${member}/a` }, member)).toEqual([]);
    expect(ownSupportingDocuments([{ name: "a", path: "/a" }], "")).toEqual([]);
  });
});

describe("testingPaymentSummary", () => {
  it("returns null while unpaid", () => {
    expect(testingPaymentSummary("unpaid", null, null)).toBeNull();
    expect(testingPaymentSummary(null, null, 15000)).toBeNull();
  });

  it("shows amount and date when both are known", () => {
    expect(testingPaymentSummary("paid", "2026-06-15T18:00:00Z", 23500)).toBe("Paid $235.00 on Jun 15, 2026");
  });

  it("omits whatever is unknown rather than inventing it", () => {
    expect(testingPaymentSummary("paid", "2026-06-15T18:00:00Z", null)).toBe("Paid on Jun 15, 2026");
    expect(testingPaymentSummary("paid", null, 23500)).toBe("Paid $235.00");
    expect(testingPaymentSummary("paid", "not-a-date", 0)).toBe("Paid");
  });

  it("reports a refund", () => {
    expect(testingPaymentSummary("refunded", "2026-06-15T18:00:00Z", 23500)).toBe("Payment refunded ($235.00)");
    expect(testingPaymentSummary("refunded", null, null)).toBe("Payment refunded");
  });
});

describe("buildDecisionActionItems", () => {
  it("returns nothing when there is nothing decided against the member", () => {
    expect(buildDecisionActionItems({ asOf: NOW })).toEqual([]);
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        ceus: [{ id: "c1", status: "approved", course_name: "Ethics", submitted_at: daysAgo(3), reviewed_at: daysAgo(1) }],
        documents: [{ id: "d1", status: "pending", document_type: "ID", uploaded_at: daysAgo(2) }],
        applications: [{ id: "a1", status: "under_review", app_type: "initial_certification", cert_type: "CAC", submitted_at: daysAgo(5) }],
      }),
    ).toEqual([]);
  });

  it("surfaces a recently rejected CEU entry, linking to the CEU tracker", () => {
    const items = buildDecisionActionItems({
      asOf: NOW,
      ceus: [{ id: "c1", status: "rejected", course_name: "Yoga", submitted_at: daysAgo(10), reviewed_at: daysAgo(2) }],
    });
    expect(items).toEqual([
      {
        id: "rejected-ceus",
        title: "1 CEU entry was not approved",
        detail: "Open the CEU Tracker to see ABCAC's note on it.",
        href: "/account/ceus",
        cta: "Review →",
      },
    ]);
  });

  it("pluralizes and counts several rejected CEU entries as one item", () => {
    const items = buildDecisionActionItems({
      asOf: NOW,
      ceus: [
        { id: "c1", status: "rejected", course_name: "A", submitted_at: daysAgo(10), reviewed_at: daysAgo(2) },
        { id: "c2", status: "rejected", course_name: "B", submitted_at: daysAgo(9), reviewed_at: daysAgo(2) },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("2 CEU entries were not approved");
  });

  it("stops nagging about an old rejection and about one the member re-logged", () => {
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        ceus: [{ id: "c1", status: "rejected", course_name: "Yoga", submitted_at: daysAgo(90), reviewed_at: daysAgo(45) }],
      }),
    ).toEqual([]);
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        ceus: [
          { id: "c1", status: "rejected", course_name: "Ethics 101", submitted_at: daysAgo(10), reviewed_at: daysAgo(5) },
          { id: "c2", status: "pending", course_name: " ethics 101 ", submitted_at: daysAgo(1) },
        ],
      }),
    ).toEqual([]);
  });

  it("falls back to the submitted date when no review date was stamped, and skips undated rows", () => {
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        ceus: [{ id: "c1", status: "rejected", course_name: "Yoga", submitted_at: daysAgo(4) }],
      }),
    ).toHaveLength(1);
    expect(buildDecisionActionItems({ asOf: NOW, ceus: [{ id: "c1", status: "rejected", course_name: "Yoga" }] })).toEqual([]);
  });

  it("surfaces rejected and needs-revision documents until they are replaced", () => {
    const items = buildDecisionActionItems({
      asOf: NOW,
      documents: [
        { id: "d1", status: "rejected", document_type: "ID", uploaded_at: daysAgo(8), reviewed_at: daysAgo(3) },
        // needs_revision is an open staff request: it does not age out.
        { id: "d2", status: "needs_revision", document_type: "Education Verification", uploaded_at: daysAgo(200), reviewed_at: daysAgo(190) },
        // Replaced by a later upload of the same type.
        { id: "d3", status: "rejected", document_type: "Training Verification", uploaded_at: daysAgo(8), reviewed_at: daysAgo(3) },
        { id: "d4", status: "pending", document_type: "Training Verification", uploaded_at: daysAgo(1) },
        // Old outright rejection.
        { id: "d5", status: "rejected", document_type: "Other", uploaded_at: daysAgo(300), reviewed_at: daysAgo(290) },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "documents-need-attention",
      title: "2 documents need your attention",
      href: "/account/documents",
    });
  });

  it("uses singular wording for one document", () => {
    const [item] = buildDecisionActionItems({
      asOf: NOW,
      documents: [{ id: "d1", status: "rejected", document_type: "ID", uploaded_at: daysAgo(8), reviewed_at: daysAgo(3) }],
    });
    expect(item.title).toBe("1 document needs your attention");
  });

  it("does not treat a later rejected upload as a replacement", () => {
    const items = buildDecisionActionItems({
      asOf: NOW,
      documents: [
        { id: "d1", status: "rejected", document_type: "ID", uploaded_at: daysAgo(8), reviewed_at: daysAgo(6) },
        { id: "d2", status: "rejected", document_type: "ID", uploaded_at: daysAgo(4), reviewed_at: daysAgo(2) },
      ],
    });
    expect(items[0].title).toBe("2 documents need your attention");
  });

  it("surfaces a recently rejected application with the credential in the title", () => {
    const items = buildDecisionActionItems({
      asOf: NOW,
      applications: [{ id: "a1", status: "rejected", app_type: "initial_certification", cert_type: "CADAC", submitted_at: daysAgo(20), reviewed_at: daysAgo(1) }],
    });
    expect(items).toEqual([
      {
        id: "application-not-approved",
        title: "Your CADAC application was not approved",
        detail: "Open Application Status for the reviewer note.",
        href: "/account/applications",
        cta: "View →",
      },
    ]);
  });

  it("falls back to the application type when there is no credential", () => {
    const [item] = buildDecisionActionItems({
      asOf: NOW,
      applications: [{ id: "a1", status: "rejected", app_type: "testing_accommodations", cert_type: null, submitted_at: daysAgo(3), reviewed_at: daysAgo(1) }],
    });
    expect(item.title).toBe("Your testing accommodations application was not approved");
  });

  it("drops a rejected application once the member re-applied, started a new draft, or it aged out", () => {
    const rejected = { id: "a1", status: "rejected", app_type: "renewal", cert_type: "CAC", submitted_at: daysAgo(20), reviewed_at: daysAgo(5) };
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        applications: [rejected, { id: "a2", status: "submitted", app_type: "renewal", cert_type: "CAC", submitted_at: daysAgo(1) }],
      }),
    ).toEqual([]);
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        applications: [rejected, { id: "a2", status: "draft", app_type: "renewal", cert_type: "CAC", submitted_at: null }],
      }),
    ).toEqual([]);
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        applications: [{ ...rejected, submitted_at: daysAgo(120), reviewed_at: daysAgo(60) }],
      }),
    ).toEqual([]);
    // A different credential's application does not cancel it out.
    expect(
      buildDecisionActionItems({
        asOf: NOW,
        applications: [rejected, { id: "a3", status: "submitted", app_type: "renewal", cert_type: "CCS", submitted_at: daysAgo(1) }],
      }),
    ).toHaveLength(1);
  });

  it("orders items CEUs, documents, application and honours a custom window", () => {
    const input = {
      asOf: NOW,
      ceus: [{ id: "c1", status: "rejected", course_name: "Yoga", submitted_at: daysAgo(12), reviewed_at: daysAgo(10) }],
      documents: [{ id: "d1", status: "rejected", document_type: "ID", uploaded_at: daysAgo(12), reviewed_at: daysAgo(10) }],
      applications: [{ id: "a1", status: "rejected", app_type: "renewal", cert_type: "CAC", submitted_at: daysAgo(12), reviewed_at: daysAgo(10) }],
    };
    expect(buildDecisionActionItems(input).map((i) => i.id)).toEqual([
      "rejected-ceus",
      "documents-need-attention",
      "application-not-approved",
    ]);
    expect(buildDecisionActionItems({ ...input, windowDays: 7 })).toEqual([]);
  });
});
