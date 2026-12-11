import { describe, expect, it } from "vitest";
import { buildReceiptHtml } from "@/components/receipt-download";

const ID = "0b9d6f0e-1c2d-4e3f-8a9b-123456789abc";

describe("buildReceiptHtml", () => {
  it("prints the reference id for a card payment", () => {
    const html = buildReceiptHtml({ invoiceNumber: "cs_test_123", description: "CADAC renewal", amountCents: 15000, paidAt: "2026-03-01T12:00:00.000Z", id: ID });
    expect(html).toContain(`Reference ID: ${ID}`);
    expect(html).toContain("$150.00");
  });

  it("leaves the internal id off an offline (check / money order) receipt", () => {
    const html = buildReceiptHtml({
      invoiceNumber: "Check #1042",
      description: "CADAC renewal (paid by check #1042)",
      amountCents: 15000,
      paidAt: "2026-03-01T12:00:00.000Z",
      id: ID,
      offline: true,
    });
    expect(html).not.toContain("Reference ID");
    expect(html).not.toContain(ID);
    expect(html).toContain("Check #1042");
    expect(html).toContain("$150.00");
  });

  it("never falls back to the internal id as the receipt number when offline", () => {
    const html = buildReceiptHtml({ description: "Fee", amountCents: 100, id: ID, offline: true });
    expect(html).not.toContain(ID);
  });

  it("escapes member-provided text", () => {
    const html = buildReceiptHtml({ description: "<script>x</script>", billedTo: "A & B", amountCents: 1, id: ID });
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("A &amp; B");
  });
});
