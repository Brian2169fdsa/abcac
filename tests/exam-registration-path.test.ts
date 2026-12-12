// ABCAC — the exam / testing registration path, from "I want to sit the IC&RC
// exam" to a paid, pre-registered request.
//
// Three defects on the money path, all of them the same shape: a Supabase call
// that did not fail LOUDLY enough.
//
//  1. /account/testing/checkout dropped its read error. supabase-js RESOLVES a
//     failed query, so `const { data } = await …` left `request` null and the
//     page ran `redirect("/account/testing")` — a page whose main offer is a
//     NEW pre-registration form. The member, who had pressed "Complete
//     payment", was bounced with no sentence at all, and filling the form in
//     again is a second testing_requests row and a second $225-$275 exam fee.
//     Now the three unhappy cases are three different sentences.
//
//  2. attachTestingDocuments and attachAzbbheLetter reported success for a
//     write that touched nothing. A PostgREST UPDATE matching zero rows returns
//     no error, so a wrong id, another member's id, or a row removed in the
//     meantime all answered { ok: true }: the member was told ABCAC held their
//     AZBBHE approval-to-test letter, staff never saw it, and the request
//     stalled at the step the member believed they had completed.
//
//  3. createTestingRequest had no duplicate guard. /api/stripe/checkout guards
//     each ROW (testing_request_not_payable, already_paid) so one row cannot be
//     paid twice — but two rows for one seat are two payable rows. The guard
//     added here is narrow enough that a second candidate or a different exam
//     is never refused.
//
// Plus the staff side of the same swallow: the exam queue printed "No testing
// requests yet." when its read failed, which is exactly how an empty queue
// looks, so paid candidates waiting for SMT simply were not there.
//
// Node environment, no jsdom (project rule): the pure decision functions are
// called directly, the server actions run against the chainable Supabase fake,
// and each page is invoked as the async function it is and the element tree it
// returns is walked for the strings it would print. Every name, email and
// request id below is invented.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

(globalThis as unknown as { React: typeof React }).React = React;

const MEMBER_ID = "00000000-0000-4000-8000-00000000f001";
const REQUEST_ID = "00000000-0000-4000-8000-00000000f002";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// A redirect out of a page under test would be a silent bounce — the very
// defect — so it throws something recognisable rather than resolving.
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect:${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));

import {
  DUPLICATE_TESTING_REQUEST_WINDOW_MINUTES,
  TESTING_ATTACHMENT_NOT_SAVED,
  duplicateTestingRequestMessage,
  findDuplicateTestingRequest,
  testingCheckoutState,
} from "@/lib/testing-requests";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import {
  attachAzbbheLetter,
  attachTestingDocuments,
  createTestingRequest,
  type TestingRequestInput,
} from "@/app/(portal)/account/testing/actions";
import TestingCheckoutPage from "@/app/(portal)/account/testing/checkout/page";
import AdminTestingQueuePage from "@/app/(admin)/admin/testing/page";
import AdminTestingDetailPage from "@/app/(admin)/admin/testing/[id]/page";

// ── harness ────────────────────────────────────────────────────────────────

const PG_MESSAGE = 'relation "testing_requests" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select * from testing_requests",
  hint: null,
});

/** Every string the returned element tree would print. */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    return given.data !== undefined || given.error !== undefined ? given : { data: [] };
  });
}

async function printedBy(page: (props: never) => Promise<unknown>, props: unknown): Promise<string> {
  return printedStrings(await page(props as never)).join("\u0000");
}

const INPUT: TestingRequestInput = {
  purchaserFirstName: "Robin",
  purchaserLastName: "Takahashi",
  purchaserEmail: "robin.takahashi@example.invalid",
  purchaserPhone: "480-555-0101",
  purchaserAddress: "900 Imaginary Rd, Tempe, AZ 85281",
  purchaserDateOfBirth: "1988-02-11",
  examCode: "ADC",
  testingMode: "in_person",
  testingLocation: "Tempe",
  seeksAbcacCredential: false,
  credentialLevel: "",
  azbbheApproved: false,
  payingForOther: false,
  testerFirstName: "",
  testerLastName: "",
  testerEmail: "",
  testerAddress: "",
  testerDateOfBirth: "",
  accommodationsRequested: false,
};

