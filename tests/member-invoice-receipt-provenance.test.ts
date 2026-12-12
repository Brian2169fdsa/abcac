// ABCAC — a member is only handed a receipt for a payment that really happened.
//
// ── The defect this locks shut ───────────────────────────────────────────────
// /account/invoices renders `ReceiptDownload`, which opens a printable, branded
// ABCAC document stamped PAID, in TWO places. The *Payments* table was taught
// provenance in #205 — it runs every row through `memberVisiblePayments`, so a
// fabricated row never reaches the control at all. The *Invoices* table on the
// same page was gated on `isPaid(inv.status)` and nothing else.
//
// A status column says the invoice is closed out. It says nothing about whether
// money arrived. So a paid invoice carrying a reference no payment provider
// could have issued produced, for the member, a financial document from a
// certification board asserting a payment that never happened — and a printed
// receipt outlives the conversation about where the row came from.
//
// SCOPE, honestly: the 63 fabricated `cs_demo_…` rows the owner keeps are in
// `public.payments`, NOT in `invoices`, and no current write path stamps a
// fabricated reference onto an invoice. Production has no demo invoices. What
// was missing was the test itself, on the one surface where the member has no
// second way to discover that the document they are holding is worthless.
//
// ── THE RULE, which is not new ───────────────────────────────────────────────
// `memberInvoiceReceiptRefusal` (src/lib/member-invoice-receipt.ts) delegates
// to `isFabricatedPayment` / `paymentProvenance` in src/lib/figures.ts, so:
//
//   • a real reference — receipt offered;
//   • NO reference at all — receipt offered. The office cheque staff recorded
//     by hand: real money that `memberTotalPaidCents` already counts, whose
//     receipt is the member's only proof of payment;
//   • a reference no provider could have issued — refused, IN WORDS on the row,
//     because a silently missing button reads as a bug and produces the email
//     to staff this portal exists to avoid.
//
// The regressions guarded against are a `cs_demo_` blocklist (misses the next
// flavour of fake) and a `cs_live_`/`cs_test_`-only allowlist (far worse: the
// 183 historical charges are `ch_…` and subscription renewals are `in_…`, so it
// would start refusing receipts for real money). Every real shape is exercised.
//
// No real member data appears here: synthetic UUIDs, `@example.invalid` emails,
// invented invoice numbers and amounts, and a made-up `cs_demo_` value chosen
// to BE the fabricated case rather than copied out of the table.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
// Nothing is RENDERED here (no jsdom, no react-testing-library): the async
// server component is invoked as the plain function it is and the element tree
// it RETURNS is walked for the controls and strings it would print.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type QueryResult } from "./helpers/supabase-fake";
import { hasColumn } from "./helpers/db-schema";

const ROOT = path.join(__dirname, "..");

/** The signed-in member. Synthetic; no real member id. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000001";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

// The middleware forwards the validated member id as `x-user-id`; mocking the
// header rather than `@/lib/auth/current-user` keeps the real auth helper in
// the path under test.
vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import {
  MEMBER_RECEIPT_UNAVAILABLE,
  memberInvoiceReceiptRefused,
  memberInvoiceReceiptRefusal,
} from "@/lib/member-invoice-receipt";
import { MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { adminReceiptRefusal } from "@/lib/admin-payment-provenance";
import { memberTotalPaidCents, REAL_STRIPE_ID_PREFIXES } from "@/lib/figures";
import { ReceiptDownload } from "@/components/receipt-download";
import { PayInvoiceButton } from "@/components/pay-invoice-button";
import InvoicesPage from "@/app/(portal)/account/invoices/page";

// ── Fixtures: all invented ──────────────────────────────────────────────────

/** The marker the known seeder stamps. */
const DEMO_SESSION = "cs_demo_9f3a21";
/** A historical charge, as scripts/import-stripe-history.ts writes one. */
const HISTORY_CHARGE = "ch_3Qa1b2C3d4E5f6";
/** A Certification Sync renewal, as the webhook's invoice.paid handler writes. */
const RENEWAL_INVOICE = "in_1Qa1b2C3d4E5f6";

