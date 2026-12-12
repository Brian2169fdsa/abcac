import { describe, it, expect } from "vitest";
import {
  normalizeEmail,
  normalizeCertNumber,
  normalizePersonName,
  selfReportedTokens,
  matchLegacyRecords,
  describeLegacyMatchBasis,
  describeLegacyRecord,
  legacyRecordFields,
  type LegacyMemberRecord,
} from "@/lib/legacy-members";

const record = (over: Partial<LegacyMemberRecord> = {}): LegacyMemberRecord => ({
  id: "rec-1",
  first_name: "Pat",
  last_name: "Jones",
  email: "pat@example.com",
  cert_type: "CADAC",
  cert_number: "CADAC-04471",
  expiration_date: "2027-03-01",
  claimed_by: null,
  ...over,
});

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Pat@Example.COM ")).toBe("pat@example.com");
  });
  it("handles null/undefined", () => {
    expect(normalizeEmail(null)).toBe("");
    expect(normalizeEmail(undefined)).toBe("");
  });
});

describe("normalizeCertNumber", () => {
  it("strips credential prefix, separators, and leading zeros", () => {
    expect(normalizeCertNumber("CADAC-04471")).toBe("4471");
    expect(normalizeCertNumber("cadac 04471")).toBe("4471");
    expect(normalizeCertNumber("CAC #0887")).toBe("887");
  });
  it("keeps plain numbers as-is", () => {
    expect(normalizeCertNumber("4471")).toBe("4471");
  });
  it("does not reduce an all-zero-prefixed number to empty", () => {
    expect(normalizeCertNumber("0007")).toBe("7");
  });
  it("handles null/empty", () => {
    expect(normalizeCertNumber(null)).toBe("");
    expect(normalizeCertNumber("  ")).toBe("");
  });
});

describe("selfReportedTokens", () => {
  it("splits on commas/semicolons/newlines and normalizes each token", () => {
    expect(selfReportedTokens("CADAC 4471, CAC-0887; 123")).toEqual(["4471", "887", "123"]);
  });
  it("drops tokens shorter than 2 chars", () => {
    expect(selfReportedTokens("7, 42")).toEqual(["42"]);
  });
  it("returns empty for null", () => {
    expect(selfReportedTokens(null)).toEqual([]);
  });
});

describe("matchLegacyRecords", () => {
  it("matches by email case-insensitively", () => {
    const matches = matchLegacyRecords([record()], {
      email: "PAT@example.com",
      submittedCertNumbers: null,
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].matchedBy).toBe("email");
  });

  it("matches by self-reported cert number when emails differ", () => {
    const matches = matchLegacyRecords([record({ email: "old-address@example.com" })], {
      email: "new-address@example.com",
      submittedCertNumbers: "CADAC 4471",
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].matchedBy).toBe("cert_number");
  });

  it("prefers the email match when both would hit", () => {
    const matches = matchLegacyRecords([record()], {
      email: "pat@example.com",
      submittedCertNumbers: "CADAC-04471",
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].matchedBy).toBe("email");
  });

  it("returns no matches for an unrelated signup", () => {
    const matches = matchLegacyRecords([record()], {
      email: "stranger@example.com",
      submittedCertNumbers: "9999",
    });
    expect(matches).toHaveLength(0);
  });

  it("does not match everything when signup has no email and no numbers", () => {
    const matches = matchLegacyRecords([record()], { email: null, submittedCertNumbers: null });
    expect(matches).toHaveLength(0);
  });

  it("collects matches across multiple records", () => {
    const records = [
      record({ id: "a" }),
      record({ id: "b", email: "other@example.com", cert_number: "CAC-0887" }),
      record({ id: "c", email: "third@example.com", cert_number: "5555" }),
    ];
    const matches = matchLegacyRecords(records, {
      email: "pat@example.com",
      submittedCertNumbers: "887",
    });
    expect(matches.map((m) => m.record.id)).toEqual(["a", "b"]);
  });
});

describe("describeLegacyRecord", () => {
  it("summarizes name, credential, and expiration", () => {
    expect(describeLegacyRecord(record())).toBe("Pat Jones · CADAC #CADAC-04471 · expires 2027-03-01");
  });
  it("degrades gracefully with missing fields", () => {
    const summary = describeLegacyRecord(
      record({ first_name: null, last_name: null, cert_type: null, cert_number: null, expiration_date: null }),
    );
    expect(summary).toBe("Unnamed record · no expiration on file");
  });
});

// ── Name matching, confidence, and the two-same-names case (workstream E.3) ──

