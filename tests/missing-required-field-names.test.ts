import { describe, expect, it } from "vitest";
import { getNativeFormSchema, missingRequiredNativeFields } from "@/lib/native-form-schemas";

/**
 * "Complete the required fields before confirming this form: Date; Date."
 *
 * The message joined bare field labels, and nine of the fifteen schemas carry a
 * required label that is not unique within the form. `initial-general` is the
 * worst and also form 1 of every initial packet: four required "Date" fields and
 * four required "Signature" fields, in eight different sections of a 14-section
 * form. A member who had signed three of four blocks was told "Date; Date" and
 * given no section, no link and no highlight to find the fourth, while Submit
 * stayed disabled.
 *
 * Entries now read "<section title> — <label>". BOTH DIRECTIONS: the names must
 * become distinguishable, AND a complete form must still report nothing.
 */
const EVERY_SCHEMA_KEY = [
  "initial-general",
  "initial-cac-supplement",
  "initial-cadac-aadc-supplement",
  "initial-cprs",
  "initial-ccs",
  "initial-ccjp",
  "initial-cps",
  "recert-cac-cadac-aadc",
  "recert-cps",
  "recert-ccs",
  "recert-ccjp",
  "recert-cprs",
  "board-member",
  "testing-special-accommodations",
  "ceu-workshop",
] as const;

function missingFor(key: string): string[] {
  const schema = getNativeFormSchema(key);
  expect(schema, `schema ${key} must exist`).toBeTruthy();
  return missingRequiredNativeFields(schema!, []);
}

/** What the list SHOULD be, derived from the schema rather than from the code under test. */
function expectedFor(key: string): string[] {
  const schema = getNativeFormSchema(key)!;
  return schema.sections.flatMap((section) =>
    section.signerSection
      ? []
      : (section.fields ?? []).filter((field) => field.required).map((field) => `${field.label} (${section.title})`),
  );
}

describe("a missing required field is named so the member can find it", () => {
  it("is exactly label-then-section, for every field of every schema", () => {
    // Derived independently of the implementation, so this pins the format, the
    // signer-section skip and the ordering all at once.
    for (const key of EVERY_SCHEMA_KEY) {
      expect(missingFor(key), key).toEqual(expectedFor(key));
    }
  });

  it("no schema reports the same name twice", () => {
    // This is the whole point: a repeated name is a name that identifies nothing.
    for (const key of EVERY_SCHEMA_KEY) {
      const missing = missingFor(key);
      const duplicates = missing.filter((entry, index) => missing.indexOf(entry) !== index);
      expect(duplicates, `${key} repeats ${JSON.stringify(duplicates)}`).toEqual([]);
    }
  });

  it("initial-general's four Date fields are four distinct names", () => {
    // Measured on main before the change: required=28, sections=14, with
    // "Date" x4 and "Signature" x4 among them.
    const missing = missingFor("initial-general");
    const dates = missing.filter((entry) => entry.startsWith("Date ("));
    const signatures = missing.filter((entry) => entry.startsWith("Signature ("));
    expect(dates.length).toBe(4);
    expect(signatures.length).toBe(4);
    expect(new Set(dates).size).toBe(4);
    expect(new Set(signatures).size).toBe(4);
    // The bare label, which is what the member used to read, is gone.
    expect(missing).not.toContain("Date");
    expect(missing).not.toContain("Signature");
  });

  it("the two counselor supplements no longer repeat Applicant name", () => {
    // Not in the audit's own table — found by re-measuring all fifteen schemas.
    for (const key of ["initial-cac-supplement", "initial-cadac-aadc-supplement"]) {
      const applicant = missingFor(key).filter((entry) => entry.startsWith("Applicant name ("));
      expect(applicant.length, key).toBe(2);
      expect(new Set(applicant).size, key).toBe(2);
    }
  });

  it("stays unambiguous for the section titles that already contain a dash", () => {
    // `initial-cac-supplement` has titles like "Documentation of Experience —
    // Section I: Applicant Information". A dash-joined name would not say where
    // the section ends; the parenthesised one does.
    const missing = missingFor("initial-cac-supplement");
    const nested = missing.filter((entry) => entry.includes(" — "));
    expect(nested.length).toBeGreaterThan(0);
    for (const entry of nested) {
      expect(entry).toMatch(/^[^(]+ \(.* — .*\)$/);
    }
  });

  // ---- the other direction: it must not start naming things that are fine ----
  it("reports nothing at all for a fully completed form", () => {
    const schema = getNativeFormSchema("board-member")!;
    const filled = schema.sections.flatMap((section) =>
      (section.signerSection ? [] : section.fields ?? [])
        .filter((field) => field.required)
        .map((field) => ({
          formKey: "board-member",
          fieldId: field.id,
          page: 1,
          value: field.type === "yesno" ? "No" : "value",
          x: 0,
          y: 0,
        })),
    );
    expect(missingRequiredNativeFields(schema, filled as never)).toEqual([]);
  });

  it("skips a signer section even when its fields ARE required", () => {
    // MEASURED on main: across all fifteen schemas there are 50 signer sections
    // holding 483 fields, and NOT ONE is marked `required`. So the downstream
    // `.filter(field => field.required)` already excludes every signer field
    // today, which means the repo's existing assertion that
    // "Signature of supervisor" is absent passes for a reason that has nothing
    // to do with signer sections — and would keep passing if the skip were
    // deleted. A synthetic schema is the only way to test the skip itself.
    const schema = {
      formKey: "synthetic-signer-probe",
      title: "Synthetic",
      pdfPath: "",
      sections: [
        {
          id: "applicant",
          title: "Applicant Information",
          pdfPage: 1,
          fields: [{ id: "a", label: "Full name", type: "text", required: true, page: 1, x: 0, y: 0 }],
        },
        {
          id: "supervisor",
          title: "Supervisor Attestation",
          pdfPage: 2,
          signerSection: true,
          fields: [{ id: "b", label: "Signature of supervisor", type: "text", required: true, page: 2, x: 0, y: 0 }],
        },
      ],
    };
    const missing = missingRequiredNativeFields(schema as never, []);
    // The applicant's own required field is listed, named with its section.
    expect(missing).toEqual(["Full name (Applicant Information)"]);
    // The signer's required field is not, and is not smuggled in under any name.
    expect(missing.some((entry) => entry.includes("Signature of supervisor"))).toBe(false);
  });

  it("still skips signer sections in every schema", () => {
    // The section name must not quietly pull a signer field into the list.
    for (const key of EVERY_SCHEMA_KEY) {
      const schema = getNativeFormSchema(key)!;
      const signerTitles = schema.sections.filter((section) => section.signerSection).map((section) => section.title);
      const missing = missingFor(key);
      for (const title of signerTitles) {
        expect(
          missing.some((entry) => entry.endsWith(`(${title})`)),
          `${key}: signer section "${title}" leaked into the applicant's list`,
        ).toBe(false);
      }
    }
  });

  it("names a section that actually exists in the schema", () => {
    // A name invented from the wrong place would be as useless as no name.
    for (const key of EVERY_SCHEMA_KEY) {
      const schema = getNativeFormSchema(key)!;
      const titles = schema.sections.map((section) => section.title);
      for (const entry of missingFor(key)) {
        expect(
          titles.some((title) => entry.endsWith(` (${title})`)),
          `${key}: "${entry}" does not name a section of this form`,
        ).toBe(true);
      }
    }
  });
});
