// ABCAC — a receipt is only offered for a payment that really happened.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// `/admin/invoices` renders the only receipt control in the admin console
// (`ReceiptDownload`, which opens a printable, branded ABCAC receipt stamped
// PAID). Its gate was `inv.status === "paid"` and nothing else. A status column
// says the invoice is closed out; it says nothing about whether money arrived.
//
// The money ledger next door is not clean: `public.payments` holds 183 real
// Stripe charges AND 63 seeded fabrications whose ids read `cs_demo_…`, which
// the owner has decided to keep. An invoice carries Stripe references of the
// same kind (`stripe_payment_intent` since migration 001, `stripe_session_id`
// since 068), so a paid invoice carrying a fabricated reference handed staff a
// financial document from a certification board asserting a payment that never
// happened — and a printed receipt outlives the conversation about where the
// row came from.
//
// The sibling surface had already reached the right answer and said so in a
// comment: src/app/(admin)/admin/finance/payments/[id]/page.tsx carries
// `adminReceiptRefusal` WITHOUT a control, noting "if one is ever added it must
// consult `adminReceiptRefusal`". This page had the control and consulted
// nothing. That is the gap.
//
// ── THE RULE, which is not new ───────────────────────────────────────────────
// `adminInvoiceReceiptRefusal` (src/lib/admin-payment-provenance.ts) delegates
// to the SAME `paymentProvenance` rule every revenue figure uses, so:
//
//   • a real reference — receipt offered;
//   • NO reference at all — receipt offered. This is the hand-marked office
//     cheque, real money that `memberTotalPaidCents` already counts. Refusing
//     it would take a receipt from someone who actually paid;
//   • a reference Stripe could not have issued — refused, IN WORDS on the row,
//     because a silently missing button teaches nobody anything.
//
// The regression to guard against is a `cs_demo_` blocklist or a
// `cs_live_`/`cs_test_`-only allowlist: the 183 historical charges are `ch_…`
// and subscription renewals are `in_…`, so either rule would start refusing
// receipts for real money. Every real shape is exercised below.
//
// No real member data is used anywhere here: every id, name, invoice number
// and amount is invented, and the fabricated id is a made-up `cs_demo_` value
// chosen to BE the fabricated case rather than copied from the table.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The admin pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
// Nothing is RENDERED here (no jsdom, no react-testing-library): the server
// component is invoked as the plain async function it is, and the element tree
// it RETURNS is walked for the controls and strings it would print.
(globalThis as unknown as { React: typeof React }).React = React;

interface FakeResult {
  data?: unknown;
  error?: unknown;
  count?: number | null;
}

/**
 * A deliberately tiny Supabase stand-in, built here rather than taken from the
 * shared helpers: this file needs exactly two reads and the ability to fail
 * one of them.
 *
 * It mirrors the one behaviour the page depends on and that nothing else
 * reproduces — supabase-js RESOLVES a failed query. `await` on the builder
 * yields `{ data: null, error }`; it never throws, so a try/catch around the
 * page would see nothing.
 */
function makeFake(results: Record<string, FakeResult>) {
  const chainFor = (table: string) => {
    const result = () => {
      const r = results[table] ?? { data: [] };
      return {
        data: r.error ? null : (r.data ?? null),
        error: r.error ?? null,
        count: r.count ?? null,
      };
    };
    const chain: Record<string, unknown> = {
      select: () => chain,
      order: () => chain,
      range: () => chain,
      eq: () => chain,
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => Promise.resolve(result()).then(onFulfilled, onRejected),
    };
    return chain;
  };
  return { from: (table: string) => chainFor(table) };
}

let active = makeFake({});

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active,
  createSupabaseAdminClient: () => active,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import AdminInvoices from "@/app/(admin)/admin/invoices/page";
import { ReceiptDownload } from "@/components/receipt-download";
import { adminInvoiceReceiptRefusal } from "@/lib/admin-payment-provenance";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";

const ROOT = path.join(__dirname, "..");

// ── Fixtures: all invented ──────────────────────────────────────────────────

/** The marker the known seeder stamps. ~60 of the 63 real ones are orphans. */
const DEMO_SESSION = "cs_demo_7c1f40";
/** A historical charge, as scripts/import-stripe-history.ts writes one. */
const HISTORY_CHARGE = "ch_3Qq8w7E6r5T4y3";
/** A Certification Sync renewal, as the webhook's invoice.paid handler writes. */
const RENEWAL_INVOICE = "in_1Qq8w7E6r5T4y3";

const SYNTHETIC_MEMBER = {
  id: "member-synthetic-1",
  first_name: "Testy",
  last_name: "Fixture",
  email: "testy.fixture@example.invalid",
};

