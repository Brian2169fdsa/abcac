import Anthropic from "@anthropic-ai/sdk";
import { getAnthropicClient, isAssistantConfigured } from "@/lib/assistant/anthropic";
import {
  blankExtraction,
  blankSignatures,
  getPaperExtractionSchema,
  paperSignatureValue,
  type ExtractedSignature,
  type ExtractedValue,
  type ExtractionField,
  type ExtractionSchema,
} from "@/lib/paper-extraction-schema";

// ABCAC — READING A SCANNED PAPER APPLICATION PACKET (paper-to-digital, Chunk 3).
//
// A member who filled the ABCAC application in by hand uploads the scan; this
// module hands those pages to the model together with the extraction schema
// Chunk 2 derived from the real form definitions
// (src/lib/paper-extraction-schema.ts) and returns the answers it could read,
// each with a confidence and the page it came from. Nothing here writes a
// draft, touches storage, or logs anything — the caller
// (src/lib/paper-extraction-jobs.ts) owns the job row and the member copy.
//
// THE FOUR HARD RULES, AS CODE RATHER THAN PROMPT TEXT
//
//  1. NEVER INVENT A VALUE. Every call starts from `blankExtraction()` (every
//     field absent, confidence null) and the model's answer only ever
//     OVERWRITES a field it actually reported. A field it does not mention,
//     reports as null, or reports with an unusable value stays null with null
//     confidence — see `normalizeChunkResult`. No default, no inference from a
//     neighbouring field, no copy from the member's record.
//  2. SIGNATURES ARE NEVER TRANSCRIBED. Signature lines are not in the
//     structured-output schema's value list at all; the model is asked only
//     WHICH signature lines carry a mark, as an enum of ids. The text stored is
//     always `paperSignatureValue(page)` from Chunk 2's module, produced here,
//     never a string that came back from the model.
//  3. NO PAGE IMAGE OR FIELD VALUE IS EVER LOGGED. There is no logging call of
//     any kind in this file — asserted by tests/paper-extraction.test.ts — and errors are
//     raised as `PaperExtractionError` with a short CODE, never with a provider
//     message, a response body, or document bytes attached.
//  4. NOTHING OPTS INTO PROVIDER TRAINING. The Anthropic API does not train on
//     API inputs by default and no flag here changes that; the request carries
//     only the model, token limits, `output_config` and the content blocks.
//
// MODEL SURFACE (claude-opus-5-5 — current generation, more capable and cheaper
// than the assistant's claude-opus-4-8 at $4/$20 per MTok vs $5/$25):
//   * thinking is ALWAYS ON — `thinking` is omitted entirely. `{type:"disabled"}`
//     and `budget_tokens` both return 400 on this model at every effort level.
//   * no `temperature` / `top_p` / `top_k` — rejected.
//   * no forced `tool_choice` and in fact no tools: the response is constrained
//     with STRUCTURED OUTPUTS (`output_config.format`) instead, so the reply is
//     the extraction schema's own shape rather than prose to be parsed.
//     `output_config.format` is incompatible with document `citations`, so
//     citations are off — page numbers come from the form definition
//     (`ExtractionField.page`), never from the model.
//   * depth is set explicitly with `output_config.effort` (this model defaults
//     to `medium`).
//   * STREAMING (`.stream().finalMessage()`): a 264-field packet is a large
//     `max_tokens`, and a non-streaming request of that size can hit the HTTP
//     timeout.

/** Current-generation Opus. NOT the assistant's `ASSISTANT_MODEL`. */
export const PAPER_EXTRACTION_MODEL = "claude-opus-5-5";

/** Reading cramped handwriting off a scan is worth the extra depth. */
export const PAPER_EXTRACTION_EFFORT: "low" | "medium" | "high" | "xhigh" | "max" = "high";

/** Streaming, so a large ceiling costs nothing but headroom. */
export const PAPER_EXTRACTION_MAX_TOKENS = 32000;

/** Bump when the prompt or the request surface changes — it rides on `modelVersion`. */
export const PAPER_EXTRACTION_PROMPT_VERSION = "paper-extract-1";

