import { describe, expect, it } from "vitest";
import { filterInvoices, filterPayments, invoiceTotals, matchesSearch, param, revenueByMonth } from "@/app/(admin)/admin/finance/helpers";
import { applicationTypeOptions, filterApplications, nextStepFor, titleCase } from "@/app/(admin)/admin/applications/helpers";
import { sortTestingQueue, staffTestingStatusLabel, testingPaymentLabel } from "@/app/(admin)/admin/testing/helpers";
import { ceuShortfallText } from "@/app/(admin)/admin/renewals/helpers";
import {
  businessDate,
  businessMonth,
  businessToday,
  calendarDaysBetween,
  fetchAllPages,
  formatBusinessDate,
  invoicesAsPaymentRows,
  lastMonths,
} from "@/lib/admin-reports";
import { sumPaymentAmounts } from "@/lib/payment-amounts";

describe("Arizona business time", () => {
  it("puts a late-evening Arizona timestamp on the Arizona day, not the UTC one", () => {
    // 06:30 UTC on July 1 is 11:30 pm on June 30 in Phoenix.
    expect(businessDate("2026-07-01T06:30:00Z")).toBe("2026-06-30");
    expect(businessMonth("2026-07-01T06:30:00Z")).toBe("2026-06");
    expect(businessToday(new Date("2026-07-01T06:30:00Z"))).toBe("2026-06-30");
    expect(businessDate("2026-07-01T07:00:00Z")).toBe("2026-07-01");
  });

  it("leaves a date-only value alone and survives missing or unreadable ones", () => {
    expect(businessDate("2026-06-07")).toBe("2026-06-07");
    for (const bad of [null, undefined, "", "not a date"]) {
      expect(businessDate(bad)).toBeNull();
      expect(businessMonth(bad)).toBeNull();
      expect(formatBusinessDate(bad)).toBe("—");
    }
  });

  it("formats dates and counts calendar days", () => {
    expect(formatBusinessDate("2026-06-07")).toBe("Jun 7, 2026");
    expect(formatBusinessDate("2026-01-01T03:00:00Z")).toBe("Dec 31, 2025");
    expect(calendarDaysBetween("2026-06-11", "2026-07-31")).toBe(50);
    expect(calendarDaysBetween("2026-07-31", "2026-06-11")).toBe(-50);
  });

  it("lastMonths ends on the month it is in Arizona", () => {
    const months = lastMonths(3, new Date("2026-07-01T06:30:00Z"));
    expect(months.map((m) => m.key)).toEqual(["2026-04", "2026-05", "2026-06"]);
    expect(lastMonths(2, new Date("2026-01-15T19:00:00Z")).map((m) => m.key)).toEqual(["2025-12", "2026-01"]);
  });
});

