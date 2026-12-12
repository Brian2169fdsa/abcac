import { describe, expect, it, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import {
  EMPTY_USAGE,
  LOW_CONFIDENCE_THRESHOLD,
  MAX_FIELDS_PER_CALL,
  PAPER_EXTRACTION_MAX_TOKENS,
  PAPER_EXTRACTION_MODEL,
  PAPER_EXTRACTION_MODEL_VERSION,
  PaperExtractionError,
  addUsage,
  buildChunkOutputSchema,
  buildChunkPrompt,
  buildExtractionSystemPrompt,
  buildScanContentBlock,
  clampConfidence,
  normalizeChunkResult,
  paperScanMediaType,
  parseStructuredObject,
  planExtractionChunks,
  runPaperExtraction,
  summarizeExtraction,
  type ExtractionChunk,
} from "@/lib/paper-extraction";
import {
  PAPER_PACKET_EXTRACTION_SCHEMAS,
  PAPER_PACKET_FORM_KEYS,
  countExtractionFields,
  getPaperExtractionSchema,
  paperSignatureValue,
} from "@/lib/paper-extraction-schema";

// ---------------------------------------------------------------------------
// Chunk 3 — reading a scanned paper packet.
//
// NO LIVE MODEL CALL HAPPENS HERE. `runPaperExtraction` takes an injectable
// client, so these tests hand it a fake whose `messages.stream()` records the
// exact request body and replies with a canned structured output. That makes
// two different things testable without a key:
//
//   * THE REQUEST SURFACE — the model id and the parameters that `claude-opus-5-5`
//     accepts and rejects (thinking always on, no sampling parameters, no forced
//     tool choice, structured outputs instead of prose, streaming, no document
//     citations alongside a format).
//   * THE RESULT HANDLING — above all the NEVER-INVENT rule: a line the model
//     does not report, reports as null, reports as whitespace, or reports under
//     an id that is not a readable line of that chunk must come out null with a
//     null confidence, and a signature line must come out as Chunk 2's own
//     "Signed on paper, page N" literal and nothing else.
// ---------------------------------------------------------------------------

const GENERAL = getPaperExtractionSchema("initial-general")!;
const SUPPLEMENT = getPaperExtractionSchema("initial-cac-supplement")!;
const SCAN = { base64: "JVBERi0xLjQK", mediaType: "application/pdf" as const };

type Reply = {
  json?: unknown;
  text?: string;
  stopReason?: string;
  usage?: Partial<Anthropic.Usage>;
  throws?: boolean;
};

/** A client that records every request and replies from a queue. */
function fakeClient(replies: Reply[] = []) {
  const requests: Array<Record<string, unknown>> = [];
  const create = () => {
    throw new Error("the extractor must stream, not call messages.create");
  };
  const stream = (params: Record<string, unknown>) => {
    requests.push(params);
    const reply = replies[requests.length - 1] ?? {};
    if (reply.throws) throw new Error("connection reset");
    return {
      finalMessage: async () => ({
        stop_reason: reply.stopReason ?? "end_turn",
        content: [{ type: "text", text: reply.text ?? JSON.stringify(reply.json ?? { fields: [] }) }],
        usage: reply.usage ?? { input_tokens: 1000, output_tokens: 200 },
      }),
    };
  };
  return { client: { messages: { stream, create } } as unknown as Anthropic, requests };
}

/** A one-page chunk of the General Application, for the focused tests. */
function chunkOf(formKey: string, page: number): ExtractionChunk {
  const schema = getPaperExtractionSchema(formKey)!;
  const chunk = planExtractionChunks(schema, 1).find((candidate) => candidate.pages.includes(page));
  return chunk!;
}

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

// --- Chunk planning ----------------------------------------------------------

describe("planExtractionChunks", () => {
  it("covers every readable line of a form exactly once and no others", () => {
    for (const schema of PAPER_PACKET_EXTRACTION_SCHEMAS) {
      const chunks = planExtractionChunks(schema);
      const planned = chunks.flatMap((chunk) => chunk.fields.map((field) => field.fieldId));
      const expected = schema.fields.filter((field) => field.extractable).map((field) => field.fieldId);
      expect(new Set(planned).size).toBe(planned.length);
      expect([...planned].sort()).toEqual([...expected].sort());
    }
  });

  it("never asks about a pre-printed table label (the fixedFirstColumn trap)", () => {
    // listNativeFields() presents these five cells as ordinary editable fields,
    // but the UI renders them as printed labels: a value written there would go
    // nowhere. They must not be in a request at all.
    const preprinted = GENERAL.fields.filter((field) => field.notExtractable === "preprinted").map((f) => f.fieldId);
    expect(preprinted.length).toBe(5);
    const planned = planExtractionChunks(GENERAL).flatMap((chunk) => chunk.fields.map((field) => field.fieldId));
    for (const id of preprinted) expect(planned).not.toContain(id);
  });

  it("never asks the model to transcribe a signature line", () => {
    for (const schema of PAPER_PACKET_EXTRACTION_SCHEMAS) {
      const chunks = planExtractionChunks(schema);
      const askedFor = chunks.flatMap((chunk) => chunk.fields.map((field) => field.fieldId));
      const signatures = schema.fields.filter((field) => field.notExtractable === "signature").map((f) => f.fieldId);
      for (const id of signatures) expect(askedFor).not.toContain(id);
      // ...but each signature line is still carried for a presence check.
      const presence = chunks.flatMap((chunk) => chunk.signatureFields.map((field) => field.fieldId));
      expect([...presence].sort()).toEqual([...signatures].sort());
    }
  });

  it("keeps a page whole and the pages of a chunk in order", () => {
    const chunks = planExtractionChunks(SUPPLEMENT);
    const seen = new Set<number>();
    let previous = 0;
    for (const chunk of chunks) {
      expect(chunk.pages).toEqual([...chunk.pages].sort((a, b) => a - b));
      for (const page of chunk.pages) {
        expect(seen.has(page)).toBe(false);
        seen.add(page);
        expect(page).toBeGreaterThan(previous);
        previous = page;
      }
      // Every field of a chunk sits on one of that chunk's pages.
      for (const field of chunk.fields) expect(chunk.pages).toContain(field.page);
    }
  });

  it("splits the 180-line CAC supplement into several calls, the General into fewer", () => {
    const supplementChunks = planExtractionChunks(SUPPLEMENT);
    expect(supplementChunks.length).toBeGreaterThan(1);
    for (const chunk of supplementChunks) {
      expect(chunk.index).toBeGreaterThanOrEqual(1);
      expect(chunk.total).toBe(supplementChunks.length);
    }
    // A chunk only exceeds the cap when one page alone does.
    for (const chunk of supplementChunks) {
      if (chunk.fields.length > MAX_FIELDS_PER_CALL) expect(chunk.pages.length).toBe(1);
    }
    expect(planExtractionChunks(GENERAL).length).toBeLessThan(supplementChunks.length);
  });
});

// --- Structured output schema ------------------------------------------------

describe("buildChunkOutputSchema", () => {
  it("offers a slot for exactly this chunk's readable lines and nothing else", () => {
    const chunk = planExtractionChunks(GENERAL)[0];
    const schema = buildChunkOutputSchema(chunk) as {
      additionalProperties: boolean;
      properties: { fields?: { items: { properties: { fieldId: { enum: string[] } }; additionalProperties: boolean } } };
    };
    expect(schema.additionalProperties).toBe(false);
    const enumIds = schema.properties.fields!.items.properties.fieldId.enum;
    expect([...enumIds].sort()).toEqual(chunk.fields.map((field) => field.fieldId).sort());
    expect(schema.properties.fields!.items.additionalProperties).toBe(false);
  });

  it("asks for signature lines only as a list of ids, never as values", () => {
    const chunk = planExtractionChunks(GENERAL).find((candidate) => candidate.signatureFields.length)!;
    const schema = buildChunkOutputSchema(chunk) as {
      properties: {
        fields: { items: { properties: { fieldId: { enum: string[] } } } };
        signedSignatureLines: { items: { enum: string[] } };
      };
    };
    const signatureIds = chunk.signatureFields.map((field) => field.fieldId);
    expect([...schema.properties.signedSignatureLines.items.enum].sort()).toEqual([...signatureIds].sort());
    for (const id of signatureIds) {
      expect(schema.properties.fields.items.properties.fieldId.enum).not.toContain(id);
    }
  });

  it("leaves out a section it has nothing to ask about", () => {
    const noSignatures: ExtractionChunk = { ...planExtractionChunks(GENERAL)[0], signatureFields: [] };
    expect(Object.keys((buildChunkOutputSchema(noSignatures) as { properties: object }).properties)).toEqual(["fields"]);
    const onlySignatures: ExtractionChunk = { ...planExtractionChunks(GENERAL)[0], fields: [] };
    const built = buildChunkOutputSchema({ ...onlySignatures, signatureFields: GENERAL.fields.filter((f) => f.notExtractable === "signature") });
    expect(Object.keys((built as { properties: object }).properties)).toEqual(["signedSignatureLines"]);
  });
});

// --- The request body --------------------------------------------------------

describe("the request sent to the model", () => {
  it("uses claude-opus-5-5 with the parameters that model accepts, and no others", async () => {
    const chunks = planExtractionChunks(GENERAL).length;
    const { client, requests } = fakeClient(Array.from({ length: chunks }, () => ({ json: { fields: [] } })));
    await runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client });

    expect(requests.length).toBe(chunks);
    for (const request of requests) {
      expect(request.model).toBe("claude-opus-5-5");
      expect(PAPER_EXTRACTION_MODEL).toBe("claude-opus-5-5");
      // Thinking is always on for this model: sending any thinking config, a
      // budget, or a sampling parameter is a 400.
      expect(request).not.toHaveProperty("thinking");
      expect(request).not.toHaveProperty("temperature");
      expect(request).not.toHaveProperty("top_p");
      expect(request).not.toHaveProperty("top_k");
      // Forced tool choice is a 400 on this model; there are no tools at all.
      expect(request).not.toHaveProperty("tool_choice");
      expect(request).not.toHaveProperty("tools");
      expect(request.max_tokens).toBe(PAPER_EXTRACTION_MAX_TOKENS);

      const outputConfig = request.output_config as { effort: string; format: { type: string; schema: unknown } };
      expect(outputConfig.effort).toBe("high");
      expect(outputConfig.format.type).toBe("json_schema");
      expect(outputConfig.format.schema).toBeTruthy();
    }
  });

  it("sends the scan as a cached base64 document block with no citations", async () => {
    const { client, requests } = fakeClient();
    await runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client });
    const content = (requests[0].messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
    const document = content[0] as { type: string; source: Record<string, string>; cache_control: unknown; citations?: unknown };
    expect(document.type).toBe("document");
    expect(document.source.type).toBe("base64");
    expect(document.source.media_type).toBe("application/pdf");
    expect(document.source.data).toBe(SCAN.base64);
    expect(document.source.data).not.toContain("\n");
    // output_config.format and document citations are mutually exclusive (400).
    expect(document.citations).toBeUndefined();
    // The scan is the big, identical part of every call: it carries the cache
    // breakpoint so later calls read it at the cache price.
    expect(document.cache_control).toEqual({ type: "ephemeral" });
    expect((content[1] as { type: string }).type).toBe("text");
  });

  it("sends an image block for a photographed packet", () => {
    expect(buildScanContentBlock({ base64: "aaa", mediaType: "image/png" })).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "aaa" },
      cache_control: { type: "ephemeral" },
    });
  });

  it("streams rather than waiting on one big non-streaming response", async () => {
    // fakeClient's `create` throws: a 264-field extraction must not use it.
    const { client } = fakeClient();
    await expect(runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client })).resolves.toBeTruthy();
  });

  it("tells the reader never to invent and never to copy a signature", () => {
    const system = buildExtractionSystemPrompt().toLowerCase();
    expect(system).toContain("never invent a value");
    expect(system).toContain("never transcribe a signature");
    const chunk = planExtractionChunks(GENERAL).find((candidate) => candidate.signatureFields.length)!;
    const prompt = buildChunkPrompt(GENERAL, chunk);
    expect(prompt).toContain(GENERAL.title);
    for (const field of chunk.fields.slice(0, 5)) {
      expect(prompt).toContain(field.fieldId);
      expect(prompt).toContain(field.label);
    }
    expect(prompt.toLowerCase()).toContain("never the name written on it");
  });
});

