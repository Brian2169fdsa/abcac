import { describe, it, expect } from "vitest";
import {
  credentialStanding,
  certificateDownloadBlock,
  CREDENTIAL_STANDING_LABEL,
  CERTIFICATE_BLOCK_MESSAGE,
} from "@/lib/certifications";

const now = new Date("2026-06-11T18:00:00Z");

describe("credentialStanding", () => {
  it("active needs both the status and an unexpired date", () => {
    expect(credentialStanding({ status: "active", expiration_date: "2028-01-01" }, now)).toBe("active");
    expect(credentialStanding({ status: "active", expiration_date: null }, now)).toBe("active");
    expect(credentialStanding({ status: "active", expiration_date: "2026-06-11" }, now)).toBe("active");
    expect(credentialStanding({ status: "active", expiration_date: "2026-06-10" }, now)).toBe("expired");
  });
  it("keeps pending / revoked / suspended / expired distinct (pending is not 'expired')", () => {
    expect(credentialStanding({ status: "pending" }, now)).toBe("pending");
    expect(credentialStanding({ status: "revoked", expiration_date: "2030-01-01" }, now)).toBe("revoked");
    expect(credentialStanding({ status: "suspended", expiration_date: "2030-01-01" }, now)).toBe("suspended");
    expect(credentialStanding({ status: "expired", expiration_date: "2030-01-01" }, now)).toBe("expired");
    expect(credentialStanding({ status: " Active " }, now)).toBe("active");
  });
  it("treats anything unknown as inactive", () => {
    expect(credentialStanding({ status: null }, now)).toBe("inactive");
    expect(credentialStanding({ status: "inactive" }, now)).toBe("inactive");
    expect(credentialStanding({ status: "whatever" }, now)).toBe("inactive");
  });
  it("has a label for every standing", () => {
    expect(CREDENTIAL_STANDING_LABEL.pending).toBe("Pending review");
    expect(Object.values(CREDENTIAL_STANDING_LABEL).every(Boolean)).toBe(true);
  });
});

describe("certificateDownloadBlock", () => {
  const active = { status: "active", expiration_date: "2028-01-01" };
  it("allows an active, unexpired credential of an approved account", () => {
    expect(certificateDownloadBlock(active, "approved", now)).toBeNull();
  });
  it("blocks any account that is not approved", () => {
    for (const s of ["pending", "rejected", "deactivated", null, undefined]) {
      expect(certificateDownloadBlock(active, s, now)).toBe("account_not_approved");
    }
  });
  it("blocks a credential past its expiration date even while the row says active", () => {
    expect(certificateDownloadBlock({ status: "active", expiration_date: "2026-06-10" }, "approved", now)).toBe("expired");
  });
  it("blocks pending / expired / revoked / suspended rows", () => {
    for (const status of ["pending", "expired", "revoked", "suspended", "inactive", null]) {
      expect(certificateDownloadBlock({ status, expiration_date: "2030-01-01" }, "approved", now)).toBe("not_active");
    }
  });
  it("has a member-facing message for every reason", () => {
    expect(Object.values(CERTIFICATE_BLOCK_MESSAGE).every((m) => m.length > 10)).toBe(true);
  });
});
