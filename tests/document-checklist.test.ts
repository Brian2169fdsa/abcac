import { describe, it, expect } from "vitest";
import {
  STANDARD_DOCUMENT_TYPES,
  standardDocumentTypeFor,
  buildDocumentChecklist,
  countOutstandingRequiredDocuments,
  requirementsFor,
  CREDENTIAL_CHECKLIST,
  DEFAULT_CHECKLIST,
} from "@/lib/document-checklist";

describe("standardDocumentTypeFor", () => {
  it("keeps a standard type as it is", () => {
    for (const type of STANDARD_DOCUMENT_TYPES) {
      expect(standardDocumentTypeFor(type)).toBe(type);
    }
  });

  it("maps staff wording onto a standard type", () => {
    expect(standardDocumentTypeFor("Education Verification")).toBe("Education Verification (Degree/Transcript)");
    expect(standardDocumentTypeFor("please send your transcript")).toBe("Education Verification (Degree/Transcript)");
    expect(standardDocumentTypeFor("Hours log for 2026")).toBe("Experience Documentation (Hours Log)");
    expect(standardDocumentTypeFor("Supervision agreement, signed")).toBe("Supervision Agreement");
    expect(standardDocumentTypeFor("Copy of your driver license")).toBe("ID / Government Photo ID");
    expect(standardDocumentTypeFor("IC&RC reciprocity packet")).toBe("IC&RC Reciprocity Documents");
    expect(standardDocumentTypeFor("CEU certificates")).toBe("CEU Certificate of Completion");
  });

  it("falls back to Other for free text nothing matches — the test-10 request", () => {
    expect(standardDocumentTypeFor("TEST Claude review - sample document")).toBe("Other");
    expect(standardDocumentTypeFor("")).toBe("Other");
    expect(standardDocumentTypeFor(null)).toBe("Other");
  });
});

describe("requirementsFor", () => {
  it("uses the credential's own list", () => {
    expect(requirementsFor("CCS")).toEqual(CREDENTIAL_CHECKLIST.CCS);
    expect(requirementsFor("ccs")).toEqual(CREDENTIAL_CHECKLIST.CCS);
    expect(requirementsFor("CCS").map((r) => r.label)).toContain("Clinical Supervision Documentation");
  });

  it("falls back to the default list for an unknown or missing credential", () => {
    expect(requirementsFor(null)).toEqual(DEFAULT_CHECKLIST);
    expect(requirementsFor("NOPE")).toEqual(DEFAULT_CHECKLIST);
    expect(DEFAULT_CHECKLIST).toHaveLength(4);
  });
});

describe("buildDocumentChecklist", () => {
  it("counts an uploaded document against its requirement", () => {
    const checklist = buildDocumentChecklist(
      [{ document_type: "Education Verification (Degree/Transcript)", status: "pending" }],
      "CAC",
    );
    const edu = checklist.find((c) => c.label.startsWith("Education"))!;
    expect(edu).toMatchObject({ present: true, satisfied: true, status: "pending" });
    const id = checklist.find((c) => c.label.startsWith("Government"))!;
    expect(id).toMatchObject({ present: false, satisfied: false, status: null });
  });

  it("prefers an approved upload's status when several are on file", () => {
    const checklist = buildDocumentChecklist(
      [
        { document_type: "Education Verification (Degree/Transcript)", status: "rejected" },
        { document_type: "Education Verification (Degree/Transcript)", status: "approved" },
      ],
      "CAC",
    );
    expect(checklist.find((c) => c.label.startsWith("Education"))).toMatchObject({
      satisfied: true,
      status: "approved",
    });
  });

  it("leaves a requirement outstanding when the only upload was rejected", () => {
    const checklist = buildDocumentChecklist(
      [{ document_type: "Education Verification (Degree/Transcript)", status: "rejected" }],
      "CAC",
    );
    expect(checklist.find((c) => c.label.startsWith("Education"))).toMatchObject({
      present: true,
      satisfied: false,
      status: "rejected",
    });
  });

  it("ignores documents with no type and never matches on a blank type", () => {
    const checklist = buildDocumentChecklist([{ document_type: null, status: "approved" }, { document_type: "   " }], "CAC");
    expect(checklist.every((c) => !c.present)).toBe(true);
  });
});

describe("countOutstandingRequiredDocuments", () => {
  it("reports every requirement outstanding when nothing is uploaded", () => {
    // This is the dashboard bug: four needed, and the step said "submitted".
    expect(countOutstandingRequiredDocuments([], null)).toBe(4);
    expect(countOutstandingRequiredDocuments([], "CAC")).toBe(3);
    expect(countOutstandingRequiredDocuments([], "CCS")).toBe(4);
  });

  it("counts down as documents land, and reaches zero only when the list is met", () => {
    const docs = [
      { document_type: "ID / Government Photo ID", status: "approved" },
      { document_type: "Education Verification (Degree/Transcript)", status: "pending" },
    ];
    expect(countOutstandingRequiredDocuments(docs, "CAC")).toBe(1);
    expect(
      countOutstandingRequiredDocuments(
        [...docs, { document_type: "Experience Documentation (Hours Log)", status: "pending" }],
        "CAC",
      ),
    ).toBe(0);
  });

  it("counts a rejected upload as still outstanding", () => {
    const docs = [
      { document_type: "ID / Government Photo ID", status: "approved" },
      { document_type: "Education Verification (Degree/Transcript)", status: "approved" },
      { document_type: "Experience Documentation (Hours Log)", status: "rejected" },
    ];
    expect(countOutstandingRequiredDocuments(docs, "CAC")).toBe(1);
  });

  it("does not credit an unrelated upload — 'Other' satisfies nothing", () => {
    expect(countOutstandingRequiredDocuments([{ document_type: "Other", status: "approved" }], "CAC")).toBe(3);
  });
});
