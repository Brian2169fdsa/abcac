import { describe, expect, it } from "vitest";
import { buildReportsData, revenueByStream, type PaymentRow } from "@/lib/admin-reports";
import type { Product } from "@/lib/catalog";

const NOW = new Date("2026-06-15T00:00:00Z");
const products = [
  { slug: "renewal", category: "Renewals" },
  { slug: "exam", category: "Exams" },
] as unknown as Product[];
const counts = { totalMembers: 0, approvedMembers: 0, pendingApprovals: 0, pendingCeus: 0 };

function pay(over: Partial<PaymentRow>): PaymentRow {
  return { created_at: "2026-06-02T00:00:00Z", amount_cents: 15000, slug: "renewal", product_name: "Renewal", status: "paid", ...over };
}

const payments: PaymentRow[] = [
  pay({}), // 150
  pay({ status: "partially_refunded", refunded_cents: 5000 }), // 100 net
  pay({ status: "refunded", refunded_cents: 15000 }), // 0
  pay({ slug: "exam", status: "disputed", amount_cents: 20000 }), // 0 while in dispute
  pay({ slug: "exam", status: "dispute_lost", amount_cents: 20000 }), // 0
  pay({ slug: "exam", status: "failed", amount_cents: 12500 }), // declined renewal: 0
  pay({ slug: "exam", status: "paid", amount_cents: 12500, created_at: "2026-05-20T00:00:00Z" }), // 125 in May
  pay({ slug: "", status: "subscription_cancelled", amount_cents: 0 }), // 0
];

describe("Reports revenue after refunds and disputes", () => {
  it("monthly revenue counts partial refunds net and nothing for refunded / disputed / failed rows", () => {
    const data = buildReportsData({ certs: [], payments, products, counts, now: NOW });
    const june = data.revenueByMonth[data.revenueByMonth.length - 1];
    const may = data.revenueByMonth[data.revenueByMonth.length - 2];
    expect(june).toMatchObject({ label: "Jun", value: 250 });
    expect(may).toMatchObject({ label: "May", value: 125 });
    expect(data.revenueByMonth.reduce((s, p) => s + p.value, 0)).toBe(375);
  });

  it("revenue streams use the same rule, so the two charts add up to the same total", () => {
    const streams = revenueByStream(payments, products);
    expect(streams).toEqual([
      { label: "Renewals", value: 250 },
      { label: "Exams", value: 125 },
    ]);
  });

  it("a stream whose only payments were refunded or disputed does not appear at $0", () => {
    const streams = revenueByStream(
      [pay({ slug: "exam", status: "refunded", refunded_cents: 15000 }), pay({ slug: "exam", status: "disputed" })],
      products,
    );
    expect(streams).toEqual([]);
  });

  it("rows without refunded_cents (database not migrated yet) still count paid payments in full", () => {
    const data = buildReportsData({ certs: [], payments: [pay({}), pay({ refunded_cents: null })], products, counts, now: NOW });
    expect(data.revenueByMonth[data.revenueByMonth.length - 1].value).toBe(300);
  });
});
