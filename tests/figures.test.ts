import { describe, it, expect } from "vitest";
import {
  isActiveMember,
  isPendingApproval,
  countCredentialHolders,
  computeMemberFigures,
  isFabricatedPayment,
  isRealPayment,
  isRealStripeReference,
  isUnidentifiedPayment,
  paymentProvenance,
  memberTotalPaidCents,
  countsTowardRevenue,
  computeRevenue,
  invoicesMarkedPaidCents,
  invoicesOutstandingCents,
  inMonth,
  inYear,
  monthKeyOf,
  FABRICATED_SESSION_PREFIX,
} from "@/lib/figures";

// ── Members ──────────────────────────────────────────────────────────────────

describe("isActiveMember (THE member definition)", () => {
  it("is true only for an approved account", () => {
    expect(isActiveMember({ account_status: "approved" })).toBe(true);
    expect(isActiveMember({ account_status: "pending" })).toBe(false);
    expect(isActiveMember({ account_status: "rejected" })).toBe(false);
  });

  it("tolerates casing and padding from the database", () => {
    expect(isActiveMember({ account_status: " Approved " })).toBe(true);
    expect(isActiveMember({ account_status: "APPROVED" })).toBe(true);
  });

  it("is false for a missing status rather than guessing", () => {
    expect(isActiveMember({ account_status: null })).toBe(false);
    expect(isActiveMember({})).toBe(false);
  });
});

describe("isPendingApproval", () => {
  it("requires both a pending status and a submission", () => {
    expect(isPendingApproval({ account_status: "pending", account_submitted_at: "2026-01-01" })).toBe(true);
    // Started onboarding but never submitted — not in anyone's queue.
    expect(isPendingApproval({ account_status: "pending", account_submitted_at: null })).toBe(false);
    expect(isPendingApproval({ account_status: "approved", account_submitted_at: "2026-01-01" })).toBe(false);
  });
});

describe("countCredentialHolders", () => {
  it("counts distinct members holding an active certification", () => {
    expect(
      countCredentialHolders([
        { member_id: "m1", status: "active" },
        { member_id: "m1", status: "active" }, // same member, deduped
        { member_id: "m2", status: "active" },
        { member_id: "m3", status: "expired" },
      ]),
    ).toBe(2);
  });

  it("ignores rows with no member", () => {
    expect(countCredentialHolders([{ member_id: null, status: "active" }])).toBe(0);
  });

  it("is zero for no certifications", () => {
    expect(countCredentialHolders([])).toBe(0);
  });
});

describe("computeMemberFigures", () => {
  const profiles = [
    { account_status: "approved" },
    { account_status: "approved" },
    { account_status: "pending", account_submitted_at: "2026-01-01" },
    { account_status: "pending", account_submitted_at: null },
    { account_status: "rejected" },
  ];

  it("separates the member count from the raw table size", () => {
    const f = computeMemberFigures({ profiles });
    expect(f.activeMembers).toBe(2);
    expect(f.totalProfiles).toBe(5);
    expect(f.pendingApproval).toBe(1);
  });

  it("keeps the credential figure distinct from the member figure", () => {
    // The two answer different questions and must never be swapped: a member
    // can be approved without holding a credential, and vice versa.
    const f = computeMemberFigures({
      profiles: [{ account_status: "approved" }],
      certs: [
        { member_id: "m1", status: "active" },
        { member_id: "m2", status: "active" },
      ],
    });
    expect(f.activeMembers).toBe(1);
    expect(f.credentialHolders).toBe(2);
  });

  it("reports zero credential holders when no certs are passed", () => {
    expect(computeMemberFigures({ profiles }).credentialHolders).toBe(0);
  });

  it("is all zeroes for an empty table", () => {
    expect(computeMemberFigures({ profiles: [] })).toEqual({
      activeMembers: 0,
      pendingApproval: 0,
      totalProfiles: 0,
      credentialHolders: 0,
    });
  });
});