// --- Never invent ------------------------------------------------------------

describe("normalizeChunkResult — never invent a value", () => {
  const chunk = chunkOf("initial-general", 4);

  it("leaves every line null when the model reports nothing", () => {
    const { values } = normalizeChunkResult(chunk, { fields: [] });
    expect(values.length).toBe(chunk.fields.length);
    for (const value of values) {
      expect(value.value).toBeNull();
      expect(value.confidence).toBeNull();
      expect(value.page).toBe(chunk.fields.find((field) => field.fieldId === value.fieldId)!.page);
    }
  });

  it("leaves every line null when there is no reply at all", () => {
    const { values, signatures } = normalizeChunkResult(chunk, null);
    expect(values.every((value) => value.value === null && value.confidence === null)).toBe(true);
    expect(signatures.every((signature) => signature.signed === false)).toBe(true);
  });

  it("treats null, whitespace and a non-string value as not filled in", () => {
    const [a, b, c] = chunk.fields;
    const { values } = normalizeChunkResult(chunk, {
      fields: [
        { fieldId: a.fieldId, value: null, confidence: 0.9 },
        { fieldId: b.fieldId, value: "   ", confidence: 0.9 },
        { fieldId: c.fieldId, value: 42, confidence: 0.9 },
      ],
    });
    for (const id of [a.fieldId, b.fieldId, c.fieldId]) {
      const value = values.find((entry) => entry.fieldId === id)!;
      expect(value.value).toBeNull();
      // A confidence without a value would be a confident blank — refused.
      expect(value.confidence).toBeNull();
    }
  });

  it("drops a value reported under an id that is not a readable line of this chunk", () => {
    const { values, signatures } = normalizeChunkResult(chunk, {
      fields: [
        { fieldId: "not-a-field-at-all", value: "Smith", confidence: 1 },
        { fieldId: "education-history-table-r1-level", value: "High School", confidence: 1 },
        { fieldId: "background-signature", value: "Jane Q. Applicant", confidence: 1 },
      ],
    });
    expect(values.every((value) => value.value === null)).toBe(true);
    expect(signatures.every((signature) => signature.signed === false)).toBe(true);
  });

  it("keeps a value the model did report, trimmed, with a clamped confidence", () => {
    const field = chunk.fields[0];
    const { values } = normalizeChunkResult(chunk, {
      fields: [{ fieldId: field.fieldId, value: "  Reinhart  ", confidence: 1.4 }],
    });
    const value = values.find((entry) => entry.fieldId === field.fieldId)!;
    expect(value.value).toBe("Reinhart");
    expect(value.confidence).toBe(1);
  });

  it("keeps a value whose confidence is unusable, but with a null confidence", () => {
    const field = chunk.fields[0];
    const { values } = normalizeChunkResult(chunk, {
      fields: [{ fieldId: field.fieldId, value: "Reinhart", confidence: "very sure" }],
    });
    const value = values.find((entry) => entry.fieldId === field.fieldId)!;
    expect(value.value).toBe("Reinhart");
    expect(value.confidence).toBeNull();
  });
});

