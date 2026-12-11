// The member assistant reads only the signed-in member's own rows and reports
// statuses in the same words the portal shows (never raw status codes).

import { describe, it, expect } from "vitest";
import { makeQueryFake, callArgs } from "./helpers/query-fake";
import { getMemberExecutors } from "@/lib/assistant/member-tools";

const UID = "member-1";

function executors(rows: Record<string, unknown[]>) {
  const f = makeQueryFake((q) => ({ data: rows[q.table] ?? [] }));
  return { f, exec: getMemberExecutors({ sb: f.client, uid: UID } as never) };
}

describe("member assistant — readable statuses", () => {
  it("get_my_invoices uses the Billing page's wording for refunds and disputes", async () => {
    const { exec } = executors({
      invoices: [
        { invoice_number: "INV-1", status: "paid" },
        { invoice_number: "INV-2", status: "unpaid" },
        { invoice_number: "INV-3", status: "refunded" },
        { invoice_number: "INV-4", status: "partially_refunded" },
        { invoice_number: "INV-5", status: "disputed" },
        { invoice_number: "INV-6", status: "dispute_lost" },
        { invoice_number: "INV-7", status: "failed" },
        { invoice_number: "INV-8", status: "subscription_cancelled" },
      ],
    });
    const out = JSON.parse(await exec.get_my_invoices({}));
    expect(out.invoices.map((i: { status: string }) => i.status)).toEqual([
      "Paid",
      "Unpaid",
      "Refunded",
      "Partially refunded",
      "In dispute",
      "Dispute lost",
      "Failed",
      "Subscription cancelled",
    ]);
    expect(out.invoices[3].invoice_number).toBe("INV-4");
  });

  it("documents and requests never show snake_case status codes", async () => {
    const { exec } = executors({
      documents: [{ file_name: "a.pdf", status: "under_review" }],
      name_change_requests: [{ new_name: "A B", status: "pending" }],
      verification_requests: [{ purpose: "Employer", status: "not_verified" }],
      reciprocity_requests: [{ direction: "out_of_az", status: "in_progress" }],
    });
    expect(JSON.parse(await exec.get_my_documents({})).documents[0].status).toBe("under review");
    const reqs = JSON.parse(await exec.get_my_requests({}));
    expect(reqs.verification_requests[0].status).toBe("not verified");
    expect(reqs.reciprocity_requests[0].status).toBe("in progress");
    expect(reqs.name_change_requests[0].status).toBe("pending");
  });
});

describe("member assistant — own rows only", () => {
  it.each([
    ["get_my_invoices", "invoices"],
    ["get_my_documents", "documents"],
    ["get_my_messages", "messages"],
  ])("%s filters on the session's member id and ignores any id in the input", async (tool, table) => {
    const { exec, f } = executors({});
    await exec[tool]({ member_id: "someone-else", uid: "someone-else" });
    const reads = f.on(table);
    expect(reads).toHaveLength(1);
    expect(callArgs(reads[0], "eq", "member_id")).toEqual(["member_id", UID]);
    expect(f.queries.every((q) => q.op === "select")).toBe(true);
  });

  it("get_my_requests scopes all three request tables to the session's member", async () => {
    const { exec, f } = executors({});
    await exec.get_my_requests({ member_id: "someone-else" });
    for (const t of ["name_change_requests", "verification_requests", "reciprocity_requests"]) {
      expect(callArgs(f.on(t)[0], "eq", "member_id")).toEqual(["member_id", UID]);
    }
  });
});