/** A saved, unpaid row for the same seat as INPUT, `minutesAgo` old. */
function savedRow(minutesAgo: number, overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    exam_code: "ADC",
    testing_mode: "in_person",
    tester_email: INPUT.purchaserEmail,
    status: "awaiting_payment",
    created_at: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  active = client();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. The resume-payment page says which of three things went wrong.
// ═══════════════════════════════════════════════════════════════════════════

describe("testingCheckoutState", () => {
  it("separates a failed read from a reference that is not on the account", () => {
    const unreadable = testingCheckoutState({ readFailed: true, request: null });
    const missing = testingCheckoutState({ readFailed: false, request: null });
    expect(unreadable.kind).toBe("unreadable");
    expect(missing.kind).toBe("missing");
    expect(unreadable).not.toEqual(missing);
    // The one instruction that stops the second charge.
    expect(unreadable.kind !== "payable" && unreadable.body).toMatch(/do not register again/i);
    expect(missing.kind !== "payable" && missing.body).not.toMatch(/do not register again/i);
  });

  it("a failed read is reported as a failure even when a row came back too", () => {
    // Belt and braces: the page binds both, and "we could not ask" must win.
    expect(testingCheckoutState({ readFailed: true, request: { status: "awaiting_payment" } }).kind).toBe("unreadable");
  });

  it("refuses to open payment on a request that is not awaiting payment", () => {
    for (const status of ["paid", "processing", "pre_registered", "cancelled", "on_hold"]) {
      const state = testingCheckoutState({ readFailed: false, request: { status } });
      expect(state.kind, status).toBe("not_payable");
      expect(state.kind !== "payable" && state.body).toMatch(/second exam fee/i);
    }
  });

  it("opens payment for a saved, unpaid registration", () => {
    expect(testingCheckoutState({ readFailed: false, request: { status: "awaiting_payment" } })).toEqual({ kind: "payable" });
  });
});

describe("/account/testing/checkout", () => {
  const PROPS = { searchParams: { id: REQUEST_ID } };

  it("tells the member the registration could not be read, and does NOT bounce them", async () => {
    active = client((table) => (table === "testing_requests" ? { error: dbError() } : {}));
    const printed = await printedBy(TestingCheckoutPage as never, PROPS);
    expect(printed).toMatch(/do not register again/i);
    expect(printed).toContain("Back to Exam Registration");
    // No Postgres text, and the detail went to the server log instead.
    expect(printed).not.toContain(PG_MESSAGE);
    expect(printed).not.toContain("42P01");
  });

  it("logs the real failure server-side", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    active = client((table) => (table === "testing_requests" ? { error: dbError() } : {}));
    await printedBy(TestingCheckoutPage as never, PROPS);
    expect(logged.join("\n")).toContain(PG_MESSAGE);
  });

  it("says plainly when the reference is not on the account", async () => {
    active = client((table) => (table === "testing_requests" ? { data: null } : {}));
    const printed = await printedBy(TestingCheckoutPage as never, PROPS);
    expect(printed).toMatch(/not on your account/i);
    expect(printed).not.toMatch(/do not register again/i);
  });

  it("says plainly when the registration has already been paid for", async () => {
    active = client((table) => (table === "testing_requests" ? { data: { id: REQUEST_ID, exam_code: "ADC", testing_mode: "in_person", status: "paid" } } : {}));
    const printed = await printedBy(TestingCheckoutPage as never, PROPS);
    expect(printed).toMatch(/not awaiting payment/i);
    expect(printed).not.toContain("Resume payment");
  });

  it("still offers payment on a saved, unpaid registration", async () => {
    active = client((table) => (table === "testing_requests" ? { data: { id: REQUEST_ID, exam_code: "AADC", testing_mode: "remote", seeks_abcac_credential: false, credential_level: null, status: "awaiting_payment" } } : {}));
    const printed = await printedBy(TestingCheckoutPage as never, PROPS);
    expect(printed).toContain("Resume payment");
    expect(printed).toContain("AADC");
  });

  it("without an id it is a plain redirect — nothing was read and nothing can be said", async () => {
    await expect(printedBy(TestingCheckoutPage as never, { searchParams: {} })).rejects.toBeInstanceOf(Redirected);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. A write that changed nothing is not a success.
// ═══════════════════════════════════════════════════════════════════════════

describe("member-side writes on a testing request answer honestly", () => {
  const LETTER = { name: "azbbhe-approval.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/azbbhe-1-approval.pdf` };

  it("attachAzbbheLetter refuses when the update matched no row", async () => {
    // A wrong id, another member's request, or a row that is gone: PostgREST
    // returns no error for any of them, which is the whole defect.
    active = client(() => ({ data: null }));
    const result = await attachAzbbheLetter(REQUEST_ID, LETTER);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_ATTACHMENT_NOT_SAVED);
    expect(active.callsFor("testing_requests", "update")).toHaveLength(1);
  });

  it("attachAzbbheLetter confirms only when the row came back", async () => {
    active = client(() => ({ data: { id: REQUEST_ID } }));
    expect(await attachAzbbheLetter(REQUEST_ID, LETTER)).toEqual({ ok: true });
    expect(active.callsFor("testing_requests", "update")[0].payload).toMatchObject({
      azbbhe_letter_path: LETTER.path,
      azbbhe_letter_name: LETTER.name,
    });
    // Still scoped to the signed-in member's own request.
    expect(active.callsFor("testing_requests", "update")[0].filters).toEqual([
      { col: "id", val: REQUEST_ID },
      { col: "member_id", val: MEMBER_ID },
    ]);
  });

  it("attachTestingDocuments refuses when the update matched no row", async () => {
    active = client(() => ({ data: null }));
    const result = await attachTestingDocuments(REQUEST_ID, [
      { name: "transcript.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/transcript.pdf` },
    ]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(TESTING_ATTACHMENT_NOT_SAVED);
  });

  it("attachTestingDocuments confirms only when the row came back", async () => {
    active = client(() => ({ data: { id: REQUEST_ID } }));
    expect(
      await attachTestingDocuments(REQUEST_ID, [
        { name: "transcript.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/transcript.pdf` },
      ]),
    ).toEqual({ ok: true });
  });

  it("neither leaks Postgres text when the write really does fail", async () => {
    active = client(() => ({ error: dbError() }));
    const letter = await attachAzbbheLetter(REQUEST_ID, LETTER);
    const documents = await attachTestingDocuments(REQUEST_ID, [
      { name: "transcript.pdf", path: `${MEMBER_ID}/testing/${REQUEST_ID}/transcript.pdf` },
    ]);
    for (const result of [letter, documents]) {
      expect(result.ok).toBe(false);
      expect(result.error).not.toContain(PG_MESSAGE);
      expect(result.error).not.toMatch(/relation|does not exist|42P01/);
    }
  });

  it("the sentence names a route that exists, and the one that would cost money", () => {
    // There is no member-side re-attach control on a saved registration, so the
    // copy must not send them back to the form — that is a new registration.
    expect(TESTING_ATTACHMENT_NOT_SAVED).toMatch(/contact ABCAC/i);
    expect(TESTING_ATTACHMENT_NOT_SAVED).toMatch(/do not start a new registration/i);
    expect(TESTING_ATTACHMENT_NOT_SAVED).not.toMatch(/attach it again/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. One seat, one saved request — and only one seat.
// ═══════════════════════════════════════════════════════════════════════════

describe("findDuplicateTestingRequest", () => {
  const candidate = { examCode: "ADC", testingMode: "in_person", testerEmail: INPUT.purchaserEmail };

  it("matches the same seat saved minutes ago", () => {
    expect(findDuplicateTestingRequest([savedRow(3)], candidate)?.id).toBe(REQUEST_ID);
  });

  it("ignores case and surrounding space on the tester's email", () => {
    const row = savedRow(3, { tester_email: `  ${INPUT.purchaserEmail.toUpperCase()} ` });
    expect(findDuplicateTestingRequest([row], candidate)?.id).toBe(REQUEST_ID);
  });

  it("does NOT match a different exam, a different mode or a different candidate", () => {
    expect(findDuplicateTestingRequest([savedRow(3, { exam_code: "CCJP" })], candidate)).toBeNull();
    expect(findDuplicateTestingRequest([savedRow(3, { testing_mode: "remote" })], candidate)).toBeNull();
    expect(findDuplicateTestingRequest([savedRow(3, { tester_email: "second.candidate@example.invalid" })], candidate)).toBeNull();
  });

  it("does NOT match a request that is no longer awaiting payment", () => {
    for (const status of ["paid", "processing", "pre_registered", "cancelled", "on_hold"]) {
      expect(findDuplicateTestingRequest([savedRow(3, { status })], candidate), status).toBeNull();
    }
  });

  it("lets a member register again once the window has passed", () => {
    expect(findDuplicateTestingRequest([savedRow(DUPLICATE_TESTING_REQUEST_WINDOW_MINUTES - 5)], candidate)).not.toBeNull();
    expect(findDuplicateTestingRequest([savedRow(DUPLICATE_TESTING_REQUEST_WINDOW_MINUTES + 5)], candidate)).toBeNull();
  });

  it("never blocks on data it cannot read as a date, or on a non-list", () => {
    expect(findDuplicateTestingRequest([savedRow(3, { created_at: null })], candidate)).toBeNull();
    expect(findDuplicateTestingRequest([savedRow(3, { created_at: "not a date" })], candidate)).toBeNull();
    expect(findDuplicateTestingRequest(null, candidate)).toBeNull();
    expect(findDuplicateTestingRequest({ id: "x" } as never, candidate)).toBeNull();
  });

  it("the message points at the saved request and names the way out", () => {
    const message = duplicateTestingRequestMessage("ADC", "remote");
    expect(message).toContain("ADC");
    expect(message).toMatch(/remote-proctored/);
    expect(message).toMatch(/resume payment/i);
    expect(message).toMatch(/different exam|different candidate/i);
  });
});

describe("createTestingRequest", () => {
  it("refuses a second identical registration and hands back the saved one", async () => {
    active = client((_table, op) => (op === "select" ? { data: [savedRow(4)] } : { data: { id: "tr-second" } }));
    const result = await createTestingRequest(INPUT);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.duplicateId).toBe(REQUEST_ID);
    expect(result.ok === false && result.error).toMatch(/already have a saved/i);
    // Nothing was inserted: one seat, one row.
    expect(active.callsFor("testing_requests", "insert")).toHaveLength(0);
  });

  it("still registers a DIFFERENT exam while one is awaiting payment", async () => {
    active = client((_table, op) => (op === "select" ? { data: [savedRow(4, { exam_code: "CCJP" })] } : { data: { id: "tr-new" } }));
    expect(await createTestingRequest(INPUT)).toEqual({ ok: true, id: "tr-new" });
    expect(active.callsFor("testing_requests", "insert")).toHaveLength(1);
  });

  it("still registers a second candidate for the same exam", async () => {
    active = client((_table, op) => (op === "select" ? { data: [savedRow(4)] } : { data: { id: "tr-new" } }));
    const result = await createTestingRequest({
      ...INPUT,
      payingForOther: true,
      testerFirstName: "Sam",
      testerLastName: "Nguyen",
      testerEmail: "sam.nguyen@example.invalid",
      testerAddress: "12 Invented Ave, Mesa, AZ 85201",
      testerDateOfBirth: "1991-07-07",
    });
    expect(result).toEqual({ ok: true, id: "tr-new" });
    expect(active.callsFor("testing_requests", "insert")[0].payload).toMatchObject({
      tester_email: "sam.nguyen@example.invalid",
    });
  });

  it("looks for the duplicate among the member's own unpaid requests only", async () => {
    active = client((_table, op) => (op === "select" ? { data: [] } : { data: { id: "tr-new" } }));
    await createTestingRequest(INPUT);
    expect(active.callsFor("testing_requests", "select")[0].filters).toEqual([
      { col: "member_id", val: MEMBER_ID },
      { col: "status", val: "awaiting_payment" },
    ]);
  });

  it("a failed duplicate lookup never blocks the registration", async () => {
    // Fail-open on purpose: refusing to save a registration because a lookup
    // failed would stop the member paying at all, and /api/stripe/checkout
    // still refuses to charge any single row twice.
    active = client((_table, op) => (op === "select" ? { error: dbError() } : { data: { id: "tr-new" } }));
    expect(await createTestingRequest(INPUT)).toEqual({ ok: true, id: "tr-new" });
    expect(active.callsFor("testing_requests", "insert")).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The staff queue, where the same swallow hides paid candidates.
// ═══════════════════════════════════════════════════════════════════════════

describe("the admin exam queue", () => {
  it("says the list could not be read instead of printing an empty queue", async () => {
    active = client((table) => (table === "testing_requests" ? { error: dbError() } : {}));
    const printed = await printedBy(AdminTestingQueuePage as never, {});
    expect(printed).toContain(ADMIN_LOAD_ERROR);
    expect(printed).not.toContain("No testing requests yet.");
    expect(printed).not.toContain(PG_MESSAGE);
  });

  it("still says 'no testing requests yet' when there genuinely are none", async () => {
    active = client(() => ({ data: [] }));
    const printed = await printedBy(AdminTestingQueuePage as never, {});
    expect(printed).toContain("No testing requests yet.");
    expect(printed).not.toContain(ADMIN_LOAD_ERROR);
  });

  it("lists the requests it did read", async () => {
    active = client((table) =>
      table === "testing_requests"
        ? { data: [{ id: REQUEST_ID, exam_code: "ADC", testing_mode: "remote", status: "paid", payment_status: "paid", tester_first_name: "Robin", tester_last_name: "Takahashi", tester_email: "robin.takahashi@example.invalid", accommodations_requested: false, submitted_at: "2026-11-02" }] }
        : {},
    );
    const printed = await printedBy(AdminTestingQueuePage as never, {});
    expect(printed).toContain("Takahashi");
    expect(printed).not.toContain(ADMIN_LOAD_ERROR);
  });

  it("a detail page whose read failed is not reported as a missing request", async () => {
    active = client((table) => (table === "testing_requests" ? { error: dbError() } : {}));
    const printed = await printedBy(AdminTestingDetailPage as never, { params: { id: REQUEST_ID } });
    expect(printed).toContain(ADMIN_LOAD_ERROR);
    expect(printed).not.toContain(PG_MESSAGE);
  });

  it("a request that really is not there is still a 404", async () => {
    active = client((table) => (table === "testing_requests" ? { data: null } : {}));
    await expect(printedBy(AdminTestingDetailPage as never, { params: { id: REQUEST_ID } })).rejects.toThrow("notFound");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. The form: one submit per press, and an error a screen reader announces.
// ═══════════════════════════════════════════════════════════════════════════

describe("the pre-registration form", () => {
  const SOURCE = readFileSync(
    path.join(__dirname, "..", "src/app/(portal)/account/testing/testing-registration-form.tsx"),
    "utf8",
  );

  it("refuses a second submit while one is in flight, with a ref and not only the disabled attribute", () => {
    expect(SOURCE).toContain("const submitting = useRef(false)");
    expect(SOURCE).toMatch(/if \(submitting\.current\) return;\s*\n\s*submitting\.current = true;/);
    expect(SOURCE).toMatch(/submitting\.current = false;/);
    // And the button is still disabled while loading.
    expect(SOURCE).toContain("disabled={loading}");
  });

  it("announces its error region and offers the saved registration", () => {
    expect(SOURCE).toContain('role="alert"');
    expect(SOURCE).toContain("setResumeId(result.duplicateId ?? null)");
    expect(SOURCE).toContain("/account/testing/checkout?id=${resumeId}");
  });

  it("uses no alert() and no toLocaleDateString", () => {
    expect(SOURCE).not.toMatch(/\balert\(/);
    expect(SOURCE).not.toContain("toLocaleDateString");
  });
});
