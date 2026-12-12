import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { FORM_WORKFLOWS, EDITABLE_APPLICATION_STATUSES, IN_FLIGHT_APPLICATION_STATUSES } from "@/lib/form-library";
import { ISSUANCE_APP_TYPES } from "@/lib/automation/workflows/certificate-issuance";

// ---------------------------------------------------------------------------
// Database-rule contract for migration 058.
//
// The December 11 end-to-end run lost five tests to Postgres rejections, not to
// application logic: the live CHECK constraints on applications.app_type,
// documents.status, documents.document_type and verification_requests.status
// predate the repo (001 declares all four as plain TEXT) and allow a narrower
// set of values than the screens write, and invoices.invoice_number is NOT NULL
// with no generator in the deployed database.
//
// These tests pin the allowed sets in 058 against the values the application
// code actually writes, so a new workflow app_type or a renamed status breaks a
// test here instead of a member's submit button in production. Values are taken
// from the real modules and from the source of the components that write them
// wherever possible, rather than being restated by hand.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");

const MIGRATION = readFileSync(
  path.join(ROOT, "supabase/migrations/058_align_check_constraints_and_invoice_numbers.sql"),
  "utf8",
);

/** The migration with `-- ...` comment text removed, so prose never parses as SQL. */
const SQL = MIGRATION.split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n");