/** Recorded on every job so a stored result can be traced to what produced it. */
export const PAPER_EXTRACTION_MODEL_VERSION = `${PAPER_EXTRACTION_MODEL}/${PAPER_EXTRACTION_PROMPT_VERSION}`;

/**
 * At or above this confidence a value is shown as read normally; below it (and
 * whenever the model gave no usable confidence at all) the field is FLAGGED for
 * the member to check against their own pages before submitting.
 */
export const LOW_CONFIDENCE_THRESHOLD = 0.85;

/**
 * Most fields asked about in one call. The CAC Supplemental Application alone
 * has 180 readable lines; splitting it keeps each response small (so a
 * `max_tokens` truncation cannot cost the whole packet), keeps the model's
 * attention on a handful of pages at a time, and makes a single bad page
 * recoverable. The scan itself is sent once per call but cached, so extra calls
 * are cheap on input tokens.
 */
export const MAX_FIELDS_PER_CALL = 120;

/**
 * Published list prices for `claude-opus-5-5`, in cents per million tokens, so
 * a stored job can say what one packet cost. Cache writes are 1.25x input.
 */
const PRICE_CENTS_PER_MTOK = { input: 400, output: 2000, cacheWrite: 500, cacheRead: 20 };

/** Short machine codes. Never a provider message, never a field value. */
export type PaperExtractionErrorCode =
  | "not_configured"
  | "unsupported_media_type"
  | "unknown_form"
  | "model_error"
  | "model_refusal"
  | "model_truncated"
  | "invalid_model_response";

/** The only error this module raises. `message` is the code — nothing else. */
export class PaperExtractionError extends Error {
  readonly code: PaperExtractionErrorCode;
  constructor(code: PaperExtractionErrorCode) {
    super(code);
    this.name = "PaperExtractionError";
    this.code = code;
  }
}

/**
 * The scan, already fetched from the private bucket by the caller. Only the
 * three types the `member-documents` bucket accepts (migration 054) are
 * possible here, and the content block must match the file's own type.
 */
export type PaperScanMediaType = "application/pdf" | "image/jpeg" | "image/png";

export type PaperScan = { base64: string; mediaType: PaperScanMediaType };

/** Infer the media type from the stored object's path. `null` when unsupported. */
export function paperScanMediaType(path: string): PaperScanMediaType | null {
  const ext = (path.toLowerCase().split(".").pop() ?? "").trim();
  if (ext === "pdf") return "application/pdf";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  return null;
}

/** One model call: the fields of one form that sit on a contiguous run of pages. */
export type ExtractionChunk = {
  formKey: string;
  /** 1-based position within this form's chunks, for the prompt and for logs. */
  index: number;
  total: number;
  pages: number[];
  /** Readable lines asked about in this call (never signatures, never pre-printed). */
  fields: ExtractionField[];
  /** Signature lines on these pages — presence only, never transcribed. */
  signatureFields: ExtractionField[];
};

export type ExtractionUsage = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costCents: number;
};

export type ExtractedForm = {
  formKey: string;
  title: string;
  values: ExtractedValue[];
  signatures: ExtractedSignature[];
};

export type PaperExtractionResult = {
  modelVersion: string;
  forms: ExtractedForm[];
  usage: ExtractionUsage;
};

export const EMPTY_USAGE: ExtractionUsage = {
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  costCents: 0,
};

// --- Pure helpers (network-free, unit-tested) --------------------------------

