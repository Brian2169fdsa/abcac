import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getNativeFormSchema, listNativeFields } from "@/lib/native-form-schemas";
import type { NativeFormSchema } from "@/lib/native-schemas/types";
import { INITIAL_GENERAL_SCHEMA } from "@/lib/native-schemas/initial-general";
import { counselorSupplementSchema } from "@/lib/native-schemas/initial-counselor-supplement";
import {
  PAPER_PACKET_EXTRACTION_SCHEMAS,
  PAPER_PACKET_FORM_KEYS,
  blankExtraction,
  blankSignatures,
  buildExtractionSchema,
  countExtractionFields,
  getExtractionField,
  getPaperExtractionSchema,
  paperSignatureValue,
} from "@/lib/paper-extraction-schema";

// Acceptance for Chunk 2: the extraction schema covers 100% of the fields in
// BOTH forms of the paper packet — the General Application Manual and the CAC
// Supplemental Application Manual.
//
// The coverage proof below deliberately does NOT reuse the production
// derivation (`buildExtractionSchema`) or the app's own enumeration
// (`listNativeFields`) to work out what "100%" is. It walks the raw form
// definition objects here, in the test, and compares id sets. Otherwise the
// test would just be asking the derivation whether it agrees with itself.
//
// The walk covers BOTH sources of fields, because `NativeSection` has two:
//   - `section.fields[]`  — the plain inputs, and
//   - `section.table`     — rows x columns cells, which is where most of the
//                           education/experience logs live.
// A coverage check that only walked `fields[]` would miss 92 of the packet's
// 288 lines and still cheerfully report 100%, so `expectedIds()` below walks
// tables too and the counts are asserted explicitly.

const GENERAL: NativeFormSchema = INITIAL_GENERAL_SCHEMA;
const SUPPLEMENT: NativeFormSchema = counselorSupplementSchema("initial-cac-supplement", "CAC");

/**
 * Every writable or printed line of a form, enumerated independently of the
 * production code: `fields[]` entries by id, and every table cell as
 * `<tableId>-r<row>-<columnId>`.
 */
function expectedIds(form: NativeFormSchema): { fields: string[]; tableCells: string[] } {
  const fields: string[] = [];
  const tableCells: string[] = [];
  for (const section of form.sections) {
    for (const field of section.fields ?? []) fields.push(field.id);
    if (section.table) {
      for (let row = 1; row <= section.table.rows; row += 1) {
        for (const column of section.table.columns) {
          tableCells.push(`${section.table.id}-r${row}-${column.id}`);
        }
      }
    }
  }
  return { fields, tableCells };
}

/** Section a field id belongs to, from the form definition. */
function sectionOf(form: NativeFormSchema, fieldId: string) {
  return form.sections.find(
    (section) =>
      (section.fields ?? []).some((field) => field.id === fieldId) ||
      (section.table ? fieldId.startsWith(`${section.table.id}-r`) : false),
  );
}

