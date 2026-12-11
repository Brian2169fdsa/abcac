/**
 * MEMBER DATA EXPORT — what "Download my data" contains.
 *
 * Every table that holds the member's own data and that the member can already
 * read under row-level security is listed in EXPORT_TABLES below, with an
 * explicit allow-list of columns. Rows are read through the caller's own
 * (cookie-bound, RLS-enforced) Supabase client and scoped to their id again
 * here, so the export can never contain another member's rows.
 *
 * Columns are allow-listed, not deny-listed: a column added to a table later is
 * left OUT until someone adds it here on purpose. That is what keeps
 * staff-only fields out of the file. Deliberately excluded today:
 *   • profiles.account_review_notes, profiles.stripe_customer_id, profiles.portal_role
 *   • testing_requests.smt_notes, .stripe_session_id, and .admin_notes except in
 *     the two states where staff already sent it to the member (testingMemberNote)
 *   • supervision_authorizations.admin_notes
 *   • reciprocity_requests.stripe_session_id / .reviewed_by
 *   • invoices.stripe_payment_intent; payments.stripe_session_id / .stripe_event_id
 *   • payment_submissions.stripe_session_id / .form_payload (carries who on
 *     staff recorded an offline payment)
 *   • application_signer_requests.token_hash (a secret)
 *   • member_tasks.created_by, and any task not shared with the member
 * `admin_notes` on ceu_records / documents / applications / name_change_requests
 * / verification_requests / reciprocity_requests IS included: it is the
 * reviewer note the portal already shows the member (see ../staff-decisions.ts).
 *
 * Column names were checked against supabase/migrations 001–061. Rows are read
 * with `select("*")` and then trimmed to the allow-list, so a database that is
 * missing a newer column still exports everything else.
 */
import { testingMemberNote } from "../staff-decisions";

type Row = Record<string, unknown>;

export interface ExportTable {
  /** Key in the exported JSON. */
  key: string;
  /** Database table. */
  table: string;
  /** Column that must equal the member's id. */
  ownerColumn: string;
  /** One row expected (exported as an object or null) instead of a list. */
  single?: boolean;
  /** Extra equality filters applied on top of the owner filter. */
  filters?: Record<string, string | number | boolean>;
  /** The only columns that may leave the server. */
  columns: readonly string[];
  /** Optional derived fields, computed from the raw row (may read excluded columns). */
  derive?: (raw: Row) => Row;
}

