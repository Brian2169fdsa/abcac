import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  certificateVerifyUrl,
  formatCertificateDate,
  drawQrCode,
  generateCertificatePdf,
  generateWalletCardPdf,
} from "@/lib/certificate-pdf";

const DATA = {
  memberName: "Linda Tran",
  certType: "CADAC",
  certNumber: "AZ-CADAC-50403",
  icRcLevel: "ADC",
  issuedDate: "2024-05-19",
  expirationDate: "2028-05-19",
};

describe("certificateVerifyUrl", () => {
  it("links to the public verify page for the certificate number", () => {
    expect(certificateVerifyUrl("https://www.abcac.org", "AZ-CADAC-50403", "CADAC")).toBe(
      "https://www.abcac.org/verify?cert=AZ-CADAC-50403&type=CADAC",
    );
  });
  it("uses only the origin and encodes awkward values", () => {
    expect(certificateVerifyUrl("https://www.abcac.org/account/x?y=1", " 52 ", "CAC/ADC")).toBe(
      "https://www.abcac.org/verify?cert=52&type=CAC%2FADC",
    );
    expect(certificateVerifyUrl("http://localhost:3000", "52", null)).toBe("http://localhost:3000/verify?cert=52");
  });
  it("is null without a number or a usable origin", () => {
    expect(certificateVerifyUrl("https://www.abcac.org", null, "CADAC")).toBeNull();
    expect(certificateVerifyUrl("https://www.abcac.org", "  ", "CADAC")).toBeNull();
    expect(certificateVerifyUrl("", "52")).toBeNull();
    expect(certificateVerifyUrl("not a url", "52")).toBeNull();
    expect(certificateVerifyUrl("javascript:alert(1)", "52")).toBeNull();
  });
});

describe("formatCertificateDate", () => {
  it("formats a calendar date without timezone drift", () => {
    expect(formatCertificateDate("2028-05-19")).toBe("May 19, 2028");
    expect(formatCertificateDate("2026-01-01")).toBe("January 1, 2026");
    expect(formatCertificateDate("2026-12-31T00:00:00+00:00")).toBe("December 31, 2026");
  });
  it("returns an em dash for missing or invalid input", () => {
    expect(formatCertificateDate(null)).toBe("—");
    expect(formatCertificateDate("soon")).toBe("—");
    expect(formatCertificateDate("2026-13-01")).toBe("—");
  });
});

describe("drawQrCode", () => {
  it("draws a tile plus dark runs, and reports failure for an unencodable text", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    expect(drawQrCode(page, "https://www.abcac.org/verify?cert=52", 10, 10, 80)).toBe(true);
    expect(drawQrCode(page, "", 10, 10, 80)).toBe(false);
    expect(drawQrCode(page, "x".repeat(500), 10, 10, 80)).toBe(false);
    expect((await doc.save()).length).toBeGreaterThan(0);
  });
});

describe("generateCertificatePdf / generateWalletCardPdf", () => {
  const seal = new Uint8Array(readFileSync(path.join(process.cwd(), "public/brand/abcac-wordmark-maroon.png")));
  const verifyUrl = "https://www.abcac.org/verify?cert=AZ-CADAC-50403&type=CADAC";

  it("produces a one-page landscape certificate, larger with the QR code and brand mark", async () => {
    const plain = await generateCertificatePdf(DATA);
    const full = await generateCertificatePdf({ ...DATA, verifyUrl, sealPng: seal });
    expect(Buffer.from(full.slice(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(full);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBeGreaterThan(height);
    expect(full.length).toBeGreaterThan(plain.length);
  });

  it("produces a wallet card with the QR code", async () => {
    const plain = await generateWalletCardPdf(DATA);
    const full = await generateWalletCardPdf({ ...DATA, verifyUrl });
    const doc = await PDFDocument.load(full);
    expect(doc.getPage(0).getSize()).toEqual({ width: 243, height: 153 });
    expect(full.length).toBeGreaterThan(plain.length);
  });

  it("still generates when the brand image is unusable or the name has non-WinAnsi characters", async () => {
    const bytes = await generateCertificatePdf({
      ...DATA,
      memberName: "Ngũgĩ wa Thiong’o 田中",
      verifyUrl,
      sealPng: new Uint8Array([1, 2, 3]),
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