// ── Revenue ──────────────────────────────────────────────────────────────────

describe("isFabricatedPayment", () => {
  it("recognises the seeded demo checkout sessions", () => {
    expect(isFabricatedPayment({ stripe_session_id: "cs_demo_abc123" })).toBe(true);
    expect(isFabricatedPayment({ stripe_session_id: `${FABRICATED_SESSION_PREFIX}x` })).toBe(true);
  });

  it("leaves real Stripe sessions alone", () => {
    expect(isFabricatedPayment({ stripe_session_id: "cs_live_abc123" })).toBe(false);
    expect(isFabricatedPayment({ stripe_session_id: "cs_test_abc123" })).toBe(false);
    expect(isFabricatedPayment({ stripe_session_id: null })).toBe(false);
    expect(isFabricatedPayment({})).toBe(false);
  });
});

describe("countsTowardRevenue", () => {
  it("counts a paid row Stripe can account for", () => {
    expect(countsTowardRevenue({ status: "paid", stripe_session_id: "cs_live_syn1" })).toBe(true);
  });

  it("does not count anything that is not paid", () => {
    for (const status of ["unpaid", "refunded", "failed", "pending", "", null]) {
      expect(countsTowardRevenue({ status, stripe_session_id: "cs_live_syn1" })).toBe(false);
    }
  });

  it("never counts a fabricated row, even when it says paid", () => {
    expect(countsTowardRevenue({ status: "paid", stripe_session_id: "cs_demo_1" })).toBe(false);
  });

  it("never counts a paid row with no Stripe reference at all", () => {
    expect(countsTowardRevenue({ status: "paid" })).toBe(false);
  });
});

