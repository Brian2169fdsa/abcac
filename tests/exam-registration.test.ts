import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// ---------------------------------------------------------------------------
// AZBBHE / SMT exam registration (workstream F).
//
// Covers the rules that keep an unpaid or unconfirmed candidate away from SMT:
//   * staff actions refuse to process or pre-register an unpaid request
//   * "Yes, AZBBHE approved me" requires the approval letter AND the applicant
//     or license number, and a staff confirmation, before pre-registration
//   * exam result fields round-trip (recorded by staff, shown to the member)
//   * the member-visible status mapping (Awaiting payment / Paid / Processing /
//     Pre-registered)
//   * the Stripe webhook marks the RIGHT request paid, by its session id
// ---------------------------------------------------------------------------

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const sendEmail = vi.fn(async () => {});
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: vi.fn(async () => {}) }));
vi.mock("@/lib/site-config", () => ({
  siteConfig: { name: "ABCAC", shortName: "ABCAC", contact: { email: "abcac@abcac.org", emailHref: "mailto:abcac@abcac.org", phone: "480-980-1770" } },
}));

const constructEvent = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: true,
  stripe: { webhooks: { constructEvent: (...a: unknown[]) => constructEvent(...a) } },
}));

const MEMBER_ID = "member-exam-1";
vi.mock("@/lib/auth/current-user", () => ({
  requireUserId: async () => MEMBER_ID,
  optionalUserId: () => MEMBER_ID,
}));

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

import {
  azbbheApprovalGate,
  canConfirmAzbbheApproval,
  canMarkExamPreRegistered,
  canStartExamProcessing,
  examPaymentGate,
  isExamResult,
  memberTestingStatus,
  MEMBER_TESTING_STAGES,
} from "@/lib/testing-requests";
import { attachAzbbheLetterForStaff, confirmAzbbheApproval, recordExamResult, updateTestingRequest } from "@/app/(admin)/admin/testing/actions";
import { attachAzbbheLetter, createTestingRequest, type TestingRequestInput } from "@/app/(portal)/account/testing/actions";
import { POST as webhookPOST } from "@/app/api/stripe/webhook/route";

/** A paid, non-AZBBHE request row — the baseline the gates should allow. */
const PAID_REQUEST = {
  id: "tr-1",
  member_id: MEMBER_ID,
  exam_code: "ADC",
  status: "paid",
  payment_status: "paid",
  azbbhe_approved: false,
  tester_email: "taylor@example.test",
  tester_first_name: "Taylor",
  purchaser_email: "jamie@example.test",
  purchaser_first_name: "Jamie",
};

/** Admin caller + canned per-table results on the service-role client. */
function setupStaff(adminResult: ResultFor, role: string | null = "admin") {
  serverRef.current = makeClient({ id: "staff-1" }, (table) =>
    table === "profiles" ? { data: { portal_role: role } } : { data: null },
  );
  adminRef.current = makeClient({ id: "staff-1" }, adminResult);
}

