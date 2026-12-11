/**
 * Upload fixtures, generated in memory so no binary files live in the repo.
 * Pass the result straight to `locator.setInputFiles()`.
 */
export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** A small, valid one-page PDF that says `text` (about 600 bytes). */
export function pdfFile(name: string, text = "ABCAC end-to-end test document"): UploadFile {
  const safeText = text.replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1");
  const stream = `BT /F1 14 Tf 72 720 Td (${safeText}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return { name: name.endsWith(".pdf") ? name : `${name}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(body, "latin1") };
}
