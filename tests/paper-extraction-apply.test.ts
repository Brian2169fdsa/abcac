import { describe, expect, it } from "vitest";
import type { DigitalFormDocument } from "@/lib/digital-form-types";
import { getNativeFormSchema, makeNativeAnnotation } from "@/lib/native-form-schemas";
import { isDigitalFormComplete } from "@/lib/digital-form-progress";
import {
  blankExtraction,
  blankSignatures,
  getPaperExtractionSchema,
  paperSignatureValue,
  type ExtractedSignature,
  type ExtractedValue,
} from "@/lib/paper-extraction-schema";
import { LOW_CONFIDENCE_THRESHOLD, PAPER_EXTRACTION_MODEL_VERSION, type PaperExtractionResult } from "@/lib/paper-extraction";
import { applyExtractionToDocuments, confidenceBand, flaggedFields } from "@/lib/paper-extraction-apply";

// ---------------------------------------------------------------------------
// The minimum of Chunk 4: a finished reading becomes the member's own draft.
//
// These tests drive the real merge against the real form definitions and then
// read the result back the way NativeFormEditor does (annotation looked up by
// fieldId), so "the value landed in the draft" means the member actually sees
// it in the form — not merely that an annotation exists somewhere.
//
// The four refusals are the point of this file: nothing invented, no signature
// copied, nothing written into a pre-printed label, and nothing the member
// typed overwritten.
// ---------------------------------------------------------------------------

const GENERAL = getPaperExtractionSchema("initial-general")!;
const SUPPLEMENT = getPaperExtractionSchema("initial-cac-supplement")!;
const GENERAL_NATIVE = getNativeFormSchema("initial-general")!;
const PACKET_KEYS = ["initial-general", "initial-cac-supplement"];

function emptyPacket(): DigitalFormDocument[] {
  return PACKET_KEYS.map((formKey) => ({ formKey, annotations: [] }));
}

/** A finished result with only the named answers filled in. */
function resultWith(
  entries: Record<string, { value: string | null; confidence: number | null }>,
  signed: string[] = [],
): PaperExtractionResult {
  const forms = [GENERAL, SUPPLEMENT].map((schema) => {
    const values: ExtractedValue[] = blankExtraction(schema).map((value) =>
      entries[value.fieldId] ? { ...value, ...entries[value.fieldId] } : value,
    );
    const signatures: ExtractedSignature[] = blankSignatures(schema).map((signature) =>
      signed.includes(signature.fieldId) ? { ...signature, signed: true } : signature,
    );
    return { formKey: schema.formKey, title: schema.title, values, signatures };
  });
  return {
    modelVersion: PAPER_EXTRACTION_MODEL_VERSION,
    forms,
    usage: { calls: 1, inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costCents: 0 },
  };
}

/** What the form editor shows in a field. */
function shown(documents: DigitalFormDocument[], formKey: string, fieldId: string): string {
  const document = documents.find((entry) => entry.formKey === formKey);
  return document?.annotations.find((annotation) => annotation.fieldId === fieldId)?.value ?? "";
}

