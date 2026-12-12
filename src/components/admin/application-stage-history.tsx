// ABCAC — who moved this application, and when.
//
// ── WHERE THE HISTORY COMES FROM, AND WHAT IT DOES NOT COVER ────────────────
// `admin_audit_log` really does hold this. src/components/admin
// /app-status-control.tsx inserts, after every status write:
//
//   { admin_id, action: "application_status", target_table: "applications",
//     target_id: <application id>, details: { status } }
//
// so each row names the admin, the application, the status it was moved to and
// (from the table's `created_at` default) when. That is enough for a history
// and no migration is needed for it.
//
// Three things it does NOT cover, all of which the empty-state copy in
// src/lib/application-stages.ts names out loud rather than leaving to the
// reader:
//
//   1. The member's own submission. `draft → submitted` is written by
//      src/app/(portal)/account/forms/actions.ts, which writes no audit row.
//      So EVERY application's history is missing its first move, and an
//      application nobody has touched since has no history at all.
//   2. A change whose audit insert failed. The insert sits in a try/catch
//      marked best-effort, so the status moves and the entry does not appear.
//   3. Anything from before that insert existed.
//
// ── AND THE RLS TRAP ────────────────────────────────────────────────────────
// Migration 064 deliberately gives `admin_audit_log` no SELECT policy for the
// limited-staff tier, and says so in its own comment. RLS does not raise an
// error; it filters rows. So for a staff viewer the audit read SUCCEEDS and
// returns zero rows — byte-for-byte what an application with no history looks
// like to an admin. `viewerCanReadAudit` is therefore a required input, and
// `false` (or unknown) switches the empty state from "no entry is recorded" to
// "not readable with your access". Without it this panel would tell the one
// tier that cannot see the log that the log is empty.
//
// Plain function, no hooks: see the note in application-stage-trail.tsx.

import { auditActorLabel, type AuditProfile } from "@/lib/audit-log";
import { formatDateTimeWithYear } from "@/lib/format";
import {
  APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
  APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
  APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
  APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
  applicationStageLabel,
} from "@/lib/application-stages";

/** One `admin_audit_log` row, as far as this panel is concerned. */
export interface ApplicationStatusAuditEntry {
  id: string;
  admin_id?: string | null;
  actor_type?: string | null;
  created_at?: string | null;
  details?: Record<string, unknown> | null;
  profiles?: AuditProfile | AuditProfile[] | null;
}

/** The status an entry records a move TO, or null when the row did not say. */
export function entryStatus(entry: ApplicationStatusAuditEntry): string | null {
  const raw = entry.details?.status;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/**
 * How one entry reads: "Under Review" where the recorded status is a stage,
 * the raw value where it is not, and an explicit refusal where the row carries
 * no status at all.
 *
 * The last case is why this is a function and not an interpolation. A row whose
 * `details` lost its `status` key must not be rendered as a move to the first
 * stage, which is what `applicationStageLabel(null)`-with-a-fallback would do.
 */
export function entryStatusLabel(entry: ApplicationStatusAuditEntry): string {
  const status = entryStatus(entry);
  if (!status) return "status not recorded in this entry";
  return applicationStageLabel(status) ?? status.replace(/_/g, " ");
}

/**
 * The history panel.
 *
 * `readFailed` and `viewerCanReadAudit` are the two bits that decide what an
 * empty `entries` means, and neither can be worked out from `entries` itself —
 * a failed read, a hidden read and a genuinely empty log all arrive as `[]`.
 */
export function ApplicationStageHistory({
  entries,
  readFailed = false,
  viewerCanReadAudit,
  historyIncomplete = false,
}: {
  entries: ApplicationStatusAuditEntry[];
  readFailed?: boolean;
  /**
   * Whether this viewer's access can read `admin_audit_log` at all. `false`
   * when the viewer is limited staff, and `false` when the viewer's role could
   * not be determined — an unknown role must not be treated as a reader, or an
   * empty list gets reported as an empty log to someone it is merely hidden
   * from.
   */
  viewerCanReadAudit: boolean;
  /**
   * The page's bounded history read reached its bound, so an application with
   * no entry here may have had its entries dropped by the window rather than
   * never have had any.
   */
  historyIncomplete?: boolean;
}) {
  if (readFailed) {
    return (
      <p className="text-[11px] leading-4 text-amber-800">
        {APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE}
      </p>
    );
  }

  if (entries.length === 0) {
    // Precedence, and why. "Hidden" first: it is a fact about this viewer's
    // access and holds whatever the data looks like. "Incomplete" next: the
    // window dropped entries, so no absence can be asserted. Only when the
    // viewer may read the log AND the whole window was read is an empty list
    // genuinely an empty log — and even then the sentence states the absence
    // without inferring that nobody moved the application.
    const note = !viewerCanReadAudit
      ? APPLICATION_HISTORY_HIDDEN_STAFF_NOTE
      : historyIncomplete
        ? APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE
        : APPLICATION_HISTORY_EMPTY_STAFF_NOTE;
    return <p className="text-[11px] leading-4 text-muted">{note}</p>;
  }

  return (
    <ol className="space-y-1">
      {entries.map((entry) => (
        <li key={entry.id} className="text-[11px] leading-4 text-muted">
          <span className="font-semibold text-ink">{entryStatusLabel(entry)}</span>
          {" — "}
          {auditActorLabel(entry)}
          {", "}
          {formatDateTimeWithYear(entry.created_at ?? null, "time not recorded")}
        </li>
      ))}
    </ol>
  );
}
