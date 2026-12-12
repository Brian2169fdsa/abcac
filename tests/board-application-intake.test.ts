// ABCAC — the inbound Board of Directors application (/api/board-application).
//
// This is the one application form on the site that someone who is NOT a member
// can submit, so two things matter about it:
//
//  1. IT MUST NOT BECOME A MEMBERSHIP ORACLE. The endpoint is public and takes
//     an email address. If its answer differed at all when that email already
//     belonged to an ABCAC record, anyone could test addresses and learn who
//     holds (or has applied for) an addiction-counselling credential. So the
//     route reads no profile at all: a duplicate submission, a first-time
//     applicant and an email that matches a member get the identical response,
//     and the form's copy tells EVERY applicant that this form is not an
//     account — advice the page can give without knowing anything.
//
//  2. A BAD PAYLOAD MUST NOT LOSE AN APPLICATION. The route used to destructure
//     the JSON body and write the values straight into contact_messages, so a
//     `fullName` that arrived as an object was inserted as one, Postgres
//     rejected the row, the fallback insert rejected it too — and the only
//     trace was a server log line. Shape, type and length are now decided in
//     src/lib/board-application.ts before anything is written.
//
// Everything outbound is mocked: no Supabase, no Resend. Every applicant below
// is invented.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  BOARD_APPLICATION_LIMITS,
  base64Bytes,
  boardApplicationSummaryRows,
  normalizeBoardApplication,
} from "@/lib/board-application";

const insertMock = vi.fn(async () => ({ data: null, error: null as unknown }));
const selectMock = vi.fn(() => {
  throw new Error("the board-application route must not read any table");
});
const fromMock = vi.fn(() => ({ insert: insertMock, select: selectMock }));
const uploadMock = vi.fn(async () => ({ data: null, error: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => ({
    from: fromMock,
    storage: { from: () => ({ upload: uploadMock }) },
  }),
}));

vi.mock("@/lib/public-rate-limit", () => ({
  checkRateLimit: () => ({ ok: true, retryAfter: 0 }),
  getClientIp: () => "203.0.113.7",
}));

vi.mock("@/lib/site-config", () => ({
  siteConfig: { contact: { email: "abcac@example.invalid" } },
}));

import { POST } from "@/app/api/board-application/route";

const ROUTE_SOURCE = readFileSync(
  path.join(__dirname, "..", "src/app/api/board-application/route.ts"),
  "utf8",
);
const FORM_SOURCE = readFileSync(
  path.join(__dirname, "..", "src/components/board-application-form.tsx"),
  "utf8",
);

