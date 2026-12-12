// ABCAC — the Exam Registration queue: audit trail, write gate, and dates.
//
// Three defects found auditing /admin/testing and /admin/testing/[id]:
//
//  1. NO AUDIT TRAIL on three of the four decisions. updateTestingRequest has
//     always written an admin_audit_log row. Its three siblings —
//     confirmAzbbheApproval, attachAzbbheLetterForStaff and recordExamResult —
//     did not, so a staff attestation that an AZBBHE approval letter is
//     genuine, and the recording of a pass/fail exam score on a member's
//     permanent record, both left no trace, while the status change sitting
//     next to them was logged. On /admin/audit that reads as though those
//     decisions never happened.
//
//  2. NO WRITE GATE. This panel was the one place in the console that wrote to
//     Storage straight from the browser, and it drew every control for the
//     limited-staff tier (migration 064, SELECT-only RLS). A staff member could
//     type in an exam date, score and pass/fail, attach the score report, press
//     Save — and only then be told "Not authorized."
//
//  3. A RAW DATE. The tester's date of birth is a Postgres `date` and was
//     rendered as the bare column value ("1984-03-07") on the identity panel
//     staff read against a photo ID. @/lib/format is the only place the display
//     zone and locale are named, and it renders a bare date without shifting it
//     by a day.
//
// Source-level assertions: these are a "use server" module and a client
// component, and the test env is node (no jsdom, by project rule).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import { formatDate } from "@/lib/format";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const ACTIONS = read("src/app/(admin)/admin/testing/actions.ts");
const PANEL = read("src/components/admin/testing-request-actions.tsx");
const DETAIL = read("src/app/(admin)/admin/testing/[id]/page.tsx");

/** The body of one exported server action, up to the next export. */
function actionBody(name: string): string {
  const start = ACTIONS.indexOf(`export async function ${name}(`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const rest = ACTIONS.slice(start + 1);
  const next = rest.indexOf("\nexport ");
  return next === -1 ? rest : rest.slice(0, next);
}

describe("every exam-registration decision writes an audit entry", () => {
  const DECISIONS = [
    ["updateTestingRequest", "testing_request_"],
    ["confirmAzbbheApproval", "testing_request_azbbhe_confirmed"],
    ["attachAzbbheLetterForStaff", "testing_request_azbbhe_letter_attached"],
    ["recordExamResult", "testing_request_exam_result_recorded"],
  ] as const;

  it.each(DECISIONS)("%s records the action", (name, action) => {
    const body = actionBody(name);
    expect(body).toMatch(/await audit\(|admin_audit_log/);
    expect(body).toContain(action);
  });

  it("audits only AFTER the write succeeded, never on a refused write", () => {
    // The pattern every other action module in the console follows: the guard
    // returns first, so a refused update leaves no audit row claiming it
    // happened. Each audit call must sit below its `if (error) return`.
    for (const [name] of DECISIONS) {
      const body = actionBody(name);
      const guard = body.lastIndexOf("if (error) return");
      const audited = Math.max(body.indexOf("await audit("), body.indexOf("admin_audit_log"));
      expect(guard, `${name} has no error guard`).toBeGreaterThan(-1);
      expect(audited, `${name} audits before its error guard`).toBeGreaterThan(guard);
    }
  });

  it("the audit helper is best-effort and cannot fail the decision", () => {
    // A member's exam result must not be rejected because the audit insert
    // failed; the trail is important but it is not the transaction.
    const helper = ACTIONS.slice(ACTIONS.indexOf("async function audit("));
    expect(helper).toContain("try {");
    expect(helper).toContain("catch");
    expect(helper).toContain('target_table: "testing_requests"');
  });

  it("never writes a private storage path into the shared audit log", () => {
    // The letter's path is a member-scoped location in a private bucket, and
    // every admin reads the audit log. The file NAME is what belongs there.
    const body = actionBody("attachAzbbheLetterForStaff");
    const call = body.slice(body.indexOf("await audit("));
    expect(call).toContain("file_name");
    expect(call.slice(0, call.indexOf("});"))).not.toMatch(/\bpath\b/);
  });
});

describe("the exam-registration panel is not drawn for the limited-staff tier", () => {
  it("gates the control behind useCanWrite", () => {
    expect(PANEL).toContain('from "@/components/admin/admin-capabilities"');
    expect(PANEL).toContain("useCanWrite()");
    expect(PANEL).toContain("<ReadOnlyNotice");
  });

  it("gates it in a WRAPPER, so the control's own hook order is untouched", () => {
    // The repo's rule: call the one hook unconditionally in a wrapper, then
    // mount the control or the notice. An early return inside the control
    // itself would change its hook order between renders.
    expect(PANEL).toContain("export function TestingRequestActions(");
    expect(PANEL).toContain("function TestingRequestActionsControl(");
    const wrapper = PANEL.slice(PANEL.indexOf("export function TestingRequestActions("));
    expect(wrapper).toMatch(/const canWrite = useCanWrite\(\);\s*\n\s*if \(!canWrite\) return/);
    // The inner control must not call the capability hook at all. Slice from
    // its declaration to the NEXT top-level declaration, whichever direction
    // the two appear in the file — an index-order assumption here made this
    // assertion vacuous (it passed against a control with the hook inlined).
    const controlStart = PANEL.indexOf("function TestingRequestActionsControl(");
    expect(controlStart).toBeGreaterThan(-1);
    const after = PANEL.slice(controlStart + 1);
    const ends = [after.indexOf("\nexport "), after.indexOf("\nfunction ")].filter((i) => i > -1);
    const control = ends.length ? after.slice(0, Math.min(...ends)) : after;
    expect(control.length).toBeGreaterThan(400); // the slice really has the body
    expect(control).not.toContain("useCanWrite");
  });

  it("shows no provider text when a write or upload is refused", () => {
    expect(PANEL).toContain("adminActionMessage(");
    expect(PANEL).toContain("logAndMask(");
    // A StorageError's own `.message` was going straight into the panel.
    expect(PANEL).not.toMatch(/setError\((?:upload|save)?[Ee]rror\.message\)/);
    expect(PANEL).not.toContain("throw uploadError");
  });
});

describe("the exam-registration detail page renders dates through @/lib/format", () => {
  it("formats the tester's date of birth", () => {
    expect(DETAIL).toContain('from "@/lib/format"');
    expect(DETAIL).toContain("formatDate(request.tester_date_of_birth)");
    expect(DETAIL).not.toContain("value={request.tester_date_of_birth}");
  });

  it("calls toLocaleDateString nowhere", () => {
    expect(DETAIL).not.toContain("toLocaleDateString");
    expect(PANEL).not.toContain("toLocaleDateString");
  });

  it("and formatDate does not walk a bare calendar date backwards", () => {
    // Why the raw value could not simply be wrapped in `new Date(...)`: a
    // Postgres `date` has no zone, and projecting it onto Phoenix time moves it
    // to the previous day. formatDate renders a bare YYYY-MM-DD as written.
    expect(formatDate("1984-03-07")).toBe("Mar 7, 1984");
    expect(formatDate(null)).toBe("—");
  });
});
