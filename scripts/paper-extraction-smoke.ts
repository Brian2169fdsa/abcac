/**
 * ONE live extraction against a SYNTHETIC paper packet, for verifying Chunk 3
 * against the real model without touching a single member's data.
 *
 * It builds a PDF from the extraction schema itself — one page per page of the
 * General Application Manual and the CAC Supplemental Application Manual, each
 * line printed with an obviously fake answer ("Jordan Testcase", "Example
 * Recovery Center") — then runs the real extractor over it and prints COUNTS
 * ONLY.
 *
 * NOTHING THE MODEL READ IS PRINTED. Not one field value, not one page, not the
 * response body: the output is how many lines came back filled, how the
 * confidences were distributed, which lines would be flagged, and what the
 * packet cost in tokens. That is the same discipline the product code follows
 * (see src/lib/paper-extraction.ts) and it is what makes this script safe to
 * run against a real packet too, should staff ever need to.
 *
 * Usage:
 *   ANTHROPIC_API_KEY=<key> npx tsx scripts/paper-extraction-smoke.ts [out.pdf]
 *
 * With no key it writes the synthetic PDF, says so, and exits 0 without
 * calling the provider.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { isAssistantConfigured } from "../src/lib/assistant/anthropic";
import {
  LOW_CONFIDENCE_THRESHOLD,
  PAPER_EXTRACTION_MODEL_VERSION,
  planExtractionChunks,
  runPaperExtraction,
  summarizeExtraction,
} from "../src/lib/paper-extraction";
import {
  PAPER_PACKET_EXTRACTION_SCHEMAS,
  PAPER_PACKET_FORM_KEYS,
  countExtractionFields,
  type ExtractionField,
  type ExtractionSchema,
} from "../src/lib/paper-extraction-schema";

/** A plainly synthetic answer for a line, by the shape of the line. */
function syntheticAnswer(field: ExtractionField, index: number): string {
  switch (field.kind) {
    case "date":
      return `0${(index % 9) + 1}/1${index % 9}/20${10 + (index % 15)}`;
    case "checkbox":
      return index % 3 === 0 ? "X" : "";
    case "yes-no":
      return index % 4 === 0 ? "Yes" : "No";
    case "long-text":
      return `Synthetic test narrative ${index}. No real applicant or employer is described here.`;
    case "signature":
      return "";
    default:
      if (/last name/i.test(field.label)) return "Testcase";
      if (/first name/i.test(field.label)) return "Jordan";
      if (/email/i.test(field.label)) return "jordan.testcase@example.invalid";
      if (/phone/i.test(field.label)) return "(555) 010-01" + String(index % 100).padStart(2, "0");
      if (/employer|agency|program|institution/i.test(field.label)) return "Example Recovery Center";
      if (/city/i.test(field.label)) return "Testville";
      if (/state/i.test(field.label)) return "AL";
      if (/zip/i.test(field.label)) return "350" + String(10 + (index % 89));
      if (/hours|number|#/i.test(field.label)) return String(4 + (index % 36));
      return `Sample answer ${index}`;
  }
}

/** Print the packet as plain pages: heading, then "label: answer" per line. */
async function buildSyntheticPacket(schemas: ExtractionSchema[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let counter = 0;

  for (const schema of schemas) {
    for (const pageNumber of schema.pages) {
      const onPage = schema.fields.filter((field) => field.page === pageNumber);
      // A page with many table cells needs more than one sheet.
      for (let offset = 0; offset < Math.max(1, onPage.length); offset += 34) {
        const page = pdf.addPage([612, 792]);
        let y = 752;
        page.drawText(`${schema.title}`.slice(0, 92), { x: 36, y, size: 11, font: bold });
        y -= 16;
        page.drawText(`SYNTHETIC TEST PACKET — page ${pageNumber}${offset ? ` (cont. ${offset / 34 + 1})` : ""}`, {
          x: 36,
          y,
          size: 9,
          font,
        });
        y -= 22;
        for (const field of onPage.slice(offset, offset + 34)) {
          counter += 1;
          const answer = field.notExtractable === "signature" ? "/s/ Jordan Testcase" : syntheticAnswer(field, counter);
          const line = `${field.label}: ${answer}`.replace(/\s+/g, " ").slice(0, 104);
          page.drawText(line, { x: 36, y, size: 8, font });
          y -= 14;
          if (y < 48) break;
        }
      }
    }
  }
  return pdf.save();
}

function histogram(confidences: Array<number | null>): string {
  const buckets = [0, 0, 0, 0, 0, 0];
  for (const confidence of confidences) {
    if (confidence === null) buckets[5] += 1;
    else buckets[Math.min(4, Math.floor(confidence * 5))] += 1;
  }
  return [
    `0.0-0.2: ${buckets[0]}`,
    `0.2-0.4: ${buckets[1]}`,
    `0.4-0.6: ${buckets[2]}`,
    `0.6-0.8: ${buckets[3]}`,
    `0.8-1.0: ${buckets[4]}`,
    `no score: ${buckets[5]}`,
  ].join("  ");
}

async function main() {
  const outPath = resolve(process.argv[2] ?? "synthetic-paper-packet.pdf");
  const bytes = await buildSyntheticPacket(PAPER_PACKET_EXTRACTION_SCHEMAS);
  writeFileSync(outPath, bytes);

  const plannedCalls = PAPER_PACKET_EXTRACTION_SCHEMAS.reduce(
    (sum, schema) => sum + planExtractionChunks(schema).length,
    0,
  );
  for (const schema of PAPER_PACKET_EXTRACTION_SCHEMAS) {
    const counts = countExtractionFields(schema);
    console.log(
      `${schema.formKey}: ${counts.total} lines, ${counts.extractable} readable, ${counts.signatures} signatures, ${counts.preprinted} pre-printed, ${planExtractionChunks(schema).length} model call(s)`,
    );
  }
  console.log(`synthetic packet written: ${outPath} (${Math.round(bytes.byteLength / 1024)} KB)`);
  console.log(`model: ${PAPER_EXTRACTION_MODEL_VERSION}, planned calls: ${plannedCalls}`);

  if (!isAssistantConfigured()) {
    console.log("ANTHROPIC_API_KEY is not set — wrote the synthetic packet only, no extraction was run.");
    return;
  }

  const started = Date.now();
  const result = await runPaperExtraction({
    scan: { base64: Buffer.from(bytes).toString("base64"), mediaType: "application/pdf" },
    formKeys: PAPER_PACKET_FORM_KEYS,
  });
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const summary = summarizeExtraction(result);

  console.log(`\nfinished in ${seconds}s over ${result.usage.calls} call(s)`);
  for (const form of result.forms) {
    const filled = form.values.filter((value) => value.value !== null);
    console.log(
      `${form.formKey}: ${filled.length}/${form.values.length} filled, ` +
        `${filled.filter((value) => value.confidence === null || value.confidence < LOW_CONFIDENCE_THRESHOLD).length} flagged, ` +
        `${form.signatures.filter((signature) => signature.signed).length}/${form.signatures.length} signatures found`,
    );
    console.log(`  confidence  ${histogram(filled.map((value) => value.confidence))}`);
  }
  console.log(
    `totals: filled=${summary.filled} blank=${summary.blank} flagged=${summary.lowConfidence} ` +
      `signatures=${summary.signaturesFound}/${summary.signatureLines}`,
  );
  console.log(
    `tokens: input=${result.usage.inputTokens} cacheWrite=${result.usage.cacheWriteTokens} ` +
      `cacheRead=${result.usage.cacheReadTokens} output=${result.usage.outputTokens} ` +
      `≈ $${(result.usage.costCents / 100).toFixed(4)} for the packet`,
  );
  // Deliberately no value, no page and no response body is printed.
}

main().catch((err: unknown) => {
  // Only the extractor's own short code, never a provider message.
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "failed";
  console.error(`paper-extraction-smoke failed: ${code}`);
  process.exit(1);
});