/** Clamp to a finite 0..1 confidence, or `null` when there isn't one. */
export function clampConfidence(value: unknown): number | null {
  // null / undefined / "" must NOT become 0: "no confidence given" and "zero
  // confidence" read the same to a member but only the first is honest, and a
  // null confidence is what flags a value for checking.
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = typeof value === "string" ? value.trim() : "";
  if (typeof value === "string" && !text) return null;
  const n = typeof value === "number" ? value : Number(text);
  if (!Number.isFinite(n)) return null;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Split one form's readable lines into calls, grouped by the page they are
 * printed on and never splitting a page across two calls — a reader asked about
 * "page 7" should see every line on page 7 at once. Pre-printed table labels
 * are dropped here: `listNativeFields()` presents the five `fixedFirstColumn`
 * cells as ordinary editable fields, but the UI renders them as printed labels,
 * so a value written into one of those ids would silently go nowhere. The
 * schema's `extractable` flag (notExtractable: "preprinted") is the filter.
 */
export function planExtractionChunks(
  schema: ExtractionSchema,
  maxFieldsPerChunk: number = MAX_FIELDS_PER_CALL,
): ExtractionChunk[] {
  const cap = Math.max(1, Math.trunc(maxFieldsPerChunk));
  const pages = Array.from(new Set(schema.fields.map((field) => field.page))).sort((a, b) => a - b);
  const chunks: Array<Omit<ExtractionChunk, "index" | "total">> = [];
  for (const page of pages) {
    const onPage = schema.fields.filter((field) => field.page === page);
    const readable = onPage.filter((field) => field.extractable);
    const signatures = onPage.filter((field) => field.notExtractable === "signature");
    if (!readable.length && !signatures.length) continue;
    const current = chunks[chunks.length - 1];
    if (current && current.fields.length + readable.length <= cap) {
      current.pages.push(page);
      current.fields.push(...readable);
      current.signatureFields.push(...signatures);
    } else {
      chunks.push({
        formKey: schema.formKey,
        pages: [page],
        fields: [...readable],
        signatureFields: [...signatures],
      });
    }
  }
  return chunks.map((chunk, index) => ({ ...chunk, index: index + 1, total: chunks.length }));
}

/**
 * The structured-output JSON schema for one call. The `fieldId` enum contains
 * ONLY this chunk's readable field ids, so the model cannot return a value for
 * a signature line, for a pre-printed label, or for a field on another page:
 * there is no slot to put it in. Signature lines appear only as an enum of ids
 * under `signedSignatureLines`, which records presence and nothing else.
 */
export function buildChunkOutputSchema(chunk: ExtractionChunk): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  if (chunk.fields.length) {
    properties.fields = {
      type: "array",
      description: "One entry per line you could actually read. Omit a line you could not read.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["fieldId", "value", "confidence"],
        properties: {
          fieldId: { type: "string", enum: chunk.fields.map((field) => field.fieldId) },
          value: {
            type: ["string", "null"],
            maxLength: 2000,
            description: "Exactly what is written on the line. null when the line is blank or illegible.",
          },
          confidence: {
            type: ["number", "null"],
            minimum: 0,
            maximum: 1,
            description: "How sure you are of this value, 0..1. null when value is null.",
          },
        },
      },
    };
    required.push("fields");
  }
  if (chunk.signatureFields.length) {
    properties.signedSignatureLines = {
      type: "array",
      description:
        "Ids of the signature lines that carry a signature, initials or any handwritten mark. Never transcribe the signature itself.",
      items: { type: "string", enum: chunk.signatureFields.map((field) => field.fieldId) },
    };
    required.push("signedSignatureLines");
  }
  return { type: "object", additionalProperties: false, required, properties };
}

/** The rules of the job, identical for every call so it caches cleanly. */
export function buildExtractionSystemPrompt(): string {
  return [
    "You are transcribing a scanned, hand-completed ABCAC certification application so the applicant does not have to retype it.",
    "",
    "Absolute rules:",
    "1. NEVER INVENT A VALUE. Report only what is actually written on the page. If a line is blank, crossed out, illegible, or you cannot find it in the scan, either omit it or report its value as null. Never guess, never infer an answer from another line, never complete a partially written answer, and never fill a line from what you think it should say.",
    "2. Transcribe exactly what is written, including unusual spellings, abbreviations and punctuation. Do not correct, expand, reformat or tidy an answer. Dates stay as written.",
    "3. NEVER TRANSCRIBE A SIGNATURE. For a signature line, report only whether the line carries a mark, by listing its id. Never return the name on the line, and never put a name into any other field because you saw it on a signature line.",
    "4. Confidence is your own honest estimate for that one value: near 1 for clear printing you can read without effort, around 0.5 for handwriting you had to work out, low when you are unsure. A value you are unsure of with a low confidence is useful; a confident guess is not.",
    "5. For a checkbox or yes/no line report the answer actually marked (\"Yes\", \"No\", or for a checkbox \"Yes\" when it is ticked). If nothing is marked, the line is blank.",
    "",
    "The applicant will be shown every answer you return, with your confidence, and asked to check it before submitting. An answer you leave blank costs them one line of typing; an answer you invent could cost them their application.",
  ].join("\n");
}