function testingRequestRead(row: unknown): ResultFor {
  return (table, op) => (table === "testing_requests" && op === "select" ? { data: row } : { data: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});

// ---------------------------------------------------------------------------

describe("exam gates", () => {
  it("allows processing and pre-registration only once the request is paid", () => {
    expect(examPaymentGate({ payment_status: "paid" }).ok).toBe(true);
    expect(examPaymentGate({ status: "paid" }).ok).toBe(true);

    const unpaid = examPaymentGate({ payment_status: "unpaid", status: "awaiting_payment" });
    expect(unpaid.ok).toBe(false);
    expect(unpaid.ok === false && unpaid.reason).toMatch(/payment is still pending/i);

    const refunded = examPaymentGate({ payment_status: "refunded", status: "paid" });
    expect(refunded.ok).toBe(false);

    expect(canStartExamProcessing({ payment_status: "unpaid" }).ok).toBe(false);
    expect(canMarkExamPreRegistered({ payment_status: "unpaid" }).ok).toBe(false);
    expect(canStartExamProcessing(PAID_REQUEST).ok).toBe(true);
    expect(canMarkExamPreRegistered(PAID_REQUEST).ok).toBe(true);
  });

  it("requires letter, number and staff confirmation for an AZBBHE candidate", () => {
    const base = { payment_status: "paid", status: "paid", azbbhe_approved: true };
    expect(azbbheApprovalGate({ azbbhe_approved: false }).ok).toBe(true);

    const noNumber = canMarkExamPreRegistered({ ...base });
    expect(noNumber.ok).toBe(false);
    expect(noNumber.ok === false && noNumber.reason).toMatch(/applicant or license number/i);

    const noLetter = canMarkExamPreRegistered({ ...base, azbbhe_reference: "AZ-12345" });
    expect(noLetter.ok).toBe(false);
    expect(noLetter.ok === false && noLetter.reason).toMatch(/letter has not been uploaded/i);

    const unconfirmed = canMarkExamPreRegistered({ ...base, azbbhe_reference: "AZ-12345", azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/letter.pdf` });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.ok === false && unconfirmed.reason).toMatch(/confirm the azbbhe approval/i);

    expect(canMarkExamPreRegistered({
      ...base,
      azbbhe_reference: "AZ-12345",
      azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/letter.pdf`,
      azbbhe_verified_at: "2026-12-01T00:00:00.000Z",
    }).ok).toBe(true);
  });

  it("only offers the staff confirmation when there is something to confirm", () => {
    expect(canConfirmAzbbheApproval({ azbbhe_approved: false }).ok).toBe(false);
    expect(canConfirmAzbbheApproval({ azbbhe_approved: true, azbbhe_reference: " " }).ok).toBe(false);
    expect(canConfirmAzbbheApproval({ azbbhe_approved: true, azbbhe_reference: "AZ-1" }).ok).toBe(false);
    expect(canConfirmAzbbheApproval({ azbbhe_approved: true, azbbhe_reference: "AZ-1", azbbhe_letter_path: "p.pdf" }).ok).toBe(true);
  });
});

describe("member-visible status", () => {
  it("maps each stage to the four member-facing labels, in order", () => {
    expect(MEMBER_TESTING_STAGES).toEqual(["Awaiting payment", "Paid", "Processing", "Pre-registered"]);
    expect(memberTestingStatus("awaiting_payment")).toMatchObject({ label: "Awaiting payment", step: 1 });
    expect(memberTestingStatus("paid")).toMatchObject({ label: "Paid", step: 2 });
    expect(memberTestingStatus("processing")).toMatchObject({ label: "Processing", step: 3 });
    expect(memberTestingStatus("pre_registered")).toMatchObject({ label: "Pre-registered", step: 4 });
    for (const status of ["awaiting_payment", "paid", "processing", "pre_registered"]) {
      expect(memberTestingStatus(status).detail.length).toBeGreaterThan(20);
    }
  });

  it("takes an off-track or unknown status out of the four-step run", () => {
    expect(memberTestingStatus("on_hold")).toMatchObject({ label: "More information needed", step: null });
    expect(memberTestingStatus("cancelled")).toMatchObject({ label: "Cancelled", step: null });
    expect(memberTestingStatus("something_new").step).toBeNull();
  });

  it("tells the member the pre-registered stage names SMT", () => {
    expect(memberTestingStatus("pre_registered").detail).toMatch(/SMT/);
  });
});

