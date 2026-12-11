import { PDFDocument, PageSizes, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { verifyPath } from "@/lib/directory";
import { encodeQr } from "@/lib/qr-code";

// Generation of the official ABCAC certificate and wallet card as real PDF
// files, rendered from the certification row the admin entered (cert type,
// number, dates, IC&RC level). Pure (no DOM, no network): the caller supplies
// the data, the brand mark bytes and the verify URL. It runs server-side in
// /api/account/certificate/[id], which is what decides WHETHER a certificate may
// be produced (signed-in owner, approved account, active unexpired credential).
//
// Each document carries a QR code that opens the public /verify page for the
// certificate number, drawn as vector rectangles by the local encoder in
// src/lib/qr-code.ts — no QR web service is called.

export interface CertificatePdfData {
  memberName: string;
  certType: string;
  certNumber?: string | null;
  icRcLevel?: string | null;
  issuedDate?: string | null;
  expirationDate?: string | null;
  /** Absolute public URL the QR code opens (see certificateVerifyUrl). */
  verifyUrl?: string | null;
  /** PNG bytes of the ABCAC brand mark, drawn in the certificate's seal position. */
  sealPng?: Uint8Array | null;
}

/**
 * Absolute public verify URL for a credential, e.g.
 * `https://abcac.org/verify?cert=AZ-CADAC-50403&type=CADAC`. Null when there is
 * no certificate number or the origin is not an http(s) URL.
 */
export function certificateVerifyUrl(
  origin: string | null | undefined,
  certNumber: string | null | undefined,
  certType?: string | null,
): string | null {
  const number = (certNumber ?? "").trim();
  if (!number || !origin) return null;
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return null;
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return null;
  return `${base.origin}${verifyPath(number, (certType ?? "").trim() || null)}`;
}

/**
 * Draw a QR code for `text` as vector modules on a white tile whose lower-left
 * corner is (x, y) and whose side is `size` points (quiet zone included).
 * Returns false — and draws nothing — when the text cannot be encoded.
 */
export function drawQrCode(page: PDFPage, text: string, x: number, y: number, size: number, quiet = 4): boolean {
  let qr;
  try {
    qr = encodeQr(text);
  } catch {
    return false;
  }
  const cell = size / (qr.size + quiet * 2);
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let row = 0; row < qr.size; row++) {
    // Merge horizontal runs so the PDF holds far fewer rectangles.
    for (let col = 0; col < qr.size; ) {
      if (!qr.modules[row][col]) {
        col++;
        continue;
      }
      let end = col;
      while (end < qr.size && qr.modules[row][end]) end++;
      page.drawRectangle({
        x: x + (col + quiet) * cell,
        y: y + size - (row + quiet + 1) * cell,
        width: (end - col) * cell,
        height: cell,
        color: rgb(0, 0, 0),
      });
      col = end;
    }
  }
  return true;
}

const BRAND = rgb(0x86 / 255, 0x1f / 255, 0x24 / 255); // ABCAC maroon
const NAVY = rgb(0x1f / 255, 0x3a / 255, 0x5f / 255);
const GOLD = rgb(0xc8 / 255, 0xa0 / 255, 0x4a / 255);
const INK = rgb(0x1c / 255, 0x24 / 255, 0x30 / 255);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "May 19, 2028" from a YYYY-MM-DD date, read as a calendar date (no timezone shift). */
export function formatCertificateDate(d: string | null | undefined): string {
  if (!d) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  if (!m) return "—";
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : "—";
}
const fmt = formatCertificateDate;

// The standard PDF fonts only encode WinAnsi — a name with a character outside
// it (e.g. "Renée" is fine, "Ngũgĩ" is not) would make drawText throw. Fold
// what we can to a close ASCII form and drop the rest so generation never fails.
function winAnsiSafe(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E -ÿ]/g, "");
}

function safeData(data: CertificatePdfData): CertificatePdfData {
  return {
    ...data,
    memberName: winAnsiSafe(data.memberName),
    certType: winAnsiSafe(data.certType),
    icRcLevel: data.icRcLevel ? winAnsiSafe(data.icRcLevel) : data.icRcLevel,
    certNumber: data.certNumber ? winAnsiSafe(data.certNumber) : data.certNumber,
  };
}