describe("paper packet extraction schema", () => {
  it("is the two named forms of the packet, derived from the live form definitions", () => {
    expect(PAPER_PACKET_FORM_KEYS).toEqual(["initial-general", "initial-cac-supplement"]);
    expect(PAPER_PACKET_EXTRACTION_SCHEMAS.map((schema) => schema.formKey)).toEqual([
      "initial-general",
      "initial-cac-supplement",
    ]);
    // Derived, not hand-written: building from the definition object gives the
    // same thing the registry-backed accessor gives.
    expect(getPaperExtractionSchema("initial-general")).toEqual(buildExtractionSchema(GENERAL));
    expect(getPaperExtractionSchema("initial-cac-supplement")).toEqual(buildExtractionSchema(SUPPLEMENT));
    expect(getPaperExtractionSchema("not-a-form")).toBeUndefined();
  });

  it("covers 100% of the General Application — fields[] AND table cells", () => {
    const schema = getPaperExtractionSchema("initial-general")!;
    const expected = expectedIds(GENERAL);
    const covered = schema.fields.map((field) => field.fieldId);

    for (const id of [...expected.fields, ...expected.tableCells]) {
      expect(covered, `General Application field missing from extraction schema: ${id}`).toContain(id);
    }
    // ...and nothing invented that is not on the form.
    expect(new Set(covered)).toEqual(new Set([...expected.fields, ...expected.tableCells]));

    const counts = countExtractionFields(schema);
    expect(counts.fromFields).toBe(expected.fields.length);
    expect(counts.fromTableCells).toBe(expected.tableCells.length);
    expect(counts).toEqual({
      total: 93,
      fromFields: 49,
      fromTableCells: 44,
      extractable: 84,
      signatures: 4,
      preprinted: 5,
    });
  });

  it("covers 100% of the CAC Supplement — fields[] AND table cells", () => {
    const schema = getPaperExtractionSchema("initial-cac-supplement")!;
    const expected = expectedIds(SUPPLEMENT);
    const covered = schema.fields.map((field) => field.fieldId);

    for (const id of [...expected.fields, ...expected.tableCells]) {
      expect(covered, `CAC Supplement field missing from extraction schema: ${id}`).toContain(id);
    }
    expect(new Set(covered)).toEqual(new Set([...expected.fields, ...expected.tableCells]));

    const counts = countExtractionFields(schema);
    expect(counts.fromFields).toBe(expected.fields.length);
    expect(counts.fromTableCells).toBe(expected.tableCells.length);
    expect(counts).toEqual({
      total: 195,
      fromFields: 147,
      fromTableCells: 48,
      extractable: 180,
      signatures: 15,
      preprinted: 0,
    });
  });

  it("would fail if table cells were dropped — they are a third of the packet", () => {
    // Guards the main trap in this chunk: a fields[]-only schema is not 100%.
    const totals = PAPER_PACKET_EXTRACTION_SCHEMAS.map(countExtractionFields);
    expect(totals.reduce((sum, counts) => sum + counts.total, 0)).toBe(288);
    expect(totals.reduce((sum, counts) => sum + counts.fromTableCells, 0)).toBe(92);
    for (const counts of totals) expect(counts.fromTableCells).toBeGreaterThan(0);
    // Named cells from the two biggest logs, including the last row of each.
    const general = getPaperExtractionSchema("initial-general")!;
    expect(getExtractionField(general, "education-history-table-r5-major")).toBeDefined();
    expect(getExtractionField(general, "other-credentials-table-r3-status")).toBeDefined();
    expect(getExtractionField(general, "association-certificates-table-r1-title")).toBeDefined();
    const supplement = getPaperExtractionSchema("initial-cac-supplement")!;
    expect(getExtractionField(supplement, "education-log-table-r12-sponsor")).toBeDefined();
    expect(getExtractionField(supplement, "education-log-table-r1-course-title")).toBeDefined();
  });

  it("uses the same field ids the digital form stores, so a value can be written into a draft", () => {
    for (const formKey of PAPER_PACKET_FORM_KEYS) {
      const schema = getPaperExtractionSchema(formKey)!;
      const digital = listNativeFields(getNativeFormSchema(formKey)!).map((field) => field.id);
      expect(new Set(schema.fields.map((field) => field.fieldId)), formKey).toEqual(new Set(digital));
      // No duplicate ids, so an extracted value can never land on two fields.
      const ids = schema.fields.map((field) => field.fieldId);
      expect(new Set(ids).size, formKey).toBe(ids.length);
    }
  });

  it("takes every page reference from the form definition's pdfPage — never invented", () => {
    for (const [formKey, form] of [
      ["initial-general", GENERAL],
      ["initial-cac-supplement", SUPPLEMENT],
    ] as const) {
      const schema = getPaperExtractionSchema(formKey)!;
      for (const field of schema.fields) {
        const section = sectionOf(form, field.fieldId);
        expect(section, `${formKey}: no section for ${field.fieldId}`).toBeDefined();
        expect(field.page, `${formKey}: ${field.fieldId}`).toBe(section!.pdfPage);
        expect(field.sectionId).toBe(section!.id);
        expect(field.sectionTitle).toBe(section!.title);
        expect(Number.isInteger(field.page) && field.page >= 1).toBe(true);
      }
      expect(schema.pages).toEqual([...schema.pages].sort((a, b) => a - b));
      expect(new Set(schema.pages)).toEqual(new Set(form.sections.map((section) => section.pdfPage)));
    }
    expect(getPaperExtractionSchema("initial-general")!.pages).toEqual([3, 4, 5, 6, 7, 8, 9, 14, 16]);
  });

  it("marks signature lines as not extractable — a signature is never read as a value", () => {
    for (const [formKey, form] of [
      ["initial-general", GENERAL],
      ["initial-cac-supplement", SUPPLEMENT],
    ] as const) {
      const schema = getPaperExtractionSchema(formKey)!;
      const definitionSignatures = form.sections.flatMap((section) =>
        (section.fields ?? []).filter((field) => field.type === "signature").map((field) => field.id),
      );
      expect(definitionSignatures.length, formKey).toBeGreaterThan(0);

      for (const id of definitionSignatures) {
        const field = getExtractionField(schema, id);
        expect(field, `${formKey}: signature ${id} missing`).toBeDefined();
        expect(field!.kind).toBe("signature");
        expect(field!.extractable).toBe(false);
        expect(field!.notExtractable).toBe("signature");
      }
      // Nothing else claims to be a signature, and no signature slipped through
      // as extractable.
      expect(schema.fields.filter((field) => field.kind === "signature").map((field) => field.fieldId).sort()).toEqual(
        [...definitionSignatures].sort(),
      );
      expect(schema.fields.every((field) => field.kind !== "signature" || !field.extractable)).toBe(true);

      // What is recorded instead: presence plus page, in one fixed literal.
      const signatures = blankSignatures(schema);
      expect(signatures.map((signature) => signature.fieldId).sort()).toEqual([...definitionSignatures].sort());
      for (const signature of signatures) {
        expect(signature.signed).toBe(false);
        expect(signature.value).toBe(`Signed on paper, page ${signature.page}`);
      }
      // Signature lines are absent from the value side entirely.
      const valueIds = new Set(blankExtraction(schema).map((value) => value.fieldId));
      for (const id of definitionSignatures) expect(valueIds.has(id)).toBe(false);
    }
    expect(paperSignatureValue(7)).toBe("Signed on paper, page 7");
    const residency = getExtractionField(getPaperExtractionSchema("initial-general")!, "residency-signature")!;
    expect(paperSignatureValue(residency.page)).toBe("Signed on paper, page 7");
  });

  it("lets every readable field come back absent, with a confidence slot and a page", () => {
    for (const schema of PAPER_PACKET_EXTRACTION_SCHEMAS) {
      const blank = blankExtraction(schema);
      const extractable = schema.fields.filter((field) => field.extractable);
      expect(blank.length, schema.formKey).toBe(extractable.length);
      expect(blank.length).toBeGreaterThan(0);
      for (const value of blank) {
        // "Never invent values": absent is a first-class answer for every field.
        expect(value.value, `${schema.formKey}: ${value.fieldId}`).toBeNull();
        expect(value.confidence).toBeNull();
        expect(value.page).toBe(getExtractionField(schema, value.fieldId)!.page);
      }
    }
  });

  it("treats a table's fixed first column as pre-printed, and labels the rest of the row", () => {
    const schema = getPaperExtractionSchema("initial-general")!;
    const levels = ["High School", "GED", "College", "Graduate School", "Graduate School"];
    levels.forEach((label, index) => {
      const row = index + 1;
      const level = getExtractionField(schema, `education-history-table-r${row}-level`)!;
      expect(level.extractable).toBe(false);
      expect(level.notExtractable).toBe("preprinted");
      expect(level.table?.rowLabel).toBe(label);
      // The writable cells of the row carry the printed label so the reader
      // knows which row it is reading.
      const school = getExtractionField(schema, `education-history-table-r${row}-school`)!;
      expect(school.extractable).toBe(true);
      expect(school.table).toEqual({ tableId: "education-history-table", row, columnId: "school", rowLabel: label });
    });
    // A table with no fixed column has every cell writable.
    const log = getPaperExtractionSchema("initial-cac-supplement")!.fields.filter(
      (field) => field.table?.tableId === "education-log-table",
    );
    expect(log.length).toBe(48);
    expect(log.every((field) => field.extractable && field.table?.rowLabel === undefined)).toBe(true);
  });

  it("records who fills each line, so supervisor/evaluator pages are not read as the applicant's", () => {
    const schema = getPaperExtractionSchema("initial-cac-supplement")!;
    const signerSections = SUPPLEMENT.sections.filter((section) => section.signerSection);
    expect(signerSections.length).toBeGreaterThan(0);
    for (const section of signerSections) {
      const fields = schema.fields.filter((field) => field.sectionId === section.id);
      expect(fields.length, section.id).toBeGreaterThan(0);
      for (const field of fields) {
        expect(field.completedBy, field.fieldId).toBe("signer");
        expect(field.signerRole).toBe(section.signerSection!.role);
      }
    }
    expect(getExtractionField(schema, "exp-supervisor-signature")!.signerRole).toBe("Supervisor");
    expect(getExtractionField(schema, "eval-certify-signature")!.signerRole).toBe("Evaluator");
    // Applicant sections stay applicant sections.
    const applicantName = getExtractionField(schema, "applicant-name")!;
    expect(applicantName.completedBy).toBe("applicant");
    expect(applicantName.signerRole).toBeUndefined();
    expect(getExtractionField(getPaperExtractionSchema("initial-general")!, "name-last")!.completedBy).toBe("applicant");
  });

  it("lists prose-only sections as reference, so nothing looks accidentally uncovered", () => {
    const general = getPaperExtractionSchema("initial-general")!;
    expect(general.referenceSections.map((section) => section.sectionId)).toEqual([
      "naadac-ethical-standards",
      "disciplinary-procedures",
      "exam-information",
    ]);
    expect(getPaperExtractionSchema("initial-cac-supplement")!.referenceSections.map((s) => s.sectionId)).toEqual([
      "recertification-info",
    ]);
    // Every section of each form is either represented by fields or declared
    // reference-only — no section can be silently skipped.
    for (const [formKey, form] of [
      ["initial-general", GENERAL],
      ["initial-cac-supplement", SUPPLEMENT],
    ] as const) {
      const schema = getPaperExtractionSchema(formKey)!;
      const withFields = new Set(schema.fields.map((field) => field.sectionId));
      const reference = new Set(schema.referenceSections.map((section) => section.sectionId));
      for (const section of form.sections) {
        expect(withFields.has(section.id) || reference.has(section.id), `${formKey}: ${section.id}`).toBe(true);
      }
      for (const section of schema.referenceSections) {
        const definition = form.sections.find((candidate) => candidate.id === section.sectionId)!;
        expect((definition.fields ?? []).length).toBe(0);
        expect(definition.table).toBeUndefined();
        expect(section.page).toBe(definition.pdfPage);
      }
    }
  });

  it("maps each printed answer shape to an extraction kind", () => {
    const general = getPaperExtractionSchema("initial-general")!;
    expect(getExtractionField(general, "name-last")!.kind).toBe("text");
    expect(getExtractionField(general, "birth-date")!.kind).toBe("date");
    expect(getExtractionField(general, "checklist-application")!.kind).toBe("checkbox");
    expect(getExtractionField(general, "background-denied")!.kind).toBe("yes-no");
    expect(getExtractionField(general, "background-explanation")!.kind).toBe("long-text");
    expect(getExtractionField(general, "ethics-signature")!.kind).toBe("signature");
    expect(getExtractionField(general, "education-history-table-r3-school")!.kind).toBe("text");
    // Required-ness and printed instructions ride along for the reader.
    expect(getExtractionField(general, "name-last")!.required).toBe(true);
    expect(getExtractionField(general, "name-middle")!.required).toBe(false);
    expect(getExtractionField(general, "email")!.guidance).toContain("exam registration");
    const rating = getExtractionField(getPaperExtractionSchema("initial-cac-supplement")!, "eval-quality-empathy")!;
    expect(rating.guidance).toContain("N/A, N/K, or 1-5");
  });

  it("never logs a field value or a page image", () => {
    const source = readFileSync(path.join(__dirname, "..", "src", "lib", "paper-extraction-schema.ts"), "utf8");
    expect(source).not.toMatch(/console\./);
  });
});