export const EXPORT_TABLES: readonly ExportTable[] = [
  {
    key: "profile",
    table: "profiles",
    ownerColumn: "id",
    single: true,
    columns: [
      "id", "first_name", "middle_name", "last_name", "email", "phone", "date_of_birth", "ssn_last4",
      "address_line1", "city", "state", "zip_code", "cert_status", "account_status",
      "account_submitted_at", "account_reviewed_at", "submitted_cert_numbers", "directory_opt_out",
      "created_at", "updated_at",
    ],
  },
  {
    key: "certifications",
    table: "certifications",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "cert_type", "cert_number", "issued_date", "expiration_date", "ic_rc_level",
      "status", "sync_enabled", "certificate_url", "source_application_id", "created_at", "updated_at",
    ],
  },
  {
    key: "ceu_records",
    table: "ceu_records",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "cert_id", "course_name", "provider", "hours", "category", "completion_date",
      "certificate_url", "status", "admin_notes", "submitted_at", "reviewed_at",
    ],
  },
  {
    // Metadata only — the files themselves stay in private storage.
    key: "documents",
    table: "documents",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "document_type", "related_cert", "file_name", "file_path", "file_size_kb",
      "status", "admin_notes", "uploaded_at", "reviewed_at",
    ],
  },
  {
    key: "document_requests",
    table: "document_requests",
    ownerColumn: "member_id",
    columns: ["id", "member_id", "document_type", "note", "status", "created_at", "fulfilled_at"],
  },
  {
    key: "employment_records",
    table: "employment_records",
    ownerColumn: "member_id",
    columns: ["id", "member_id", "employer_name", "position_title", "start_date", "end_date", "is_current", "created_at"],
  },
  {
    key: "other_certifications",
    table: "other_certifications",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "credential_title", "credential_number", "issuing_board", "issued_date",
      "expiration_date", "doc_path", "created_at",
    ],
  },
  {
    // Supervision the member PROVIDES.
    key: "supervision_records",
    table: "supervision_records",
    ownerColumn: "supervisor_id",
    columns: [
      "id", "supervisor_id", "supervisee_name", "supervisee_credential", "supervisee_member_id",
      "start_date", "end_date", "status", "created_at",
    ],
  },
  {
    // Supervision the member RECEIVES (a supervisor linked them, migration 023).
    key: "supervision_received",
    table: "supervision_records",
    ownerColumn: "supervisee_member_id",
    columns: [
      "id", "supervisor_id", "supervisee_name", "supervisee_credential", "supervisee_member_id",
      "start_date", "end_date", "status", "created_at",
    ],
  },
  {
    key: "supervision_authorizations",
    table: "supervision_authorizations",
    ownerColumn: "member_id",
    columns: ["id", "member_id", "authorization_type", "detail", "start_date", "end_date", "status", "created_at", "updated_at"],
  },
  {
    key: "applications",
    table: "applications",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "app_type", "cert_type", "status", "submitted_at", "reviewed_at", "admin_notes",
      "est_completion", "member_notes", "attested", "attested_at", "signature_name", "testing_request_id",
    ],
  },
  {
    key: "application_signer_requests",
    table: "application_signer_requests",
    ownerColumn: "member_id",
    columns: [
      "id", "application_id", "member_id", "form_key", "signer_role", "signer_name", "signer_email",
      "status", "annotations", "signature_name", "invited_at", "expires_at", "opened_at", "signed_at",
      "created_at", "updated_at",
    ],
  },
  {
    key: "name_change_requests",
    table: "name_change_requests",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "current_name", "new_name", "reason", "doc_path", "status", "admin_notes",
      "submitted_at", "reviewed_at",
    ],
  },
  {
    key: "verification_requests",
    table: "verification_requests",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "cert_id", "purpose", "recipient_name", "recipient_email", "notes", "status",
      "source", "requester_name", "requester_email", "organization", "subject_name", "subject_cert_number",
      "verification_result", "verified_at", "letter_path", "admin_notes", "submitted_at", "completed_at",
    ],
  },
  {
    key: "reciprocity_requests",
    table: "reciprocity_requests",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "direction", "credential", "destination", "destination_board_email",
      "origin_board", "origin_board_email", "reason", "status", "fee_cents", "payment_status",
      "admin_notes", "submitted_at", "reviewed_at", "decided_at",
    ],
  },
  {
    key: "testing_requests",
    table: "testing_requests",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "purchaser_first_name", "purchaser_last_name", "purchaser_email", "purchaser_phone",
      "purchaser_address", "purchaser_date_of_birth", "exam_code", "testing_mode", "testing_location",
      "seeks_abcac_credential", "credential_level", "azbbhe_approved", "paying_for_other",
      "tester_first_name", "tester_last_name", "tester_email", "tester_address", "tester_date_of_birth",
      "accommodations_requested", "accommodations_detail", "supporting_documents", "status",
      "payment_status", "smt_candidate_id", "submitted_at", "paid_at", "preregistered_at", "created_at",
      "updated_at",
    ],
    // admin_notes is a mixed staff/member field: export it only in the states
    // where the same text was already sent to the member.
    derive: (raw) => ({
      note_from_abcac: testingMemberNote(typeof raw.status === "string" ? raw.status : null, raw.admin_notes),
    }),
  },
  {
    key: "invoices",
    table: "invoices",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "invoice_number", "description", "amount_cents", "refunded_cents", "status",
      "paid_at", "created_at",
    ],
  },
  {
    key: "payments",
    table: "payments",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "slug", "product_name", "amount_cents", "refunded_cents", "currency", "mode",
      "credential_level", "exam_mode", "application_id", "payment_submission_id", "status", "created_at",
    ],
  },
  {
    key: "payment_submissions",
    table: "payment_submissions",
    ownerColumn: "member_id",
    columns: [
      "id", "member_id", "form_type", "linked_record_type", "linked_record_id", "product_slug",
      "product_name", "payer_first_name", "payer_last_name", "payer_email", "payer_phone",
      "credential_level", "exam_mode", "reference_number", "notes", "status", "amount_cents", "currency",
      "paid_at", "created_at", "updated_at",
    ],
  },
  {
    key: "messages",
    table: "messages",
    ownerColumn: "member_id",
    columns: ["id", "member_id", "from_name", "sender_role", "subject", "body", "is_read", "created_at"],
  },
  {
    key: "notifications",
    table: "notifications",
    ownerColumn: "member_id",
    columns: ["id", "member_id", "category", "title", "body", "link", "read_at", "created_at"],
  },
  {
    key: "notification_preferences",
    table: "notification_preferences",
    ownerColumn: "member_id",
    single: true,
    columns: [
      "id", "member_id", "renewal_reminders", "ceu_deadline_alerts", "abcac_announcements",
      "icrc_updates", "updated_at",
    ],
  },
  {
    // Only tasks staff chose to share with the member (RLS enforces the same).
    key: "tasks",
    table: "member_tasks",
    ownerColumn: "member_id",
    filters: { visible_to_member: true },
    columns: ["id", "member_id", "title", "detail", "status", "priority", "due_date", "created_at", "updated_at", "completed_at"],
  },
];