describe("fetchAllPages", () => {
  it("keeps asking until a short page, so nothing past row 1,000 is dropped", async () => {
    const all = Array.from({ length: 2300 }, (_, i) => i);
    const ranges: [number, number][] = [];
    const res = await fetchAllPages<number>(async (from, to) => {
      ranges.push([from, to]);
      return { data: all.slice(from, to + 1), error: null };
    });
    expect(res.error).toBeNull();
    expect(res.rows).toHaveLength(2300);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("reports a failed page (and a thrown one) instead of pretending the table is empty", async () => {
    expect(await fetchAllPages(async () => ({ data: null, error: { message: "permission denied" } }))).toEqual({ rows: [], error: "permission denied" });
    expect(await fetchAllPages(async () => { throw new Error("network"); })).toEqual({ rows: [], error: "network" });
    expect(await fetchAllPages(async () => ({ data: null, error: null }))).toEqual({ rows: [], error: null });
  });
});

describe("invoicesAsPaymentRows", () => {
  it("adds only hand-paid invoices, dated by when they were paid", () => {
    const invoices = [
      { id: "i1", status: "paid", amount_cents: 15000, paid_at: "2026-06-02T18:00:00Z", created_at: "2026-05-01T18:00:00Z", description: "Renewal fee" },
      { id: "i2", status: "paid", amount_cents: 9000, paid_at: "2026-06-03T18:00:00Z", created_at: "2026-05-01T18:00:00Z", description: "Recorded offline" },
      { id: "i3", status: "unpaid", amount_cents: 5000, created_at: "2026-05-01T18:00:00Z", description: "Unpaid" },
    ];
    const rows = invoicesAsPaymentRows(invoices, [{ stripe_event_id: "offline:invoice:i2" }]);
    expect(rows.filter((r) => (r.amount_cents ?? 0) > 0 && r.status === "paid")).toEqual([
      { created_at: "2026-06-02T18:00:00Z", amount_cents: 15000, slug: null, product_name: "Renewal fee", status: "paid", refunded_cents: null },
    ]);
    expect(invoicesAsPaymentRows([], [])).toEqual([]);
  });
});

describe("search and list filters", () => {
  it("param and matchesSearch", () => {
    expect(param(undefined)).toBe("");
    expect(param(["  a ", "b"])).toBe("a");
    expect(matchesSearch("", [null])).toBe(true);
    expect(matchesSearch("jane DOE", ["Jane", "Doe", null])).toBe(true);
    expect(matchesSearch("jane smith", ["Jane", "Doe"])).toBe(false);
  });

  const payments = [
    { id: "p1", status: "succeeded", mode: "live", stripe_event_id: "evt_1", product_name: "CAC Exam", slug: "cac-exam", payment_submission_id: "s1" },
    { id: "p2", status: "paid", mode: "offline", stripe_event_id: "offline:invoice:i1", product_name: "Renewal fee", slug: "offline-invoice", payment_submission_id: null },
    { id: "p3", status: "refunded", mode: "live", stripe_event_id: "evt_3", product_name: "CAC Exam", slug: "cac-exam", payment_submission_id: "s3" },
  ];
  const payer = (p: { id: string }) => (p.id === "p1" ? { name: "Jane Doe", email: "jane@example.org", reference: "ABC-1" } : undefined);
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("filters payments by status, how they were paid, and payer", () => {
    expect(ids(filterPayments(payments, { q: "", status: "", method: "" }, payer))).toEqual(["p1", "p2", "p3"]);
    expect(ids(filterPayments(payments, { q: "", status: "paid", method: "" }, payer))).toEqual(["p1", "p2"]);
    expect(ids(filterPayments(payments, { q: "", status: "refunded", method: "" }, payer))).toEqual(["p3"]);
    expect(ids(filterPayments(payments, { q: "", status: "", method: "offline" }, payer))).toEqual(["p2"]);
    expect(ids(filterPayments(payments, { q: "", status: "", method: "stripe" }, payer))).toEqual(["p1", "p3"]);
    expect(ids(filterPayments(payments, { q: "jane@example", status: "", method: "" }, payer))).toEqual(["p1"]);
    expect(ids(filterPayments(payments, { q: "abc-1", status: "", method: "" }, payer))).toEqual(["p1"]);
    expect(filterPayments([], { q: "x", status: "paid", method: "offline" }, payer)).toEqual([]);
  });

  const invoices = [
    { invoice_number: "INV-1", description: "Renewal fee", status: "unpaid", amount_cents: 15000, member: "Jane Doe" },
    { invoice_number: "INV-2", description: "Exam fee", status: "paid", amount_cents: 9000, member: "Sam Roe" },
    { invoice_number: "INV-3", description: "Late fee", status: null, amount_cents: 2500, member: "Sam Roe" },
    { invoice_number: "INV-4", description: "Exam fee", status: "refunded", amount_cents: 9000, refunded_cents: 9000, member: "Jane Doe" },
  ];
  const memberOf = (i: { member: string }) => ({ name: i.member, email: null });

  it("filters invoices; a missing status reads as unpaid", () => {
    const nums = (rows: { invoice_number: string | null }[]) => rows.map((r) => r.invoice_number);
    expect(nums(filterInvoices(invoices, { q: "", status: "unpaid" }, memberOf))).toEqual(["INV-1", "INV-3"]);
    expect(nums(filterInvoices(invoices, { q: "sam", status: "" }, memberOf))).toEqual(["INV-2", "INV-3"]);
    expect(nums(filterInvoices(invoices, { q: "inv-4", status: "refunded" }, memberOf))).toEqual(["INV-4"]);
    expect(filterInvoices(invoices, { q: "", status: "void" }, memberOf)).toEqual([]);
  });

  it("invoice totals follow the shared payment rules", () => {
    expect(invoiceTotals(invoices)).toEqual({ count: 4, unpaidCents: 17500, collectedCents: sumPaymentAmounts(invoices).collectedCents });
    expect(invoiceTotals(invoices).collectedCents).toBe(9000);
    expect(invoiceTotals([])).toEqual({ count: 0, unpaidCents: 0, collectedCents: 0 });
  });
});

describe("revenueByMonth", () => {
  const now = new Date("2026-07-01T06:30:00Z"); // still June 30 in Arizona

  it("is twelve Arizona months, newest first, all zero with no data", () => {
    const rows = revenueByMonth([], [], now);
    expect(rows).toHaveLength(12);
    expect(rows[0].month).toBe("2026-06");
    expect(rows[11].month).toBe("2025-07");
    expect(rows.every((r) => r.totalCents === 0)).toBe(true);
  });

  it("counts each dollar once, in the Arizona month it was taken", () => {
    const payments = [
      { id: "p1", status: "paid", amount_cents: 10000, created_at: "2026-06-01T06:30:00Z" }, // May 31 in Arizona
      { id: "p2", status: "paid", amount_cents: 15000, created_at: "2026-06-10T18:00:00Z", stripe_event_id: "offline:invoice:i1" },
      { id: "p3", status: "refunded", amount_cents: 5000, refunded_cents: 5000, created_at: "2026-06-11T18:00:00Z" },
      { id: "p4", status: "failed", amount_cents: 7000, created_at: "2026-06-11T18:00:00Z" },
    ];
    const invoices = [
      { id: "i1", status: "paid", amount_cents: 15000, paid_at: "2026-06-10T18:00:00Z" }, // already on p2
      { id: "i2", status: "paid", amount_cents: 2500, paid_at: "2026-06-12T18:00:00Z", created_at: "2026-04-01T18:00:00Z" }, // marked paid by hand
      { id: "i3", status: "unpaid", amount_cents: 99900, created_at: "2026-06-01T18:00:00Z" },
    ];
    const byMonth = Object.fromEntries(revenueByMonth(payments, invoices, now).map((r) => [r.month, r.totalCents]));
    expect(byMonth["2026-06"]).toBe(17500);
    expect(byMonth["2026-05"]).toBe(10000);
    expect(byMonth["2026-04"]).toBe(0);
  });
});

describe("applications helpers", () => {
  const rows = [
    { app_type: "initial_certification", status: "submitted", cert_type: "CAC", profiles: { first_name: "Jane", last_name: "Doe", email: "jane@example.org" } },
    { app_type: "renewal", status: "approved", cert_type: "CCS", profiles: { first_name: "Sam", last_name: "Roe", email: "sam@example.org" } },
    { app_type: null, status: "under_review", cert_type: null, profiles: null },
  ];

  it("type options, title case and filters", () => {
    expect(titleCase("initial_certification")).toBe("Initial Certification");
    expect(titleCase(null)).toBe("");
    expect(applicationTypeOptions(rows)).toEqual([
      { value: "initial_certification", label: "Initial Certification" },
      { value: "renewal", label: "Renewal" },
    ]);
    expect(filterApplications(rows, { q: "", type: "", status: "" })).toHaveLength(3);
    expect(filterApplications(rows, { q: "", type: "renewal", status: "" })).toEqual([rows[1]]);
    expect(filterApplications(rows, { q: "", type: "", status: "under_review" })).toEqual([rows[2]]);
    expect(filterApplications(rows, { q: "doe cac", type: "", status: "" })).toEqual([rows[0]]);
    expect(filterApplications(rows, { q: "sam", type: "initial_certification", status: "" })).toEqual([]);
  });

  it("an approved initial certification points at the issue form on the member's record", () => {
    const step = nextStepFor({ id: "a1", member_id: "m1", app_type: "initial_certification", status: "approved", cert_type: "CAC" }, false);
    expect(step).toMatchObject({ href: "/admin/members/m1?issueFor=a1#certifications", linkLabel: "Issue the CAC credential" });
    // The link preselects the application on the issue form, and the copy says so.
    expect(step?.body).toContain("already selected");
    expect(nextStepFor({ id: "a1", member_id: "m1", app_type: "initial", status: "approved", cert_type: "CAC" }, false)?.href).toBe("/admin/members/m1?issueFor=a1#certifications");
  });

  it("an approved renewal points at the Renewals page, searched for that member", () => {
    const step = nextStepFor({ id: "a2", member_id: "m2", app_type: "renewal", status: "approved", cert_type: "CCS", profiles: { email: "sam+x@example.org" } }, false);
    expect(step).toMatchObject({ href: "/admin/renewals?q=sam%2Bx%40example.org", linkLabel: "Approve the renewal" });
    expect(nextStepFor({ id: "a2", member_id: "m2", app_type: "renewal", status: "approved" }, false)?.href).toBe("/admin/renewals");
  });

  it("nothing to do before approval, once issued, or for other application types", () => {
    const base = { id: "a1", member_id: "m1", app_type: "initial_certification", cert_type: "CAC" };
    expect(nextStepFor({ ...base, status: "under_review" }, false)).toBeNull();
    expect(nextStepFor({ ...base, status: "approved" }, true)).toBeNull();
    expect(nextStepFor({ ...base, status: "approved", member_id: null }, false)).toBeNull();
    expect(nextStepFor({ ...base, status: "approved", cert_type: null }, false)).toBeNull();
    expect(nextStepFor({ ...base, status: "approved", app_type: "name_change" }, false)).toBeNull();
  });
});

describe("exam pre-registration helpers", () => {
  it("labels every status the table allows, and unknown ones readably", () => {
    for (const s of ["awaiting_payment", "paid", "processing", "pre_registered", "on_hold", "cancelled"]) {
      expect(staffTestingStatusLabel(s)).not.toContain("_");
    }
    expect(staffTestingStatusLabel("something_new")).toBe("something new");
    expect(staffTestingStatusLabel(null)).toBe("—");
    expect(testingPaymentLabel("paid")).toBe("Paid");
    expect(testingPaymentLabel("refunded")).toBe("Refunded");
    expect(testingPaymentLabel("unpaid")).toBe("Not paid");
    expect(testingPaymentLabel(null)).toBe("Not paid");
  });

  it("puts work waiting on staff first and keeps the order inside each group", () => {
    const rows = ["cancelled", "awaiting_payment", "paid", "pre_registered", "on_hold", "paid", "processing"].map((status, i) => ({ status, i }));
    expect(sortTestingQueue(rows).map((r) => `${r.status}:${r.i}`)).toEqual([
      "paid:2", "paid:5", "processing:6", "on_hold:4", "awaiting_payment:1", "cancelled:0", "pre_registered:3",
    ]);
    expect(sortTestingQueue([])).toEqual([]);
  });
});

describe("ceuShortfallText", () => {
  const base = { compliant: false, remaining: 0, ethicsRemaining: 0, culturalRemaining: 0, totalApproved: 0, requiredTotal: 40 };
  it("says what is missing against the credential's own schedule", () => {
    expect(ceuShortfallText({ ...base, compliant: true })).toBeNull();
    expect(ceuShortfallText({ ...base, remaining: 12, totalApproved: 8, requiredTotal: 20, ethicsRemaining: 1 })).toBe(
      "12 more hours needed (8 of 20 approved), 1 more hour of ethics",
    );
    expect(ceuShortfallText({ ...base, culturalRemaining: 3 })).toBe("3 more hours of cultural diversity");
    expect(ceuShortfallText(base)).toBeNull();
  });
});