/** Sentinels that could not collide with any chrome on the page. */
const INVOICE_NUMBER = "INV-FIXTURE-0001";
const DESCRIPTION = "Fixture line item";

const SYNTHETIC_PROFILE = {
  first_name: "Testy",
  last_name: "Fixture",
  email: "testy.fixture@example.invalid",
};

/** The two id columns an `invoices` row carries, both null unless stated. */
const NO_IDS = { stripe_session_id: null, stripe_payment_intent: null } as const;

const invoice = (over: Record<string, unknown> = {}) => ({
  id: "inv-fixture-1",
  member_id: MEMBER_ID,
  invoice_number: INVOICE_NUMBER,
  description: DESCRIPTION,
  amount_cents: 15000,
  status: "paid",
  paid_at: "2026-11-02T18:00:00Z",
  created_at: "2026-11-01T18:00:00Z",
  ...NO_IDS,
  ...over,
});

/**
 * The real shapes. Each is an invoice a prefix allowlist would wrongly start
 * refusing; `invoices` carries only two of the four id columns, so both are
 * exercised in both positions.
 */
const REAL_CASES: { label: string; ids: Record<string, string> }[] = [
  { label: "cs_test_ Checkout session (the portal's current mode)", ids: { stripe_session_id: "cs_test_a1b2c3d4" } },
  { label: "cs_live_ Checkout session", ids: { stripe_session_id: "cs_live_a1b2c3d4" } },
  { label: "pi_… payment intent stamped by the webhook", ids: { stripe_payment_intent: "pi_3Qa1b2C3d4E5f6" } },
  { label: "ch_… historical charge", ids: { stripe_session_id: HISTORY_CHARGE } },
  { label: "in_… subscription renewal invoice", ids: { stripe_session_id: RENEWAL_INVOICE } },
  { label: "both columns stamped, as a portal payment ends up", ids: { stripe_session_id: "cs_test_a1b2c3d4", stripe_payment_intent: "pi_3Qa1b2C3d4E5f6" } },
  // The three shapes this fixture was missing. All three are REAL money, and
  // `stripe_history:` is the one that matters most: it is the synthetic id the
  // 183-charge pre-portal import writes, i.e. the bulk of the money this board
  // has ever collected. A rule narrowed to the five Checkout/charge prefixes
  // above would refuse a receipt for every one of those charges, and nothing
  // here would have failed. The test below pins this list to figures.ts so the
  // next prefix added there cannot be left untested either.
  { label: "py_… non-card / legacy charge", ids: { stripe_session_id: "py_1Ab2Cd3Ef4Gh5I" } },
  { label: "evt_… webhook event id", ids: { stripe_session_id: "evt_1Ab2Cd3Ef4Gh5I" } },
  { label: "stripe_history:… synthetic id from the 183-charge import", ids: { stripe_session_id: "stripe_history:2019-04-11:ch_1Ab2Cd" } },
];

// ── Tree walking ────────────────────────────────────────────────────────────

/** Every element of one component type the page would render. */
function elementsOf(node: unknown, type: unknown, out: unknown[] = [], depth = 0): unknown[] {
  if (depth > 80 || node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, type, out, depth + 1);
    return out;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type === type) out.push(element);
  if (element.props) {
    for (const value of Object.values(element.props)) elementsOf(value, type, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") elementsOf(value, type, out, depth + 1);
  }
  return out;
}

/** Every `ReceiptDownload` element the page would render. */
const receiptsIn = (node: unknown): unknown[] => elementsOf(node, ReceiptDownload);

/** Every string the tree would print. */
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

/** Invoke the page over one set of `invoices` rows. */
async function pageOver(rows: unknown[], over: Record<string, QueryResult> = {}) {
  active = makeClient({ id: MEMBER_ID }, (table) => {
    if (over[table]) return over[table];
    if (table === "invoices") return { data: rows };
    if (table === "payments") return { data: [] };
    if (table === "profiles") return { data: SYNTHETIC_PROFILE };
    return { data: [] };
  });
  return (InvoicesPage as (a: { searchParams?: Record<string, string> }) => Promise<unknown>)({
    searchParams: {},
  });
}

