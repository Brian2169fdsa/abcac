// Who may file a member request, what the request has to record, and what
// staff see while a transfer fee has not arrived.

import { describe, it, expect } from "vitest";
import {
  canRequestNameChange,
  canRequestReciprocity,
  canRequestVerification,
  currentLegalName,
  issuedCredentials,
  reciprocityStaffStatus,
  resolveVerificationSelection,
  NAME_CHANGE_NEEDS_CURRENT_NAME,
  RECIPROCITY_OUT_NEEDS_CREDENTIAL,
  VERIFICATION_NEEDS_CREDENTIAL,
  type CredentialOnFile,
} from "@/lib/request-rules";

const ISSUED: CredentialOnFile = {
  value: "cert:aaaa",
  label: "CADC · 12345",
  certId: "aaaa",
  kind: "issued",
};
const OTHER: CredentialOnFile = {
  value: "other:bbbb",
  label: "LPC (Texas)",
  certId: null,
  kind: "other",
};

describe("verification requires the member to hold the credential", () => {
  it("is refused with nothing on file", () => {
    const check = canRequestVerification([]);
    expect(check.ok).toBe(false);
    expect(check.ok === false && check.reason).toBe(VERIFICATION_NEEDS_CREDENTIAL);
  });

  it("is allowed with an ABCAC credential or one recorded from another board", () => {
    expect(canRequestVerification([ISSUED]).ok).toBe(true);
    expect(canRequestVerification([OTHER]).ok).toBe(true);
  });

  it("resolves the picked option to that credential", () => {
    const picked = resolveVerificationSelection([ISSUED, OTHER], "cert:aaaa");
    expect(picked.ok).toBe(true);
    expect(picked.ok === true && picked.certId).toBe("aaaa");

    const other = resolveVerificationSelection([ISSUED, OTHER], "other:bbbb");
    // A member-recorded credential has no certifications row to point at.
    expect(other.ok === true && other.certId).toBeNull();
  });

  it("refuses a credential that is not the member's own", () => {
    // The select is built in the browser; this is the value an edited form, or
    // a stale page, would post.
    const forged = resolveVerificationSelection([ISSUED], "cert:somebody-elses-id");
    expect(forged.ok).toBe(false);
  });

  it("refuses an empty or missing choice", () => {
    for (const value of ["", "   ", null, undefined]) {
      expect(resolveVerificationSelection([ISSUED], value).ok).toBe(false);
    }
  });
});

describe("reciprocity out of Arizona requires an ABCAC credential", () => {
  it("is refused with nothing issued", () => {
    const check = canRequestReciprocity("out_of_az", []);
    expect(check.ok).toBe(false);
    expect(check.ok === false && check.reason).toBe(RECIPROCITY_OUT_NEEDS_CREDENTIAL);
  });

  it("is refused when the only credential is one the member recorded themselves", () => {
    expect(canRequestReciprocity("out_of_az", [OTHER]).ok).toBe(false);
  });

  it("is allowed with an ABCAC-issued credential", () => {
    expect(canRequestReciprocity("out_of_az", [OTHER, ISSUED]).ok).toBe(true);
  });

  it("leaves the inbound notice open to everyone — that credential is another board's", () => {
    expect(canRequestReciprocity("into_az", []).ok).toBe(true);
  });

  it("issuedCredentials keeps only ABCAC rows", () => {
    expect(issuedCredentials([ISSUED, OTHER, { ...ISSUED, certId: null }])).toEqual([ISSUED]);
  });
});

describe("a name change records the current legal name", () => {
  it("joins the name the portal holds, middle name included", () => {
    expect(currentLegalName({ first_name: "Alex", middle_name: "R", last_name: "Stone" })).toBe("Alex R Stone");
    expect(currentLegalName({ first_name: " Alex ", last_name: " Stone " })).toBe("Alex Stone");
    expect(currentLegalName({ last_name: "Stone" })).toBe("Stone");
  });

  it("is null — not an empty string — when the portal holds no name", () => {
    expect(currentLegalName({})).toBeNull();
    expect(currentLegalName({ first_name: "  ", last_name: null })).toBeNull();
    expect(currentLegalName(null)).toBeNull();
    expect(currentLegalName(undefined)).toBeNull();
  });

  it("refuses the request rather than filing one with a blank 'current' name", () => {
    const check = canRequestNameChange({ first_name: null, last_name: null });
    expect(check.ok).toBe(false);
    expect(check.ok === false && check.reason).toBe(NAME_CHANGE_NEEDS_CURRENT_NAME);
    expect(canRequestNameChange({ first_name: "Alex", last_name: "Stone" }).ok).toBe(true);
  });
});

describe("unpaid out-of-Arizona transfers read as Awaiting payment", () => {
  it("shows Awaiting payment while the $150 fee is unpaid and undecided", () => {
    const status = reciprocityStaffStatus({ direction: "out_of_az", status: "pending", payment_status: "unpaid" });
    expect(status).toEqual({ label: "Awaiting payment", awaitingPayment: true });
  });

  it("shows the real status once the fee is paid", () => {
    expect(reciprocityStaffStatus({ direction: "out_of_az", status: "pending", payment_status: "paid" }))
      .toEqual({ label: "pending", awaitingPayment: false });
  });

  it("does not hide a decision behind the payment state", () => {
    for (const decided of ["approved", "denied", "cancelled"]) {
      expect(reciprocityStaffStatus({ direction: "out_of_az", status: decided, payment_status: "unpaid" }))
        .toEqual({ label: decided, awaitingPayment: false });
    }
  });

  it("never shows it for an inbound notice, which carries no fee", () => {
    expect(reciprocityStaffStatus({ direction: "into_az", status: "pending", payment_status: "none" }))
      .toEqual({ label: "pending", awaitingPayment: false });
    // Even if a row were mislabelled, direction is what decides.
    expect(reciprocityStaffStatus({ direction: "into_az", status: "pending", payment_status: "unpaid" }).awaitingPayment)
      .toBe(false);
  });

  it("defaults a missing status to pending and underscores to spaces", () => {
    expect(reciprocityStaffStatus({}).label).toBe("pending");
    expect(reciprocityStaffStatus({ status: "in_review" }).label).toBe("in review");
  });
});
