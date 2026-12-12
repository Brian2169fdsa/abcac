import type { DigitalFormDocument, FormAnnotation } from "@/lib/digital-form-types";
import { getNativeFormSchema, makeNativeAnnotation } from "@/lib/native-form-schemas";
import type { NativeFieldType } from "@/lib/native-schemas/types";
import {
  getPaperExtractionSchema,
  paperSignatureValue,
  type ExtractionField,
  type ExtractionKind,
} from "@/lib/paper-extraction-schema";
import { LOW_CONFIDENCE_THRESHOLD, type PaperExtractionResult } from "@/lib/paper-extraction";

// ABCAC — putting a read paper packet INTO the member's digital draft.
//
// This is the minimum of Chunk 4 that makes Chunk 3 usable end to end: the
// answers the model read off the scan become ordinary draft annotations, so the
// member opens their digital packet, sees their own application already filled
// in, checks the flagged lines, and submits through the EXISTING flow
// (saveDigitalApplication → "Submit complete packet"). Nothing new submits
// anything.
//
// Everything here is pure: in a packet and a result, out a packet. The server
// action saves the returned documents exactly as if the member had typed them.
//
// FOUR THINGS IT WILL NOT DO
//
//  1. It will not invent. Only a value the extraction actually holds is
//     written; `value: null` writes nothing at all, so a line left blank on
//     paper stays blank in the draft for the member to fill in themselves.
//  2. It will not write a signature read off the page. A signature field only
//     ever receives `paperSignatureValue(page)` — "Signed on paper, page N" —
//     and only when the extraction says that line carried a mark. A value that
//     came back from the model can never reach a signature field: `applyValue`
//     refuses any field the schema marks not-extractable.
//  3. It will not write into a PRE-PRINTED table label. `listNativeFields()`
//     enumerates the five `fixedFirstColumn` cells as editable fields, but
//     `NativeFormEditor` renders them as printed labels — a value written there
//     would silently vanish in the UI. The filter is the schema's
//     `notExtractable: "preprinted"` flag, never `listNativeFields()`.
//  4. It will not overwrite the member. A field the member has already typed
//     into keeps what they typed; the extraction only fills empty lines. Their
//     work is never replaced by a machine reading of it.

/** Confidence band a member can act on, rather than a bare number. */
export type ConfidenceBand = "clear" | "check" | "unreadable";

export function confidenceBand(confidence: number | null): ConfidenceBand {
  if (confidence === null) return "unreadable";
  return confidence >= LOW_CONFIDENCE_THRESHOLD ? "clear" : "check";
}

/** A value the member is asked to check against their own pages. */
export type FlaggedField = {
  formKey: string;
  formTitle: string;
  fieldId: string;
  sectionTitle: string;
  label: string;
  page: number;
  value: string;
  confidence: number | null;
  band: ConfidenceBand;
};

/**
 * Every value that was read but is NOT safe to trust unchecked: below the
 * confidence threshold, or with no usable confidence at all. Derived from the
 * stored result, so it is the same list before and after the answers are
 * applied.
 */
export function flaggedFields(result: PaperExtractionResult): FlaggedField[] {
  const flagged: FlaggedField[] = [];
  for (const form of result.forms) {
    const schema = getPaperExtractionSchema(form.formKey);
    if (!schema) continue;
    const byId = new Map(schema.fields.map((field) => [field.fieldId, field]));
    for (const value of form.values) {
      if (value.value === null) continue;
      const band = confidenceBand(value.confidence);
      if (band === "clear") continue;
      const field = byId.get(value.fieldId);
      if (!field || !field.extractable) continue;
      flagged.push({
        formKey: form.formKey,
        formTitle: form.title,
        fieldId: field.fieldId,
        sectionTitle: field.sectionTitle,
        label: field.label,
        page: value.page,
        value: value.value,
        confidence: value.confidence,
        band,
      });
    }
  }
  return flagged.sort((a, b) => (a.confidence ?? -1) - (b.confidence ?? -1));
}

