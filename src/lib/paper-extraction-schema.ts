import type { NativeField, NativeFieldType, NativeFormSchema, NativeSection } from "@/lib/native-schemas/types";
import { getNativeFormSchema, tableFieldId } from "@/lib/native-form-schemas";

// ABCAC — EXTRACTION SCHEMA for a scanned paper application packet.
//
// A member who mailed or dropped off a paper packet still has to end up with a
// real digital application. The schema in this file is the contract handed to a
// model that reads the scanned pages: it says exactly which lines exist on the
// paper form, what shape each answer has, and which page of the packet each
// line is printed on.
//
// IT IS DERIVED, NEVER HAND-MAINTAINED. Every entry is generated from the
// native form definitions that the portal already renders
// (src/lib/native-schemas/*, assembled by src/lib/native-form-schemas.ts), so
// the extraction schema cannot drift away from the form a member actually
// fills. Add a field to a form definition and it appears here; rename one and
// it is renamed here. There is no parallel list of field ids to keep in sync.
//
// Three rules from the program brief are encoded in the types below rather than
// left to a prompt:
//
//  1. NEVER INVENT VALUES. Every field is allowed to come back absent — see
//     `ExtractedValue.value: string | null` and `blankExtraction()`. A blank
//     line on paper stays blank in the draft; it is never filled in from
//     context, from another field, or from the member's record.
//  2. EVERY VALUE CARRIES CONFIDENCE AND A PAGE. `ExtractedValue` has both, and
//     the page comes from `NativeSection.pdfPage` on the form definition — the
//     page reference is derived, never guessed by the model.
//  3. SIGNATURES ARE NEVER COPIED. Signature lines are in the schema with
//     `extractable: false` / `notExtractable: "signature"`, so there is no
//     field for a model to return a signature value in. All that is recorded is
//     whether the line was signed and on which page — see `ExtractedSignature`
//     and `paperSignatureValue()`.
//
// Nothing in this module logs a field value or a page image, and nothing here
// calls a model, touches storage, or writes a draft: this chunk is the schema
// and its coverage proof only.

/** Shape of a single answer as it is printed on the paper form. */
export type ExtractionKind = "text" | "long-text" | "date" | "checkbox" | "yes-no" | "signature";

/** Why a line on the form has no readable value. */
export type NotExtractableReason =
  /** A signature line. The mark is never read or copied — only its presence. */
  | "signature"
  /** A label pre-printed on the form (a table's fixed first column). Nothing was written. */
  | "preprinted";

/** Where an entry came from in the form definition. */
export type ExtractionOrigin = "field" | "table-cell";

/** One line on the paper form that the extractor is asked about. */
export type ExtractionField = {
  /**
   * Identical to the digital field id, so an extracted value can be written
   * straight into a draft annotation's `fieldId` in a later chunk.
   */
  fieldId: string;
  formKey: string;
  sectionId: string;
  sectionTitle: string;
  /** The question or column heading as printed on the form. */
  label: string;
  kind: ExtractionKind;
  /** Page of the paper packet this line is printed on (from `NativeSection.pdfPage`). */
  page: number;
  /** False for signature lines and pre-printed labels. */
  extractable: boolean;
  notExtractable?: NotExtractableReason;
  required: boolean;
  origin: ExtractionOrigin;
  /** Who writes on this line on paper. */
  completedBy: "applicant" | "signer";
  /** Role of the invited signer, when `completedBy` is "signer". */
  signerRole?: string;
  /** Instructions printed with the field, to help the reader locate it. */
  guidance?: string;
  /** Table provenance, for `origin: "table-cell"`. */
  table?: { tableId: string; row: number; columnId: string; rowLabel?: string };
};

/** A reference-only section — prose on the page with nothing to fill in. */
export type ExtractionReferenceSection = { sectionId: string; title: string; page: number };

