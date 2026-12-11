import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const MEMBER = "member-1";
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const flags = { paymentsEnabled: true };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => adminRef.current!.client,
  createSupabaseServerClient: () => {
    throw new Error("not used by these actions");
  },
}));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => MEMBER }));
vi.mock("@/lib/feature-flags", () => ({
  get paymentsEnabled() {
    return flags.paymentsEnabled;
  },
}));

import { attachTestingDocuments, createTestingRequest, type TestingRequestInput } from "@/app/(portal)/account/testing/actions";

function setup(resultFor: ResultFor = (table, op) => (table === "testing_requests" && op === "insert" ? { data: { id: "t1" } } : { data: null })) {
  adminRef.current = makeClient({ id: MEMBER }, resultFor);
}

const valid: TestingRequestInput = {
  purchaserFirstName: " Pat ",
  purchaserLastName: "Payer",
  purchaserEmail: " Pat@Example.org ",
  purchaserPhone: "602-555-0100",
  purchaserAddress: "1 Main St, Phoenix, AZ 85001",
  purchaserDateOfBirth: "1980-02-29",
  examCode: "ADC",
  testingMode: "in_person",
  testingLocation: "Phoenix",
  seeksAbcacCredential: false,
  credentialLevel: "",
  azbbheApproved: true,
  payingForOther: false,
  testerFirstName: "",
  testerLastName: "",
  testerEmail: "",
  testerAddress: "",
  testerDateOfBirth: "",
  accommodationsRequested: false,
  accommodationsDetail: [],
};

beforeEach(() => {
  flags.paymentsEnabled = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  setup();
});

describe("createTestingRequest — saving", () => {
  it("saves the request for the signed-in member with the tester defaulting to the purchaser", async () => {
    expect(await createTestingRequest(valid)).toEqual({ ok: true, id: "t1" });
    const insert = adminRef.current!.callsFor("testing_requests", "insert");
    expect(insert).toHaveLength(1);
    expect(insert[0].payload).toMatchObject({
      member_id: MEMBER,
      purchaser_first_name: "Pat",
      purchaser_email: "pat@example.org",
      purchaser_date_of_birth: "1980-02-29",
      tester_first_name: "Pat",
      tester_email: "pat@example.org",
      tester_date_of_birth: "1980-02-29",
      exam_code: "ADC",
      testing_mode: "in_person",
      testing_location: "Phoenix",
      credential_level: null,
      accommodations_detail: null,
    });
    // Status and payment columns are left to the table defaults
    // (awaiting_payment / unpaid) — a member can never save a request as paid.
    const payload = insert[0].payload as Record<string, unknown>;
    for (const column of ["status", "payment_status", "paid_at", "smt_candidate_id", "smt_notes", "admin_notes", "stripe_session_id"]) {
      expect(payload).not.toHaveProperty(column);
    }
  });

  it("only writes columns that exist on testing_requests (migrations 038/040)", async () => {
    await createTestingRequest({ ...valid, accommodationsRequested: true, accommodationsDetail: ["Extended Time", " Separate Room "] });
    const payload = adminRef.current!.callsFor("testing_requests", "insert")[0].payload as Record<string, unknown>;
    const columns = [
      "member_id", "purchaser_first_name", "purchaser_last_name", "purchaser_email", "purchaser_phone", "purchaser_address",
      "purchaser_date_of_birth", "exam_code", "testing_mode", "testing_location", "seeks_abcac_credential", "credential_level",
      "azbbhe_approved", "paying_for_other", "tester_first_name", "tester_last_name", "tester_email", "tester_address",
      "tester_date_of_birth", "accommodations_requested", "accommodations_detail",
    ];
    expect(Object.keys(payload).sort()).toEqual([...columns].sort());
    expect(payload.accommodations_detail).toBe("Extended Time; Separate Room");
  });

  it("stores a remote request without a location and a requested credential when asked", async () => {
    await createTestingRequest({ ...valid, testingMode: "remote", testingLocation: "", seeksAbcacCredential: true, credentialLevel: "CAC" });
    expect(adminRef.current!.callsFor("testing_requests", "insert")[0].payload).toMatchObject({
      testing_mode: "remote",
      testing_location: "Remote proctored",
      seeks_abcac_credential: true,
      credential_level: "CAC",
    });
  });

  it("does not raise a staff task while online payment is on (the payment webhook does that)", async () => {
    await createTestingRequest(valid);
    expect(adminRef.current!.callsFor("member_tasks")).toHaveLength(0);
  });

  it("raises a staff-only task when online payment is off, so a saved request is not left waiting", async () => {
    flags.paymentsEnabled = false;
    expect(await createTestingRequest(valid)).toEqual({ ok: true, id: "t1" });
    const tasks = adminRef.current!.callsFor("member_tasks", "insert");
    expect(tasks).toHaveLength(1);
    expect(tasks[0].payload).toMatchObject({ member_id: MEMBER, status: "open", visible_to_member: false });
    expect(String((tasks[0].payload as { detail: string }).detail)).toContain("t1");
  });

  it("still succeeds when that staff task cannot be created", async () => {
    flags.paymentsEnabled = false;
    setup((table, op) => {
      if (table === "testing_requests" && op === "insert") return { data: { id: "t1" } };
      if (table === "member_tasks") return { error: { message: "nope" } };
      return { data: null };
    });
    expect(await createTestingRequest(valid)).toEqual({ ok: true, id: "t1" });
  });

  it("shows a plain message, not the database error, when the save fails", async () => {
    setup(() => ({ error: { message: 'null value in column "tester_email" violates not-null constraint' } }));
    const result = await createTestingRequest(valid);
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/Could not save your request/);
    expect((result as { error: string }).error).not.toMatch(/column|constraint/);
  });
});