const invoice = (over: Record<string, unknown> = {}) => ({
  id: "inv-fixture-1",
  member_id: SYNTHETIC_MEMBER.id,
  invoice_number: "INV-FIXTURE-0001",
  description: "Fixture line item",
  amount_cents: 12345,
  status: "paid",
  paid_at: "2026-11-02T18:00:00Z",
  created_at: "2026-11-01T18:00:00Z",
  stripe_session_id: null,
  stripe_payment_intent: null,
  ...over,
});

/** The real shapes a prefix-based rule would wrongly start refusing. */
const REAL_CASES: { label: string; ids: Record<string, string> }[] = [
  { label: "cs_test_ Checkout session (the portal's current mode)", ids: { stripe_session_id: "cs_test_q8w7e6r5" } },
  { label: "cs_live_ Checkout session", ids: { stripe_session_id: "cs_live_q8w7e6r5" } },
  { label: "pi_… payment intent stamped by the webhook", ids: { stripe_payment_intent: "pi_3Qq8w7E6r5T4y3" } },
  { label: "ch_… historical charge", ids: { stripe_session_id: HISTORY_CHARGE } },
  { label: "in_… subscription renewal invoice", ids: { stripe_session_id: RENEWAL_INVOICE } },
];

// ── Tree walking ────────────────────────────────────────────────────────────

/** Every `ReceiptDownload` element the page would render. */
function receiptsIn(node: unknown, out: unknown[] = [], depth = 0): unknown[] {
  if (depth > 80 || node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) receiptsIn(child, out, depth + 1);
    return out;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type === ReceiptDownload) out.push(element);
  if (element.props) {
    for (const value of Object.values(element.props)) receiptsIn(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") receiptsIn(value, out, depth + 1);
  }
  return out;
}