/** Keep only allow-listed columns (plus any derived fields). */
export function pickExportRow(spec: ExportTable, raw: unknown): Row | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Row;
  const out: Row = {};
  for (const column of spec.columns) {
    if (column in source) out[column] = source[column];
  }
  return spec.derive ? { ...out, ...spec.derive(source) } : out;
}

/** The slice of the Supabase client the export needs (kept loose so tests can fake it). */
export interface ExportClient {
  from: (table: string) => any;
}

export interface MemberExport {
  exported_at: string;
  /** Sections that could not be read just now; they appear empty below. */
  unavailable_sections: string[];
  /**
   * Sections that hold more rows than one export will carry
   * (EXPORT_MAX_ROWS_PER_SECTION): the rows below are real but not all of them.
   * Empty for a complete file.
   */
  truncated_sections: string[];
  /** True when any section is listed in `truncated_sections`. */
  truncated: boolean;
  [section: string]: unknown;
}

/**
 * Rows asked for per request. PostgREST (Supabase) silently caps a response at
 * its `max-rows` setting — 1000 by default — so a single un-ranged read of a
 * busy table returns the first 1000 rows and no error. Each list section is
 * therefore read in `.range()` windows until it is exhausted.
 */
export const EXPORT_PAGE_SIZE = 1000;

/** Hard ceiling per section, so a runaway table cannot make the export unbounded. */
export const EXPORT_MAX_ROWS_PER_SECTION = 50_000;

type SectionRead =
  | { ok: true; data: unknown; truncated: boolean }
  | { ok: false };

/** Read every row of one list section, a window at a time. */
async function readAllRows(supabase: ExportClient, spec: ExportTable, memberId: string): Promise<SectionRead> {
  const rows: unknown[] = [];
  for (;;) {
    const from = rows.length;
    const to = Math.min(from + EXPORT_PAGE_SIZE, EXPORT_MAX_ROWS_PER_SECTION) - 1;
    // count: "exact" tells us when we are done even if the server's cap is
    // lower than the window we asked for. A stable order keeps the windows from
    // overlapping or skipping rows (every list table has an `id`).
    let query = supabase.from(spec.table).select("*", { count: "exact" }).eq(spec.ownerColumn, memberId);
    for (const [column, value] of Object.entries(spec.filters ?? {})) query = query.eq(column, value);
    const { data, error, count } = await query.order("id", { ascending: true }).range(from, to);
    if (error) return { ok: false };
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    const total = typeof count === "number" && Number.isFinite(count) ? count : null;

    const exhausted =
      page.length === 0 ||
      (total !== null ? rows.length >= total : page.length < to - from + 1);
    if (exhausted) return { ok: true, data: rows, truncated: false };
    if (rows.length >= EXPORT_MAX_ROWS_PER_SECTION) {
      return { ok: true, data: rows.slice(0, EXPORT_MAX_ROWS_PER_SECTION), truncated: true };
    }
  }
}

/**
 * Read every section for one member and return the export document.
 * A section that fails to load is exported empty and named in
 * `unavailable_sections`, and one cut off at the per-section ceiling is named
 * in `truncated_sections`, so a partial file is never mistaken for a complete one.
 */
export async function buildMemberExport(
  supabase: ExportClient,
  memberId: string,
  now: Date = new Date(),
): Promise<MemberExport> {
  const results = await Promise.all(
    EXPORT_TABLES.map(async (spec) => {
      try {
        if (!spec.single) {
          const read = await readAllRows(supabase, spec, memberId);
          if (!read.ok) return { spec, ok: false as const, data: null, truncated: false };
          return { spec, ok: true as const, data: read.data, truncated: read.truncated };
        }
        let query = supabase.from(spec.table).select("*").eq(spec.ownerColumn, memberId);
        for (const [column, value] of Object.entries(spec.filters ?? {})) query = query.eq(column, value);
        const { data, error } = await query.maybeSingle();
        if (error) return { spec, ok: false as const, data: null, truncated: false };
        return { spec, ok: true as const, data: data as unknown, truncated: false };
      } catch {
        return { spec, ok: false as const, data: null, truncated: false };
      }
    }),
  );

  const payload: MemberExport = {
    exported_at: now.toISOString(),
    unavailable_sections: [],
    truncated_sections: [],
    truncated: false,
  };
  for (const { spec, ok, data, truncated } of results) {
    if (!ok) payload.unavailable_sections.push(spec.key);
    if (truncated) payload.truncated_sections.push(spec.key);
    if (spec.single) {
      // A single-row section may come back as a one-element list from a fake/driver.
      const row = Array.isArray(data) ? data[0] : data;
      payload[spec.key] = pickExportRow(spec, row);
    } else {
      const rows = Array.isArray(data) ? data : [];
      payload[spec.key] = rows.map((row) => pickExportRow(spec, row)).filter((row): row is Row => row !== null);
    }
  }
  payload.truncated = payload.truncated_sections.length > 0;
  return payload;
}