export async function generateCertificatePdf(rawData: CertificatePdfData): Promise<Uint8Array> {
  const data = safeData(rawData);
  const doc = await PDFDocument.create();
  const [letterW, letterH] = PageSizes.Letter;
  const page = doc.addPage([letterH, letterW]); // landscape
  const { width, height } = page.getSize();
  const serif = await doc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const serifItalic = await doc.embedFont(StandardFonts.TimesRomanItalic);

  // Double border: navy outer frame, gold inner rule.
  page.drawRectangle({ x: 18, y: 18, width: width - 36, height: height - 36, borderColor: NAVY, borderWidth: 10 });
  page.drawRectangle({ x: 34, y: 34, width: width - 68, height: height - 68, borderColor: GOLD, borderWidth: 1.5 });

  const centerText = (text: string, y: number, size: number, font = serif, color = INK) => {
    const w = font.widthOfTextAtSize(text, size);
    page.drawText(text, { x: (width - w) / 2, y, size, font, color });
  };

  centerText("ARIZONA BOARD FOR CERTIFICATION", height - 110, 26, serifBold, NAVY);
  centerText("OF ADDICTION COUNSELORS", height - 142, 26, serifBold, NAVY);
  centerText("An IC&RC Member Board — Phoenix, Arizona", height - 166, 12, serifItalic);

  centerText("CERTIFIES THAT", height - 218, 13, serif, BRAND);

  const nameSize = data.memberName.length > 28 ? 30 : 38;
  centerText(data.memberName, height - 266, nameSize, serifBold, INK);
  const nameWidth = Math.max(serifBold.widthOfTextAtSize(data.memberName, nameSize), 260);
  page.drawLine({
    start: { x: (width - nameWidth) / 2 - 20, y: height - 280 },
    end: { x: (width + nameWidth) / 2 + 20, y: height - 280 },
    thickness: 1.5,
    color: GOLD,
  });

  centerText("has met all requirements established by the Board and is hereby recognized as a", height - 316, 13);
  const credential = `${data.certType}${data.icRcLevel ? ` (${data.icRcLevel})` : ""}`;
  centerText(credential, height - 350, 24, serifBold, BRAND);

  // Detail columns: certificate number, issued, valid through.
  const columns: Array<[string, string]> = [
    ["Certificate No.", data.certNumber || "—"],
    ["Date Issued", fmt(data.issuedDate)],
    ["Valid Through", fmt(data.expirationDate)],
  ];
  const columnWidth = 180;
  const startX = (width - columnWidth * columns.length) / 2;
  columns.forEach(([label, value], index) => {
    const cx = startX + index * columnWidth + columnWidth / 2;
    const labelWidth = serif.widthOfTextAtSize(label, 11);
    const valueWidth = serifBold.widthOfTextAtSize(value, 14);
    page.drawText(label, { x: cx - labelWidth / 2, y: 158, size: 11, font: serif, color: INK });
    page.drawText(value, { x: cx - valueWidth / 2, y: 138, size: 14, font: serifBold, color: INK });
  });

  // Signature block.
  page.drawLine({ start: { x: width / 2 - 130, y: 92 }, end: { x: width / 2 + 130, y: 92 }, thickness: 1, color: INK });
  centerText("ABCAC Administrator", 76, 11, serif);

  // Brand mark in the seal position (lower left), inside a gold double ring.
  // ABCAC has no separate seal artwork in the repo; this is the site wordmark.
  if (data.sealPng) {
    try {
      const seal = await doc.embedPng(data.sealPng);
      const cx = 112;
      const cy = 100;
      page.drawCircle({ x: cx, y: cy, size: 46, borderColor: GOLD, borderWidth: 2 });
      page.drawCircle({ x: cx, y: cy, size: 41, borderColor: GOLD, borderWidth: 0.75 });
      const w = 64;
      const h = (seal.height / seal.width) * w;
      page.drawImage(seal, { x: cx - w / 2, y: cy - h / 2, width: w, height: h });
    } catch {
      /* a bad image must never block the certificate */
    }
  }

  // Scan-to-verify QR (lower right) → public /verify page for this number.
  if (data.verifyUrl) {
    const size = 84;
    const qx = width - 62 - size;
    const qy = 66;
    if (drawQrCode(page, data.verifyUrl, qx, qy, size)) {
      const caption = "Scan to verify this certificate";
      const cw = serifItalic.widthOfTextAtSize(caption, 8);
      page.drawText(caption, { x: qx + size / 2 - cw / 2, y: qy - 10, size: 8, font: serifItalic, color: INK });
    }
  }

  return doc.save();
}

/** Standard wallet-card size: 3.375in x 2.125in at 72pt/in. */
export async function generateWalletCardPdf(rawData: CertificatePdfData): Promise<Uint8Array> {
  const data = safeData(rawData);
  const doc = await PDFDocument.create();
  const width = 3.375 * 72;
  const height = 2.125 * 72;
  const page = doc.addPage([width, height]);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const sansBold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({ x: 0, y: 0, width, height, color: NAVY });
  page.drawRectangle({ x: 4, y: 4, width: width - 8, height: height - 8, borderColor: GOLD, borderWidth: 0.8 });

  page.drawText("ARIZONA BOARD FOR CERTIFICATION", { x: 14, y: height - 22, size: 7.5, font: sansBold, color: GOLD });
  page.drawText("OF ADDICTION COUNSELORS", { x: 14, y: height - 32, size: 7.5, font: sansBold, color: GOLD });

  // Scan-to-verify QR on a white tile, right side under the name line.
  if (data.verifyUrl) drawQrCode(page, data.verifyUrl, width - 12 - 56, 26, 56, 3);

  const nameSize = data.memberName.length > 26 ? 11 : 14;
  page.drawText(data.memberName, { x: 14, y: height - 58, size: nameSize, font: sansBold, color: rgb(1, 1, 1) });
  const credential = `${data.certType}${data.certNumber ? `  ·  #${data.certNumber}` : ""}`;
  page.drawText(credential, { x: 14, y: height - 74, size: 9.5, font: sans, color: GOLD });
  if (data.icRcLevel) {
    page.drawText(`IC&RC ${data.icRcLevel}`, { x: 14, y: height - 87, size: 8, font: sans, color: rgb(0.94, 0.93, 0.87) });
  }

  const issued = `Issued: ${fmt(data.issuedDate)}`;
  const expires = `Expires: ${fmt(data.expirationDate)}`;
  page.drawText(issued, { x: 14, y: 14, size: 7.5, font: sans, color: rgb(0.94, 0.93, 0.87) });
  const expiresWidth = sans.widthOfTextAtSize(expires, 7.5);
  page.drawText(expires, { x: width - 14 - expiresWidth, y: 14, size: 7.5, font: sans, color: rgb(0.94, 0.93, 0.87) });

  return doc.save();
}