describe("updateTestingRequest — payment gate", () => {
  const unpaid = { ...PAID_REQUEST, status: "awaiting_payment", payment_status: "unpaid" };

  it("refuses Start processing on an unpaid request and writes nothing", async () => {
    setupStaff(testingRequestRead(unpaid));
    const result = await updateTestingRequest("tr-1", "processing", "", "");
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toMatch(/payment is still pending/i);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("refuses Mark pre-registered on an unpaid request", async () => {
    setupStaff(testingRequestRead(unpaid));
    const result = await updateTestingRequest("tr-1", "pre_registered", "SMT-900", "");
    expect(result.ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("still lets staff request information or cancel an unpaid request", async () => {
    setupStaff(testingRequestRead(unpaid));
    expect(await updateTestingRequest("tr-1", "on_hold", "", "Need your ID")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(1);
  });

  it("pre-registers a paid, non-AZBBHE candidate and notifies them", async () => {
    setupStaff(testingRequestRead(PAID_REQUEST));
    expect(await updateTestingRequest("tr-1", "pre_registered", "SMT-900", "")).toEqual({ ok: true });
    const patch = adminRef.current!.callsFor("testing_requests", "update")[0].payload as Record<string, unknown>;
    expect(patch).toMatchObject({ status: "pre_registered", smt_candidate_id: "SMT-900" });
    expect(patch.preregistered_at).toBeTruthy();
    expect(adminRef.current!.callsFor("notifications", "insert")[0].payload).toMatchObject({ link: "/account/testing" });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("refuses to pre-register a paid AZBBHE candidate until staff confirm the letter", async () => {
    const azbbhe = { ...PAID_REQUEST, azbbhe_approved: true, azbbhe_reference: "AZ-12345", azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/letter.pdf` };
    setupStaff(testingRequestRead(azbbhe));
    const blocked = await updateTestingRequest("tr-1", "pre_registered", "SMT-900", "");
    expect(blocked.ok).toBe(false);
    expect(blocked.ok === false && blocked.error).toMatch(/confirm the azbbhe approval/i);
    expect(sendEmail).not.toHaveBeenCalled();

    setupStaff(testingRequestRead({ ...azbbhe, azbbhe_verified_at: "2026-12-01T00:00:00.000Z" }));
    expect(await updateTestingRequest("tr-1", "pre_registered", "SMT-900", "")).toEqual({ ok: true });
  });

  it("refuses a non-admin caller before reading anything", async () => {
    setupStaff(testingRequestRead(PAID_REQUEST), "member");
    expect(await updateTestingRequest("tr-1", "processing", "", "")).toEqual({ ok: false, error: "Not authorized." });
    expect(adminRef.current!.calls).toHaveLength(0);
  });
});

describe("confirmAzbbheApproval", () => {
  it("records who confirmed and when, once the letter and number are on file", async () => {
    setupStaff(testingRequestRead({ id: "tr-1", azbbhe_approved: true, azbbhe_reference: "AZ-12345", azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/letter.pdf`, azbbhe_verified_at: null }));
    expect(await confirmAzbbheApproval("tr-1")).toEqual({ ok: true });
    const patch = adminRef.current!.callsFor("testing_requests", "update")[0].payload as Record<string, unknown>;
    expect(patch.azbbhe_verified_by).toBe("staff-1");
    expect(patch.azbbhe_verified_at).toBeTruthy();
  });

  it("refuses when the letter is missing", async () => {
    setupStaff(testingRequestRead({ id: "tr-1", azbbhe_approved: true, azbbhe_reference: "AZ-12345", azbbhe_letter_path: null }));
    const result = await confirmAzbbheApproval("tr-1");
    expect(result.ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
  });

  it("refuses a non-admin caller", async () => {
    setupStaff(testingRequestRead({ id: "tr-1", azbbhe_approved: true }), null);
    expect(await confirmAzbbheApproval("tr-1")).toEqual({ ok: false, error: "Not authorized." });
  });

  it("lets staff attach a letter ABCAC received outside the portal, and re-opens the confirmation", async () => {
    setupStaff(testingRequestRead({ id: "tr-1", member_id: MEMBER_ID }));
    expect(await attachAzbbheLetterForStaff("tr-1", `${MEMBER_ID}/testing/tr-1/azbbhe-staff-1-letter.pdf`, "letter.pdf")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("testing_requests", "update")[0].payload).toMatchObject({
      azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/azbbhe-staff-1-letter.pdf`,
      azbbhe_letter_name: "letter.pdf",
      azbbhe_verified_at: null,
      azbbhe_verified_by: null,
    });

    // Never outside the candidate's own private folder.
    setupStaff(testingRequestRead({ id: "tr-1", member_id: MEMBER_ID }));
    expect((await attachAzbbheLetterForStaff("tr-1", "other-member/testing/tr-1/letter.pdf", "letter.pdf")).ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
  });
});

describe("createTestingRequest — AZBBHE branch", () => {
  const INPUT: TestingRequestInput = {
    purchaserFirstName: "Jamie", purchaserLastName: "Counselor", purchaserEmail: "Jamie@Example.test",
    purchaserPhone: "480-555-1212", purchaserAddress: "1 Main St, Phoenix, AZ 85001", purchaserDateOfBirth: "1990-04-02",
    examCode: "AADC", testingMode: "remote", testingLocation: "", seeksAbcacCredential: false, credentialLevel: "",
    azbbheApproved: true, payingForOther: false,
    testerFirstName: "", testerLastName: "", testerEmail: "", testerAddress: "", testerDateOfBirth: "",
    accommodationsRequested: false,
  };

  function setupMember(result: ResultFor = () => ({ data: { id: "tr-new" } })) {
    serverRef.current = makeClient({ id: MEMBER_ID });
    adminRef.current = makeClient({ id: MEMBER_ID }, result);
  }

  it("requires the AZBBHE applicant or license number when approved is Yes", async () => {
    setupMember();
    const result = await createTestingRequest({ ...INPUT, azbbheReference: "   " });
    expect(result).toEqual({ ok: false, error: "Enter your AZBBHE applicant or license number." });
    expect(adminRef.current!.callsFor("testing_requests", "insert")).toHaveLength(0);
  });

  it("stores the number on an approved request and drops it otherwise", async () => {
    setupMember();
    expect(await createTestingRequest({ ...INPUT, azbbheReference: " AZ-12345 " })).toEqual({ ok: true, id: "tr-new" });
    expect(adminRef.current!.callsFor("testing_requests", "insert")[0].payload).toMatchObject({
      azbbhe_approved: true,
      azbbhe_reference: "AZ-12345",
    });

    setupMember();
    expect(await createTestingRequest({ ...INPUT, azbbheApproved: false, azbbheReference: "AZ-12345" })).toEqual({ ok: true, id: "tr-new" });
    expect(adminRef.current!.callsFor("testing_requests", "insert")[0].payload).toMatchObject({
      azbbhe_approved: false,
      azbbhe_reference: null,
    });
  });

  it("masks a database failure instead of showing the member Postgres text", async () => {
    setupMember(() => ({ data: null, error: { message: 'violates check constraint "testing_requests_exam_result_check"' } }));
    const result = await createTestingRequest({ ...INPUT, azbbheReference: "AZ-12345" });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).not.toMatch(/constraint/);
  });

  it("attaches the approval letter only from the member's own request folder", async () => {
    // The update now RETURNS the row it changed (a PostgREST update matching no
    // row is not an error), so the fake hands one back.
    setupMember(() => ({ data: { id: "tr-1" } }));
    expect(await attachAzbbheLetter("tr-1", { name: "approval.pdf", path: `${MEMBER_ID}/testing/tr-1/azbbhe-1-approval.pdf` })).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("testing_requests", "update")[0].payload).toMatchObject({
      azbbhe_letter_path: `${MEMBER_ID}/testing/tr-1/azbbhe-1-approval.pdf`,
      azbbhe_letter_name: "approval.pdf",
    });

    setupMember(() => ({ data: null }));
    const foreign = await attachAzbbheLetter("tr-1", { name: "approval.pdf", path: "someone-else/testing/tr-1/approval.pdf" });
    expect(foreign.ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
  });
});

describe("recordExamResult", () => {
  const ROW = { id: "tr-1", member_id: MEMBER_ID, exam_code: "AADC" };

  it("round-trips date, score, pass/fail and the score report", async () => {
    setupStaff(testingRequestRead(ROW));
    const result = await recordExamResult("tr-1", {
      examDate: "2026-11-20",
      examScore: " 512 ",
      examResult: "pass",
      scoreReportPath: `${MEMBER_ID}/testing/tr-1/score-report-1-smt.pdf`,
      scoreReportName: "smt.pdf",
    });
    expect(result).toEqual({ ok: true });
    const patch = adminRef.current!.callsFor("testing_requests", "update")[0].payload as Record<string, unknown>;
    expect(patch).toMatchObject({
      exam_date: "2026-11-20",
      exam_score: "512",
      exam_result: "pass",
      exam_score_report_path: `${MEMBER_ID}/testing/tr-1/score-report-1-smt.pdf`,
      exam_score_report_name: "smt.pdf",
      exam_result_recorded_by: "staff-1",
    });
    expect(patch.exam_result_recorded_at).toBeTruthy();

    // The member is told, and the row as written reads back as a member-visible
    // pass with its score.
    expect(adminRef.current!.callsFor("notifications", "insert")[0].payload).toMatchObject({ link: "/account/testing" });
    expect(isExamResult(String(patch.exam_result))).toBe(true);
  });

  it("records a fail without a score report", async () => {
    setupStaff(testingRequestRead(ROW));
    expect(await recordExamResult("tr-1", { examDate: "2026-11-20", examScore: "430", examResult: "fail" })).toEqual({ ok: true });
    const patch = adminRef.current!.callsFor("testing_requests", "update")[0].payload as Record<string, unknown>;
    expect(patch.exam_result).toBe("fail");
    expect(patch).not.toHaveProperty("exam_score_report_path");
  });

  it("rejects a result that is not pass or fail, a missing date, an empty score and a foreign upload path", async () => {
    setupStaff(testingRequestRead(ROW));
    expect((await recordExamResult("tr-1", { examDate: "2026-11-20", examScore: "500", examResult: "maybe" })).ok).toBe(false);
    expect((await recordExamResult("tr-1", { examDate: "soon", examScore: "500", examResult: "pass" })).ok).toBe(false);
    expect((await recordExamResult("tr-1", { examDate: "2026-11-20", examScore: "  ", examResult: "pass" })).ok).toBe(false);
    const foreign = await recordExamResult("tr-1", { examDate: "2026-11-20", examScore: "500", examResult: "pass", scoreReportPath: "someone-else/testing/tr-1/smt.pdf" });
    expect(foreign.ok).toBe(false);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
  });

  it("refuses a non-admin caller", async () => {
    setupStaff(testingRequestRead(ROW), "member");
    expect(await recordExamResult("tr-1", { examDate: "2026-11-20", examScore: "500", examResult: "pass" })).toEqual({ ok: false, error: "Not authorized." });
  });
});

describe("Stripe webhook — marks the right exam request paid", () => {
  function webhookRequest(): Request {
    return new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "sig_test" },
      body: "raw-body",
    });
  }

  function completedEvent(metadata: Record<string, string>, sessionId = "cs_exam_1") {
    return {
      id: "evt_exam_1",
      type: "checkout.session.completed",
      data: { object: { id: sessionId, client_reference_id: MEMBER_ID, amount_total: 27500, currency: "usd", mode: "payment", payment_status: "paid", metadata } },
    };
  }

  it("marks only the member's own awaiting_payment request paid, and stores the session id", async () => {
    adminRef.current = makeClient(null, () => ({ data: null }));
    constructEvent.mockReturnValue(completedEvent({
      form_type: "testing_preregistration",
      payment_type: "testing",
      testing_request_id: "tr-1",
      exam_code: "AADC",
      member_id: MEMBER_ID,
    }));

    const res = await webhookPOST(webhookRequest());
    expect(res.status).toBe(200);

    const update = adminRef.current!.callsFor("testing_requests", "update")[0];
    expect(update.payload).toMatchObject({ payment_status: "paid", status: "paid", stripe_session_id: "cs_exam_1" });
    // The session id is the staff-facing link between a Stripe payment and this
    // request, so it must land on THIS request only: the member's own row, and
    // only while it is still awaiting payment.
    expect(update.filters).toEqual([
      { col: "id", val: "tr-1" },
      { col: "member_id", val: MEMBER_ID },
      { col: "status", val: "awaiting_payment" },
    ]);
    // Payment moves it into the staff queue and tells the member.
    expect(adminRef.current!.callsFor("member_tasks", "insert")).toHaveLength(1);
    expect(adminRef.current!.callsFor("notifications", "insert")[0].payload).toMatchObject({ link: "/account/testing" });
  });

  it("ignores a testing_request_id that did not come from the testing checkout", async () => {
    adminRef.current = makeClient(null, () => ({ data: null }));
    constructEvent.mockReturnValue(completedEvent({
      form_type: "general_payment",
      payment_type: "testing",
      testing_request_id: "tr-9",
      member_id: MEMBER_ID,
    }));
    const res = await webhookPOST(webhookRequest());
    expect(res.status).toBe(200);
    expect(adminRef.current!.callsFor("testing_requests", "update")).toHaveLength(0);
  });
});