/** The extraction contract for one form of the packet. */
export type ExtractionSchema = {
  formKey: string;
  title: string;
  /** Pages of the paper form, ascending. */
  pages: number[];
  fields: ExtractionField[];
  /**
   * Sections deliberately carrying no fields (codes of ethics text, exam
   * information, disciplinary procedures...). Listed so coverage can show they
   * were excluded on purpose rather than missed.
   */
  referenceSections: ExtractionReferenceSection[];
};

/** One answer read off a scanned page. `value: null` means "not filled in". */
export type ExtractedValue = {
  fieldId: string;
  /**
   * What was written, or null when the line is blank or unreadable. Never a
   * guess: an absent answer stays absent.
   */
  value: string | null;
  /** 0..1 confidence in `value`; null whenever `value` is null. */
  confidence: number | null;
  /** Page the answer was read from, taken from the schema, not from the model. */
  page: number;
};

/**
 * A signature line. The signature itself is never read, stored or copied — only
 * that the line was signed, and where.
 */
export type ExtractedSignature = {
  fieldId: string;
  signed: boolean;
  page: number;
  /** Literal text recorded in place of the signature; never the member's name. */
  value: string;
};

/** Counts used by the coverage test and by admin review copy. */
export type ExtractionFieldCounts = {
  total: number;
  fromFields: number;
  fromTableCells: number;
  extractable: number;
  signatures: number;
  preprinted: number;
};

/**
 * The exact text recorded where a paper signature was found. Keeping it in one
 * function means every caller produces the same literal and no caller is
 * tempted to transcribe the name on the line.
 */
export function paperSignatureValue(page: number): string {
  return `Signed on paper, page ${page}`;
}

function kindOf(type: NativeFieldType): ExtractionKind {
  switch (type) {
    case "signature":
      return "signature";
    case "date":
      return "date";
    case "check":
      return "checkbox";
    case "yesno":
      return "yes-no";
    case "textarea":
      return "long-text";
    default:
      return "text";
  }
}

function guidanceOf(field: NativeField): string | undefined {
  const parts = [
    field.hint,
    field.placeholder ? `Expected value: ${field.placeholder}.` : null,
    field.detailLabel ? `Follow-up line printed on the form: "${field.detailLabel}".` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" ") : undefined;
}

function sectionAuthor(section: NativeSection): Pick<ExtractionField, "completedBy" | "signerRole"> {
  return section.signerSection
    ? { completedBy: "signer", signerRole: section.signerSection.role }
    : { completedBy: "applicant" };
}

/** Entries for the plain fields of a section (`section.fields[]`). */
function fieldEntries(formKey: string, section: NativeSection): ExtractionField[] {
  const author = sectionAuthor(section);
  return (section.fields ?? []).map((field) => {
    const signature = field.type === "signature";
    const guidance = guidanceOf(field);
    return {
      fieldId: field.id,
      formKey,
      sectionId: section.id,
      sectionTitle: section.title,
      label: field.label,
      kind: kindOf(field.type),
      page: section.pdfPage,
      extractable: !signature,
      ...(signature ? { notExtractable: "signature" as const } : {}),
      required: Boolean(field.required),
      origin: "field" as const,
      ...author,
      ...(guidance ? { guidance } : {}),
    };
  });
}

/**
 * Entries for a section's table (`section.table`). A table is rows x columns
 * cells — every one of them is a line a member can write on, and a coverage
 * check that only walked `section.fields[]` would miss all of them. Cells
 * covered by `fixedFirstColumn` are labels pre-printed on the form, so they are
 * listed as not extractable and their text is carried onto the rest of the row
 * as `rowLabel` so the reader knows which row it is looking at.
 */