describe("computeRevenue", () => {
  it("sums paid rows", () => {
    const r = computeRevenue([
      { amount_cents: 10000, status: "paid", created_at: "2026-06-01", stripe_session_id: "cs_live_syn1" },
      { amount_cents: 2500, status: "paid", created_at: "2026-06-02", stripe_session_id: "cs_live_syn2" },
    ]);
    expect(r.grossCents).toBe(12500);
    expect(r.netCents).toBe(12500);
    expect(r.transactions).toBe(2);
  });

  it("SUBTRACTS REFUNDS — no surface used to do this", () => {
    const r = computeRevenue([
      {
        amount_cents: 10000,
        amount_refunded_cents: 2500,
        status: "paid",
        created_at: "2026-06-01",
        stripe_session_id: "cs_live_syn1",
      },
    ]);
    expect(r.grossCents).toBe(10000);
    expect(r.refundedCents).toBe(2500);
    expect(r.netCents).toBe(7500);
  });

  it("gives a fully refunded row no weight", () => {
    const r = computeRevenue([
      {
        amount_cents: 5000,
        amount_refunded_cents: 5000,
        status: "refunded",
        created_at: "2026-06-01",
        stripe_session_id: "cs_live_syn1",
      },
    ]);
    expect(r.netCents).toBe(0);
    expect(r.transactions).toBe(0);
  });

  it("EXCLUDES fabricated rows and reports what it excluded", () => {
    const r = computeRevenue([
      { amount_cents: 10000, status: "paid", created_at: "2026-06-01", stripe_session_id: "cs_live_syn1" },
      { amount_cents: 8825, status: "paid", created_at: "2026-06-02", stripe_session_id: "cs_demo_1" },
    ]);
    expect(r.netCents).toBe(10000);
    expect(r.transactions).toBe(1);
    expect(r.excludedFabricatedCount).toBe(1);
    expect(r.excludedFabricatedCents).toBe(8825);
  });

  it("does not tally a fabricated row that was not even paid", () => {
    const r = computeRevenue([
      { amount_cents: 500, status: "unpaid", created_at: "2026-06-02", stripe_session_id: "cs_demo_1" },
    ]);
    expect(r.excludedFabricatedCount).toBe(0);
    expect(r.excludedFabricatedCents).toBe(0);
  });

  it("ignores non-numeric and missing amounts instead of producing NaN", () => {
    const r = computeRevenue([
      { amount_cents: null, status: "paid", created_at: "2026-06-01", stripe_session_id: "cs_live_syn1" },
      { status: "paid", created_at: "2026-06-02", stripe_session_id: "cs_live_syn2" },
    ]);
    expect(r.netCents).toBe(0);
    expect(Number.isFinite(r.netCents)).toBe(true);
  });

  it("is all zeroes for no rows", () => {
    const r = computeRevenue([]);
    expect(r).toEqual({
      grossCents: 0,
      refundedCents: 0,
      netCents: 0,
      transactions: 0,
      excludedFabricatedCount: 0,
      excludedFabricatedCents: 0,
      excludedUnidentifiedCount: 0,
      excludedUnidentifiedCents: 0,
    });
  });

  describe("with a period window", () => {
    const rows = [
      { amount_cents: 1000, status: "paid", created_at: "2026-06-10T00:00:00Z", stripe_session_id: "cs_live_syn1" },
      { amount_cents: 2000, status: "paid", created_at: "2026-05-10T00:00:00Z", stripe_session_id: "cs_live_syn2" },
      { amount_cents: 4000, status: "paid", created_at: "2025-06-10T00:00:00Z", stripe_session_id: "cs_live_syn3" },
    ];

    it("restricts to one month", () => {
      expect(computeRevenue(rows, inMonth("2026-06")).netCents).toBe(1000);
      expect(computeRevenue(rows, inMonth("2026-05")).netCents).toBe(2000);
    });

    it("restricts to one calendar year", () => {
      expect(computeRevenue(rows, inYear(2026)).netCents).toBe(3000);
      expect(computeRevenue(rows, inYear(2025)).netCents).toBe(4000);
    });

    it("excludes a row with no timestamp, which cannot be placed in a window", () => {
      const undated = [
        { amount_cents: 999, status: "paid", created_at: null, stripe_session_id: "cs_live_syn1" },
      ];
      expect(computeRevenue(undated, inYear(2026)).netCents).toBe(0);
      // With no window it still counts: the figure is "all time".
      expect(computeRevenue(undated).netCents).toBe(999);
    });
  });
});

// ── The predicate: a POSITIVE test for real money ────────────────────────────
//
// Every fixture here is synthetic: made-up ids, made-up amounts, no member
// names or emails of any kind.

describe("isRealStripeReference (the known-good grammar)", () => {
  it("accepts every id shape a real writer actually produces", () => {
    // Checkout — /api/stripe/webhook checkout.session.completed.
    expect(isRealStripeReference("cs_live_syn1")).toBe(true);
    expect(isRealStripeReference("cs_test_syn1")).toBe(true);
    // Subscription renewal — invoice.paid stores the INVOICE id as the session.
    expect(isRealStripeReference("in_syn1")).toBe(true);
    // Pre-portal history import — charge ids, and its synthetic event id.
    expect(isRealStripeReference("ch_syn1")).toBe(true);
    expect(isRealStripeReference("py_syn1")).toBe(true);
    expect(isRealStripeReference("stripe_history:ch_syn1")).toBe(true);
    // Intents and events.
    expect(isRealStripeReference("pi_syn1")).toBe(true);
    expect(isRealStripeReference("evt_syn1")).toBe(true);
  });

  it("rejects the seeded demo marker and anything else fabricated", () => {
    expect(isRealStripeReference("cs_demo_syn1")).toBe(false);
    // The point of a positive test: a NEW flavour of fake needs no new rule.
    expect(isRealStripeReference("cs_sample_syn1")).toBe(false);
    expect(isRealStripeReference("seed-1")).toBe(false);
    expect(isRealStripeReference("TEST")).toBe(false);
    expect(isRealStripeReference("")).toBe(false);
    expect(isRealStripeReference(null)).toBe(false);
    expect(isRealStripeReference(12345)).toBe(false);
  });
});