// --- Signatures --------------------------------------------------------------

describe("normalizeChunkResult — signatures are recorded, never copied", () => {
  const chunk = planExtractionChunks(GENERAL).find((candidate) => candidate.signatureFields.length)!;
  const signatureField = chunk.signatureFields[0];

  it("records presence with Chunk 2's own literal", () => {
    const { signatures } = normalizeChunkResult(chunk, {
      fields: [],
      signedSignatureLines: [signatureField.fieldId],
    });
    const signature = signatures.find((entry) => entry.fieldId === signatureField.fieldId)!;
    expect(signature.signed).toBe(true);
    expect(signature.value).toBe(paperSignatureValue(signatureField.page));
    expect(signature.value).toBe(`Signed on paper, page ${signatureField.page}`);
  });

  it("ignores a name the model tries to attach to a signature line", () => {
    const { signatures, values } = normalizeChunkResult(chunk, {
      fields: [{ fieldId: signatureField.fieldId, value: "Jane Q. Applicant", confidence: 0.99 }],
      signedSignatureLines: [signatureField.fieldId],
    });
    const signature = signatures.find((entry) => entry.fieldId === signatureField.fieldId)!;
    expect(signature.value).toBe(paperSignatureValue(signatureField.page));
    expect(JSON.stringify(signatures)).not.toContain("Jane");
    expect(JSON.stringify(values)).not.toContain("Jane");
  });

  it("leaves an unsigned line unsigned and ignores an unknown signature id", () => {
    const { signatures } = normalizeChunkResult(chunk, { fields: [], signedSignatureLines: ["made-up-signature"] });
    expect(signatures.every((signature) => signature.signed === false)).toBe(true);
  });
});

