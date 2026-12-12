import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  TESTING_CREDENTIAL_PRODUCT,
  TESTING_PRODUCT_BY_MODE,
  testingCheckoutTotalCents,
} from "@/lib/testing-requests";
import { getProductBySlug } from "@/lib/catalog";
import { countsTowardRevenue } from "@/lib/figures";
import { buildRenewalPipeline, type CertInput, type InvoiceInput, type ProfileInput } from "@/lib/renewals";
import { reciprocityStaffStatus } from "@/lib/request-rules";

// ---------------------------------------------------------------------------
// The member payment path, end to end — the decisions that let a member get
// from "I want this" to "ABCAC has my money and can see what it was for".
//
// Covered here:
//   1. The exam total shown on /account/testing/checkout comes from the
//      catalog, not from literals typed into the page.
//   2. Migration 074 guards the exam seat against a double charge, the way 056
//      already guards the other three one-record flows.
//   3. /admin/renewals no longer folds the seeded `cs_demo_` payments into
//      collected renewal revenue.
//   4. An "Awaiting payment" reciprocity transfer offers the member a way to
//      pay it — it previously offered none anywhere in the portal.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

const priceOf = (slug: string) => getProductBySlug(slug)?.price;

// ── 1. The exam total is the catalog's, not the page's ──────────────────────

describe("testingCheckoutTotalCents", () => {
  it("prices an in-person seat from the catalog", () => {
    const exam = getProductBySlug(TESTING_PRODUCT_BY_MODE.in_person)!;
    expect(testingCheckoutTotalCents("in_person", false, priceOf)).toBe(Math.round(exam.price * 100));
  });

  it("prices a remote seat from the catalog", () => {
    const exam = getProductBySlug(TESTING_PRODUCT_BY_MODE.remote)!;
    expect(testingCheckoutTotalCents("remote", false, priceOf)).toBe(Math.round(exam.price * 100));
  });

  it("adds the certification-only fee when the candidate also wants the credential", () => {
    // The same second line item /api/stripe/checkout pushes onto the session
    // for `seeks_abcac_credential`.
    const exam = getProductBySlug(TESTING_PRODUCT_BY_MODE.in_person)!;
    const credential = getProductBySlug(TESTING_CREDENTIAL_PRODUCT)!;
    expect(testingCheckoutTotalCents("in_person", true, priceOf)).toBe(
      Math.round((exam.price + credential.price) * 100),
    );
  });

  it("declines to quote a total when a slug is not in the catalog", () => {
    // Better a page that says "total shown at checkout" than one that quotes a
    // figure Stripe will not charge.
    expect(testingCheckoutTotalCents("in_person", false, () => undefined)).toBeNull();
    expect(testingCheckoutTotalCents("in_person", true, (slug) => (slug === TESTING_CREDENTIAL_PRODUCT ? undefined : 225))).toBeNull();
  });

  it("is the total the checkout page renders", () => {
    const page = source("src/app/(portal)/account/testing/checkout/page.tsx");
    expect(page).toContain("testingCheckoutTotalCents(");
    // The literals this page used to quote, which would have gone stale the
    // first time ABCAC changed a price.
    expect(page).not.toMatch(/===\s*"remote"\s*\?\s*275\s*:\s*225/);
    expect(page).not.toContain("seeks_abcac_credential ? 150 : 0");
  });
});

// ── 2. One exam seat, one exam fee ─────────────────────────────────────────

describe("migration 074 — the exam seat cannot be paid for twice", () => {
  const SQL = source("supabase/migrations/074_guard_duplicate_testing_payments.sql");
  /** The migration with comment text stripped, so prose never parses as SQL. */
  const STATEMENTS = SQL.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n");

  it("creates a UNIQUE index on payment_submissions", () => {
    expect(STATEMENTS).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS\s+uniq_paid_submission_per_testing_request/);
    expect(STATEMENTS).toMatch(/ON public\.payment_submissions \(linked_record_id\)/);
  });

  it("scopes it to exactly the exam flow, and only to settled rows", () => {
    // status: in-flight 'checkout_created' rows are deliberately NOT
    // constrained — a member who abandons Stripe Checkout must be able to
    // start a new session, and a refunded seat (status 'refunded') must be
    // re-payable.
    expect(STATEMENTS).toContain("status = 'paid'");
    expect(STATEMENTS).toContain("form_type = 'testing_preregistration'");
    expect(STATEMENTS).toContain("linked_record_type = 'testing_requests'");
    expect(STATEMENTS).toContain("linked_record_id IS NOT NULL");
  });

  it("uses the form_type and table the checkout route actually writes", () => {
    const route = source("src/app/api/stripe/checkout/route.ts");
    expect(route).toContain('formType = "testing_preregistration"');
    expect(route).toContain('linkedRecordType = "testing_requests"');
  });

  it("leaves migration 056's index for the other three flows untouched", () => {
    // A rewrite of 056's index could fail to apply and take the guard already
    // live on reciprocity / sync / application fees down with it.
    expect(STATEMENTS).not.toMatch(/DROP INDEX/i);
    expect(STATEMENTS).not.toContain("uniq_paid_submission_per_workflow_record");
  });

  it("is backed by the route's own duplicate check", () => {
    const route = source("src/app/api/stripe/checkout/route.ts");
    expect(route).toContain('hasPaidSubmissionForRecord(admin, memberId, "testing_requests", data.id)');
  });
});

