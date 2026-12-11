import { describe, it, expect, vi } from "vitest";
import type Stripe from "stripe";
import { resolveOpenCheckout } from "@/lib/stripe-open-checkout";

type Row = { id: string; product_slug: string; stripe_session_id: string | null };

function makeAdmin(rows: Row[] | { error: unknown }) {
  const closed: string[] = [];
  const filters: [string, unknown][] = [];
  return {
    closed,
    filters,
    from(table: string) {
      expect(table).toBe("payment_submissions");
      let op: "select" | "update" = "select";
      let id = "";
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.update = (payload: { status: string }) => { op = "update"; expect(payload).toEqual({ status: "cancelled" }); return b; };
      b.eq = (col: string, val: unknown) => { if (op === "update" && col === "id") id = String(val); if (op === "select") filters.push([col, val]); return b; };
      b.order = () => b;
      b.limit = () => b;
      b.then = (onF: (v: unknown) => unknown) => {
        if (op === "update") { closed.push(id); return Promise.resolve({ data: null, error: null }).then(onF); }
        return Promise.resolve("error" in rows ? { data: null, error: rows.error } : { data: rows, error: null }).then(onF);
      };
      return b;
    },
  };
}

function makeStripe(sessions: Record<string, Partial<Stripe.Checkout.Session> | Error>) {
  const retrieve = vi.fn(async (id: string) => {
    const found = sessions[id];
    if (!found) throw Object.assign(new Error("No such checkout.session"), { code: "resource_missing" });
    if (found instanceof Error) throw found;
    return { id, ...found };
  });
  const expire = vi.fn(async (id: string) => ({ id, status: "expired" }));
  return { stripe: { checkout: { sessions: { retrieve, expire } } } as unknown as Stripe, retrieve, expire };
}

const QUERY = { memberId: "m-1", linkedRecordType: "applications", linkedRecordId: "app-1", productSlug: "fee-a" };

describe("resolveOpenCheckout — one open Checkout Session per record", () => {
  it("looks only at this member's open checkouts for this record", async () => {
    const admin = makeAdmin([]);
    const { stripe } = makeStripe({});
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "none" });
    expect(admin.filters).toEqual([["member_id", "m-1"], ["linked_record_type", "applications"], ["linked_record_id", "app-1"], ["status", "checkout_created"]]);
  });

  it("sends the member back to an open session for the same product", async () => {
    const admin = makeAdmin([{ id: "sub-1", product_slug: "fee-a", stripe_session_id: "cs_1" }]);
    const { stripe, expire } = makeStripe({ cs_1: { status: "open", url: "https://checkout.stripe.com/c/cs_1", amount_total: 37500, metadata: {} } });
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "reuse", url: "https://checkout.stripe.com/c/cs_1", sessionId: "cs_1", submissionId: "sub-1" });
    expect(expire).not.toHaveBeenCalled();
    expect(admin.closed).toEqual([]);
  });

  it("refuses while a completed session is waiting for its webhook (paid or still clearing)", async () => {
    for (const payment_status of ["paid", "unpaid"] as const) {
      const admin = makeAdmin([{ id: "sub-1", product_slug: "fee-a", stripe_session_id: "cs_1" }]);
      const { stripe } = makeStripe({ cs_1: { status: "complete", payment_status, url: null } });
      expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "in_progress", sessionId: "cs_1" });
    }
  });

  it("expires an open session for a different fee option and lets a new one be created", async () => {
    const admin = makeAdmin([{ id: "sub-1", product_slug: "fee-b", stripe_session_id: "cs_1" }]);
    const { stripe, expire } = makeStripe({ cs_1: { status: "open", url: "https://checkout.stripe.com/c/cs_1", metadata: {} } });
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "none" });
    expect(expire).toHaveBeenCalledWith("cs_1");
    expect(admin.closed).toEqual(["sub-1"]);
  });

  it("expires an open session whose amount or plan no longer matches", async () => {
    const admin = makeAdmin([
      { id: "sub-1", product_slug: "invoice", stripe_session_id: "cs_1" },
      { id: "sub-2", product_slug: "invoice", stripe_session_id: "cs_2" },
    ]);
    const { stripe, expire } = makeStripe({
      cs_1: { status: "open", url: "u1", amount_total: 10000, metadata: { sync_months: "3" } },
      cs_2: { status: "open", url: "u2", amount_total: 15000, metadata: { sync_months: "4" } },
    });
    const result = await resolveOpenCheckout(admin, stripe, { ...QUERY, productSlug: "invoice", amountCents: 15000, metadata: { sync_months: "3" } });
    expect(result).toEqual({ kind: "none" });
    expect(expire.mock.calls.map((c) => c[0])).toEqual(["cs_1", "cs_2"]);
  });

  it("keeps the newest matching session and expires older duplicates of it", async () => {
    const admin = makeAdmin([
      { id: "sub-new", product_slug: "fee-a", stripe_session_id: "cs_new" },
      { id: "sub-old", product_slug: "fee-a", stripe_session_id: "cs_old" },
    ]);
    const { stripe, expire } = makeStripe({ cs_new: { status: "open", url: "new", metadata: {} }, cs_old: { status: "open", url: "old", metadata: {} } });
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toMatchObject({ kind: "reuse", sessionId: "cs_new" });
    expect(expire).toHaveBeenCalledWith("cs_old");
    expect(admin.closed).toEqual(["sub-old"]);
  });

  it("closes the form of a session that expired, or that the current key cannot see", async () => {
    const admin = makeAdmin([
      { id: "sub-expired", product_slug: "fee-a", stripe_session_id: "cs_expired" },
      { id: "sub-gone", product_slug: "fee-a", stripe_session_id: "cs_gone" },
      { id: "sub-none", product_slug: "fee-a", stripe_session_id: null },
    ]);
    const { stripe } = makeStripe({ cs_expired: { status: "expired", url: null } });
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "none" });
    expect(admin.closed).toEqual(["sub-expired", "sub-gone"]);
  });

  it("never blocks payment when the lookup or Stripe fails", async () => {
    const { stripe } = makeStripe({ cs_1: new Error("stripe down") });
    expect(await resolveOpenCheckout(makeAdmin({ error: { message: "db down" } }), stripe, QUERY)).toEqual({ kind: "none" });
    const admin = makeAdmin([{ id: "sub-1", product_slug: "fee-a", stripe_session_id: "cs_1" }]);
    expect(await resolveOpenCheckout(admin, stripe, QUERY)).toEqual({ kind: "none" });
    expect(admin.closed).toEqual([]);
  });

  it("still allows a new checkout when an open session for another choice cannot be expired", async () => {
    const admin = makeAdmin([{ id: "sub-1", product_slug: "fee-b", stripe_session_id: "cs_1" }]);
    const made = makeStripe({ cs_1: { status: "open", url: "u", metadata: {} } });
    made.expire.mockRejectedValueOnce(new Error("stripe down"));
    expect(await resolveOpenCheckout(admin, made.stripe, QUERY)).toEqual({ kind: "none" });
    expect(admin.closed).toEqual([]);
  });
});