describe("paymentProvenance", () => {
  it("is 'stripe' when any one id column vouches for the row", () => {
    expect(paymentProvenance({ stripe_session_id: "cs_live_syn1" })).toBe("stripe");
    // A subscription renewal: the session column holds an invoice id.
    expect(paymentProvenance({ stripe_session_id: "in_syn1" })).toBe("stripe");
    // An imported historical charge: session column holds the charge id.
    expect(paymentProvenance({ stripe_session_id: "ch_syn1", stripe_charge_id: "ch_syn1" })).toBe("stripe");
    // Only the event id was selected — still enough.
    expect(paymentProvenance({ stripe_event_id: "evt_syn1" })).toBe("stripe");
  });

  it("is 'fabricated' when ids are present but none could come from Stripe", () => {
    expect(paymentProvenance({ stripe_session_id: "cs_demo_syn1" })).toBe("fabricated");
    expect(paymentProvenance({ stripe_session_id: "cs_sample_syn1" })).toBe("fabricated");
    expect(paymentProvenance({ stripe_session_id: "cs_demo_syn1", stripe_event_id: "evt_demo_syn1" })).toBe(
      "fabricated",
    );
  });

  it("lets a seeder's marker in ANY id column condemn the whole row", () => {
    // Without this, a fake stamped `evt_demo_…` would ride in on the `evt_`
    // prefix. A real charge has no reason to carry a marker in any column.
    expect(paymentProvenance({ stripe_session_id: "cs_live_syn1", stripe_event_id: "evt_demo_syn1" })).toBe(
      "fabricated",
    );
  });

  it("is 'unidentified' when the row carries no id at all", () => {
    expect(paymentProvenance({})).toBe("unidentified");
    expect(paymentProvenance({ stripe_session_id: null, stripe_event_id: "" })).toBe("unidentified");
  });

  it("tolerates casing and padding from the database", () => {
    expect(paymentProvenance({ stripe_session_id: "  CS_LIVE_SYN1  " })).toBe("stripe");
  });
});

describe("isRealPayment / isFabricatedPayment / isUnidentifiedPayment", () => {
  const real = { stripe_session_id: "cs_live_syn1" };
  const fake = { stripe_session_id: "cs_demo_syn1" };
  const bare = {};

  it("puts every row in exactly one bucket", () => {
    expect([isRealPayment(real), isFabricatedPayment(real), isUnidentifiedPayment(real)]).toEqual([
      true, false, false,
    ]);
    expect([isRealPayment(fake), isFabricatedPayment(fake), isUnidentifiedPayment(fake)]).toEqual([
      false, true, false,
    ]);
    expect([isRealPayment(bare), isFabricatedPayment(bare), isUnidentifiedPayment(bare)]).toEqual([
      false, false, true,
    ]);
  });
});

describe("computeRevenue holds out what it cannot attribute", () => {
  // The mixed fixture every aggregate is pinned against: real money, the known
  // seeded fake, a NEW flavour of fake, and a row with no reference at all.
  const MIXED = [
    { amount_cents: 15000, status: "paid", created_at: "2026-06-01", stripe_session_id: "cs_live_syn1" },
    { amount_cents: 2500, status: "paid", created_at: "2026-06-02", stripe_session_id: "in_syn2" },
    { amount_cents: 1000, status: "paid", created_at: "2026-06-03", stripe_session_id: "ch_syn3" },
    { amount_cents: 8825, status: "paid", created_at: "2026-06-04", stripe_session_id: "cs_demo_syn4" },
    { amount_cents: 4444, status: "paid", created_at: "2026-06-05", stripe_session_id: "cs_sample_syn5" },
    { amount_cents: 777, status: "paid", created_at: "2026-06-06" },
  ];

  it("counts only the real rows", () => {
    const r = computeRevenue(MIXED);
    expect(r.netCents).toBe(15000 + 2500 + 1000);
    expect(r.transactions).toBe(3);
  });

  it("reports both kinds of exclusion rather than hiding them", () => {
    const r = computeRevenue(MIXED);
    // Both fakes, the known marker and the new flavour.
    expect(r.excludedFabricatedCount).toBe(2);
    expect(r.excludedFabricatedCents).toBe(8825 + 4444);
    // The row with no reference is held out under its own counter, not silently.
    expect(r.excludedUnidentifiedCount).toBe(1);
    expect(r.excludedUnidentifiedCents).toBe(777);
  });

  it("accounts for every paid cent as counted or explicitly excluded", () => {
    const r = computeRevenue(MIXED);
    const everyPaidCent = MIXED.reduce((s, p) => s + (p.amount_cents ?? 0), 0);
    expect(r.grossCents + r.excludedFabricatedCents + r.excludedUnidentifiedCents).toBe(everyPaidCent);
  });
});