// ── 3. Demo money is not renewal revenue ───────────────────────────────────

describe("/admin/renewals counts only real renewal money", () => {
  const page = source("src/app/(admin)/admin/renewals/page.tsx");

  it("reads the session id and filters the payments it folds in", () => {
    // The filter itself moved out of the page and into ./helpers, so that it is
    // a pure function a test can call (this page is a server component and
    // cannot be rendered under the node-only vitest setup). The page must still
    // select the session id and must route its payments through that helper
    // rather than folding them in raw.
    expect(page).toContain("stripe_session_id");
    expect(page).toContain("selfServeRenewalInvoices(");
    const helpers = source("src/app/(admin)/admin/renewals/helpers.ts");
    expect(helpers).toContain("countsTowardRevenue(");
  });

  it("drops a seeded cs_demo_ renewal payment and keeps a real one", () => {
    const demo = { amount_cents: 15000, status: "paid", stripe_session_id: "cs_demo_000111" };
    const real = { amount_cents: 15000, status: "paid", stripe_session_id: "cs_live_abc123" };
    expect(countsTowardRevenue(demo)).toBe(false);
    expect(countsTowardRevenue(real)).toBe(true);
  });

  it("keeps fabricated money out of collected renewal revenue", () => {
    // What the page builds: paid renewal payments folded in as paid renewal
    // "invoices". Before the filter, a demo row credited a renewal nobody paid
    // for AND moved the member's credential into "paid — processing".
    const certs: CertInput[] = [
      { member_id: "m-1", cert_type: "CAC", cert_number: "1", status: "active", expiration_date: "2027-02-01" },
    ];
    const profiles: ProfileInput[] = [{ id: "m-1", first_name: "A", last_name: "B", email: "a@b.test" }];
    const demoRow = { member_id: "m-1", product_name: "Certification Renewal", amount_cents: 15000, status: "paid", stripe_session_id: "cs_demo_000111", created_at: "2026-11-01T00:00:00Z" };

    const folded = (rows: typeof demoRow[]): InvoiceInput[] =>
      rows.filter((row) => countsTowardRevenue(row)).map((row) => ({
        member_id: row.member_id,
        invoice_number: "Stripe checkout",
        description: row.product_name,
        amount_cents: row.amount_cents,
        status: "paid",
        created_at: row.created_at,
      }));

    expect(folded([demoRow])).toEqual([]);
    const pipeline = buildRenewalPipeline(certs, folded([demoRow]), profiles, new Date("2026-12-12T00:00:00Z"));
    expect(pipeline.collectedCents).toBe(0);
    expect(pipeline.counts.paid_processing).toBe(0);

    const realRow = { ...demoRow, stripe_session_id: "cs_live_abc123" };
    const withReal = buildRenewalPipeline(certs, folded([realRow]), profiles, new Date("2026-12-12T00:00:00Z"));
    expect(withReal.collectedCents).toBe(15000);
    expect(withReal.counts.paid_processing).toBe(1);
  });
});

// ── 4. An awaiting-payment transfer can be paid ────────────────────────────

