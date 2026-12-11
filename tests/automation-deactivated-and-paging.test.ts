// Monday-readiness guards for the automation engine:
//  - sweeps read past the 1,000-row page cap;
//  - nothing bills, nudges or changes credentials for a deactivated account;
//  - a renewal is invoiced once per renewal cycle, not once ever;
//  - contact messages staff already handled never get an automated reply;
//  - verification never auto-confirms a credential past its expiration date.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeQueryFake, callArgs, page, type QueryResolver } from "./helpers/query-fake";

const dispatchMock = vi.fn(async (..._a: unknown[]) => ({ status: "auto_executed" as const }));
vi.mock("@/lib/automation/dispatch", () => ({
  dispatch: (...a: unknown[]) => dispatchMock(...a),
}));

import {
  sweepDunning,
  sweepInvoiceGeneration,
  sweepCeuReview,
  sweepCertificateIssuance,
  sweepCertSync,
  sweepInboxFaq,
  sweepInboxMember,
  existingRunEntityIds,
} from "@/lib/automation/sweep";
import { dunningRule } from "@/lib/automation/workflows/dunning";
import { invoiceGenerationRule, RENEWAL_WINDOW_DAYS } from "@/lib/automation/workflows/invoice-generation";
import { docRequestRule } from "@/lib/automation/workflows/doc-request";
import { credentialVerificationRule } from "@/lib/automation/workflows/credential-verification";
import { profileIdForEmail } from "@/lib/automation/workflows/inbox-member";
import { ISSUANCE_RECENT_DAYS } from "@/lib/automation/workflows/certificate-issuance";
import { REGISTRY } from "@/lib/automation/registry";

const DAY = 86_400_000;
const daysAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const daysAgoISO = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const DEACTIVATED = { id: "m1", account_status: "deactivated" };

const dispatchedIds = () => dispatchMock.mock.calls.map((c) => (c[0] as { entityId: string }).entityId);

beforeEach(() => dispatchMock.mockClear());

// ── sweeps ────────────────────────────────────────────────────────────────────
describe("sweeps page past 1,000 rows", () => {
  it("sweepDunning dispatches every overdue invoice, not just the first page", async () => {
    const invoices = Array.from({ length: 1500 }, (_, i) => ({ id: `inv-${i}`, member_id: `m-${i}` }));
    const f = makeQueryFake((q) => (q.table === "invoices" ? { data: page(invoices, q) } : { data: [] }));
    expect(await sweepDunning(f.client)).toEqual({ scanned: 1500, dispatched: 1500 });
    expect(f.on("invoices").map((q) => q.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(dispatchedIds()).toContain("inv-1499");
    // A stable order is what makes paging safe.
    expect(callArgs(f.on("invoices")[0], "order")?.[0]).toBe("id");
  });

  it("the run-dedup lookup is chunked so long id lists still dedup", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `e-${i}`);
    const f = makeQueryFake((q) => {
      const asked = callArgs(q, "in", "entity_id")?.[1] as string[];
      return { data: asked.includes("e-449") ? [{ entity_id: "e-449" }] : [] };
    });
    const seen = await existingRunEntityIds(f.client, "dunning", ids);
    expect(f.on("automation_runs")).toHaveLength(3);
    expect(Array.from(seen)).toEqual(["e-449"]);
  });

  it("a failed page aborts the sweep instead of acting on a partial list", async () => {
    const f = makeQueryFake((q) => (q.table === "ceu_records" ? { error: { message: "timeout" } } : { data: [] }));
    await expect(sweepCeuReview(f.client)).rejects.toThrow("timeout");
    expect(dispatchMock).not.toHaveBeenCalled();
  });
});

describe("sweeps skip deactivated accounts", () => {
  const withDeactivated =
    (table: string, rows: unknown[]): QueryResolver =>
    (q) => {
      if (q.table === table) return { data: page(rows, q) };
      if (q.table === "profiles") return { data: [DEACTIVATED] };
      return { data: [] };
    };

  it("sweepDunning never nudges a deactivated account (and records no run for it)", async () => {
    const f = makeQueryFake(
      withDeactivated("invoices", [
        { id: "inv-1", member_id: "m1" },
        { id: "inv-2", member_id: "m2" },
      ]),
    );
    expect(await sweepDunning(f.client)).toEqual({ scanned: 2, dispatched: 1 });
    expect(dispatchedIds()).toEqual(["inv-2"]);
    expect(f.on("automation_runs", "insert")).toHaveLength(0);
  });

  it("sweepInvoiceGeneration never bills a deactivated account", async () => {
    const f = makeQueryFake(
      withDeactivated("certifications", [
        { id: "c-1", member_id: "m1" },
        { id: "c-2", member_id: "m2" },
      ]),
    );
    expect(await sweepInvoiceGeneration(f.client)).toEqual({ scanned: 2, dispatched: 1 });
    expect(dispatchedIds()).toEqual(["c-2"]);
  });

  it("sweepCertificateIssuance and sweepCertSync never touch a deactivated member's credentials", async () => {
    const apps = [
      { id: "a-1", member_id: "m1" },
      { id: "a-2", member_id: "m2" },
    ];
    const f1 = makeQueryFake(withDeactivated("applications", apps));
    expect((await sweepCertificateIssuance(f1.client)).dispatched).toBe(1);
    const f2 = makeQueryFake(withDeactivated("applications", apps));
    expect((await sweepCertSync(f2.client)).dispatched).toBe(1);
    expect(dispatchedIds()).toEqual(["a-2", "a-2"]);
  });

  it("sweepCeuReview still queues a deactivated member's CEU for the rule (staff review, no member contact)", async () => {
    const f = makeQueryFake(withDeactivated("ceu_records", [{ id: "ceu-1", member_id: "m1" }]));
    expect((await sweepCeuReview(f.client)).dispatched).toBe(1);
  });
});