let logged: string[] = [];
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = [];
  // `logAndMask` writes the real reason to the server log. Captured rather than
  // left to print, so this file's output stays readable AND the log line is
  // assertable.
  logSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  active = makeClient({ id: MEMBER_ID }, () => ({ data: [] }));
});

afterEach(() => {
  logSpy.mockRestore();
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. The rule itself.
// ═══════════════════════════════════════════════════════════════════════════

describe("memberInvoiceReceiptRefusal", () => {
  it("refuses a fabricated reference in either of the two id columns", () => {
    for (const field of ["stripe_session_id", "stripe_payment_intent"]) {
      expect(memberInvoiceReceiptRefused(invoice({ [field]: DEMO_SESSION })), field).toBe(true);
      expect(memberInvoiceReceiptRefusal(invoice({ [field]: DEMO_SESSION })), field).toBe(
        MEMBER_RECEIPT_UNAVAILABLE,
      );
    }
  });

  it("catches a later flavour of fake, not only the cs_demo_ prefix on file", () => {
    // The seeder we know about stamps `cs_demo_`. A rule that only excluded
    // what we have already seen would be wrong the moment someone seeds
    // `pi_sample_…`, and nobody finds out from a receipt that printed.
    for (const id of ["pi_sample_0001", "cs_seed_0001", "in_fake_0001", "ch_dummy_0001", "cs_example_1"]) {
      expect(memberInvoiceReceiptRefused(invoice({ stripe_session_id: id })), id).toBe(true);
    }
  });

  it("refuses an id with no recognizable grammar at all", () => {
    expect(memberInvoiceReceiptRefused(invoice({ stripe_payment_intent: "handwritten-note" }))).toBe(
      true,
    );
  });

  it("allows every real shape", () => {
    for (const { label, ids } of REAL_CASES) {
      expect(memberInvoiceReceiptRefused(invoice(ids)), label).toBe(false);
      expect(memberInvoiceReceiptRefusal(invoice(ids)), label).toBeNull();
    }
  });

  it("exercises EVERY real prefix figures.ts recognises — no real shape is untested", () => {
    // Guards the direction that costs a member their proof of payment. The
    // fixture above claimed to cover "every real shape" while missing three of
    // the eight, so a rule narrowed to the other five would have refused real
    // money with the whole suite still green. Reading the list from the source
    // of truth makes that impossible to reintroduce.
    const covered = REAL_CASES.flatMap(({ ids }) => Object.values(ids));
    for (const prefix of REAL_STRIPE_ID_PREFIXES) {
      const hit = covered.filter((id) => id.startsWith(prefix));
      expect(hit.length, `no REAL_CASES entry exercises the real prefix ${prefix}`).toBeGreaterThan(0);
      for (const id of hit) {
        expect(memberInvoiceReceiptRefused(invoice({ stripe_session_id: id })), id).toBe(false);
        expect(memberInvoiceReceiptRefused(invoice({ stripe_payment_intent: id })), id).toBe(false);
      }
    }
    // Non-vacuous: the list is the real one and has every prefix in it.
    expect(REAL_STRIPE_ID_PREFIXES.length).toBe(8);
    expect([...REAL_STRIPE_ID_PREFIXES]).toContain("stripe_history:");
  });

  it("allows a hand-marked invoice carrying no reference at all", () => {
    // The office cheque. DECISION, matching the admin console (#223): no
    // reference is no evidence either way, and the member's screen resolves
    // that in the member's favour, because withholding the receipt takes their
    // only proof of payment away and leaves no trace anything is missing.
    expect(memberInvoiceReceiptRefusal(invoice())).toBeNull();
    // Including the empty string the webhook can write for a session with no
    // payment intent (see `invoiceSettledThroughStripe` in src/lib/figures.ts).
    expect(memberInvoiceReceiptRefusal(invoice({ stripe_payment_intent: "" }))).toBeNull();
    // And a row that does not carry the columns at all — before migration 068
    // `select("*")` does not return `stripe_session_id` in production.
    expect(memberInvoiceReceiptRefusal({ status: "paid", amount_cents: 15000 })).toBeNull();
  });

  it("is consistent with the total the same page prints", () => {
    // `memberTotalPaidCents` counts the hand-marked invoice as money received
    // and it is the ONLY kind of invoice it counts. Refusing its receipt would
    // make the tile and the row disagree about the same money.
    const handMarked = invoice();
    expect(memberTotalPaidCents({ payments: [], invoices: [handMarked] })).toBe(15000);
    expect(memberInvoiceReceiptRefusal(handMarked)).toBeNull();
  });

  it("never logs when the receipt is allowed", () => {
    memberInvoiceReceiptRefusal(invoice({ stripe_session_id: HISTORY_CHARGE }));
    memberInvoiceReceiptRefusal(invoice());
    expect(logged).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. The copy. Member-facing, and NOT the staff sentence.
// ═══════════════════════════════════════════════════════════════════════════

describe("the sentence a member reads", () => {
  it("carries no provider name, identifier, column or database text", () => {
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toMatch(/stripe|checkout|session|payment intent/i);
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toMatch(
      /constraint|relation|supabase|postgres|\brls\b|PGRST|\bSQL\b|invoices\./i,
    );
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toContain(DEMO_SESSION);
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toContain("cs_");
  });

  it("is not the staff wording, which tells the reader to go and look it up", () => {
    const staff = adminReceiptRefusal({ stripe_session_id: DEMO_SESSION }) ?? "";
    expect(staff).not.toBe("");
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toBe(staff);
    // The staff sentence names the provider and assigns staff work. Neither
    // belongs in front of a member.
    expect(staff).toMatch(/Stripe/);
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toMatch(/Stripe/);
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toMatch(/find .* first/i);
  });

  it("does not read as a demand for money, and gives the member a route", () => {
    expect(MEMBER_RECEIPT_UNAVAILABLE).toContain("do not need to pay it again");
    expect(MEMBER_RECEIPT_UNAVAILABLE).toContain("contact ABCAC");
    // It must not accuse the member of anything, nor call their invoice fake.
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toMatch(/fabricat|fake|seed|invalid|fraud/i);
  });

  it("is one plain sentence's worth of prose, not a paragraph of chrome", () => {
    expect(MEMBER_RECEIPT_UNAVAILABLE.length).toBeLessThan(400);
    expect(MEMBER_RECEIPT_UNAVAILABLE).not.toContain("<");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. logAndMask: the real reason goes to the log, not to the member.
// ═══════════════════════════════════════════════════════════════════════════

describe("the refusal logs for staff and masks for the member", () => {
  it("logs under its own context with the reason, and returns only the plain sentence", () => {
    const shown = memberInvoiceReceiptRefusal(invoice({ stripe_session_id: DEMO_SESSION }));
    expect(shown).toBe(MEMBER_RECEIPT_UNAVAILABLE);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("[account/invoices:receipt-provenance]");
    expect(logged[0]).toContain("inv-fixture-1");
    expect(logged[0]).toContain("receipt withheld");
  });

  it("keeps member data and the identifier out of the log line", () => {
    memberInvoiceReceiptRefusal(invoice({ stripe_session_id: DEMO_SESSION }));
    expect(logged[0]).not.toContain(SYNTHETIC_PROFILE.email);
    expect(logged[0]).not.toContain(SYNTHETIC_PROFILE.first_name);
    expect(logged[0]).not.toContain(DEMO_SESSION);
    expect(logged[0]).not.toContain("15000");
  });

  it("survives a row with no id without throwing or logging 'undefined'", () => {
    expect(memberInvoiceReceiptRefusal({ status: "paid", stripe_session_id: DEMO_SESSION })).toBe(
      MEMBER_RECEIPT_UNAVAILABLE,
    );
    expect(logged[0]).toContain("(no id)");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The page: what the member can and cannot reach for.
// ═══════════════════════════════════════════════════════════════════════════

describe("/account/invoices offers a receipt only for a payment that happened", () => {
  it("the harness is real — a genuine paid invoice prints its row and its receipt", async () => {
    // Without this, every `not.toContain` below could pass because the walk
    // reads nothing at all.
    const node = await pageOver([invoice({ stripe_session_id: HISTORY_CHARGE })]);
    expect(prose(node)).toContain(INVOICE_NUMBER);
    expect(prose(node)).toContain(DESCRIPTION);
    expect(receiptsIn(node)).toHaveLength(1);
  });

  it("offers no receipt for a paid invoice carrying a fabricated reference", async () => {
    const node = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    expect(receiptsIn(node)).toHaveLength(0);
  });

  it("refuses it through the payment-intent column too, which is the live one", async () => {
    // `invoices.stripe_payment_intent` has existed since migration 001;
    // `stripe_session_id` arrives with 068, which production has not run. So
    // the intent column is the only one that can carry anything there today.
    const node = await pageOver([invoice({ stripe_payment_intent: DEMO_SESSION })]);
    expect(receiptsIn(node)).toHaveLength(0);
  });

  it("says in plain words why there is no receipt, rather than hiding the button", async () => {
    const node = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    const text = prose(node);
    expect(text).toContain(MEMBER_RECEIPT_UNAVAILABLE);
    // Not the "nothing to pay" fallback, which would be the wrong sentence: the
    // invoice IS closed, and the member is not being told about payability.
    expect(text).not.toContain("Closed by ABCAC");
    expect(text).not.toMatch(/constraint|relation|supabase|postgres|\brls\b|PGRST/i);
    expect(text).not.toContain(DEMO_SESSION);
  });

  it("does not print the fabricated reference back at the member anywhere", async () => {
    const node = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    expect(prose(node)).not.toContain("cs_demo");
  });

  it("offers no Pay Now button for it either", async () => {
    // A paid invoice is not payable, and the refusal branch must not have moved
    // it into one that is: being asked to pay a second time for money we cannot
    // account for is the worst outcome on this page. Asserted on the COMPONENT,
    // not on prose — the page hero itself says "pay invoices".
    const refused = await pageOver([invoice({ stripe_session_id: DEMO_SESSION })]);
    expect(elementsOf(refused, PayInvoiceButton)).toHaveLength(0);
    // Non-vacuous: the button really is reachable from this harness.
    const unpaid = await pageOver([invoice({ status: "unpaid", paid_at: null })]);
    expect(elementsOf(unpaid, PayInvoiceButton)).toHaveLength(1);
  });

  it("still offers a receipt for every real shape of paid invoice", async () => {
    for (const { label, ids } of REAL_CASES) {
      const node = await pageOver([invoice(ids)]);
      expect(receiptsIn(node), label).toHaveLength(1);
      expect(prose(node), label).not.toContain(MEMBER_RECEIPT_UNAVAILABLE);
    }
  });

  it("still offers a receipt for a hand-marked invoice with no reference", async () => {
    const node = await pageOver([invoice()]);
    expect(receiptsIn(node)).toHaveLength(1);
    expect(prose(node)).not.toContain(MEMBER_RECEIPT_UNAVAILABLE);
  });

  it("offers nothing, and refuses nothing, for an unpaid invoice", async () => {
    // An unpaid invoice has no reference either; it must not pick up the
    // refusal sentence, which is about money that was claimed, not money that
    // is owed. It keeps its Pay Now button.
    const node = await pageOver([invoice({ status: "unpaid", paid_at: null })]);
    expect(receiptsIn(node)).toHaveLength(0);
    expect(prose(node)).not.toContain(MEMBER_RECEIPT_UNAVAILABLE);
  });

  it("leaves a voided invoice reading 'Closed by ABCAC', not refused", async () => {
    const node = await pageOver([invoice({ status: "void", paid_at: null })]);
    expect(receiptsIn(node)).toHaveLength(0);
    expect(prose(node)).toContain("Closed by ABCAC");
    expect(prose(node)).not.toContain(MEMBER_RECEIPT_UNAVAILABLE);
  });

  it("keeps the receipt on the real row when a fabricated one sits beside it", async () => {
    const node = await pageOver([
      invoice({ id: "inv-fixture-real", stripe_session_id: HISTORY_CHARGE }),
      invoice({ id: "inv-fixture-demo", stripe_session_id: DEMO_SESSION }),
    ]);
    const receipts = receiptsIn(node) as { props: { receipt: { id: string } } }[];
    expect(receipts).toHaveLength(1);
    expect(receipts[0].props.receipt.id).toBe("inv-fixture-real");
    expect(prose(node)).toContain(MEMBER_RECEIPT_UNAVAILABLE);
  });

  it("a failed invoices read is not the same as no receipt being available", async () => {
    // supabase-js RESOLVES a failed query, so `data` is null and nothing throws.
    // The page must say the figures could not be loaded instead of rendering a
    // clear desk, must not print the Postgres text, and must not print the
    // receipt refusal — which would assert something about rows it never read.
    const node = await pageOver([], {
      invoices: { error: { code: "42501", message: "permission denied for table invoices" } },
    });
    const text = prose(node);
    expect(text).toContain(MEMBER_LOAD_ERROR);
    expect(text).not.toContain("No invoices yet");
    expect(text).not.toContain(MEMBER_RECEIPT_UNAVAILABLE);
    expect(text).not.toContain("permission denied");
    expect(receiptsIn(node)).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. The gate is the shared rule, and it is the only gate.
// ═══════════════════════════════════════════════════════════════════════════

describe("the page and the rule read the shared provenance test", () => {
  const pageSource = readFileSync(
    path.join(ROOT, "src/app/(portal)/account/invoices/page.tsx"),
    "utf8",
  );
  const libSource = readFileSync(path.join(ROOT, "src/lib/member-invoice-receipt.ts"), "utf8");

  /** Comments stripped: both files NAME `cs_demo_` in prose to explain why the
   *  gate exists, and prose must never read as a filter. */
  const code = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("the page consults the rule where it renders the receipt control", () => {
    expect(pageSource).toContain("memberInvoiceReceiptRefusal");
  });

  it("the rule delegates to figures.ts rather than re-deciding", () => {
    expect(libSource).toContain('from "@/lib/figures"');
    expect(libSource).toContain("isFabricatedPayment");
  });

  it("neither file writes a prefix match of its own", () => {
    // A rule copied into a page drifts from the one in the lib, and a
    // `cs_demo_`/`cs_live_` match here would be wrong in both directions: the
    // 183 historical charges are `ch_…` and renewals are `in_…`.
    for (const [label, src] of [["page", pageSource], ["lib", libSource]] as const) {
      expect(code(src), label).not.toMatch(/cs_demo|cs_live|cs_test|not\.like/);
      expect(code(src), label).not.toMatch(/startsWith\(["']cs_/);
    }
  });

  it("no longer gates the invoice receipt on the status column alone", () => {
    expect(pageSource).not.toContain("{isPaid(inv.status) ? (");
  });

  it("uses logAndMask for the member-facing sentence", () => {
    expect(libSource).toContain('from "@/lib/member-safe-error"');
    expect(libSource).toContain("logAndMask");
  });

  it("renders no date through toLocaleDateString", () => {
    // Every date on this page goes through @/lib/format, the only place the
    // display time zone is named.
    expect(pageSource).not.toContain("toLocaleDateString");
    expect(libSource).not.toContain("toLocaleDateString");
  });

  it("leaves the Payments table's own filter in place", () => {
    // The other receipt control on this page. #205 gated it with
    // `memberVisiblePayments`; this change must not have displaced it.
    expect(pageSource).toContain("memberVisiblePayments");
  });

  it("reads invoices with select(\"*\"), so both id columns reach the rule", () => {
    // A column absent from a PostgREST row is indistinguishable from a column
    // that is null, so a select naming neither id column would classify every
    // invoice \"unidentified\" and silently re-open the hole.
    expect(pageSource).toContain('.from("invoices").select("*")');
  });

  it("the two id columns the rule can read really exist on public.invoices", () => {
    expect(hasColumn("invoices", "stripe_payment_intent")).toBe(true);
    expect(hasColumn("invoices", "stripe_session_id")).toBe(true);
  });
});