// --- Stop reasons and bad replies -------------------------------------------

describe("the reply is checked before it is read", () => {
  const codes: Array<[Reply, string]> = [
    [{ stopReason: "refusal" }, "model_refusal"],
    [{ stopReason: "max_tokens" }, "model_truncated"],
    [{ text: "I had a look at the packet and..." }, "invalid_model_response"],
    [{ throws: true }, "model_error"],
  ];

  for (const [reply, code] of codes) {
    it(`fails closed with ${code} rather than half a packet`, async () => {
      const { client } = fakeClient([reply]);
      await expect(runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client })).rejects.toMatchObject({
        name: "PaperExtractionError",
        code,
      });
    });
  }

  it("refuses an unknown form instead of guessing one", async () => {
    const { client } = fakeClient();
    await expect(runPaperExtraction({ scan: SCAN, formKeys: ["no-such-form"], client })).rejects.toMatchObject({
      code: "unknown_form",
    });
  });

  it("says not_configured rather than calling a provider with no key", async () => {
    await expect(runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"] })).rejects.toMatchObject({
      code: "not_configured",
    });
  });

  it("carries only a code — never a provider message or a page", () => {
    const error = new PaperExtractionError("model_error");
    expect(error.message).toBe("model_error");
  });
});

// --- The whole packet --------------------------------------------------------