/** How one line of the form is described to the reader. */
function describeField(field: ExtractionField): string {
  const parts = [`- id: ${field.fieldId}`];
  parts.push(`  page ${field.page}, section "${field.sectionTitle}"`);
  parts.push(`  label: ${field.label}`);
  parts.push(`  answer shape: ${field.kind}`);
  if (field.table) {
    const row = field.table.rowLabel
      ? `row ${field.table.row} (pre-printed row label: "${field.table.rowLabel}")`
      : `row ${field.table.row}`;
    parts.push(`  table "${field.table.tableId}", ${row}, column "${field.table.columnId}"`);
  }
  if (field.completedBy === "signer") {
    parts.push(`  filled in on paper by the applicant's ${field.signerRole ?? "signer"}, not the applicant`);
  }
  if (field.guidance) parts.push(`  printed guidance: ${field.guidance}`);
  return parts.join("\n");
}

/** The per-call instruction: which pages, which lines, and what to return. */
export function buildChunkPrompt(schema: ExtractionSchema, chunk: ExtractionChunk): string {
  const pageList = chunk.pages.join(", ");
  const lines = [
    `The attached file is a scan of a completed ABCAC paper application packet. It may contain more than one form; the form you are reading now is "${schema.title}" (${schema.formKey}).`,
    "",
    `Read ONLY page${chunk.pages.length === 1 ? "" : "s"} ${pageList} of that form${chunk.total > 1 ? ` (part ${chunk.index} of ${chunk.total} for this form)` : ""}. Page numbers are the printed pages of this form. The scan may start partway in, be out of order, or include other forms, so locate each page by its section heading and labels rather than by counting sheets. If you cannot find a page in the scan at all, report nothing for its lines.`,
    "",
    `There are ${chunk.fields.length} line${chunk.fields.length === 1 ? "" : "s"} to read on ${chunk.pages.length === 1 ? "this page" : "these pages"}:`,
    "",
    ...chunk.fields.map(describeField),
  ];
  if (chunk.signatureFields.length) {
    lines.push(
      "",
      `Signature lines on ${chunk.pages.length === 1 ? "this page" : "these pages"}. Report only whether each line carries a signature, initials or any handwritten mark — never the name written on it:`,
      "",
      ...chunk.signatureFields.map((field) => `- id: ${field.fieldId} (page ${field.page}, "${field.label}")`),
    );
  }
  lines.push(
    "",
    "Return one entry per line you could read. Leave out, or report as null, every line that is blank or that you cannot read with confidence.",
  );
  return lines.join("\n");
}

/** The content block for the scan — `document` for a PDF, `image` for a photo. */
export function buildScanContentBlock(scan: PaperScan): Anthropic.ContentBlockParam {
  // The document/image block is identical on every call for this packet and is
  // by far the largest part of the request, so it carries the cache breakpoint:
  // the second and later calls read the same pages at the cache-read price.
  if (scan.mediaType === "application/pdf") {
    return {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: scan.base64 },
      cache_control: { type: "ephemeral" },
    };
  }
  return {
    type: "image",
    source: { type: "base64", media_type: scan.mediaType, data: scan.base64 },
    cache_control: { type: "ephemeral" },
  };
}

/** Parse the structured-output reply. `null` when it is not a JSON object. */
export function parseStructuredObject(text: string): Record<string, unknown> | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * Fold one model reply onto the chunk's blank starting state.
 *
 * Starting from blank is what makes "never invent" structural rather than
 * hopeful: an unmentioned field, a field reported with a non-string value, an
 * unknown field id and a whitespace-only answer all leave the line null with a
 * null confidence. The page on every value comes from the schema.
 */