describe("the IC&RC transfer fee has a resume path", () => {
  it("is offered exactly when the admin queue says the fee is what it waits on", () => {
    const awaiting = reciprocityStaffStatus({ direction: "out_of_az", status: "pending", payment_status: "unpaid" });
    expect(awaiting.awaitingPayment).toBe(true);
    // Not offered once paid, not offered on an inbound (free) notice, not
    // offered on a decided request.
    expect(reciprocityStaffStatus({ direction: "out_of_az", status: "pending", payment_status: "paid" }).awaitingPayment).toBe(false);
    expect(reciprocityStaffStatus({ direction: "into_az", status: "pending", payment_status: "none" }).awaitingPayment).toBe(false);
    expect(reciprocityStaffStatus({ direction: "out_of_az", status: "approved", payment_status: "unpaid" }).awaitingPayment).toBe(false);
  });

  it("renders a pay button on /account/requests for those rows", () => {
    const page = source("src/app/(portal)/account/requests/page.tsx");
    expect(page).toContain("ReciprocityPayButton");
    expect(page).toContain("staffStatus.awaitingPayment ?");
  });

  it("starts the same checkout the submit form does, and honours the payments switch", () => {
    const button = source("src/components/account/reciprocity-pay-button.tsx");
    expect(button).toContain('"/api/stripe/checkout"');
    expect(button).toContain("reciprocityRequestId");
    expect(button).toContain('slug: RECIPROCITY_SLUG');
    expect(button).toContain("paymentsEnabled");
    // The amount on the button is read from the catalog rather than typed, so
    // it can never quote a fee Stripe will not charge. (The $150 in this
    // file's header prose is describing the old behaviour, not rendering it.)
    expect(button).toContain("getProductBySlug");
    expect(button).toContain("formatPrice(product)");
    const rendered = button.slice(button.indexOf("export function ReciprocityPayButton"));
    expect(rendered).not.toMatch(/\$\d/);
  });
});

// ── 5. /account/renewals tells a lapsed holder the same story as every ─────
//      other CEU surface.

describe("/account/renewals reads the one credential interpreter", () => {
  // The canonical list of CEU surfaces lives in
  // tests/member-credential-standing.test.ts. /account/renewals is asserted
  // here as well because it is a money page: it is where a lapsed member lands
  // to pay to reinstate, and roughly 144 of the 260 live certifications are
  // recorded expired, so the lapsed case is the common one for the roster
  // about to be invited.
  const page = source("src/app/(portal)/account/renewals/page.tsx");

  it("imports governingCredential and standingNote instead of choosing a credential itself", () => {
    expect(page).toContain("governingCredential");
    expect(page).toContain("standingNote");
    expect(page).toContain("requirementsFromSchedule");
  });

  it("scores against ALL certifications, not only the active ones", () => {
    // The old query filtered the certifications read to status = "active", so
    // an expired CAC holder was measured against no schedule at all and told
    // the requirement was unpublished.
    expect(page).not.toMatch(/\.eq\(\s*"status"\s*,\s*"active"\s*\)/);
    expect(page).toContain("governingCredential(allCerts)");
  });

  it("only blames an unpublished requirement when the holder's credential is active", () => {
    expect(page).toContain('unknown && standing === "active"');
    // REQUIREMENT_UNSET_NOTE is no longer printed unconditionally; the
    // per-state copy comes from standingNote().
    expect(page).not.toContain("REQUIREMENT_UNSET_NOTE");
  });

  it("does not render a failed read as 'you hold no credential'", () => {
    // With the governing-credential rule, an unreadable certifications table
    // would otherwise tell a CAC holder they do not hold an ABCAC credential.
    expect(page).toContain("logAndMask");
    expect(page).toContain("MEMBER_READ_ERROR");
    // And not the packet sentence: there is no packet on /account/renewals.
    expect(page).not.toContain("MEMBER_LOAD_ERROR");
    expect(page).toContain("loadError");
  });

  it("sends a lapsed holder to recertification, not to a new initial application", () => {
    // /account/certification pre-selects recertification for this member and
    // says they do not need an initial application. The empty state here used
    // to say the opposite to the same person.
    expect(page).toContain('standing === "expired"');
    expect(page).toContain('href="/account/certification"');
  });
});

// ── 6. A failed payment is explained in the page, not in a browser alert ───

describe("the member pay buttons do not raise browser dialogs", () => {
  const FILES = [
    "src/components/pay-invoice-button.tsx",
    "src/components/receipt-download.tsx",
    "src/components/account/reciprocity-pay-button.tsx",
    "src/app/(portal)/account/testing/checkout/testing-checkout-button.tsx",
  ];

  it("has no alert() call left in any of them", () => {
    for (const file of FILES) {
      const src = source(file);
      // Comments mentioning alert() are fine; a call is not.
      const calls = src
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"))
        .filter((line) => /(^|[^.\w])alert\s*\(/.test(line));
      expect(calls, file).toEqual([]);
    }
  });

  it("renders the failure next to the button instead", () => {
    for (const file of FILES) {
      const src = source(file);
      expect(src, file).toMatch(/useState/);
    }
    expect(source("src/components/pay-invoice-button.tsx")).toContain("checkoutErrorMessage");
  });
});
