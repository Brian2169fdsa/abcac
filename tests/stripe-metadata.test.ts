import { describe, it, expect } from "vitest";
import { stripeMetadata, stripeProductName } from "@/lib/stripe-metadata";

describe("stripeMetadata — stays inside Stripe's metadata limits", () => {
  it("keeps short values unchanged, as strings", () => {
    expect(stripeMetadata({ a: "x", n: 3, empty: "" })).toEqual({ a: "x", n: "3", empty: "" });
  });

  it("shortens a value longer than 500 characters to exactly 500", () => {
    const out = stripeMetadata({ product_name: "d".repeat(900) });
    expect(out.product_name).toHaveLength(500);
    expect(out.product_name.endsWith("…")).toBe(true);
  });

  it("drops null / undefined and unusable keys", () => {
    expect(stripeMetadata({ a: null, b: undefined, ["k".repeat(41)]: "x", "bad[key]": "x", "": "x", ok: "1" })).toEqual({ ok: "1" });
  });

  it("never lets optional entries replace or crowd out required ones", () => {
    const required: Record<string, string> = {};
    for (let i = 0; i < 20; i++) required[`server_${i}`] = String(i);
    const optional: Record<string, string> = { server_0: "overridden" };
    for (let i = 0; i < 60; i++) optional[`client_${i}`] = "x".repeat(700);
    const out = stripeMetadata(required, optional);
    expect(Object.keys(out)).toHaveLength(50);
    expect(out.server_0).toBe("0");
    for (let i = 0; i < 20; i++) expect(out[`server_${i}`]).toBe(String(i));
    for (const value of Object.values(out)) expect(value.length).toBeLessThanOrEqual(500);
    for (const key of Object.keys(out)) expect(key.length).toBeLessThanOrEqual(40);
  });
});

describe("stripeProductName", () => {
  it("shortens to 250 characters and never returns an empty name", () => {
    expect(stripeProductName("x".repeat(400))).toHaveLength(250);
    expect(stripeProductName("  ", "Invoice INV-1")).toBe("Invoice INV-1");
    expect(stripeProductName(null)).toBe("ABCAC payment");
    expect(stripeProductName("Records fee")).toBe("Records fee");
  });
});
