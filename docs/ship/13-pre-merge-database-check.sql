-- ============================================================================
-- ABCAC — PRE-MERGE DATABASE CHECK  (read-only)
--
-- WHAT THIS IS
--   One question: does this database have everything the portal code on the
--   branch about to be merged needs? Paste the whole file into
--   Supabase → SQL Editor → New query → Run. It shows one table.
--
--   * The FIRST and the LAST row are the verdict (the same text twice, so it is
--     visible however the result is scrolled or cut off):
--         READY TO MERGE
--         NOT READY: run apply-046-068.sql
--         NOT READY: <n> thing(s) are missing that apply-046-068.sql does not add …
--   * Every other row is one thing the code needs, with status PRESENT or
--     MISSING. MISSING rows are listed first. The "if missing" column says what
--     fixes it; "detail" names exactly what is missing.
--   * Rows whose area starts with "advisory" never change the verdict.
--
-- SAFE AT ANY TIME
--   This file is a single SELECT. It creates, changes and deletes nothing, takes
--   no locks beyond those of an ordinary read, and reads only the system
--   catalogs (which tables, columns, rules exist) plus two counts: storage
--   buckets by name and the old reminder job by name. It reads no member data.
--   Run it before the apply script, after it, or both. It cannot fail because
--   something is missing: a missing object is a MISSING row, not an error.
--   If the editor asks you to confirm because it noticed words such as DELETE
--   or UPDATE: they only appear inside quoted text (names of permissions being
--   looked up). Nothing is deleted or updated.
--
-- WHERE THE LIST COMES FROM (for whoever maintains this)
--   Generated on 2026-12-11 from the code under src/ and two local databases
--   built from the migrations (docs/ship/07-migration-dry-run.md, "Runs of
--   2026-12-11"):
--   * tables / view: every name passed to supabase.from("…") in src/
--     (31 relations) and, for each, every column of that relation whose
--     name appears in a src/ file that names the relation (385 columns).
--     The number after a missing column is the migration that adds it.
--   * function: the rpc() calls the code makes (find_member_id_by_email, and
--     the two rate-limit functions from 067), plus the helper, guard and
--     notification functions the code relies on the database to run.
--   * rate limit (067): the server-only counter table and its two functions.
--     Until they exist the portal still works, but the request limits are
--     only counted per server; the apply script adds them.
--   * triggers, staff policies, unique indexes: those present, under the same
--     name, on BOTH local shapes (repo migrations 001→068, and the original
--     static-portal schema + 002→068). Member policies are checked by what
--     they allow, not by name, because the two shapes name them differently.
--   * storage: the three buckets src/ uploads to or reads from.
--   * "old rule gone": CHECK constraints of the original schema that refuse a
--     value the code writes (migrations 044, 045, 057, 059, 063).
--   If a migration after 068 adds something the code needs, add it here.
-- ============================================================================
WITH
need_col(tbl, col, mig) AS (VALUES
    ('admin_audit_log', 'action', 2), ('admin_audit_log', 'actor_type', 32), ('admin_audit_log', 'admin_id', 2), ('admin_audit_log', 'approved_by', 32),
    ('admin_audit_log', 'automation_run_id', 32), ('admin_audit_log', 'confidence', 32), ('admin_audit_log', 'created_at', 2), ('admin_audit_log', 'decision_tier', 32),
    ('admin_audit_log', 'details', 2), ('admin_audit_log', 'id', 2), ('admin_audit_log', 'model_version', 32), ('admin_audit_log', 'payload_after', 32),
    ('admin_audit_log', 'payload_before', 32), ('admin_audit_log', 'rule_version', 32), ('admin_audit_log', 'target_id', 2), ('admin_audit_log', 'target_table', 2),
    ('application_signer_requests', 'annotations', 37), ('application_signer_requests', 'application_id', 37), ('application_signer_requests', 'created_at', 37), ('application_signer_requests', 'expires_at', 37),
    ('application_signer_requests', 'form_key', 37), ('application_signer_requests', 'id', 37), ('application_signer_requests', 'invited_at', 37), ('application_signer_requests', 'member_id', 37),
    ('application_signer_requests', 'opened_at', 37), ('application_signer_requests', 'signature_name', 37), ('application_signer_requests', 'signed_at', 37), ('application_signer_requests', 'signer_email', 37),
    ('application_signer_requests', 'signer_name', 37), ('application_signer_requests', 'signer_role', 37), ('application_signer_requests', 'status', 37), ('application_signer_requests', 'token_hash', 37),
    ('application_signer_requests', 'updated_at', 37), ('applications', 'admin_notes', 0), ('applications', 'app_type', 0), ('applications', 'attested', 5),
    ('applications', 'attested_at', 5), ('applications', 'cert_type', 0), ('applications', 'est_completion', 0), ('applications', 'id', 0),
    ('applications', 'member_id', 0), ('applications', 'member_notes', 5), ('applications', 'reviewed_at', 0), ('applications', 'signature_name', 5),
    ('applications', 'status', 0), ('applications', 'submitted_at', 0), ('applications', 'testing_request_id', 51), ('automation_config', 'auto_threshold', 31),
    ('automation_config', 'enabled', 31), ('automation_config', 'notes', 31), ('automation_config', 'propose_threshold', 31), ('automation_config', 'updated_at', 31),
    ('automation_config', 'updated_by', 31), ('automation_config', 'workflow', 31), ('automation_global', 'id', 31), ('automation_global', 'paused', 31),
    ('automation_runs', 'anomaly_flags', 31), ('automation_runs', 'confidence', 31), ('automation_runs', 'created_at', 31), ('automation_runs', 'entity_id', 31),
    ('automation_runs', 'entity_type', 31), ('automation_runs', 'id', 31), ('automation_runs', 'member_id', 31), ('automation_runs', 'model_version', 31),
    ('automation_runs', 'resolved_at', 31), ('automation_runs', 'resolved_by', 31), ('automation_runs', 'rule_version', 31), ('automation_runs', 'staged_action', 31),
    ('automation_runs', 'status', 31), ('automation_runs', 'summary', 31), ('automation_runs', 'tier', 31), ('automation_runs', 'workflow', 31),
    ('cert_schedules', 'ceu_cultural_required', 16), ('cert_schedules', 'ceu_ethics_required', 16), ('cert_schedules', 'ceu_total_required', 16), ('cert_schedules', 'created_at', 16),
    ('cert_schedules', 'credential_type', 16), ('cert_schedules', 'grace_period_days', 16), ('cert_schedules', 'id', 16), ('cert_schedules', 'notes', 16),
    ('cert_schedules', 'renewal_cycle_months', 16), ('certifications', 'cert_number', 0), ('certifications', 'cert_type', 0), ('certifications', 'certificate_url', 24),
    ('certifications', 'created_at', 0), ('certifications', 'expiration_date', 0), ('certifications', 'ic_rc_level', 0), ('certifications', 'id', 0),
    ('certifications', 'issued_date', 0), ('certifications', 'member_id', 0), ('certifications', 'source_application_id', 49), ('certifications', 'status', 0),
    ('certifications', 'sync_enabled', 4), ('certifications', 'updated_at', 0), ('ceu_records', 'admin_notes', 0), ('ceu_records', 'category', 0),
    ('ceu_records', 'cert_id', 0), ('ceu_records', 'certificate_url', 0), ('ceu_records', 'completion_date', 0), ('ceu_records', 'course_name', 0),
    ('ceu_records', 'hours', 0), ('ceu_records', 'id', 0), ('ceu_records', 'member_id', 0), ('ceu_records', 'provider', 0),
    ('ceu_records', 'reviewed_at', 0), ('ceu_records', 'status', 0), ('ceu_records', 'submitted_at', 0), ('contact_messages', 'created_at', 4),
    ('contact_messages', 'email', 4), ('contact_messages', 'handled_at', 61), ('contact_messages', 'handled_by', 61), ('contact_messages', 'id', 4),
    ('contact_messages', 'message', 4), ('contact_messages', 'name', 4), ('contact_messages', 'phone', 4), ('directory_credentials', 'cert_number', 35),
    ('directory_credentials', 'cert_type', 35), ('directory_credentials', 'expiration_date', 35), ('directory_credentials', 'full_name', 35), ('directory_credentials', 'issued_date', 35),
    ('directory_credentials', 'last_name', 35), ('directory_credentials', 'status', 35), ('document_requests', 'created_at', 10), ('document_requests', 'document_type', 10),
    ('document_requests', 'fulfilled_at', 10), ('document_requests', 'id', 10), ('document_requests', 'member_id', 10), ('document_requests', 'note', 10),
    ('document_requests', 'status', 10), ('documents', 'admin_notes', 0), ('documents', 'document_type', 0), ('documents', 'file_name', 0),
    ('documents', 'file_path', 0), ('documents', 'file_size_kb', 0), ('documents', 'id', 0), ('documents', 'member_id', 0),
    ('documents', 'related_cert', 0), ('documents', 'reviewed_at', 0), ('documents', 'status', 0), ('documents', 'uploaded_at', 0),
    ('employment_records', 'created_at', 0), ('employment_records', 'employer_name', 0), ('employment_records', 'end_date', 0), ('employment_records', 'id', 0),
    ('employment_records', 'is_current', 0), ('employment_records', 'member_id', 0), ('employment_records', 'position_title', 0), ('employment_records', 'start_date', 0),
    ('invoices', 'amount_cents', 0), ('invoices', 'created_at', 0), ('invoices', 'description', 0), ('invoices', 'id', 0),
    ('invoices', 'invoice_number', 0), ('invoices', 'member_id', 0), ('invoices', 'paid_at', 0), ('invoices', 'refunded_cents', 57),
    ('invoices', 'status', 0), ('invoices', 'stripe_payment_intent', 0), ('legacy_members', 'cert_number', 42), ('legacy_members', 'cert_type', 42),
    ('legacy_members', 'claimed_at', 42), ('legacy_members', 'claimed_by', 42), ('legacy_members', 'email', 42), ('legacy_members', 'expiration_date', 42),
    ('legacy_members', 'first_name', 42), ('legacy_members', 'id', 42), ('legacy_members', 'import_batch', 42), ('legacy_members', 'invited_at', 42),
    ('legacy_members', 'last_name', 42), ('legacy_members', 'phone', 42), ('legacy_members', 'status', 43), ('member_tasks', 'completed_at', 27),
    ('member_tasks', 'created_at', 27), ('member_tasks', 'created_by', 27), ('member_tasks', 'detail', 27), ('member_tasks', 'due_date', 27),
    ('member_tasks', 'id', 27), ('member_tasks', 'member_id', 27), ('member_tasks', 'priority', 27), ('member_tasks', 'status', 27),
    ('member_tasks', 'title', 27), ('member_tasks', 'updated_at', 27), ('member_tasks', 'visible_to_member', 27), ('messages', 'body', 0),
    ('messages', 'created_at', 0), ('messages', 'from_name', 0), ('messages', 'id', 0), ('messages', 'is_read', 0),
    ('messages', 'member_id', 0), ('messages', 'sender_role', 14), ('messages', 'subject', 0), ('name_change_requests', 'admin_notes', 0),
    ('name_change_requests', 'current_name', 0), ('name_change_requests', 'doc_path', 0), ('name_change_requests', 'id', 0), ('name_change_requests', 'member_id', 0),
    ('name_change_requests', 'new_name', 0), ('name_change_requests', 'reason', 0), ('name_change_requests', 'reviewed_at', 0), ('name_change_requests', 'status', 0),
    ('name_change_requests', 'submitted_at', 0), ('notification_preferences', 'abcac_announcements', 0), ('notification_preferences', 'ceu_deadline_alerts', 0), ('notification_preferences', 'icrc_updates', 0),
    ('notification_preferences', 'id', 0), ('notification_preferences', 'member_id', 0), ('notification_preferences', 'renewal_reminders', 0), ('notification_preferences', 'updated_at', 0),
    ('notifications', 'body', 34), ('notifications', 'category', 34), ('notifications', 'created_at', 34), ('notifications', 'id', 34),
    ('notifications', 'link', 34), ('notifications', 'member_id', 34), ('notifications', 'read_at', 34), ('notifications', 'title', 34),
    ('other_certifications', 'created_at', 0), ('other_certifications', 'credential_number', 0), ('other_certifications', 'credential_title', 0), ('other_certifications', 'doc_path', 14),
    ('other_certifications', 'expiration_date', 0), ('other_certifications', 'id', 0), ('other_certifications', 'issued_date', 0), ('other_certifications', 'issuing_board', 0),
    ('other_certifications', 'member_id', 0), ('payment_submissions', 'amount_cents', 39), ('payment_submissions', 'created_at', 39), ('payment_submissions', 'credential_level', 39),
    ('payment_submissions', 'currency', 39), ('payment_submissions', 'exam_mode', 39), ('payment_submissions', 'form_payload', 39), ('payment_submissions', 'form_type', 39),
    ('payment_submissions', 'id', 39), ('payment_submissions', 'linked_record_id', 39), ('payment_submissions', 'linked_record_type', 39), ('payment_submissions', 'member_id', 39),
    ('payment_submissions', 'notes', 39), ('payment_submissions', 'paid_at', 39), ('payment_submissions', 'payer_email', 39), ('payment_submissions', 'payer_first_name', 39),
    ('payment_submissions', 'payer_last_name', 39), ('payment_submissions', 'payer_phone', 39), ('payment_submissions', 'product_name', 39), ('payment_submissions', 'product_slug', 39),
    ('payment_submissions', 'reference_number', 39), ('payment_submissions', 'status', 39), ('payment_submissions', 'stripe_session_id', 39), ('payment_submissions', 'updated_at', 39),
    ('payments', 'amount_cents', 4), ('payments', 'application_id', 4), ('payments', 'created_at', 4), ('payments', 'credential_level', 4),
    ('payments', 'currency', 4), ('payments', 'exam_mode', 4), ('payments', 'id', 4), ('payments', 'member_id', 4),
    ('payments', 'mode', 4), ('payments', 'payment_submission_id', 39), ('payments', 'product_name', 4), ('payments', 'refunded_cents', 57),
    ('payments', 'slug', 4), ('payments', 'status', 4), ('payments', 'stripe_event_id', 4), ('payments', 'stripe_session_id', 4),
    ('profiles', 'account_review_notes', 7), ('profiles', 'account_reviewed_at', 7), ('profiles', 'account_status', 7), ('profiles', 'account_submitted_at', 7),
    ('profiles', 'address_line1', 0), ('profiles', 'cert_status', 0), ('profiles', 'city', 0), ('profiles', 'created_at', 0),
    ('profiles', 'date_of_birth', 0), ('profiles', 'directory_opt_out', 35), ('profiles', 'email', 0), ('profiles', 'first_name', 0),
    ('profiles', 'id', 0), ('profiles', 'last_name', 0), ('profiles', 'middle_name', 0), ('profiles', 'phone', 0),
    ('profiles', 'portal_role', 0), ('profiles', 'ssn_last4', 0), ('profiles', 'state', 0), ('profiles', 'stripe_customer_id', 11),
    ('profiles', 'submitted_cert_numbers', 21), ('profiles', 'updated_at', 0), ('profiles', 'zip_code', 0), ('reciprocity_requests', 'admin_notes', 17),
    ('reciprocity_requests', 'credential', 0), ('reciprocity_requests', 'decided_at', 17), ('reciprocity_requests', 'destination', 0), ('reciprocity_requests', 'destination_board_email', 17),
    ('reciprocity_requests', 'direction', 0), ('reciprocity_requests', 'fee_cents', 17), ('reciprocity_requests', 'id', 0), ('reciprocity_requests', 'member_id', 0),
    ('reciprocity_requests', 'origin_board', 17), ('reciprocity_requests', 'origin_board_email', 17), ('reciprocity_requests', 'payment_status', 17), ('reciprocity_requests', 'reason', 0),
    ('reciprocity_requests', 'reviewed_at', 0), ('reciprocity_requests', 'reviewed_by', 17), ('reciprocity_requests', 'status', 0), ('reciprocity_requests', 'stripe_session_id', 17),
    ('reciprocity_requests', 'submitted_at', 0), ('reminder_log', 'channel', 28), ('reminder_log', 'dedupe_key', 28), ('reminder_log', 'detail', 28),
    ('reminder_log', 'id', 28), ('reminder_log', 'member_id', 28), ('reminder_log', 'reminder_type', 28), ('reminder_log', 'sent_by', 28),
    ('supervision_authorizations', 'admin_notes', 30), ('supervision_authorizations', 'authorization_type', 30), ('supervision_authorizations', 'created_at', 30), ('supervision_authorizations', 'detail', 30),
    ('supervision_authorizations', 'end_date', 30), ('supervision_authorizations', 'id', 30), ('supervision_authorizations', 'member_id', 30), ('supervision_authorizations', 'start_date', 30),
    ('supervision_authorizations', 'status', 30), ('supervision_authorizations', 'updated_at', 30), ('supervision_records', 'created_at', 0), ('supervision_records', 'end_date', 0),
    ('supervision_records', 'id', 0), ('supervision_records', 'start_date', 0), ('supervision_records', 'status', 0), ('supervision_records', 'supervisee_credential', 0),
    ('supervision_records', 'supervisee_member_id', 23), ('supervision_records', 'supervisee_name', 0), ('supervision_records', 'supervisor_id', 0), ('testing_requests', 'accommodations_detail', 40),
    ('testing_requests', 'accommodations_requested', 38), ('testing_requests', 'admin_notes', 38), ('testing_requests', 'azbbhe_approved', 38), ('testing_requests', 'created_at', 38),
    ('testing_requests', 'credential_level', 38), ('testing_requests', 'exam_code', 38), ('testing_requests', 'id', 38), ('testing_requests', 'member_id', 38),
    ('testing_requests', 'paid_at', 38), ('testing_requests', 'paying_for_other', 38), ('testing_requests', 'payment_status', 38), ('testing_requests', 'preregistered_at', 38),
    ('testing_requests', 'purchaser_address', 38), ('testing_requests', 'purchaser_date_of_birth', 38), ('testing_requests', 'purchaser_email', 38), ('testing_requests', 'purchaser_first_name', 38),
    ('testing_requests', 'purchaser_last_name', 38), ('testing_requests', 'purchaser_phone', 38), ('testing_requests', 'seeks_abcac_credential', 38), ('testing_requests', 'smt_candidate_id', 38),
    ('testing_requests', 'smt_notes', 38), ('testing_requests', 'status', 38), ('testing_requests', 'stripe_session_id', 38), ('testing_requests', 'submitted_at', 38),
    ('testing_requests', 'supporting_documents', 38), ('testing_requests', 'tester_address', 38), ('testing_requests', 'tester_date_of_birth', 38), ('testing_requests', 'tester_email', 38),
    ('testing_requests', 'tester_first_name', 38), ('testing_requests', 'tester_last_name', 38), ('testing_requests', 'testing_location', 38), ('testing_requests', 'testing_mode', 38),
    ('testing_requests', 'updated_at', 38), ('verification_requests', 'admin_notes', 59), ('verification_requests', 'cert_id', 0), ('verification_requests', 'completed_at', 0),
    ('verification_requests', 'id', 0), ('verification_requests', 'letter_path', 50), ('verification_requests', 'member_id', 0), ('verification_requests', 'notes', 0),
    ('verification_requests', 'organization', 15), ('verification_requests', 'purpose', 0), ('verification_requests', 'recipient_email', 0), ('verification_requests', 'recipient_name', 0),
    ('verification_requests', 'requester_email', 15), ('verification_requests', 'requester_name', 15), ('verification_requests', 'source', 15), ('verification_requests', 'status', 0),
    ('verification_requests', 'subject_cert_number', 15), ('verification_requests', 'subject_name', 15), ('verification_requests', 'submitted_at', 0), ('verification_requests', 'verification_result', 15),
    ('verification_requests', 'verified_at', 15)
),
need_trigger(rel, trg, in_bundle) AS (VALUES
    ('auth.users', 'on_auth_user_created', false), ('public.application_signer_requests', 'trg_notify_signer_signed', true),
    ('public.applications', 'tr_guard_application_write', false), ('public.applications', 'trg_notify_application_status', true),
    ('public.certifications', 'trg_notify_certification_issued', true), ('public.ceu_records', 'tr_guard_ceu_delete', true),
    ('public.ceu_records', 'tr_guard_ceu_write', true), ('public.ceu_records', 'trg_notify_ceu_status', true),
    ('public.document_requests', 'trg_notify_document_request', false), ('public.documents', 'tr_guard_document_delete', true),
    ('public.documents', 'tr_guard_document_write', true), ('public.documents', 'trg_notify_document_status', true),
    ('public.invoices', 'tr_set_invoice_number', true), ('public.invoices', 'trg_notify_invoice', false),
    ('public.member_tasks', 'trg_notify_member_task', false), ('public.messages', 'tr_guard_message_insert', false),
    ('public.messages', 'tr_guard_message_update', false), ('public.messages', 'trg_notify_message', false),
    ('public.name_change_requests', 'tr_guard_name_change_write', false), ('public.name_change_requests', 'trg_notify_name_change_status', true),
    ('public.profiles', 'tr_guard_profile_update', false), ('public.profiles', 'trg_notify_account_status', true),
    ('public.reciprocity_requests', 'tr_guard_reciprocity_write', false), ('public.reciprocity_requests', 'trg_notify_reciprocity_status', true),
    ('public.supervision_records', 'tr_guard_supervision_write', false), ('public.verification_requests', 'tr_guard_verification_write', false),
    ('public.verification_requests', 'trg_notify_verification_status', true)
),
need_fn(sig, in_bundle) AS (VALUES
    ('public.create_notification(uuid,text,text,text,text)', false), ('public.find_member_id_by_email(text)', false), ('public.guard_application_write()', false),
    ('public.guard_ceu_delete()', true), ('public.guard_ceu_write()', true), ('public.guard_document_delete()', true),
    ('public.guard_document_write()', true), ('public.guard_message_insert()', false), ('public.guard_message_update()', false),
    ('public.guard_name_change_write()', false), ('public.guard_profile_update()', false), ('public.guard_reciprocity_write()', false),
    ('public.guard_supervision_write()', false), ('public.guard_verification_write()', false), ('public.handle_new_user()', false),
    ('public.is_admin()', false), ('public.is_superadmin()', false), ('public.notify_on_account_status()', true),
    ('public.notify_on_application_status()', true), ('public.notify_on_certification_issued()', true), ('public.notify_on_ceu_status()', true),
    ('public.notify_on_document_request()', false), ('public.notify_on_document_status()', true), ('public.notify_on_invoice()', false),
    ('public.notify_on_member_task()', false), ('public.notify_on_message()', false), ('public.notify_on_name_change_status()', true),
    ('public.notify_on_reciprocity_status()', true), ('public.notify_on_signer_signed()', true), ('public.notify_on_verification_status()', true),
    ('public.set_invoice_number()', true)
),
need_policy(rel, pol, cmd, in_bundle) AS (VALUES
    ('public.admin_audit_log', 'admin_audit_rw', 'ALL', false), ('public.application_signer_requests', 'admins_manage_signer_requests', 'ALL', false),
    ('public.applications', 'admin_all_applications', 'ALL', false), ('public.automation_config', 'admin_all_automation_config', 'ALL', false),
    ('public.automation_global', 'admin_read_automation_global', 'SELECT', false), ('public.automation_global', 'superadmin_write_automation_global', 'ALL', false),
    ('public.automation_runs', 'admin_all_automation_runs', 'ALL', false), ('public.cert_schedules', 'admin_all_cert_schedules', 'ALL', false),
    ('public.certifications', 'admin_all_certs', 'ALL', false), ('public.ceu_records', 'admin_all_ceu', 'ALL', false),
    ('public.contact_messages', 'admin_read_contact', 'SELECT', false), ('public.contact_messages', 'admin_update_contact', 'UPDATE', true),
    ('public.document_requests', 'admin_all_docreq', 'ALL', false), ('public.documents', 'admin_all_docs', 'ALL', false),
    ('public.employment_records', 'admin_all_employment', 'ALL', false), ('public.invoices', 'admin_all_invoices', 'ALL', false),
    ('public.legacy_members', 'admin_all_legacy_members', 'ALL', false), ('public.member_tasks', 'admin_all_member_tasks', 'ALL', false),
    ('public.messages', 'admin_all_messages', 'ALL', false), ('public.name_change_requests', 'admin_all_name_change', 'ALL', false),
    ('public.notification_preferences', 'admin_all_prefs', 'ALL', false), ('public.notifications', 'admin_all_notifications', 'ALL', false),
    ('public.other_certifications', 'admin_all_other_certs', 'ALL', false), ('public.payment_submissions', 'admin_all_payment_submissions', 'ALL', false),
    ('public.payments', 'admin_all_payments', 'ALL', false), ('public.profiles', 'admin_all_profiles', 'ALL', false),
    ('public.reciprocity_requests', 'admin_all_reciprocity', 'ALL', false), ('public.reminder_log', 'admin_read_reminder_log', 'SELECT', false),
    ('public.supervision_authorizations', 'admin_all_supervision_auth', 'ALL', false), ('public.supervision_records', 'admin_all_supervision', 'ALL', false),
    ('public.testing_requests', 'admin_all_testing_requests', 'ALL', false), ('public.verification_requests', 'admin_all_verifications', 'ALL', false),
    ('storage.objects', 'admin_read_all_storage', 'SELECT', false), ('storage.objects', 'admin_update_member_documents', 'UPDATE', false),
    ('storage.objects', 'admin_upload_member_documents', 'INSERT', false)
),
-- what a signed-in member must be able to do to their OWN rows (any policy name)
need_member(tbl, cmd) AS (VALUES
    ('application_signer_requests', 'SELECT'), ('applications', 'SELECT'), ('cert_schedules', 'SELECT'), ('certifications', 'SELECT'), ('ceu_records', 'SELECT'),
    ('ceu_records', 'INSERT'), ('ceu_records', 'UPDATE'), ('ceu_records', 'DELETE'), ('document_requests', 'SELECT'), ('document_requests', 'UPDATE'),
    ('documents', 'SELECT'), ('documents', 'INSERT'), ('documents', 'UPDATE'), ('documents', 'DELETE'), ('employment_records', 'SELECT'),
    ('employment_records', 'INSERT'), ('employment_records', 'UPDATE'), ('employment_records', 'DELETE'), ('invoices', 'SELECT'), ('member_tasks', 'SELECT'),
    ('messages', 'SELECT'), ('messages', 'INSERT'), ('messages', 'UPDATE'), ('name_change_requests', 'SELECT'), ('name_change_requests', 'INSERT'),
    ('notification_preferences', 'SELECT'), ('notification_preferences', 'INSERT'), ('notification_preferences', 'UPDATE'), ('notifications', 'SELECT'), ('notifications', 'UPDATE'),
    ('other_certifications', 'SELECT'), ('other_certifications', 'INSERT'), ('other_certifications', 'UPDATE'), ('other_certifications', 'DELETE'), ('payment_submissions', 'SELECT'),
    ('payments', 'SELECT'), ('profiles', 'SELECT'), ('profiles', 'UPDATE'), ('reciprocity_requests', 'SELECT'), ('reciprocity_requests', 'INSERT'),
    ('supervision_authorizations', 'SELECT'), ('supervision_records', 'SELECT'), ('supervision_records', 'INSERT'), ('supervision_records', 'UPDATE'), ('supervision_records', 'DELETE'),
    ('testing_requests', 'SELECT'), ('verification_requests', 'SELECT'), ('verification_requests', 'INSERT')
),
need_uidx(tbl, cols) AS (VALUES
    ('application_signer_requests', 'token_hash'), ('cert_schedules', 'credential_type'), ('certifications', 'cert_type,cert_number'), ('invoices', 'invoice_number'),
    ('notification_preferences', 'member_id'), ('payments', 'stripe_event_id'), ('profiles', 'email'), ('reminder_log', 'dedupe_key')
),
need_bucket(id) AS (VALUES ('member-documents'), ('ceu-certificates'), ('name-change-docs')),
-- tables the apply script alters, or creates triggers / policies on
bundle_tables(tbl) AS (VALUES
    ('certifications'), ('verification_requests'), ('applications'), ('member_tasks'), ('ceu_records'),
    ('documents'), ('invoices'), ('payments'), ('profiles'), ('contact_messages'), ('supervision_records'),
    ('name_change_requests'), ('reciprocity_requests'), ('application_signer_requests'), ('automation_runs')
),
pol AS (
  SELECT schemaname, tablename, policyname, cmd,
         COALESCE(qual, '') || ' ' || COALESCE(with_check, '') AS expr,
         (COALESCE(qual, '') || ' ' || COALESCE(with_check, '')) ~ 'is_admin|is_superadmin' AS staff
  FROM pg_policies
  WHERE schemaname IN ('public', 'storage')
),
rel AS (
  SELECT n.tbl,
         to_regclass('public.' || n.tbl) IS NOT NULL AS there,
         (SELECT c.relkind FROM pg_class c WHERE c.oid = to_regclass('public.' || n.tbl)) AS relkind,
         min(n.mig) AS made_by,
         count(*) AS wanted,
         count(a.attname) AS found,
         string_agg(CASE WHEN a.attname IS NULL
                         THEN n.col || CASE WHEN n.mig = 0 THEN ' (original schema)' ELSE ' (' || lpad(n.mig::text, 3, '0') || ')' END
                    END, ', ' ORDER BY n.mig, n.col) AS missing,
         COALESCE(min(CASE WHEN a.attname IS NULL THEN n.mig END), 999) AS oldest_missing
  FROM need_col n
  LEFT JOIN pg_attribute a
         ON a.attrelid = to_regclass('public.' || n.tbl) AND a.attname = n.col AND a.attnum > 0 AND NOT a.attisdropped
  GROUP BY n.tbl
),
fn AS (
  SELECT n.sig, n.in_bundle, to_regprocedure(n.sig) AS oid FROM need_fn n
),
trg AS (
  SELECT n.rel, n.trg, n.in_bundle,
         EXISTS (SELECT 1 FROM pg_trigger t
                 WHERE t.tgrelid = to_regclass(n.rel) AND t.tgname = n.trg AND NOT t.tgisinternal AND t.tgenabled <> 'D') AS there
  FROM need_trigger n
),
bucket AS (
  SELECT b.id,
         CASE WHEN to_regclass('storage.buckets') IS NULL THEN false
              ELSE (xpath('/row/n/text()', query_to_xml(
                     'SELECT count(*) AS n FROM storage.buckets WHERE id = ' || quote_literal(b.id), false, true, '')))[1]::text::int = 1
         END AS there,
         CASE WHEN to_regclass('storage.buckets') IS NULL THEN false
              ELSE (xpath('/row/n/text()', query_to_xml(
                     'SELECT count(*) AS n FROM storage.buckets WHERE id = ' || quote_literal(b.id) ||
                     ' AND file_size_limit = 10485760 AND allowed_mime_types = ARRAY[''application/pdf'',''image/jpeg'',''image/png'']',
                     false, true, '')))[1]::text::int = 1
         END AS limited
  FROM need_bucket b
),
-- sort: lower = earlier.  fix: 'apply' = added by apply-046-068.sql, 'other' = not added by it, 'advisory' = never blocks.
items(sort, area, item, ok, fix, detail) AS (
  -- ── tables and the view ────────────────────────────────────────────────────
  SELECT 100,
         CASE WHEN r.tbl = 'directory_credentials' THEN 'view' ELSE 'table' END,
         'public.' || r.tbl || ' with the ' || r.wanted || ' column(s) the code reads or writes',
         r.there AND r.found = r.wanted,
         CASE WHEN r.there AND r.oldest_missing >= 46 THEN 'apply' ELSE 'other' END,
         CASE WHEN NOT r.there THEN 'does not exist (created by migration ' ||
                                    CASE WHEN r.made_by = 0 THEN 'the original schema' ELSE lpad(r.made_by::text, 3, '0') END || ')'
              WHEN r.found < r.wanted THEN 'missing column(s): ' || r.missing END
  FROM rel r
  UNION ALL
  SELECT 110, 'view', 'public directory lists approved accounts only (062)',
         COALESCE(pg_get_viewdef(to_regclass('public.directory_credentials')) LIKE '%account_status = ''approved''%', false),
         CASE WHEN to_regclass('public.directory_credentials') IS NULL THEN 'other' ELSE 'apply' END,
         'a deactivated, rejected or pending account would show as an active counselor on /directory and /verify'
  UNION ALL
  SELECT 111, 'view', 'public directory is readable by visitors (anon) and signed-in users, and not writable',
         COALESCE(has_table_privilege('anon', to_regclass('public.directory_credentials'), 'SELECT')
              AND has_table_privilege('authenticated', to_regclass('public.directory_credentials'), 'SELECT')
              AND NOT has_table_privilege('anon', to_regclass('public.directory_credentials'), 'INSERT')
              AND NOT has_table_privilege('anon', to_regclass('public.directory_credentials'), 'UPDATE')
              AND NOT has_table_privilege('anon', to_regclass('public.directory_credentials'), 'DELETE'), false),
         CASE WHEN to_regclass('public.directory_credentials') IS NULL THEN 'other' ELSE 'apply' END,
         'grants on public.directory_credentials are not SELECT-only for anon / authenticated'
  -- ── functions ──────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 200, 'function', 'rpc find_member_id_by_email(text), callable by signed-in users (supervision forms)',
         COALESCE(has_function_privilege('authenticated', to_regprocedure('public.find_member_id_by_email(text)'), 'EXECUTE'), false),
         'other', 'function missing or not executable by role authenticated (migration 023)'
  UNION ALL
  SELECT 201, 'function', count(*) || ' helper / guard / notification functions from migrations before 046',
         bool_and(f.oid IS NOT NULL), 'other',
         'missing: ' || string_agg(CASE WHEN f.oid IS NULL THEN f.sig END, ', ' ORDER BY f.sig)
  FROM fn f WHERE NOT f.in_bundle
  UNION ALL
  SELECT 202, 'function', count(*) || ' guard / notification / invoice-number functions from 046-066',
         bool_and(f.oid IS NOT NULL), 'apply',
         'missing: ' || string_agg(CASE WHEN f.oid IS NULL THEN f.sig END, ', ' ORDER BY f.sig)
  FROM fn f WHERE f.in_bundle
  UNION ALL
  SELECT 210, 'guard', 'a reviewed CEU record or document can no longer be edited by the member (053)',
         (SELECT count(*) FROM pg_proc p
          WHERE p.oid IN (to_regprocedure('public.guard_ceu_write()'), to_regprocedure('public.guard_document_write()'))
            AND p.prosrc LIKE '%can no longer be changed%') = 2,
         'apply', 'guard_ceu_write / guard_document_write are missing or are an older version'
  UNION ALL
  SELECT 211, 'guard', 'deleting a user account cleans up reviewed CEU records / documents; a member still cannot delete them (066)',
         (SELECT count(*) FROM pg_proc p
          WHERE p.oid IN (to_regprocedure('public.guard_ceu_delete()'), to_regprocedure('public.guard_document_delete()'))
            AND p.prosrc LIKE '%pg_trigger_depth() > 1%AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id)%'
            AND p.prosrc LIKE '%can no longer be deleted%') = 2,
         'apply', 'guard_ceu_delete / guard_document_delete are missing or are the 053 version ("Database error deleting user")'
  UNION ALL
  SELECT 212, 'guard', 'members cannot write the staff note or the letter path of a verification request (059, 061)',
         COALESCE((SELECT p.prosrc LIKE '%NEW.admin_notes%:= OLD.admin_notes%' AND p.prosrc LIKE '%NEW.letter_path%:= OLD.letter_path%'
                   FROM pg_proc p WHERE p.oid = to_regprocedure('public.guard_verification_write()')), false),
         'apply', 'guard_verification_write is missing or is an older version'
  UNION ALL
  SELECT 213, 'guard', 'a deactivated account cannot put itself back in the approval queue (060)',
         COALESCE((SELECT p.prosrc LIKE '%OLD.account_status = ''deactivated''%'
                   FROM pg_proc p WHERE p.oid = to_regprocedure('public.guard_profile_update()')), false),
         'apply', 'guard_profile_update is missing or is the 036 version'
  UNION ALL
  SELECT 214, 'guard', 'a member-filed reciprocity request starts pending, with its fee state set by the database (063, 065)',
         COALESCE((SELECT p.prosrc LIKE '%NEW.status        := ''pending'';%'
                      AND p.prosrc LIKE '%IF NEW.direction = ''out_of_az'' THEN%NEW.payment_status := ''unpaid'';%NEW.fee_cents      := 15000;%ELSE%NEW.payment_status := ''none'';%NEW.fee_cents      := 0;%NEW.stripe_session_id := NULL;%'
                      AND p.prosrc NOT LIKE '%IF NEW.payment_status = ''paid'' THEN%'
                   FROM pg_proc p WHERE p.oid = to_regprocedure('public.guard_reciprocity_write()')), false),
         'apply', 'guard_reciprocity_write is missing or is an older version'
  UNION ALL
  SELECT 215, 'guard', 'a member cannot change or delete the packet of an application they have submitted, delete a draft''s packet, or repoint a document at another file (068)',
         (SELECT count(*) FROM pg_proc p
          WHERE p.oid IN (to_regprocedure('public.guard_document_write()'), to_regprocedure('public.guard_document_delete()'))
            AND p.prosecdef
            AND p.prosrc LIKE '%a.status IS DISTINCT FROM ''draft''%'
            AND p.prosrc LIKE '%position(v_path IN a.member_notes) > 0%'
            AND p.prosrc LIKE '%part of an application packet you have submitted%'
            AND (p.prosrc LIKE '%NEW.file_path    := OLD.file_path;%' OR p.prosrc LIKE '%paper packet for one of your draft applications%')) = 2,
         'apply', 'guard_document_write / guard_document_delete are missing or are the 053 / 066 version (a submitted packet can still be changed through the API)'
  -- ── rate limiting (067) ────────────────────────────────────────────────────
  UNION ALL
  SELECT 220, 'rate limit', 'server-only table public.rate_limit_hits: row-level security on, no policy, no access for visitors or members (067)',
         COALESCE((SELECT c.relrowsecurity
                      AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                      AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   FROM pg_class c WHERE c.oid = to_regclass('public.rate_limit_hits')), false)
           AND NOT EXISTS (SELECT 1 FROM pol p WHERE p.schemaname = 'public' AND p.tablename = 'rate_limit_hits'),
         'apply',
         CASE WHEN to_regclass('public.rate_limit_hits') IS NULL
              THEN 'table does not exist - the portal works, but request limits are only counted per server'
              ELSE 'table exists but is not server-only (row-level security off, a policy exists, or anon / authenticated hold a privilege on it)' END
  UNION ALL
  SELECT 221, 'rate limit', 'rpc rate_limit_hit(text, text, integer) and rate_limit_purge(), runnable by the server (service_role) only (067)',
         (SELECT count(*) FROM pg_proc p
          WHERE p.oid IN (to_regprocedure('public.rate_limit_hit(text,text,integer)'), to_regprocedure('public.rate_limit_purge()'))
            AND p.prosecdef
            AND has_function_privilege('service_role', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) = 2,
         'apply', 'a function is missing, not SECURITY DEFINER, not executable by service_role, or executable by anon / authenticated'
  -- ── triggers ───────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 300, 'trigger', count(*) || ' signup / guard / notification triggers from migrations before 046, enabled',
         bool_and(t.there), 'other',
         'missing or disabled: ' || string_agg(CASE WHEN NOT t.there THEN t.rel || '.' || t.trg END, ', ' ORDER BY t.rel, t.trg)
  FROM trg t WHERE NOT t.in_bundle
  UNION ALL
  SELECT 301, 'trigger', count(*) || ' guard / decision-notification / invoice-number triggers from 046-066, enabled',
         bool_and(t.there), 'apply',
         'missing or disabled: ' || string_agg(CASE WHEN NOT t.there THEN t.rel || '.' || t.trg END, ', ' ORDER BY t.rel, t.trg)
  FROM trg t WHERE t.in_bundle
  -- ── policies ───────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 400, 'policy', 'row-level security is ON for every table the code uses',
         count(*) FILTER (WHERE c.relkind = 'r' AND NOT c.relrowsecurity) = 0, 'other',
         'RLS is OFF on: ' || string_agg(CASE WHEN c.relkind = 'r' AND NOT c.relrowsecurity THEN c.relname::text END, ', ' ORDER BY c.relname)
  FROM rel r JOIN pg_class c ON c.oid = to_regclass('public.' || r.tbl)
  UNION ALL
  SELECT 401, 'policy', count(*) || ' staff policies from migrations before 046',
         bool_and(x.there), 'other',
         'missing: ' || string_agg(CASE WHEN NOT x.there THEN x.rel || ' "' || x.pol || '" (' || x.cmd || ')' END, ', ' ORDER BY x.rel, x.pol)
  FROM (SELECT n.*, EXISTS (SELECT 1 FROM pol p WHERE p.schemaname || '.' || p.tablename = n.rel
                                                  AND p.policyname = n.pol AND p.cmd = n.cmd) AS there
        FROM need_policy n) x
  WHERE NOT x.in_bundle
  UNION ALL
  SELECT 402, 'policy', 'staff can mark a contact-form message handled (061: policy admin_update_contact)',
         bool_and(x.there), 'apply',
         'missing: ' || string_agg(CASE WHEN NOT x.there THEN x.rel || ' "' || x.pol || '" (' || x.cmd || ')' END, ', ' ORDER BY x.rel, x.pol)
  FROM (SELECT n.*, EXISTS (SELECT 1 FROM pol p WHERE p.schemaname || '.' || p.tablename = n.rel
                                                  AND p.policyname = n.pol AND p.cmd = n.cmd) AS there
        FROM need_policy n) x
  WHERE x.in_bundle
  UNION ALL
  SELECT 403, 'policy', 'members can reach their own rows: ' || count(*) || ' table / action pairs (any policy name)',
         bool_and(x.there), 'other',
         'no member policy allows: ' || string_agg(CASE WHEN NOT x.there THEN x.cmd || ' on ' || x.tbl END, ', ' ORDER BY x.tbl, x.cmd)
  FROM (SELECT n.*, EXISTS (SELECT 1 FROM pol p WHERE p.schemaname = 'public' AND p.tablename = n.tbl
                                                  AND p.cmd IN (n.cmd, 'ALL') AND NOT p.staff) AS there
        FROM need_member n) x
  UNION ALL
  SELECT 404, 'policy', 'members can only READ their applications and credentials, and only read + update their profile (058)',
         count(*) = 0, 'apply',
         'member policy still allows more: ' || string_agg(p.tablename || ' "' || p.policyname || '" (' || p.cmd || ')', ', ' ORDER BY p.tablename, p.policyname)
  FROM pol p
  WHERE p.schemaname = 'public' AND NOT p.staff
    AND ((p.tablename IN ('applications', 'certifications') AND p.cmd <> 'SELECT')
      OR (p.tablename = 'profiles' AND p.cmd NOT IN ('SELECT', 'UPDATE')))
  UNION ALL
  SELECT 405, 'policy', 'members can file and read, but not change or delete, verification / name-change / reciprocity requests (063)',
         count(*) = 0, 'apply',
         'member policy still allows more: ' || string_agg(p.tablename || ' "' || p.policyname || '" (' || p.cmd || ')', ', ' ORDER BY p.tablename, p.policyname)
  FROM pol p
  WHERE p.schemaname = 'public' AND NOT p.staff
    AND p.tablename IN ('verification_requests', 'name_change_requests', 'reciprocity_requests')
    AND p.cmd NOT IN ('SELECT', 'INSERT')
  -- ── storage ────────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 500, 'storage', 'bucket ' || b.id || ' exists', b.there, 'other', 'bucket not found in storage.buckets (create it under Storage)'
  FROM bucket b
  UNION ALL
  SELECT 501, 'storage', 'the three upload buckets are limited to 10 MB and PDF / JPG / PNG (054)',
         bool_and(b.limited), CASE WHEN bool_and(b.there) THEN 'apply' ELSE 'other' END,
         'not limited: ' || string_agg(CASE WHEN NOT b.limited THEN b.id END, ', ' ORDER BY b.id)
  FROM bucket b
  UNION ALL
  SELECT 502, 'storage', 'members can upload to and read from their own folder in the three buckets (any policy name)',
         bool_and(x.there), 'other',
         'no member policy on storage.objects for: ' || string_agg(CASE WHEN NOT x.there THEN x.cmd || ' in ' || x.id END, ', ' ORDER BY x.id, x.cmd)
  FROM (SELECT b.id, c.cmd, EXISTS (SELECT 1 FROM pol p WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                                                          AND p.cmd IN (c.cmd, 'ALL') AND NOT p.staff
                                                          AND position(b.id IN p.expr) > 0) AS there
        FROM need_bucket b CROSS JOIN (VALUES ('INSERT'), ('SELECT')) AS c(cmd)) x
  UNION ALL
  SELECT 503, 'storage', 'members cannot delete a file from member-documents directly (063)',
         count(*) = 0,
         -- once 066 is in place the apply script has run and could not drop the policy: running it again will not help
         CASE WHEN COALESCE((SELECT pr.prosrc LIKE '%pg_trigger_depth() > 1%' FROM pg_proc pr
                             WHERE pr.oid = to_regprocedure('public.guard_ceu_delete()')), false) THEN 'other' ELSE 'apply' END,
         'storage policy still allows it: ' || string_agg('"' || p.policyname || '" (' || p.cmd || ')', ', ' ORDER BY p.policyname) ||
         ' - the apply script removes it; if it has already been run and this row is still MISSING, delete that policy under Storage > Policies'
  FROM pol p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.cmd IN ('DELETE', 'ALL')
    AND NOT p.staff AND position('member-documents' IN p.expr) > 0
  -- ── indexes ────────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 600, 'index', count(*) || ' unique rules the code relies on for upserts and duplicate protection',
         bool_and(x.there), 'other',
         'no unique index on: ' || string_agg(CASE WHEN NOT x.there THEN x.tbl || ' (' || x.cols || ')' END, ', ' ORDER BY x.tbl)
  FROM (SELECT n.*, EXISTS (
                 SELECT 1 FROM pg_index i
                 WHERE i.indrelid = to_regclass('public.' || n.tbl) AND i.indisunique
                   AND (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                        FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) = n.cols) AS there
        FROM need_uidx n) x
  UNION ALL
  SELECT 601, 'advisory: index', 'one automation run per workflow and record (064: uq_automation_runs_workflow_entity)',
         to_regclass('public.uq_automation_runs_workflow_entity') IS NOT NULL, 'advisory',
         'not created. Either the apply script has not been run, or duplicate runs already exist and it skipped the index with a notice (list them with the query in that notice)'
  UNION ALL
  SELECT 602, 'advisory: index', '3 lookup indexes from 049 / 051 / 061 (speed only)',
         count(*) FILTER (WHERE to_regclass('public.' || i.name) IS NULL) = 0, 'advisory',
         'missing: ' || string_agg(CASE WHEN to_regclass('public.' || i.name) IS NULL THEN i.name END, ', ' ORDER BY i.name)
  FROM (VALUES ('idx_certifications_source_application'), ('idx_applications_testing_request'), ('idx_contact_messages_handled_at')) AS i(name)
  -- ── rules ──────────────────────────────────────────────────────────────────
  UNION ALL
  SELECT 700, 'old rule gone', 'no leftover rule refuses a credential type / number or an account''s credential status the code writes (044, 045)',
         count(*) = 0, 'other',
         'still present: ' || string_agg(c.conrelid::regclass::text || '.' || c.conname, ', ' ORDER BY c.conname) ||
         ' (migrations 044 / 045 were not applied)'
  FROM pg_constraint c
  WHERE c.connamespace = to_regnamespace('public')
    AND c.conname IN ('profiles_cert_status_check', 'certifications_cert_type_check', 'certifications_cert_number_key')
  UNION ALL
  SELECT 701, 'old rule gone', 'no leftover rule refuses a status, label or reason the code writes (057, 059, 063: 10 named rules)',
         count(*) = 0, 'apply',
         'still present: ' || string_agg(c.conrelid::regclass::text || '.' || c.conname, ', ' ORDER BY c.conname)
  FROM pg_constraint c
  WHERE c.contype = 'c' AND c.connamespace = to_regnamespace('public')
    AND c.conname IN ('payments_status_check', 'invoices_status_check', 'verification_requests_status_check',
                      'applications_app_type_check', 'documents_document_type_check', 'documents_status_check',
                      'certifications_status_check', 'name_change_requests_status_check',
                      'name_change_requests_reason_check', 'supervision_records_status_check')
  UNION ALL
  SELECT 702, 'old rule gone', 'no other CHECK rule on payment / invoice / verification status, payment mode or account status',
         count(*) = 0, 'other',
         'a rule the apply script does not know by name: ' ||
         string_agg(c.conrelid::regclass::text || '.' || c.conname || ' ' || pg_get_constraintdef(c.oid), '; ' ORDER BY c.conname)
  FROM pg_constraint c
  WHERE c.contype = 'c'
    AND c.conname NOT IN ('payments_status_check', 'invoices_status_check', 'verification_requests_status_check')
    AND ((c.conrelid IN (to_regclass('public.payments'), to_regclass('public.invoices'), to_regclass('public.verification_requests'))
          AND pg_get_constraintdef(c.oid) ~ '\m(status|mode)\M')
      OR (c.conrelid = to_regclass('public.profiles') AND pg_get_constraintdef(c.oid) ~ '\maccount_status\M'))
  UNION ALL
  SELECT 710, 'rule', 'a staff task does not have to belong to a member (056: member_tasks.member_id optional)',
         COALESCE((SELECT NOT a.attnotnull FROM pg_attribute a
                   WHERE a.attrelid = to_regclass('public.member_tasks') AND a.attname = 'member_id' AND NOT a.attisdropped), false),
         CASE WHEN to_regclass('public.member_tasks') IS NULL THEN 'other' ELSE 'apply' END,
         'member_tasks.member_id is still NOT NULL (or the table is missing)'
  UNION ALL
  SELECT 711, 'rule', 'invoice numbers are assigned by the database and the app roles may use the sequence (055)',
         COALESCE(has_sequence_privilege('authenticated', to_regclass('public.invoice_number_seq'), 'USAGE')
              AND has_sequence_privilege('service_role', to_regclass('public.invoice_number_seq'), 'USAGE'), false),
         'apply', 'sequence public.invoice_number_seq is missing, or authenticated / service_role may not use it'
  UNION ALL
  SELECT 712, 'rule', 'the old database-side daily reminder job is gone, so reminders are sent once (047)',
         CASE WHEN to_regclass('cron.job') IS NULL THEN true
              ELSE (xpath('/row/n/text()', query_to_xml(
                     'SELECT count(*) AS n FROM cron.job WHERE jobname = ''abcac-daily-reminders''', false, true, '')))[1]::text::int = 0
         END,
         'apply', 'pg_cron job abcac-daily-reminders is still scheduled'
  -- ── advisory: can the apply script run here? ───────────────────────────────
  UNION ALL
  SELECT 800, 'advisory: apply script', 'the role running this query (' || current_user || ') owns every table, view and function the apply script changes',
         count(*) = 0, 'advisory',
         'not owned by ' || current_user || ': ' || string_agg(o.what, ', ' ORDER BY o.what) ||
         ' - the apply script would stop with "must be owner of ..." and change nothing; send this row on'
  FROM (
    SELECT 'table ' || c.relname || ' (owner ' || c.relowner::regrole::text || ')' AS what
    FROM bundle_tables b JOIN pg_class c ON c.oid = to_regclass('public.' || b.tbl)
    WHERE NOT pg_has_role(current_user, c.relowner, 'USAGE')
    UNION ALL
    SELECT 'view directory_credentials (owner ' || c.relowner::regrole::text || ')'
    FROM pg_class c WHERE c.oid = to_regclass('public.directory_credentials')
                      AND NOT pg_has_role(current_user, c.relowner, 'USAGE')
    UNION ALL
    SELECT 'function ' || f.sig || ' (owner ' || p.proowner::regrole::text || ')'
    FROM fn f JOIN pg_proc p ON p.oid = f.oid
    WHERE (f.sig LIKE 'public.guard\_%' OR f.sig LIKE 'public.notify\_on\_%' OR f.sig = 'public.set_invoice_number()')
      AND NOT pg_has_role(current_user, p.proowner, 'USAGE')
  ) o
),
verdict AS (
  SELECT CASE
           WHEN count(*) FILTER (WHERE NOT ok AND fix = 'other') > 0
             THEN 'NOT READY: ' || count(*) FILTER (WHERE NOT ok AND fix = 'other') ||
                  ' thing(s) are missing that apply-046-068.sql does not add (rows marked so below). Send this table to the developer before merging'
           WHEN count(*) FILTER (WHERE NOT ok AND fix = 'apply') > 0
             THEN 'NOT READY: run apply-046-068.sql'
           ELSE 'READY TO MERGE'
         END AS text,
         count(*) FILTER (WHERE fix <> 'advisory')                         AS checked,
         count(*) FILTER (WHERE NOT ok AND fix = 'apply')                  AS missing_apply,
         count(*) FILTER (WHERE NOT ok AND fix = 'other')                  AS missing_other
  FROM items
),
numbered AS (
  SELECT row_number() OVER (ORDER BY (fix = 'advisory'), ok, sort, item) AS n, i.*
  FROM items i
)
SELECT "#", area, "what the code needs", status, "if missing", detail
FROM (
  SELECT 0 AS "#", 'VERDICT' AS area, v.text AS "what the code needs", '' AS status, '' AS "if missing",
         v.checked || ' checks: ' || (v.checked - v.missing_apply - v.missing_other) || ' present, ' ||
         v.missing_apply || ' missing that the apply script adds, ' || v.missing_other || ' missing that it does not' AS detail
  FROM verdict v
  UNION ALL
  SELECT n.n, n.area, n.item,
         CASE WHEN n.ok THEN 'PRESENT' ELSE 'MISSING' END,
         CASE WHEN n.ok THEN ''
              WHEN n.fix = 'apply'    THEN 'run apply-046-068.sql'
              WHEN n.fix = 'advisory' THEN 'does not block the merge'
              ELSE 'NOT added by apply-046-068.sql - send this row to the developer' END,
         CASE WHEN n.ok THEN '' ELSE COALESCE(n.detail, '') END
  FROM numbered n
  UNION ALL
  SELECT 9999, 'VERDICT', v.text, '', '',
         v.checked || ' checks: ' || (v.checked - v.missing_apply - v.missing_other) || ' present, ' ||
         v.missing_apply || ' missing that the apply script adds, ' || v.missing_other || ' missing that it does not'
  FROM verdict v
) t
ORDER BY "#";