describe("sweep windows", () => {
  it("invoice_generation only dedups against runs from this renewal window", async () => {
    const f = makeQueryFake((q) => (q.table === "certifications" ? { data: [{ id: "c-1", member_id: "m1" }] } : { data: [] }));
    await sweepInvoiceGeneration(f.client);
    const dedup = f.on("automation_runs")[0];
    const since = callArgs(dedup, "gte", "created_at")?.[1] as string;
    expect(since).toBeTruthy();
    const ageDays = (Date.now() - Date.parse(since)) / DAY;
    expect(ageDays).toBeGreaterThan(RENEWAL_WINDOW_DAYS);
    expect(ageDays).toBeLessThan(RENEWAL_WINDOW_DAYS + 2);
    expect(dispatchedIds()).toEqual(["c-1"]);
  });

  it("other workflows keep the lifetime one-run-per-entity dedup", async () => {
    const f = makeQueryFake((q) => {
      if (q.table === "invoices") return { data: [{ id: "inv-1", member_id: "m1" }] };
      if (q.table === "automation_runs") return { data: [{ entity_id: "inv-1" }] };
      return { data: [] };
    });
    expect(await sweepDunning(f.client)).toEqual({ scanned: 1, dispatched: 0 });
    expect(callArgs(f.on("automation_runs")[0], "gte", "created_at")).toBeUndefined();
  });

  it("certificate_issuance only looks at recently approved applications", async () => {
    const f = makeQueryFake(() => ({ data: [] }));
    await sweepCertificateIssuance(f.client);
    const cutoff = callArgs(f.on("applications")[0], "gte", "reviewed_at")?.[1] as string;
    const ageDays = (Date.now() - Date.parse(cutoff)) / DAY;
    expect(Math.round(ageDays)).toBe(ISSUANCE_RECENT_DAYS);
  });
});

describe("inbox sweeps leave staff-handled contact messages alone", () => {
  const CONTACTS = [
    { id: "cm-open", email: "public@example.com", handled_at: null },
    { id: "cm-handled", email: "other@example.com", handled_at: daysAgoISO(1) },
  ];

  it("sweepInboxFaq filters on handled_at and re-checks each row", async () => {
    // The fake ignores filters, so the handled row comes back anyway.
    const f = makeQueryFake((q) => (q.table === "contact_messages" ? { data: CONTACTS } : { data: [] }));
    expect((await sweepInboxFaq(f.client)).dispatched).toBe(1);
    expect(dispatchedIds()).toEqual(["cm-open"]);
    expect(callArgs(f.on("contact_messages")[0], "is")).toEqual(["handled_at", null]);
  });

  it("sweepInboxMember does not dispatch a handled message from a known member", async () => {
    const f = makeQueryFake((q) => {
      if (q.table === "contact_messages") return { data: [{ ...CONTACTS[1], email: "member@example.com" }] };
      if (q.table === "profiles") return { data: [{ id: "m1", email: "member@example.com" }] };
      return { data: [] };
    });
    expect((await sweepInboxMember(f.client)).dispatched).toBe(0);
  });
});