describe("createTestingRequest — validation (nothing is written when it fails)", () => {
  const cases: Array<[string, Partial<TestingRequestInput>, RegExp]> = [
    ["missing purchaser field", { purchaserPhone: "  " }, /purchaser fields/],
    ["missing tester field when paying for someone else", { payingForOther: true, testerFirstName: "Tess", testerLastName: "", testerEmail: "t@example.org", testerAddress: "2 Elm", testerDateOfBirth: "1990-01-01" }, /tester fields/],
    ["bad purchaser email", { purchaserEmail: "not-an-email" }, /valid purchaser email/],
    ["bad tester email", { payingForOther: true, testerFirstName: "Tess", testerLastName: "Ter", testerEmail: "tess@", testerAddress: "2 Elm", testerDateOfBirth: "1990-01-01" }, /valid tester email/],
    ["malformed date of birth", { purchaserDateOfBirth: "02/29/1980" }, /valid purchaser date of birth/],
    ["impossible date of birth", { purchaserDateOfBirth: "1981-02-29" }, /valid purchaser date of birth/],
    ["future date of birth", { purchaserDateOfBirth: "2999-01-01" }, /valid purchaser date of birth/],
    ["bad tester date of birth", { payingForOther: true, testerFirstName: "Tess", testerLastName: "Ter", testerEmail: "t@example.org", testerAddress: "2 Elm", testerDateOfBirth: "soon" }, /valid tester date of birth/],
    ["unknown exam", { examCode: "XYZ" }, /valid exam/],
    ["unknown testing mode", { testingMode: "by_mail" }, /valid exam and testing mode/],
    ["credential requested but not chosen", { seeksAbcacCredential: true, credentialLevel: "" }, /credential you are pursuing/],
    ["in-person without a location", { testingLocation: " " }, /testing area/],
  ];
  for (const [name, patch, message] of cases) {
    it(name, async () => {
      const result = await createTestingRequest({ ...valid, ...patch });
      expect(result.ok).toBe(false);
      expect((result as { error: string }).error).toMatch(message);
      expect(adminRef.current!.calls).toHaveLength(0);
    });
  }
});

describe("attachTestingDocuments", () => {
  it("attaches files stored under the member's own folder for that request", async () => {
    const path = `${MEMBER}/testing/t1/abc-id.pdf`;
    expect(await attachTestingDocuments("t1", [{ name: " id.pdf ", path }])).toEqual({ ok: true });
    const update = adminRef.current!.callsFor("testing_requests", "update");
    expect(update[0].payload).toEqual({ supporting_documents: [{ name: "id.pdf", path }] });
    expect(update[0].filters).toEqual([{ col: "id", val: "t1" }, { col: "member_id", val: MEMBER }]);
  });

  it("rejects a path outside <member id>/testing/<request id>/ and writes nothing", async () => {
    for (const path of ["other-member/testing/t1/x.pdf", `${MEMBER}/testing/t2/x.pdf`, `${MEMBER}/x.pdf`]) {
      setup();
      expect(await attachTestingDocuments("t1", [{ name: "x.pdf", path }])).toEqual({ ok: false, error: "Invalid supporting document." });
      expect(adminRef.current!.calls).toHaveLength(0);
    }
  });
});