/** Every string the tree would print, as continuous prose. */
function strings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) strings(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;
  const element = node as { props?: Record<string, unknown> };
  if (element.props) {
    for (const value of Object.values(element.props)) strings(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") strings(value, out, depth + 1);
  }
  return out;
}

const prose = (node: unknown): string => strings(node).join(" ").replace(/\s+/g, " ").trim();

/** Invoke the page over one set of invoice rows. */
async function pageOver(rows: unknown[], over: Record<string, FakeResult> = {}) {
  active = makeFake({
    profiles: { data: [SYNTHETIC_MEMBER] },
    invoices: { data: rows, count: rows.length },
    ...over,
  });
  return (AdminInvoices as (args: Record<string, never>) => Promise<unknown>)({});
}

beforeEach(() => {
  active = makeFake({ profiles: { data: [] }, invoices: { data: [], count: 0 } });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. The rule itself.
// ═══════════════════════════════════════════════════════════════════════════

describe("adminInvoiceReceiptRefusal", () => {
  it("refuses a fabricated reference, in either id column", () => {
    for (const field of ["stripe_session_id", "stripe_payment_intent"]) {
      const refusal = adminInvoiceReceiptRefusal(invoice({ [field]: DEMO_SESSION }));
      expect(refusal, field).toContain("No receipt can be issued");
    }
  });

  it("catches a later flavour of fake, not only the cs_demo_ prefix on file", () => {
    // The seeder we know about stamps `cs_demo_`. A rule that only excluded
    // what we have already seen would be wrong the moment someone seeds
    // `pi_sample_…`, and nobody finds out from a receipt that printed.
    for (const id of ["pi_sample_0001", "cs_seed_0001", "in_fake_0001", "ch_dummy_0001"]) {
      expect(adminInvoiceReceiptRefusal(invoice({ stripe_session_id: id })), id).toContain(
        "No receipt can be issued",
      );
    }
  });

  it("allows every real shape", () => {
    for (const { label, ids } of REAL_CASES) {
      expect(adminInvoiceReceiptRefusal(invoice(ids)), label).toBeNull();
    }
  });

  it("allows a hand-marked invoice that carries no reference at all", () => {
    // The office cheque. `memberTotalPaidCents` counts it as money received,
    // so withholding the receipt would be taking a document away from someone
    // who really paid — the worse failure direction.
    expect(adminInvoiceReceiptRefusal(invoice())).toBeNull();
    // Including the empty string the webhook can write for a session with no
    // payment intent (see `invoiceSettledThroughStripe` in src/lib/figures.ts).
    expect(adminInvoiceReceiptRefusal(invoice({ stripe_payment_intent: "" }))).toBeNull();
  });

  it("says nothing a member or an admin would read as database text", () => {
    const refusal = adminInvoiceReceiptRefusal(invoice({ stripe_session_id: DEMO_SESSION })) ?? "";
    expect(refusal).not.toMatch(/constraint|relation|supabase|postgres|\brls\b|PGRST|\bSQL\b/i);
    // And it does not print the fake id back at them as if it were a reference.
    expect(refusal).not.toContain(DEMO_SESSION);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. The page: what staff can and cannot reach for.
// ═══════════════════════════════════════════════════════════════════════════

describe("/admin/invoices offers a receipt only for a payment that happened", () => {
  it("offers no receipt for a paid invoice carrying a fabricated reference", async () => {
    const node = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    expect(receiptsIn(node)).toHaveLength(0);
  });

  it("says in plain words why there is no receipt, rather than hiding the button", async () => {
    const node = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    const text = prose(node);
    expect(text).toContain("No receipt can be issued for this invoice");
    expect(text).toContain("a payment that never happened");
    expect(text).not.toMatch(/constraint|relation|supabase|postgres|\brls\b|PGRST|\bSQL\b/i);
  });

  it("still offers a receipt for every real shape of paid invoice", async () => {
    for (const { label, ids } of REAL_CASES) {
      const node = await pageOver([invoice(ids)]);
      expect(receiptsIn(node), label).toHaveLength(1);
      expect(prose(node), label).not.toContain("No receipt can be issued");
    }
  });

  it("still offers a receipt for a hand-marked invoice with no reference", async () => {
    const node = await pageOver([invoice()]);
    expect(receiptsIn(node)).toHaveLength(1);
  });

  it("offers nothing, and refuses nothing, for an unpaid invoice", async () => {
    // An unpaid invoice has no reference either; it must not pick up the
    // refusal sentence, which is about money that was claimed, not money that
    // is owed.
    const node = await pageOver([invoice({ status: "unpaid", paid_at: null })]);
    expect(receiptsIn(node)).toHaveLength(0);
    expect(prose(node)).not.toContain("No receipt can be issued");
  });

  it("keeps the receipt on the real row when a fabricated one sits beside it", async () => {
    const node = await pageOver([
      invoice({ id: "inv-fixture-real", stripe_session_id: HISTORY_CHARGE }),
      invoice({ id: "inv-fixture-demo", stripe_session_id: DEMO_SESSION }),
    ]);
    const receipts = receiptsIn(node) as { props: { receipt: { id: string } } }[];
    expect(receipts).toHaveLength(1);
    expect(receipts[0].props.receipt.id).toBe("inv-fixture-real");
    expect(prose(node)).toContain("No receipt can be issued for this invoice");
  });

  it("a failed invoices read is not the same as no receipt being available", async () => {
    // supabase-js resolves a failed query, so `data` is null and nothing
    // throws. The page must say the list could not be loaded instead of
    // rendering a clear desk — and it must not print the receipt refusal,
    // which would assert something about rows it never read.
    const node = await pageOver([], {
      invoices: { error: { code: "42501", message: "permission denied for table invoices" }, count: 900 },
    });
    const text = prose(node);
    expect(text).toContain(ADMIN_LOAD_ERROR);
    expect(text).not.toContain("No invoices yet");
    expect(text).not.toContain("No receipt can be issued");
    expect(text).not.toContain("permission denied");
    expect(receiptsIn(node)).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. The gate is the shared rule, and it is the only gate.
// ═══════════════════════════════════════════════════════════════════════════

describe("the page reads the shared rule rather than its own test", () => {
  const source = readFileSync(
    path.join(ROOT, "src/app/(admin)/admin/invoices/page.tsx"),
    "utf8",
  );

  it("consults the provenance rule where it renders the receipt control", () => {
    expect(source).toContain("adminInvoiceReceiptRefusal");
  });

  it("writes no prefix match of its own", () => {
    // A rule copied into a page drifts from the one in the lib, and a
    // `cs_demo_`/`cs_live_` match here would be wrong in both directions: the
    // 183 historical charges are `ch_…` and renewals are `in_…`.
    //
    // Comments stripped, because the page's own comment NAMES `cs_demo_` to
    // explain why the gate exists, and prose must not read as a filter.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toMatch(/cs_demo|cs_live|cs_test|not\.like/);
    expect(code).not.toMatch(/startsWith\("cs_/);
  });

  it("no longer gates the receipt on the status column alone", () => {
    expect(source).not.toContain('{inv.status === "paid" ? (');
  });

  it("renders no date through toLocaleDateString", () => {
    // Every date on this page goes through @/lib/format, the only place the
    // display time zone is named.
    expect(source).not.toContain("toLocaleDateString");
  });
});
