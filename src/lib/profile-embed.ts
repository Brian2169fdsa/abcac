// ABCAC — unambiguous `profiles` embeds for the admin queues.
//
// ── The failure this prevents ────────────────────────────────────────────────
// PostgREST resolves `select=*,profiles(first_name)` by looking for ONE foreign
// key between the two tables. When it finds two it refuses the whole query:
//
//   PGRST201 — "Could not embed because more than one relationship was found
//               for 'certifications' and 'profiles'"
//
// Not the embed: the WHOLE query. `data` comes back null, the page renders an
// empty table, and nothing in `tsc`, `next lint` or `next build` says a word.
// src/lib/audit-log.ts documents the same trap for admin_audit_log, which is
// why the audit screens were rendering blank.
//
// ── Why it keeps happening ──────────────────────────────────────────────────
// A table starts with one FK into profiles (`member_id`) and the embed is
// written bare and works. Later a migration adds a SECOND one — a reviewer, a
// revoker, a verifier — and every bare embed written against that table breaks
// retroactively, somewhere else in the codebase, with no edit to the query:
//
//   reciprocity_requests.reviewed_by            migration 017
//   certifications.revoked_by                   migration 062
//   testing_requests.azbbhe_verified_by
//                  + exam_result_recorded_by    migration 059
//   member_tasks.created_by                     migration 027
//   reminder_log.sent_by                        migration 028
//   automation_runs.resolved_by                 migration 031
//   content_items.approved_by                   migration 070
//
// So the hint is not optional defensiveness on these tables — it is the only
// form of the query that keeps working. The constants below name the foreign
// key explicitly. `profiles!<constraint>(...)` strips the hint from the
// response, so the embedded row still arrives under the `profiles` key and no
// call site needs to change shape.
//
// ── The constraint names ────────────────────────────────────────────────────
// Each `member_id` is declared inline with no CONSTRAINT name
// (`member_id UUID NOT NULL REFERENCES public.profiles(id) …`), so Postgres
// generated the default `<table>_<column>_fkey`. tests/admin-query-schema.test.ts
// re-derives every name here from supabase/migrations/ and fails if one stops
// matching, so a renamed table or column cannot leave a hint pointing at a
// constraint that does not exist.

/** The member columns the admin queues render in a "Member" cell. */
export const MEMBER_NAME_COLUMNS = "first_name,last_name,email";

/** Name only — for exports and tables with no contact column. */
export const MEMBER_NAME_ONLY_COLUMNS = "first_name,last_name";

/**
 * `certifications` → the credential holder.
 * REQUIRED since migration 062 added `revoked_by`.
 */
export const CERTIFICATION_MEMBER_EMBED =
  `profiles!certifications_member_id_fkey(${MEMBER_NAME_ONLY_COLUMNS})` as const;

/**
 * `reciprocity_requests` → the requesting member.
 * REQUIRED since migration 017 added `reviewed_by`.
 */
export const RECIPROCITY_MEMBER_EMBED =
  `profiles!reciprocity_requests_member_id_fkey(${MEMBER_NAME_COLUMNS})` as const;

/**
 * Every embed constant above, keyed by the table it is written against, so a
 * test can check each one names a real two-FK table and a real constraint.
 */
export const PROFILE_EMBEDS: Readonly<Record<string, string>> = {
  certifications: CERTIFICATION_MEMBER_EMBED,
  reciprocity_requests: RECIPROCITY_MEMBER_EMBED,
};