describe("normalizePersonName", () => {
  it("ignores case, punctuation and extra spaces", () => {
    expect(normalizePersonName("  Pat ", "O'Jones-Smith")).toBe("pat ojonessmith");
    expect(normalizePersonName("PAT", "jones")).toBe(normalizePersonName("pat", "Jones"));
  });
  it("is empty when there is no name", () => {
    expect(normalizePersonName(null, null)).toBe("");
    expect(normalizePersonName("", "  ")).toBe("");
  });
});

describe("matchLegacyRecords — exact vs near matches", () => {
  it("marks an email hit exact and unambiguous", () => {
    const [match] = matchLegacyRecords([record()], { email: "pat@example.com", submittedCertNumbers: null });
    expect(match.confidence).toBe("exact");
    expect(match.ambiguous).toBe(false);
    expect(describeLegacyMatchBasis(match)).toBe("same email");
  });

  it("marks a cert-number hit exact", () => {
    const [match] = matchLegacyRecords([record({ email: "old@example.com" })], {
      email: "new@example.com",
      submittedCertNumbers: "CADAC 4471",
    });
    expect(match.confidence).toBe("exact");
    expect(describeLegacyMatchBasis(match)).toBe("cert number they reported");
  });

  it("finds a member who signed up with a new email and no number, as a possible match", () => {
    const matches = matchLegacyRecords([record()], {
      email: "pat.jones.new@example.test",
      submittedCertNumbers: null,
      firstName: "pat",
      lastName: "JONES",
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].matchedBy).toBe("name");
    expect(matches[0].confidence).toBe("possible");
    expect(matches[0].ambiguous).toBe(false);
  });

  it("never matches on name when the signup has no name", () => {
    expect(
      matchLegacyRecords([record()], { email: "stranger@example.test", submittedCertNumbers: null }),
    ).toHaveLength(0);
  });

  it("flags the two-people-one-name case so staff verify before linking", () => {
    // Two different Brian Reinharts on the roster, as in production.
    const roster = [
      record({ id: "r1", first_name: "Brian", last_name: "Reinhart", email: "brian@example.test", cert_number: "CAC-1001" }),
      record({ id: "r2", first_name: "Brian", last_name: "Reinhart", email: "b.reinhart@example.test", cert_number: "CADAC-2002" }),
    ];
    const matches = matchLegacyRecords(roster, {
      email: "brian.reinhart.2026@example.test",
      submittedCertNumbers: null,
      firstName: "Brian",
      lastName: "Reinhart",
    });
    expect(matches.map((m) => m.record.id)).toEqual(["r1", "r2"]);
    expect(matches.every((m) => m.ambiguous)).toBe(true);
    expect(describeLegacyMatchBasis(matches[0])).toBe("name only — more than one on the roster");
  });

  it("does not call one person's several credentials an ambiguous name", () => {
    // One holder, two credential rows, one address.
    const roster = [
      record({ id: "r1", cert_type: "CAC", cert_number: "CAC-1001" }),
      record({ id: "r2", cert_type: "CADAC", cert_number: "CADAC-2002" }),
    ];
    const matches = matchLegacyRecords(roster, {
      email: "pat.new@example.test",
      submittedCertNumbers: null,
      firstName: "Pat",
      lastName: "Jones",
    });
    expect(matches).toHaveLength(2);
    expect(matches.some((m) => m.ambiguous)).toBe(false);
  });

  it("returns each record once, on its strongest basis, exact matches first", () => {
    const roster = [
      // Name-only match, listed first...
      record({ id: "name-only", email: "someone.else@example.test", cert_number: "CAC-9009" }),
      // ...and an email match listed second.
      record({ id: "by-email", first_name: "Other", last_name: "Person" }),
    ];
    const matches = matchLegacyRecords(roster, {
      email: "pat@example.com",
      submittedCertNumbers: null,
      firstName: "Pat",
      lastName: "Jones",
    });
    expect(matches.map((m) => [m.record.id, m.matchedBy])).toEqual([
      ["by-email", "email"],
      ["name-only", "name"],
    ]);
  });
});

describe("legacyRecordFields", () => {
  it("gives the Approvals queue the same fields the Legacy page shows", () => {
    expect(legacyRecordFields(record())).toEqual({
      name: "Pat Jones",
      email: "pat@example.com",
      credential: "CADAC #CADAC-04471",
      expires: "Mar 1, 2027",
    });
  });

  it("says what is missing instead of rendering a blank", () => {
    expect(
      legacyRecordFields(
        record({ first_name: null, last_name: null, email: null, cert_type: null, cert_number: null, expiration_date: null }),
      ),
    ).toEqual({
      name: "Unnamed record",
      email: "no email on file",
      credential: "no credential on file",
      expires: "no expiration on file",
    });
  });
});