describe("runPaperExtraction over the full CAC paper packet", () => {
  it("returns every readable line of both forms, blank by default", async () => {
    const chunks = PAPER_PACKET_FORM_KEYS.map((key) => planExtractionChunks(getPaperExtractionSchema(key)!).length);
    const total = chunks.reduce((sum, count) => sum + count, 0);
    const { client, requests } = fakeClient(Array.from({ length: total }, () => ({ json: { fields: [] } })));
    const result = await runPaperExtraction({ scan: SCAN, formKeys: PAPER_PACKET_FORM_KEYS, client });

    expect(requests.length).toBe(total);
    expect(result.forms.map((form) => form.formKey)).toEqual([...PAPER_PACKET_FORM_KEYS]);
    expect(result.modelVersion).toBe(PAPER_EXTRACTION_MODEL_VERSION);

    const counts = PAPER_PACKET_FORM_KEYS.map((key) => countExtractionFields(getPaperExtractionSchema(key)!));
    result.forms.forEach((form, index) => {
      expect(form.values.length).toBe(counts[index].extractable);
      expect(form.signatures.length).toBe(counts[index].signatures);
      expect(form.values.every((value) => value.value === null)).toBe(true);
    });
    // 264 readable lines and 19 signature lines across the packet (Chunk 2).
    expect(result.forms.reduce((sum, form) => sum + form.values.length, 0)).toBe(264);
    expect(result.forms.reduce((sum, form) => sum + form.signatures.length, 0)).toBe(19);
  });

  it("keeps an answer read in one chunk when a later chunk reports nothing", async () => {
    const generalChunks = planExtractionChunks(GENERAL);
    const first = generalChunks[0].fields[0];
    const replies: Reply[] = generalChunks.map((chunk, index) =>
      index === 0 ? { json: { fields: [{ fieldId: first.fieldId, value: "Reinhart", confidence: 0.97 }] } } : { json: { fields: [] } },
    );
    const { client } = fakeClient(replies);
    const result = await runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client });
    const value = result.forms[0].values.find((entry) => entry.fieldId === first.fieldId)!;
    expect(value.value).toBe("Reinhart");
    expect(value.confidence).toBe(0.97);
    expect(result.forms[0].values.filter((entry) => entry.value !== null).length).toBe(1);
  });

  it("adds up tokens across the calls and prices the packet", async () => {
    const chunks = planExtractionChunks(GENERAL).length;
    const { client } = fakeClient(
      Array.from({ length: chunks }, (_, index) => ({
        json: { fields: [] },
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          ...(index === 0 ? { cache_creation_input_tokens: 20000 } : { cache_read_input_tokens: 20000 }),
        },
      })),
    );
    const result = await runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client });
    expect(result.usage.calls).toBe(chunks);
    expect(result.usage.inputTokens).toBe(100 * chunks);
    expect(result.usage.cacheWriteTokens).toBe(20000);
    expect(result.usage.cacheReadTokens).toBe(20000 * (chunks - 1));
    expect(result.usage.costCents).toBeGreaterThan(0);
  });
});