// ── rules: deactivated accounts ───────────────────────────────────────────────
describe("rules escalate instead of acting on a deactivated account", () => {
  const resolver =
    (entity: Record<string, unknown>, table: string): QueryResolver =>
    (q) => {
      if (q.table === table) return { data: entity };
      if (q.table === "profiles") return { data: DEACTIVATED };
      return { data: null };
    };

  it("dunning: no payment reminder", async () => {
    const f = makeQueryFake(
      resolver({ id: "inv-1", member_id: "m1", status: "unpaid", invoice_number: "INV-1", amount_cents: 15000, created_at: daysAgoISO(30) }, "invoices"),
    );
    const r = await dunningRule(f.client, { workflow: "dunning", entityType: "invoice", entityId: "inv-1" });
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toEqual(["account_deactivated"]);
  });

  it("invoice_generation: no renewal invoice", async () => {
    const f = makeQueryFake(
      resolver({ id: "c-1", member_id: "m1", cert_type: "CAC", status: "active", expiration_date: daysAhead(30) }, "certifications"),
    );
    const r = await invoiceGenerationRule(f.client, { workflow: "invoice_generation", entityType: "certification", entityId: "c-1" });
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toEqual(["account_deactivated"]);
  });

  it("doc_request: no document request", async () => {
    const f = makeQueryFake(resolver({ id: "a-1", member_id: "m1", app_type: "renewal", status: "under_review" }, "applications"));
    const r = await docRequestRule(f.client, { workflow: "doc_request", entityType: "application", entityId: "a-1" });
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toEqual(["account_deactivated"]);
  });

  it("the same rules still act for an account in good standing", async () => {
    const ok = (entity: Record<string, unknown>, table: string): QueryResolver => (q) =>
      q.table === table ? { data: entity } : q.table === "profiles" ? { data: { id: "m1", account_status: "approved" } } : { data: null };
    const d = await dunningRule(
      makeQueryFake(ok({ id: "inv-1", member_id: "m1", status: "unpaid", created_at: daysAgoISO(30) }, "invoices")).client,
      { workflow: "dunning", entityType: "invoice", entityId: "inv-1" },
    );
    expect(d?.tier).toBe("auto");
    const i = await invoiceGenerationRule(
      makeQueryFake(ok({ id: "c-1", member_id: "m1", cert_type: "CAC", status: "active", expiration_date: daysAhead(30) }, "certifications")).client,
      { workflow: "invoice_generation", entityType: "certification", entityId: "c-1" },
    );
    expect(i?.action?.handler).toBe("create_invoice");
  });
});

// ── credential_verification ───────────────────────────────────────────────────
describe("credentialVerificationRule (credver-2)", () => {
  const INPUT = { workflow: "credential_verification", entityType: "verification_request", entityId: "v-1" };
  const fake = (cert: Record<string, unknown>, profile: Record<string, unknown> | null = null) =>
    makeQueryFake((q) => {
      if (q.table === "verification_requests") return { data: { id: "v-1", status: "pending", subject_cert_number: "A-100" } };
      if (q.table === "certifications") return { data: [{ id: "c-1", member_id: "m1", cert_type: "CAC", cert_number: "A-100", status: "active", ...cert }] };
      if (q.table === "profiles") return { data: profile };
      return { data: null };
    }).client;

  it("auto-verifies an active credential that has not expired", async () => {
    const r = await credentialVerificationRule(fake({ expiration_date: daysAhead(200) }), INPUT);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.args).toMatchObject({ id: "v-1", result: "verified" });
  });

  it("auto-verifies when no expiration date is recorded (unchanged behaviour)", async () => {
    const r = await credentialVerificationRule(fake({ expiration_date: null }), INPUT);
    expect(r?.tier).toBe("auto");
  });

  it("never tells a third party 'verified' for a credential past its expiration date", async () => {
    const r = await credentialVerificationRule(fake({ expiration_date: "2020-01-01" }), INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toEqual(["past_expiration"]);
  });

  it("escalates when the holder's account is deactivated", async () => {
    const r = await credentialVerificationRule(fake({ expiration_date: daysAhead(200) }, DEACTIVATED), INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toEqual(["account_deactivated"]);
  });
});

// ── inbox attribution + reply ─────────────────────────────────────────────────
describe("profileIdForEmail", () => {
  it("escapes LIKE wildcards so a look-alike address cannot match", async () => {
    const f = makeQueryFake(() => ({ data: [{ id: "m9", email: "jo.smith@example.com" }] }));
    // "jo_smith" would match "jo.smith" as an unescaped ilike pattern.
    expect(await profileIdForEmail(f.client, "jo_smith@example.com")).toBeNull();
    expect(callArgs(f.on("profiles")[0], "ilike")).toEqual(["email", "jo\\_smith@example.com"]);
  });

  it("escapes % and backslash too", async () => {
    const f = makeQueryFake(() => ({ data: [] }));
    await profileIdForEmail(f.client, "a%b\\c@example.com");
    expect(callArgs(f.on("profiles")[0], "ilike")?.[1]).toBe("a\\%b\\\\c@example.com");
  });

  it("returns the member whose address matches exactly, ignoring case", async () => {
    const f = makeQueryFake(() => ({
      data: [
        { id: "m8", email: "jane.doe2@example.com" },
        { id: "m1", email: "Jane.Doe@Example.com" },
      ],
    }));
    expect(await profileIdForEmail(f.client, " jane.doe@example.com ")).toBe("m1");
  });
});

describe("send_contact_reply executor", () => {
  it("refuses (state_moved) when staff already handled the message — no email goes out", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const f = makeQueryFake(() => ({
      data: { id: "cm-1", name: "Pat", email: "pat@example.com", handled_at: daysAgoISO(0) },
    }));
    const res = await REGISTRY.send_contact_reply(f.client, { id: "cm-1", subject: "Re: fees", body: "Hello" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