describe("applyExtractionToDocuments", () => {
  it("puts a read answer where the member will see it, as the editor's own annotation", () => {
    const result = resultWith({ "name-last": { value: "Reinhart", confidence: 0.98 } });
    const outcome = applyExtractionToDocuments(emptyPacket(), result);

    expect(outcome.appliedFields).toBe(1);
    expect(shown(outcome.documents, "initial-general", "name-last")).toBe("Reinhart");

    // The annotation must be byte-identical to the one the member would create
    // by typing, or the editor would end up with two for one field.
    const field = GENERAL_NATIVE.sections.flatMap((section) => section.fields ?? []).find((entry) => entry.id === "name-last")!;
    const page = GENERAL.fields.find((entry) => entry.fieldId === "name-last")!.page;
    const typed = makeNativeAnnotation(GENERAL_NATIVE, field, page, "Reinhart", "applicant");
    const written = outcome.documents
      .find((document) => document.formKey === "initial-general")!
      .annotations.find((annotation) => annotation.fieldId === "name-last")!;
    expect(written).toEqual(typed);
  });

  it("does not invent: a line left blank on paper stays blank in the draft", () => {
    const result = resultWith({ "name-last": { value: null, confidence: null } });
    const outcome = applyExtractionToDocuments(emptyPacket(), result);
    expect(outcome.appliedFields).toBe(0);
    expect(outcome.appliedSignatures).toBe(0);
    for (const document of outcome.documents) expect(document.annotations.length).toBe(0);
  });

  it("never overwrites what the member typed", () => {
    const documents = emptyPacket();
    const field = GENERAL_NATIVE.sections.flatMap((section) => section.fields ?? []).find((entry) => entry.id === "name-last")!;
    documents[0].annotations.push(makeNativeAnnotation(GENERAL_NATIVE, field, 4, "Mine", "applicant"));

    const outcome = applyExtractionToDocuments(documents, resultWith({ "name-last": { value: "Theirs", confidence: 0.99 } }));
    expect(shown(outcome.documents, "initial-general", "name-last")).toBe("Mine");
    expect(outcome.appliedFields).toBe(0);
    expect(outcome.keptMemberEntries).toBe(1);
    // ...and the packet handed in is not mutated in place.
    expect(documents[0].annotations.length).toBe(1);
  });

  it("fills a field the member left empty, even when an empty annotation already exists", () => {
    const documents = emptyPacket();
    const field = GENERAL_NATIVE.sections.flatMap((section) => section.fields ?? []).find((entry) => entry.id === "name-last")!;
    documents[0].annotations.push(makeNativeAnnotation(GENERAL_NATIVE, field, 4, "", "applicant"));
    const outcome = applyExtractionToDocuments(documents, resultWith({ "name-last": { value: "Reinhart", confidence: 0.9 } }));
    expect(shown(outcome.documents, "initial-general", "name-last")).toBe("Reinhart");
    expect(outcome.documents[0].annotations.filter((annotation) => annotation.fieldId === "name-last").length).toBe(1);
  });

  it("records a paper signature as 'Signed on paper, page N' and never a name", () => {
    const signature = GENERAL.fields.find((field) => field.notExtractable === "signature")!;
    const outcome = applyExtractionToDocuments(emptyPacket(), resultWith({}, [signature.fieldId]));
    expect(outcome.appliedSignatures).toBe(1);
    expect(shown(outcome.documents, "initial-general", signature.fieldId)).toBe(paperSignatureValue(signature.page));
    expect(shown(outcome.documents, "initial-general", signature.fieldId)).toBe(`Signed on paper, page ${signature.page}`);
    const written = outcome.documents[0].annotations.find((annotation) => annotation.fieldId === signature.fieldId)!;
    expect(written.type).toBe("signature");
  });

  it("writes nothing for a signature line that was not signed", () => {
    const outcome = applyExtractionToDocuments(emptyPacket(), resultWith({}, []));
    expect(outcome.appliedSignatures).toBe(0);
    for (const document of outcome.documents) expect(document.annotations.length).toBe(0);
  });

  it("refuses a value aimed at a signature field, however it got into the result", () => {
    // A tampered or buggy result that carries a transcribed signature must not
    // be able to put it into the draft: the schema's flag is the gate.
    const signature = GENERAL.fields.find((field) => field.notExtractable === "signature")!;
    const result = resultWith({});
    result.forms[0].values.push({ fieldId: signature.fieldId, value: "Jane Q. Applicant", confidence: 1, page: signature.page });
    const outcome = applyExtractionToDocuments(emptyPacket(), result);
    expect(outcome.appliedFields).toBe(0);
    expect(JSON.stringify(outcome.documents)).not.toContain("Jane");
  });

  it("refuses a value aimed at a pre-printed table label", () => {
    // listNativeFields() calls these editable; the editor prints them. A value
    // written here would silently vanish in the UI, so it is refused.
    const preprinted = GENERAL.fields.filter((field) => field.notExtractable === "preprinted");
    expect(preprinted.length).toBe(5);
    const result = resultWith({});
    for (const field of preprinted) {
      result.forms[0].values.push({ fieldId: field.fieldId, value: "High School", confidence: 1, page: field.page });
    }
    const outcome = applyExtractionToDocuments(emptyPacket(), result);
    expect(outcome.appliedFields).toBe(0);
    for (const field of preprinted) expect(shown(outcome.documents, "initial-general", field.fieldId)).toBe("");
  });

  it("writes a supervisor's own lines as the signer's, not the applicant's", () => {
    const signerField = SUPPLEMENT.fields.find((field) => field.completedBy === "signer" && field.extractable)!;
    const outcome = applyExtractionToDocuments(
      emptyPacket(),
      resultWith({ [signerField.fieldId]: { value: "Sunrise Recovery", confidence: 0.95 } }),
    );
    const written = outcome.documents
      .find((document) => document.formKey === "initial-cac-supplement")!
      .annotations.find((annotation) => annotation.fieldId === signerField.fieldId)!;
    expect(written.author).toBe("signer");
  });

  it("writes table cells, which is where most of the logs live", () => {
    const cell = SUPPLEMENT.fields.find((field) => field.origin === "table-cell" && field.extractable)!;
    const outcome = applyExtractionToDocuments(
      emptyPacket(),
      resultWith({ [cell.fieldId]: { value: "Pharmacology of Addiction", confidence: 0.88 } }),
    );
    expect(shown(outcome.documents, "initial-cac-supplement", cell.fieldId)).toBe("Pharmacology of Addiction");
  });

  it("reopens only the form it changed, so the member re-confirms it", () => {
    const documents = emptyPacket().map((document) => ({ ...document, completed: true, completedAt: "2026-01-01T00:00:00.000Z" }));
    const field = GENERAL_NATIVE.sections.flatMap((section) => section.fields ?? []).find((entry) => entry.id === "name-last")!;
    documents[0].annotations.push(makeNativeAnnotation(GENERAL_NATIVE, field, 4, "", "applicant"));
    documents[1].annotations.push(makeNativeAnnotation(GENERAL_NATIVE, field, 4, "something", "applicant"));

    const outcome = applyExtractionToDocuments(documents, resultWith({ "name-last": { value: "Reinhart", confidence: 0.9 } }));
    expect(isDigitalFormComplete(outcome.documents[0])).toBe(false);
    expect(outcome.documents[1].completed).toBe(true);
  });

  it("ignores a form the packet does not contain", () => {
    const outcome = applyExtractionToDocuments(
      [{ formKey: "initial-general", annotations: [] }],
      resultWith({ "name-last": { value: "Reinhart", confidence: 0.9 }, "applicant-last-name": { value: "Reinhart", confidence: 0.9 } }),
    );
    expect(outcome.documents.length).toBe(1);
    expect(outcome.documents[0].formKey).toBe("initial-general");
  });
});

