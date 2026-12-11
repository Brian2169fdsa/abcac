import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PAYMENTS_PAUSED_BODY, PAYMENTS_PAUSED_TITLE } from "@/lib/feature-flags";
import { OFFLINE_PAYMENT_FOLLOW_UP, OfflinePaymentNotice } from "@/components/account/offline-payment-notice";

// The test runner compiles JSX with the classic runtime (Next supplies the
// automatic one at build time), so components expect a global React here.
(globalThis as { React?: unknown }).React = React;

const decode = (html: string) =>
  html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/<!-- -->/g, "");

describe("OfflinePaymentNotice — the one message shown while online payment is off", () => {
  for (const compact of [false, true]) {
    it(`${compact ? "compact" : "full"}: saved + how to pay offline (from feature-flags) + staff mark it paid`, () => {
      const html = decode(renderToStaticMarkup(createElement(OfflinePaymentNotice, { compact })));
      // Wording and mailing address come from feature-flags, not from this component.
      expect(html).toContain(PAYMENTS_PAUSED_TITLE);
      expect(html).toContain(PAYMENTS_PAUSED_BODY);
      expect(html).toContain(OFFLINE_PAYMENT_FOLLOW_UP);
      // Never a button: this replaces the pay button.
      expect(html).not.toContain("<button");
    });
  }

  it("says the request is saved, how to pay, and that staff mark it paid", () => {
    expect(PAYMENTS_PAUSED_BODY).toMatch(/saved/i);
    expect(PAYMENTS_PAUSED_BODY).toMatch(/check or money order/i);
    expect(OFFLINE_PAYMENT_FOLLOW_UP).toMatch(/staff/i);
    expect(OFFLINE_PAYMENT_FOLLOW_UP).toMatch(/mark it paid/i);
  });

  it("does not restate the mailing address or payee (feature-flags owns them)", () => {
    expect(OFFLINE_PAYMENT_FOLLOW_UP).not.toMatch(/PO Box|\d{5}|payable/i);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("member-portal pay surfaces use the same notice", () => {
  const root = path.resolve(__dirname, "../src/app/(portal)/account");
  // Owned by other work streams and not changed here (see the hand-off report).
  const notCovered = ["invoices/page.tsx", "requests/page.tsx"];
  const files = walk(root).filter((file) => !notCovered.some((skip) => file.endsWith(skip)));

  it("no account page renders the bare paused notice", () => {
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toContain("payments-paused-notice");
    }
  });

  for (const file of ["testing/page.tsx", "testing/checkout/page.tsx", "testing/checkout/testing-checkout-button.tsx", "payments/page.tsx", "applications/page.tsx", "certification-sync/certification-sync-form.tsx"]) {
    it(`${file} shows OfflinePaymentNotice`, () => {
      expect(readFileSync(path.join(root, file), "utf8")).toContain("<OfflinePaymentNotice");
    });
  }
});