export function normalizeChunkResult(
  chunk: ExtractionChunk,
  raw: Record<string, unknown> | null,
): { values: ExtractedValue[]; signatures: ExtractedSignature[] } {
  const values: ExtractedValue[] = chunk.fields.map((field) => ({
    fieldId: field.fieldId,
    value: null,
    confidence: null,
    page: field.page,
  }));
  const signatures: ExtractedSignature[] = chunk.signatureFields.map((field) => ({
    fieldId: field.fieldId,
    signed: false,
    page: field.page,
    value: paperSignatureValue(field.page),
  }));
  if (!raw) return { values, signatures };

  const byId = new Map(values.map((value) => [value.fieldId, value]));
  const reported = Array.isArray(raw.fields) ? raw.fields : [];
  for (const entry of reported) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as { fieldId?: unknown; value?: unknown; confidence?: unknown };
    const fieldId = typeof row.fieldId === "string" ? row.fieldId : "";
    const target = byId.get(fieldId);
    // An id that is not a readable line of THIS chunk is dropped: that covers
    // every signature line, every pre-printed label, and anything invented.
    if (!target) continue;
    const text = typeof row.value === "string" ? row.value.trim().slice(0, 2000) : "";
    if (!text) {
      target.value = null;
      target.confidence = null;
      continue;
    }
    target.value = text;
    target.confidence = clampConfidence(row.confidence);
  }

  const signed = new Set(
    (Array.isArray(raw.signedSignatureLines) ? raw.signedSignatureLines : []).filter(
      (id): id is string => typeof id === "string",
    ),
  );
  for (const signature of signatures) {
    if (signed.has(signature.fieldId)) signature.signed = true;
    // `value` is never taken from the model: it is Chunk 2's literal for this page.
    signature.value = paperSignatureValue(signature.page);
  }

  return { values, signatures };
}

/** Add one response's usage to a running total, and price it. */
export function addUsage(total: ExtractionUsage, usage: Partial<Anthropic.Usage> | null | undefined): ExtractionUsage {
  const input = Number(usage?.input_tokens ?? 0) || 0;
  const output = Number(usage?.output_tokens ?? 0) || 0;
  const cacheWrite = Number(usage?.cache_creation_input_tokens ?? 0) || 0;
  const cacheRead = Number(usage?.cache_read_input_tokens ?? 0) || 0;
  const next = {
    calls: total.calls + 1,
    inputTokens: total.inputTokens + input,
    outputTokens: total.outputTokens + output,
    cacheWriteTokens: total.cacheWriteTokens + cacheWrite,
    cacheReadTokens: total.cacheReadTokens + cacheRead,
    costCents: 0,
  };
  next.costCents =
    (next.inputTokens * PRICE_CENTS_PER_MTOK.input +
      next.outputTokens * PRICE_CENTS_PER_MTOK.output +
      next.cacheWriteTokens * PRICE_CENTS_PER_MTOK.cacheWrite +
      next.cacheReadTokens * PRICE_CENTS_PER_MTOK.cacheRead) /
    1_000_000;
  return next;
}

/** Counts a member (or an admin) can be shown about a finished extraction. */
export type ExtractionSummary = {
  readable: number;
  filled: number;
  blank: number;
  lowConfidence: number;
  signaturesFound: number;
  signatureLines: number;
};

export function summarizeExtraction(result: PaperExtractionResult): ExtractionSummary {
  const summary: ExtractionSummary = {
    readable: 0,
    filled: 0,
    blank: 0,
    lowConfidence: 0,
    signaturesFound: 0,
    signatureLines: 0,
  };
  for (const form of result.forms) {
    for (const value of form.values) {
      summary.readable += 1;
      if (value.value === null) {
        summary.blank += 1;
        continue;
      }
      summary.filled += 1;
      if (value.confidence === null || value.confidence < LOW_CONFIDENCE_THRESHOLD) summary.lowConfidence += 1;
    }
    summary.signatureLines += form.signatures.length;
    summary.signaturesFound += form.signatures.filter((signature) => signature.signed).length;
  }
  return summary;
}