function tableEntries(formKey: string, section: NativeSection): ExtractionField[] {
  const table = section.table;
  if (!table) return [];
  const author = sectionAuthor(section);
  return Array.from({ length: table.rows }, (_, row) =>
    table.columns.map((column, columnIndex): ExtractionField => {
      const rowLabel = table.fixedFirstColumn?.[row];
      const preprinted = columnIndex === 0 && Boolean(rowLabel);
      return {
        fieldId: tableFieldId(table.id, row, column.id),
        formKey,
        sectionId: section.id,
        sectionTitle: section.title,
        label: `${column.label} (row ${row + 1})`,
        kind: "text",
        page: section.pdfPage,
        extractable: !preprinted,
        ...(preprinted ? { notExtractable: "preprinted" as const } : {}),
        required: false,
        origin: "table-cell" as const,
        ...author,
        table: { tableId: table.id, row: row + 1, columnId: column.id, ...(rowLabel ? { rowLabel } : {}) },
      };
    }),
  ).flat();
}

/**
 * Derive the extraction schema for one native form definition. This is the only
 * place entries are created, and it reads nothing but the form definition.
 */
export function buildExtractionSchema(form: NativeFormSchema): ExtractionSchema {
  const fields = form.sections.flatMap((section) => [
    ...fieldEntries(form.formKey, section),
    ...tableEntries(form.formKey, section),
  ]);
  const referenceSections = form.sections
    .filter((section) => !(section.fields ?? []).length && !section.table)
    .map((section) => ({ sectionId: section.id, title: section.title, page: section.pdfPage }));
  const pages = Array.from(new Set(form.sections.map((section) => section.pdfPage))).sort((a, b) => a - b);
  return {
    formKey: form.formKey,
    title: form.intro?.title ?? form.formKey,
    pages,
    fields,
    referenceSections,
  };
}

/** Extraction schema for any form key the portal renders natively. */
export function getPaperExtractionSchema(formKey: string): ExtractionSchema | undefined {
  const form = getNativeFormSchema(formKey);
  return form ? buildExtractionSchema(form) : undefined;
}

/**
 * The paper packet an initial CAC applicant mails in: the General Application
 * Manual plus the CAC Supplemental Application Manual.
 */
export const PAPER_PACKET_FORM_KEYS = ["initial-general", "initial-cac-supplement"] as const;

export type PaperPacketFormKey = (typeof PAPER_PACKET_FORM_KEYS)[number];

/** Both forms of the paper packet, in the order they are bound. */
export const PAPER_PACKET_EXTRACTION_SCHEMAS: ExtractionSchema[] = PAPER_PACKET_FORM_KEYS.map((formKey) => {
  const schema = getPaperExtractionSchema(formKey);
  if (!schema) throw new Error(`No native form definition for packet form "${formKey}"`);
  return schema;
});

export function getExtractionField(schema: ExtractionSchema, fieldId: string): ExtractionField | undefined {
  return schema.fields.find((field) => field.fieldId === fieldId);
}

export function countExtractionFields(schema: ExtractionSchema): ExtractionFieldCounts {
  return {
    total: schema.fields.length,
    fromFields: schema.fields.filter((field) => field.origin === "field").length,
    fromTableCells: schema.fields.filter((field) => field.origin === "table-cell").length,
    extractable: schema.fields.filter((field) => field.extractable).length,
    signatures: schema.fields.filter((field) => field.notExtractable === "signature").length,
    preprinted: schema.fields.filter((field) => field.notExtractable === "preprinted").length,
  };
}

/**
 * The starting point for every extraction: every readable field absent, with no
 * confidence. A reader fills in only what it can actually see, so a field that
 * is never mentioned stays null instead of acquiring a made-up value.
 */
export function blankExtraction(schema: ExtractionSchema): ExtractedValue[] {
  return schema.fields
    .filter((field) => field.extractable)
    .map((field) => ({ fieldId: field.fieldId, value: null, confidence: null, page: field.page }));
}

/**
 * The starting point for every signature line: unsigned, with the page it sits
 * on and the literal stand-in text already filled in.
 */
export function blankSignatures(schema: ExtractionSchema): ExtractedSignature[] {
  return schema.fields
    .filter((field) => field.notExtractable === "signature")
    .map((field) => ({
      fieldId: field.fieldId,
      signed: false,
      page: field.page,
      value: paperSignatureValue(field.page),
    }));
}