function makeReq(body: unknown) {
  return new Request("http://example.invalid/api/board-application", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const VALID = {
  fullName: "Dana Imaginary",
  preferredName: "Dana",
  email: "dana.imaginary@example.invalid",
  phone: "480-555-0199",
  whyJoin: "I would like to serve the certification community.",
  certifications: ["CADAC", "CCS"],
  certificationOther: "",
  quarterlyMeetings: "Yes",
  committees: "Yes",
};

beforeEach(() => {
  insertMock.mockClear();
  insertMock.mockResolvedValue({ data: null, error: null });
  fromMock.mockClear();
  selectMock.mockClear();
  uploadMock.mockClear();
  delete process.env.RESEND_API_KEY;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. No membership oracle.
// ═══════════════════════════════════════════════════════════════════════════

describe("the endpoint cannot be used to test whether an email is an ABCAC member", () => {
  it("reads no table at all — only inserts", async () => {
    const res = await POST(makeReq(VALID));
    expect(res.status).toBe(200);
    expect(selectMock).not.toHaveBeenCalled();
    expect(fromMock.mock.calls.map((c) => c[0])).toEqual(["contact_messages"]);
  });

  it("names no member table in its source", () => {
    // A `profiles` read added here later would be the oracle, however it was
    // phrased in the response.
    expect(ROUTE_SOURCE).not.toMatch(/from\("profiles"\)/);
    expect(ROUTE_SOURCE).not.toMatch(/from\("certifications"\)/);
  });

  it("answers a repeat submission exactly as it answered the first", async () => {
    const first = await POST(makeReq(VALID));
    const firstBody = await first.json();
    const second = await POST(makeReq(VALID));
    const secondBody = await second.json();
    expect(second.status).toBe(first.status);
    expect(secondBody).toEqual(firstBody);
    // Both are recorded: the office sees the repeat rather than the endpoint
    // deciding, silently, that the applicant had already asked.
    expect(insertMock).toHaveBeenCalledTimes(2);
  });

  it("the form tells every applicant that this is not an ABCAC account", () => {
    expect(FORM_SOURCE).toMatch(/does not create or change an ABCAC/i);
    expect(FORM_SOURCE).toMatch(/sign in to the member portal/i);
    // Announced, so a screen reader reads the failure rather than it appearing
    // silently below the button.
    expect(FORM_SOURCE).toContain('role="alert"');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. The payload rules (pure).
// ═══════════════════════════════════════════════════════════════════════════

describe("normalizeBoardApplication", () => {
  it("accepts a complete application and trims it", () => {
    const result = normalizeBoardApplication({ ...VALID, fullName: "  Dana Imaginary  " });
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.fields.fullName).toBe("Dana Imaginary");
    expect(result.ok && result.value.fields.certifications).toEqual(["CADAC", "CCS"]);
  });

  it("refuses a body that is not an object", () => {
    for (const body of [null, undefined, "a string", 7, true, ["a", "b"]]) {
      expect(normalizeBoardApplication(body)).toEqual({ ok: false, error: "invalid_payload" });
    }
  });

  it("refuses a field that arrived as an object or an array", () => {
    expect(normalizeBoardApplication({ ...VALID, fullName: { first: "Dana" } })).toEqual({ ok: false, error: "invalid_payload" });
    expect(normalizeBoardApplication({ ...VALID, whyJoin: ["a", "b"] })).toEqual({ ok: false, error: "invalid_payload" });
    expect(normalizeBoardApplication({ ...VALID, certifications: "CADAC" })).toEqual({ ok: false, error: "invalid_payload" });
  });

  it("requires the four answers ABCAC cannot act without", () => {
    for (const key of ["fullName", "email", "phone", "whyJoin"]) {
      expect(normalizeBoardApplication({ ...VALID, [key]: "   " }), key).toEqual({ ok: false, error: "missing_fields" });
    }
  });

  it("treats an unusable email the same as a missing one — no finer signal", () => {
    expect(normalizeBoardApplication({ ...VALID, email: "dana" })).toEqual({ ok: false, error: "missing_fields" });
    expect(normalizeBoardApplication({ ...VALID, email: "" })).toEqual({ ok: false, error: "missing_fields" });
  });

  it("caps every field so nothing unbounded is stored", () => {
    const result = normalizeBoardApplication({
      ...VALID,
      fullName: "D".repeat(5000),
      whyJoin: "W".repeat(50_000),
      certifications: Array.from({ length: 200 }, (_, i) => `cert-${i}`),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.fields.fullName).toHaveLength(BOARD_APPLICATION_LIMITS.shortField);
    expect(result.value.fields.whyJoin).toHaveLength(BOARD_APPLICATION_LIMITS.longField);
    expect(result.value.fields.certifications).toHaveLength(BOARD_APPLICATION_LIMITS.certifications);
  });

  it("keeps usable attachments and drops the rest, counting what it dropped", () => {
    const big = "A".repeat(BOARD_APPLICATION_LIMITS.attachmentBytes * 2);
    const result = normalizeBoardApplication({
      ...VALID,
      attachments: [
        { filename: "resume.pdf", content: "cmVzdW1l" },
        { filename: "", content: "x" },
        { filename: "references.pdf" },
        { filename: "huge.pdf", content: big },
        "not an object",
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.attachments.map((a) => a.filename)).toEqual(["resume.pdf"]);
    expect(result.value.droppedAttachments).toBe(4);
  });

  it("base64Bytes measures the decoded size without decoding", () => {
    expect(base64Bytes("")).toBe(0);
    expect(base64Bytes("cmVzdW1l")).toBe(6); // "resume"
    expect(base64Bytes("YQ==")).toBe(1);
  });

  it("the summary keeps the labels the office reads", () => {
    const result = normalizeBoardApplication({ ...VALID, certificationOther: "ICADC" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rows = boardApplicationSummaryRows(result.value.fields);
    expect(rows[0]).toEqual(["Full Name", "Dana Imaginary"]);
    expect(rows.find(([k]) => k === "Certifications")?.[1]).toBe("CADAC, CCS, Other: ICADC");
    expect(rows.find(([k]) => k === "Why join the Board")?.[1]).toBe(VALID.whyJoin);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. The route's own behaviour.
// ═══════════════════════════════════════════════════════════════════════════

describe("POST /api/board-application", () => {
  it("persists the text summary, which is the durable record", async () => {
    const res = await POST(makeReq(VALID));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    const row = insertMock.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(row.name).toBe("Dana Imaginary");
    expect(row.email).toBe("dana.imaginary@example.invalid");
    expect(String(row.message)).toContain("BOARD MEMBER APPLICATION");
    expect(String(row.message)).toContain("Certifications: CADAC, CCS");
  });

  it("refuses a malformed payload before writing anything", async () => {
    const res = await POST(makeReq({ ...VALID, fullName: { first: "Dana" } }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "invalid_payload" });
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("still answers missing_fields for an incomplete application", async () => {
    const res = await POST(makeReq({ fullName: "Dana Imaginary", email: "dana.imaginary@example.invalid" }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "missing_fields" });
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("stores no oversized attachment and still records the application", async () => {
    const res = await POST(
      makeReq({
        ...VALID,
        attachments: [{ filename: "huge.pdf", content: "A".repeat(BOARD_APPLICATION_LIMITS.attachmentBytes * 2) }],
      }),
    );
    expect(res.status).toBe(200);
    expect(uploadMock).not.toHaveBeenCalled();
    expect(insertMock).toHaveBeenCalledTimes(1);
  });
});