// --- Summary and small helpers ----------------------------------------------

describe("summarizeExtraction", () => {
  it("counts what was read, what stayed blank and what needs checking", async () => {
    const chunks = planExtractionChunks(GENERAL);
    const [clear, shaky, unscored] = chunks[0].fields;
    const { client } = fakeClient(
      chunks.map((chunk, index) =>
        index === 0
          ? {
              json: {
                fields: [
                  { fieldId: clear.fieldId, value: "Clear", confidence: 0.99 },
                  { fieldId: shaky.fieldId, value: "Maybe", confidence: 0.4 },
                  { fieldId: unscored.fieldId, value: "Unscored", confidence: null },
                ],
                signedSignatureLines: chunk.signatureFields.map((field) => field.fieldId),
              },
            }
          : { json: { fields: [] } },
      ),
    );
    const result = await runPaperExtraction({ scan: SCAN, formKeys: ["initial-general"], client });
    const summary = summarizeExtraction(result);
    expect(summary.readable).toBe(84);
    expect(summary.filled).toBe(3);
    expect(summary.blank).toBe(81);
    // Below the threshold, and "no confidence at all", both need checking.
    expect(summary.lowConfidence).toBe(2);
    expect(summary.signatureLines).toBe(4);
    expect(LOW_CONFIDENCE_THRESHOLD).toBeLessThan(1);
  });
});

describe("small helpers", () => {
  it("maps a stored path to the matching content block type", () => {
    expect(paperScanMediaType("uid/applications/1_packet.pdf")).toBe("application/pdf");
    expect(paperScanMediaType("uid/a.JPG")).toBe("image/jpeg");
    expect(paperScanMediaType("uid/a.jpeg")).toBe("image/jpeg");
    expect(paperScanMediaType("uid/a.png")).toBe("image/png");
    // The bucket accepts nothing else (migration 054), so neither do we.
    expect(paperScanMediaType("uid/a.heic")).toBeNull();
    expect(paperScanMediaType("uid/packet")).toBeNull();
  });

  it("clamps a confidence and refuses a non-number", () => {
    expect(clampConfidence(0.5)).toBe(0.5);
    expect(clampConfidence(-2)).toBe(0);
    expect(clampConfidence(9)).toBe(1);
    expect(clampConfidence("0.25")).toBe(0.25);
    expect(clampConfidence(null)).toBeNull();
    expect(clampConfidence("sure")).toBeNull();
  });

  it("parses a structured reply, with or without surrounding noise", () => {
    expect(parseStructuredObject('{"fields":[]}')).toEqual({ fields: [] });
    expect(parseStructuredObject('```json\n{"fields":[]}\n```')).toEqual({ fields: [] });
    expect(parseStructuredObject("not json")).toBeNull();
    expect(parseStructuredObject("[1,2]")).toBeNull();
    expect(parseStructuredObject("")).toBeNull();
  });

  it("starts usage at zero", () => {
    expect(EMPTY_USAGE.calls).toBe(0);
    expect(addUsage(EMPTY_USAGE, null).calls).toBe(1);
  });
});

// --- The no-logging rule, as a property of the file --------------------------

describe("the extractor logs nothing", () => {
  it("contains no console call at all", () => {
    // A field value, a page image or a model response must never reach a log.
    // The simplest guarantee is that this module cannot log: same discipline as
    // Chunk 2's own module test.
    const source = readFileSync(path.join(process.cwd(), "src/lib/paper-extraction.ts"), "utf8");
    expect(source).not.toMatch(/console\s*\./);
  });
});