/** The extraction kind, back in the form definition's own vocabulary. */
function nativeTypeFor(kind: ExtractionKind): NativeFieldType {
  switch (kind) {
    case "long-text":
      return "textarea";
    case "yes-no":
      return "yesno";
    case "checkbox":
      return "check";
    case "date":
      return "date";
    case "signature":
      return "signature";
    default:
      return "text";
  }
}

export type ApplyExtractionOutcome = {
  documents: DigitalFormDocument[];
  /** Readable lines written into the draft. */
  appliedFields: number;
  /** Signature lines recorded as signed on paper. */
  appliedSignatures: number;
  /** Lines the member had already filled in, so the extraction left them alone. */
  keptMemberEntries: number;
  /** Lines read but flagged for the member to check (see `flaggedFields`). */
  flagged: FlaggedField[];
};

/**
 * Write a finished extraction into the member's packet.
 *
 * `documents` is the packet exactly as the workspace holds it; the returned
 * documents are the same shape with the read answers added, and only forms the
 * packet actually contains are touched. A form marked complete is reopened
 * (`completed: false`) because its content changed and the member has to confirm
 * it again — the same thing that happens when they edit a field by hand.
 */
export function applyExtractionToDocuments(
  documents: DigitalFormDocument[],
  result: PaperExtractionResult,
): ApplyExtractionOutcome {
  const next = documents.map((document) => ({ ...document, annotations: [...document.annotations] }));
  let appliedFields = 0;
  let appliedSignatures = 0;
  let keptMemberEntries = 0;

  for (const form of result.forms) {
    const document = next.find((entry) => entry.formKey === form.formKey);
    const extraction = getPaperExtractionSchema(form.formKey);
    const native = getNativeFormSchema(form.formKey);
    // A form that is not part of this packet, or has no native (HTML) version
    // to write into, is skipped rather than guessed at.
    if (!document || !extraction || !native) continue;
    const byId = new Map(extraction.fields.map((field) => [field.fieldId, field]));

    /** Write one value, honouring the member's own entry and the field's flags. */
    const write = (field: ExtractionField | undefined, value: string, allowSignature: boolean): "written" | "kept" | "refused" => {
      if (!field) return "refused";
      // The only field that may receive a value WITHOUT being `extractable` is a
      // signature line, and only from `paperSignatureValue()` below.
      if (!field.extractable && !(allowSignature && field.notExtractable === "signature")) return "refused";
      if (field.notExtractable === "preprinted") return "refused";
      const existingIndex = document.annotations.findIndex((annotation) => annotation.fieldId === field.fieldId);
      if (existingIndex >= 0 && document.annotations[existingIndex].value.trim().length > 0) return "kept";
      const annotation: FormAnnotation = makeNativeAnnotation(
        native,
        { id: field.fieldId, label: field.label, type: nativeTypeFor(field.kind) },
        field.page,
        value,
        field.completedBy === "signer" ? "signer" : "applicant",
      );
      if (existingIndex >= 0) document.annotations[existingIndex] = annotation;
      else document.annotations.push(annotation);
      return "written";
    };

    let writtenHere = 0;

    for (const value of form.values) {
      if (value.value === null) continue;
      const outcome = write(byId.get(value.fieldId), value.value, false);
      if (outcome === "written") {
        appliedFields += 1;
        writtenHere += 1;
      }
      if (outcome === "kept") keptMemberEntries += 1;
    }

    for (const signature of form.signatures) {
      if (!signature.signed) continue;
      const field = byId.get(signature.fieldId);
      // The stored text is re-derived here rather than trusted from the row, so
      // the literal in the draft can only ever be Chunk 2's own.
      const outcome = write(field, paperSignatureValue(field?.page ?? signature.page), true);
      if (outcome === "written") {
        appliedSignatures += 1;
        writtenHere += 1;
      }
      if (outcome === "kept") keptMemberEntries += 1;
    }

    if (writtenHere > 0) {
      document.completed = false;
      document.completedAt = null;
    }
  }

  return { documents: next, appliedFields, appliedSignatures, keptMemberEntries, flagged: flaggedFields(result) };
}