describe("memberTotalPaidCents (one member's 'total paid')", () => {
  it("never double-counts an invoice the member settled through the portal", () => {
    // The webhook writes BOTH rows for a portal-paid invoice. Adding the two
    // 'paid' totals — which both surfaces used to do — showed $300 for $150.
    const total = memberTotalPaidCents({
      payments: [{ amount_cents: 15000, status: "paid", stripe_session_id: "cs_live_syn1" }],
      invoices: [{ amount_cents: 15000, status: "paid", stripe_session_id: "cs_live_syn1" }],
    });
    expect(total).toBe(15000);
  });

  it("adds an invoice marked paid by hand, which has no payment row behind it", () => {
    const total = memberTotalPaidCents({
      payments: [{ amount_cents: 15000, status: "paid", stripe_session_id: "cs_live_syn1" }],
      invoices: [{ amount_cents: 5000, status: "paid" }], // office cheque
    });
    expect(total).toBe(20000);
  });

  it("excludes fabricated payments and nets refunds", () => {
    const total = memberTotalPaidCents({
      payments: [
        { amount_cents: 15000, amount_refunded_cents: 2500, status: "paid", stripe_session_id: "cs_live_syn1" },
        { amount_cents: 8825, status: "paid", stripe_session_id: "cs_demo_syn2" },
      ],
      invoices: [],
    });
    expect(total).toBe(12500);
  });

  it("ignores unpaid and voided invoices", () => {
    expect(
      memberTotalPaidCents({
        payments: [],
        invoices: [
          { amount_cents: 9999, status: "unpaid" },
          { amount_cents: 1111, status: "void" },
        ],
      }),
    ).toBe(0);
  });

  it("is zero for a member with no money on record", () => {
    expect(memberTotalPaidCents({ payments: [], invoices: [] })).toBe(0);
  });
});

describe("invoices are billing, never revenue", () => {
  const invoices = [
    { amount_cents: 15000, status: "paid" },
    { amount_cents: 5000, status: "paid" },
    { amount_cents: 9999, status: "unpaid" },
    { amount_cents: 1111, status: "void" },
  ];

  it("totals what has been marked paid", () => {
    expect(invoicesMarkedPaidCents(invoices)).toBe(20000);
  });

  it("totals what is still owed", () => {
    expect(invoicesOutstandingCents(invoices)).toBe(9999);
  });

  it("ignores voided invoices in both figures", () => {
    expect(invoicesMarkedPaidCents([{ amount_cents: 1111, status: "void" }])).toBe(0);
    expect(invoicesOutstandingCents([{ amount_cents: 1111, status: "void" }])).toBe(0);
  });
});

describe("monthKeyOf", () => {
  it("takes the YYYY-MM prefix of an ISO timestamp", () => {
    expect(monthKeyOf("2026-06-15T12:00:00Z")).toBe("2026-06");
    expect(monthKeyOf("2026-06-15")).toBe("2026-06");
  });
});