function source(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/** Values allowed by `ADD CONSTRAINT <name> CHECK (<col> IN (...))` in 058. */
function allowed(constraint: string): string[] {
  const match = new RegExp(`ADD CONSTRAINT\\s+${constraint}\\s+CHECK\\s*\\(([\\s\\S]*?)\\)\\s*\\)\\s*;`).exec(SQL);
  if (!match) throw new Error(`058 defines no CHECK for ${constraint}`);
  return [...match[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

/** String literals passed to a single-argument call, e.g. set("approved"). */
function literalArgs(code: string, fn: string): string[] {
  const found = [...code.matchAll(new RegExp(`${fn}\\(\\s*"([^"]+)"\\s*\\)`, "g"))].map((m) => m[1]);
  return [...new Set(found)];
}

describe("058 — constraints are drift-safe", () => {
  const constraints = [
    "applications_app_type_check",
    "applications_status_check",
    "documents_status_check",
    "verification_requests_status_check",
  ];

  it.each(constraints)("%s is dropped before being re-added", (name) => {
    expect(SQL).toContain(`DROP CONSTRAINT IF EXISTS ${name}`);
    expect(SQL.indexOf(`DROP CONSTRAINT IF EXISTS ${name}`)).toBeLessThan(
      SQL.indexOf(`ADD CONSTRAINT ${name}`),
    );
  });
});

describe("applications.app_type", () => {
  it("allows every digital-packet workflow app type", () => {
    const set = allowed("applications_app_type_check");
    for (const workflow of FORM_WORKFLOWS) {
      expect(set, `workflow ${workflow.key}`).toContain(workflow.appType);
    }
  });

  it("allows 'initial' — the value that failed live test 1", () => {
    expect(allowed("applications_app_type_check")).toContain("initial");
  });

  it("allows the certification-sync app type the sync form writes", () => {
    const code = source("src/app/(portal)/account/certification-sync/save-certification-sync.ts");
    const written = /app_type:\s*"([^"]+)"/.exec(code)?.[1];
    expect(written).toBe("cert_sync");
    expect(allowed("applications_app_type_check")).toContain(written);
  });

  it("allows every app type the issuance workflow still reads, including the legacy spelling", () => {
    const set = allowed("applications_app_type_check");
    for (const appType of ISSUANCE_APP_TYPES) expect(set).toContain(appType);
    expect(ISSUANCE_APP_TYPES).toContain("initial_certification");
  });
});

describe("applications.status", () => {
  it("allows the draft and in-flight statuses the packet workflow writes", () => {
    const set = allowed("applications_status_check");
    for (const status of [...EDITABLE_APPLICATION_STATUSES, ...IN_FLIGHT_APPLICATION_STATUSES]) {
      expect(set).toContain(status);
    }
    expect(set).toContain("draft");
  });

  it("allows every status the admin status control offers", () => {
    const code = source("src/components/admin/app-status-control.tsx");
    const list = /const STATUSES\s*=\s*\[([^\]]+)\]/.exec(code)?.[1] ?? "";
    const statuses = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(statuses.length).toBeGreaterThan(0);
    for (const status of statuses) expect(allowed("applications_status_check")).toContain(status);
  });
});

describe("documents.status", () => {
  it("allows every decision the admin Approve/Reject/Reopen control writes", () => {
    const written = literalArgs(source("src/components/admin/review-actions.tsx"), "set");
    expect(written).toEqual(expect.arrayContaining(["approved", "rejected", "pending"]));
    for (const status of written) expect(allowed("documents_status_check")).toContain(status);
  });

  it("allows 'approved' — the value that failed live test 12", () => {
    expect(allowed("documents_status_check")).toContain("approved");
  });

  it("allows the 'pending' every member upload path inserts", () => {
    const set = allowed("documents_status_check");
    for (const file of [
      // The Documents-page upload writes its row through
      // insertMemberDocument(), which pins status: "pending".
      "src/lib/document-fulfillment.ts",
      "src/components/digital-application-workspace.tsx",
      "src/components/assistant/chat-widget.tsx",
      "src/app/(portal)/account/certification-sync/certification-sync-form.tsx",
    ]) {
      expect(source(file), file).toContain('status: "pending"');
    }
    expect(set).toContain("pending");
  });
});

describe("documents.document_type", () => {
  it("drops the type check and does not replace it with another enum", () => {
    expect(SQL).toContain("DROP CONSTRAINT IF EXISTS documents_document_type_check");
    expect(SQL).toContain("DROP CONSTRAINT IF EXISTS documents_type_check");
    // Re-adding an enum here would reject staff-named requested types again.
    expect(SQL).not.toMatch(/ADD CONSTRAINT\s+documents_(document_)?type_check/);
  });

  it("no longer smuggles a staff-named request type into document_type", () => {
    const upload = source("src/components/document-upload.tsx");
    // "Upload this" now selects the REQUEST ("req:<id>"), and the insert stores
    // a standard type plus documents.request_id — this was the test-10 write.
    expect(upload).toContain("standardDocumentTypeFor(request.document_type)");
    expect(upload).toContain("requestId: request.id");
    // The only document_type values the form can store are the standard list.
    const types = source("src/lib/document-checklist.ts");
    expect(types).toContain("STANDARD_DOCUMENT_TYPES");
    expect(types).toContain('FALLBACK_DOCUMENT_TYPE: StandardDocumentType = "Other"');
  });

  it("is still free text in the schema — the paper packet writes a descriptive label", () => {
    // document_type carries human labels, so no CHECK may be re-added (above).
    expect(source("src/components/digital-application-workspace.tsx")).toContain(
      "document_type: `${workflowTitle} Paper Packet`",
    );
  });

  it("adds a nullable request_id so an upload can reference the request it fulfills", () => {
    expect(SQL).toMatch(/ALTER TABLE public\.documents\s+ADD COLUMN IF NOT EXISTS request_id UUID/);
    expect(SQL).toContain("REFERENCES public.document_requests(id) ON DELETE SET NULL");
    expect(SQL).toContain("idx_documents_request");
    // Nullable and additive: no NOT NULL, no default, nothing reads it yet.
    expect(SQL).not.toMatch(/request_id UUID[^;]*NOT NULL/);
  });
});

describe("verification_requests.status", () => {
  it("allows both decision statuses the admin action maps onto", () => {
    const code = source("src/app/(admin)/admin/requests/decide-verification.ts");
    const mapping = /const status = result === "verified" \? "([^"]+)" : "([^"]+)"/.exec(code);
    expect(mapping).not.toBeNull();
    const set = allowed("verification_requests_status_check");
    expect(set).toContain(mapping![1]); // verified  -> completed
    expect(set).toContain(mapping![2]); // not_verified -> rejected
    expect(mapping![2]).toBe("rejected");
  });

  it("allows 'rejected' — the value that failed live test 19", () => {
    expect(allowed("verification_requests_status_check")).toContain("rejected");
  });

  it("allows the 'pending' insert and the Reopen write", () => {
    expect(allowed("verification_requests_status_check")).toContain("pending");
    expect(source("src/components/admin/request-review-actions.tsx")).toContain('status: "pending"');
  });

  it("leaves verification_result unconstrained", () => {
    expect(SQL).not.toContain("verification_result IN");
  });
});

describe("invoices.invoice_number", () => {
  it("creates the sequence and a BEFORE INSERT OR UPDATE trigger on invoices", () => {
    expect(SQL).toContain("CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq");
    // The admin form inserts as `authenticated`, so that role needs the sequence.
    expect(SQL).toContain("GRANT USAGE, SELECT ON SEQUENCE public.invoice_number_seq");
    expect(SQL).toContain("SECURITY DEFINER");
    expect(SQL).toContain("DROP TRIGGER IF EXISTS tr_set_invoice_number ON public.invoices");
    expect(SQL).toMatch(/BEFORE INSERT OR UPDATE ON public\.invoices/);
    expect(SQL).toContain("EXECUTE FUNCTION public.set_invoice_number()");
  });

  it("only fills a missing number, so callers that supply their own keep theirs", () => {
    expect(SQL).toMatch(/IF NEW\.invoice_number IS NULL OR btrim\(NEW\.invoice_number\) = ''/);
    // The automation registry de-duplicates on its own INV-AUTO- number.
    expect(source("src/lib/automation/registry.ts")).toContain('"INV-AUTO-"');
  });

  it("follows the INV-<year>-<4 digits> format used in member-facing copy", () => {
    expect(SQL).toContain("'INV-' || to_char(COALESCE(NEW.created_at, NOW()), 'YYYY')");
    expect(SQL).toMatch(/LPAD\(nextval\('public\.invoice_number_seq'\)::text, 4, '0'\)/);
    // Shape check against the format the rest of the suite asserts on.
    const example = `INV-2026-${String(1001).padStart(4, "0")}`;
    expect(example).toMatch(/^INV-\d{4}-\d{4}$/);
  });

  it("is required because both invoice creators omit invoice_number", () => {
    for (const file of [
      "src/components/admin/create-invoice-form.tsx",
      "src/lib/assistant/admin-tools.ts",
    ]) {
      const code = source(file);
      const insert = /\.from\("invoices"\)\s*\.insert\(\{([^}]*)\}\)/.exec(code);
      expect(insert, `${file} inserts into invoices`).not.toBeNull();
      expect(insert![1], file).not.toContain("invoice_number");
      expect(code).toContain("invoice_number is assigned atomically by the DB");
    }
  });
});