// --- The model call ----------------------------------------------------------

/** Join the text blocks of a reply. Non-text blocks (thinking) are ignored. */
function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

/** One model call for one chunk. Throws `PaperExtractionError` with a code. */
export async function extractChunk(
  client: Anthropic,
  schema: ExtractionSchema,
  chunk: ExtractionChunk,
  scan: PaperScan,
): Promise<{ values: ExtractedValue[]; signatures: ExtractedSignature[]; usage: Anthropic.Usage | null }> {
  let message: Anthropic.Message;
  try {
    const stream = client.messages.stream({
      model: PAPER_EXTRACTION_MODEL,
      max_tokens: PAPER_EXTRACTION_MAX_TOKENS,
      // No `thinking` (always on for this model), no temperature/top_p/top_k
      // (rejected), no tools and no forced tool_choice (rejected): the reply is
      // constrained by the schema below instead.
      output_config: {
        effort: PAPER_EXTRACTION_EFFORT,
        format: { type: "json_schema", schema: buildChunkOutputSchema(chunk) },
      },
      system: [
        { type: "text", text: buildExtractionSystemPrompt(), cache_control: { type: "ephemeral" } },
      ],
      messages: [
        {
          role: "user",
          content: [buildScanContentBlock(scan), { type: "text", text: buildChunkPrompt(schema, chunk) }],
        },
      ],
    });
    message = await stream.finalMessage();
  } catch {
    // The provider's own message is deliberately dropped here: it can quote the
    // request, and the request contains the member's pages.
    throw new PaperExtractionError("model_error");
  }

  // Check how it stopped BEFORE reading content: a refusal or a truncated reply
  // has no usable JSON in it, and half a packet must not pass as a whole one.
  if (message.stop_reason === "refusal") throw new PaperExtractionError("model_refusal");
  if (message.stop_reason === "max_tokens") throw new PaperExtractionError("model_truncated");

  const parsed = parseStructuredObject(textOf(message));
  if (!parsed) throw new PaperExtractionError("invalid_model_response");
  return { ...normalizeChunkResult(chunk, parsed), usage: message.usage ?? null };
}

/** Everything the extractor needs. `client` is injectable for tests. */
export type RunPaperExtractionInput = {
  scan: PaperScan;
  /** Packet forms, in the order they are bound. */
  formKeys: readonly string[];
  client?: Anthropic;
};

/**
 * Read a whole packet: every form, each form in page-grouped chunks, merged
 * onto Chunk 2's blank starting state. Throws `PaperExtractionError` with a
 * code; the caller turns that into a job status and one plain sentence.
 */
export async function runPaperExtraction({
  scan,
  formKeys,
  client,
}: RunPaperExtractionInput): Promise<PaperExtractionResult> {
  if (!client && !isAssistantConfigured()) throw new PaperExtractionError("not_configured");
  const anthropic = client ?? getAnthropicClient();

  const forms: ExtractedForm[] = [];
  let usage = EMPTY_USAGE;

  for (const formKey of formKeys) {
    const schema = getPaperExtractionSchema(formKey);
    if (!schema) throw new PaperExtractionError("unknown_form");

    // Blank first, always: whatever the model does or does not report, every
    // readable line of the form exists in the result, absent by default.
    const values = new Map(blankExtraction(schema).map((value) => [value.fieldId, value]));
    const signatures = new Map(blankSignatures(schema).map((signature) => [signature.fieldId, signature]));

    for (const chunk of planExtractionChunks(schema)) {
      const result = await extractChunk(anthropic, schema, chunk, scan);
      usage = addUsage(usage, result.usage);
      for (const value of result.values) values.set(value.fieldId, value);
      for (const signature of result.signatures) signatures.set(signature.fieldId, signature);
    }

    forms.push({
      formKey: schema.formKey,
      title: schema.title,
      values: Array.from(values.values()),
      signatures: Array.from(signatures.values()),
    });
  }

  return { modelVersion: PAPER_EXTRACTION_MODEL_VERSION, forms, usage };
}
