import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { isCurrentlyValid, lookupByCertNumber, type PublicCredential } from "@/lib/directory";
import { certResultKind } from "@/lib/verify-lookup";
import { isAutoVerifiable } from "@/lib/automation/workflows/credential-verification";
import { generateCertificatePdf, generateWalletCardPdf } from "@/lib/certificate-pdf";
import { makeClient } from "./helpers/supabase-fake";

// ---------------------------------------------------------------------------
// Workstream R — the certificate documents and credential revocation.
//
// Two things are pinned here.
//
// 1. A REVOKED CREDENTIAL MUST NOT READ AS VALID ON A PUBLIC PATH. There are
//    two public paths: the /verify + /directory pages, which read the
//    public.directory_credentials view, and the credential_verification
//    automation rule, which can auto-email a third party "verified". Both are
//    covered, at the layer that actually decides.
//
// 2. THE CERTIFICATE AND WALLET CARD ARE REALLY GENERATED. src/lib/
//    certificate-pdf.ts renders both with pdf-lib (already a dependency), so
//    issuing a credential can produce the documents rather than the member
//    page promising documents that do not exist.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/** A migration with `-- ...` comment text removed, so prose never parses as SQL. */
function sqlOf(relative: string): string {
  return source(relative)
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

const MIGRATION_REVOCATION = "supabase/migrations/062_certification_revocation.sql";

const ACTIVE: PublicCredential = {
  cert_number: "AZ-CADAC-50403",
  cert_type: "CADAC",
  status: "active",
  issued_date: "2024-05-19",
  expiration_date: "2028-05-19",
  full_name: "Linda Tran",
  last_name: "Tran",
};

const REVOKED: PublicCredential = { ...ACTIVE, status: "revoked" };

// ── 1. The revocation record ────────────────────────────────────────────────
describe("062 — revocation is a record, not a deletion", () => {
  const sql = sqlOf(MIGRATION_REVOCATION);

  it("adds the revocation stamp additively (nothing is dropped or deleted)", () => {
    for (const column of ["revoked_at", "revoked_reason", "revoked_by"]) {
      expect(sql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS\\s+${column}`));
    }
    expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.certifications/i);
    expect(sql).not.toMatch(/DROP\s+COLUMN/i);
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
  });

  it("gives the generated certificate and wallet card a column each", () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS\s+generated_certificate_path/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS\s+generated_wallet_card_path/);
  });
});

// ── 2. The public directory/verification view ───────────────────────────────
describe("062 — the public verification view rejects a revoked credential", () => {
  const sql = sqlOf(MIGRATION_REVOCATION);
  const view = /CREATE OR REPLACE VIEW public\.directory_credentials AS([\s\S]*?);/.exec(sql)?.[1];

  it("re-asserts directory_credentials with BOTH the status and the revocation lock", () => {
    expect(view).toBeTruthy();
    expect(view!).toMatch(/c\.status\s*=\s*'active'/);
    expect(view!).toMatch(/c\.revoked_at\s+IS\s+NULL/);
  });

  it("keeps the privacy boundary: opt-out honoured and no PII columns added", () => {
    expect(view!).toMatch(/p\.directory_opt_out\s*=\s*false/);
    for (const pii of ["email", "phone", "ssn", "date_of_birth", "address"]) {
      expect(view!.toLowerCase()).not.toContain(pii);
    }
  });

  it("keeps the view's public grant (no new bucket or table is exposed)", () => {
    expect(sql).toMatch(/GRANT SELECT ON public\.directory_credentials TO anon, authenticated;/);
  });
});

// ── 3. The /verify + /directory decision ────────────────────────────────────
describe("public verify page — a revoked credential is not valid", () => {
  it("isCurrentlyValid rejects a revoked credential even with a future expiration", () => {
    expect(isCurrentlyValid(ACTIVE, new Date("2026-01-01T00:00:00Z"))).toBe(true);
    expect(isCurrentlyValid(REVOKED, new Date("2026-01-01T00:00:00Z"))).toBe(false);
  });

  it("the verify result card never says Verified — Active for a revoked row", () => {
    // certResultKind is what drives the green "Verified — Active" badge.
    expect(certResultKind(ACTIVE, isCurrentlyValid(ACTIVE, new Date("2026-01-01T00:00:00Z")))).toBe(
      "verified-active",
    );
    expect(certResultKind(REVOKED, isCurrentlyValid(REVOKED, new Date("2026-01-01T00:00:00Z")))).toBe(
      "verified-lapsed",
    );
  });

  it("the lookup reads only the filtered view, never the certifications table", async () => {
    const c = makeClient(null, (t) => (t === "directory_credentials" ? { data: null } : { data: ACTIVE }));
    expect(await lookupByCertNumber(c.client, "AZ-CADAC-50403")).toBeNull();
    expect(c.callsFor("certifications")).toHaveLength(0);
    expect(c.callsFor("directory_credentials", "select")).toHaveLength(1);
  });
});

// ── 4. The automated third-party verification ───────────────────────────────
describe("credential_verification — a revoked credential is never auto-confirmed", () => {
  const cert = { id: "c1", member_id: "m1", cert_type: "CADAC", cert_number: "AZ-1", status: "active" };

  it("auto-verifies a clean active credential", () => {
    expect(isAutoVerifiable({ ...cert })).toBe(true);
    expect(isAutoVerifiable({ ...cert, status: "ACTIVE" })).toBe(true);
    expect(isAutoVerifiable({ ...cert, revoked_at: null })).toBe(true);
  });

  it("refuses a revoked credential by status", () => {
    expect(isAutoVerifiable({ ...cert, status: "revoked" })).toBe(false);
  });

  // The belt-and-braces case: status written back to 'active' by some other
  // path while the row still carries its revocation stamp.
  it("refuses a credential still carrying a revocation stamp, whatever its status says", () => {
    expect(isAutoVerifiable({ ...cert, revoked_at: "2026-11-02T18:00:00.000Z" })).toBe(false);
    expect(isAutoVerifiable({ ...cert, status: "active", revoked_at: "2026-11-02T18:00:00.000Z" })).toBe(
      false,
    );
  });

  it("reads revoked_at out of the database rather than inferring it", () => {
    expect(source("src/lib/automation/workflows/credential-verification.ts")).toContain(
      "cert_number,status,revoked_at",
    );
  });
});

// ── 5. The member's own page withdraws the documents ────────────────────────
describe("member certificate page — revoked withdraws the documents", () => {
  const page = source("src/app/(portal)/account/certifications/page.tsx");

  it("gates the certificate + wallet-card downloads on not-revoked", () => {
    expect(page).toContain('c.status === "active" && !revoked');
  });

  it("mints no signed URL for a revoked credential's certificate document", () => {
    expect(page).toContain(".filter((c) => !isRevokedCert(c))");
  });

  it("treats either half of the revocation pair as revoked", () => {
    expect(page).toMatch(/function isRevokedCert[\s\S]*?status === "revoked" \|\| Boolean\(c\.revoked_at\)/);
  });

  it("no longer promises a certificate that was never attached", () => {
    expect(page).not.toContain("ABCAC will attach it here when issued");
  });
});

// ── 6. Generation at issue ──────────────────────────────────────────────────
describe("certificate + wallet card generation", () => {
  const DATA = {
    memberName: "Linda Tran",
    certType: "CADAC",
    certNumber: "AZ-CADAC-50403",
    icRcLevel: "Level II",
    issuedDate: "2024-05-19",
    expirationDate: "2028-05-19",
  };

  it("generates a real PDF certificate", async () => {
    const bytes = await generateCertificatePdf(DATA);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("generates a real PDF wallet card", async () => {
    const bytes = await generateWalletCardPdf(DATA);
    expect(bytes.byteLength).toBeGreaterThan(500);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("survives a name the standard PDF fonts cannot encode", async () => {
    const bytes = await generateCertificatePdf({ ...DATA, memberName: "Ngũgĩ wa Thiong'o" });
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("issuing a credential generates BOTH documents and stores them privately", () => {
    const form = source("src/components/admin/issue-cert-form.tsx");
    expect(form).toContain("generateCertificatePdf");
    expect(form).toContain("generateWalletCardPdf");
    // The existing private bucket, never a public one.
    expect(form).toContain('.from("member-documents")');
    expect(form).not.toMatch(/public:\s*true/);
    // Paths are recorded on the certification row the insert just created.
    expect(form).toContain("generated_certificate_path");
    expect(form).toContain("generated_wallet_card_path");
  });
});