describe("flaggedFields", () => {
  it("flags a shaky reading and an unscored one, but not a clear one", () => {
    const result = resultWith({
      "name-last": { value: "Clear", confidence: 0.99 },
      "name-first": { value: "Shaky", confidence: 0.42 },
      "name-middle": { value: "Unscored", confidence: null },
    });
    const flagged = flaggedFields(result);
    const ids = flagged.map((field) => field.fieldId);
    expect(ids).toContain("name-first");
    expect(ids).toContain("name-middle");
    expect(ids).not.toContain("name-last");

    const shaky = flagged.find((field) => field.fieldId === "name-first")!;
    expect(shaky.band).toBe("check");
    expect(shaky.value).toBe("Shaky");
    expect(shaky.formTitle).toBe(GENERAL.title);
    expect(shaky.page).toBe(GENERAL.fields.find((field) => field.fieldId === "name-first")!.page);
    expect(shaky.label).toBe(GENERAL.fields.find((field) => field.fieldId === "name-first")!.label);
    expect(flagged.find((field) => field.fieldId === "name-middle")!.band).toBe("unreadable");
    // Least confident first — an unscored value sorts ahead of a scored one.
    expect(flagged[0].fieldId).toBe("name-middle");
  });

  it("never flags a line that was left blank", () => {
    expect(flaggedFields(resultWith({ "name-last": { value: null, confidence: null } }))).toEqual([]);
  });

  it("bands a confidence the way the member is shown it", () => {
    expect(confidenceBand(null)).toBe("unreadable");
    expect(confidenceBand(LOW_CONFIDENCE_THRESHOLD)).toBe("clear");
    expect(confidenceBand(LOW_CONFIDENCE_THRESHOLD - 0.01)).toBe("check");
    expect(confidenceBand(1)).toBe("clear");
  });
});
