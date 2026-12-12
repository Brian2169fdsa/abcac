-- ABCAC — keep a board applicant's resume with the application in the Inbox.
--
-- A board member application arrives through the public /board-application
-- form, which attaches a resume (required) and optional letters of reference.
-- Those files were ONLY ever sent out as Resend email attachments; the durable
-- record written to public.contact_messages listed their filenames in its text
-- summary and nothing more. So staff reading the admin Inbox could see that a
-- resume had been submitted but had no way to open it — the one document the
-- application is actually judged on lived in an inbox the console cannot read,
-- and was lost entirely whenever the email send failed (the route treats email
-- as best-effort by design).
--
-- This migration gives those files a home:
--   1. a PRIVATE 'board-applications' storage bucket, written only by the API
--      route's service-role client (a board applicant is not a signed-in
--      member, so there is no member-folder policy to lean on) and readable by
--      admins,
--   2. contact_messages.attachments — [{ "name": "resume.pdf", "path": "..." }]
--      — so the Inbox can mint a signed URL per file.
--
-- Nothing here changes existing rows: the column defaults to an empty array,
-- and a submission whose upload fails still persists its text summary.

-- ───────────────────────────────────────────────────────────
-- 1. Attachment index on the durable record
-- ───────────────────────────────────────────────────────────
ALTER TABLE public.contact_messages
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.contact_messages.attachments IS
  'Files submitted with this message: [{"name": <original filename>, "path": <object path in the board-applications bucket>}]. Written by /api/board-application with the service-role key.';

-- ───────────────────────────────────────────────────────────
-- 2. Private bucket for the submitted documents
--    8MB matches the form's own per-file limit; the MIME list matches its
--    accept=".pdf,.doc,.docx".
-- ───────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'board-applications',
  'board-applications',
  false,
  8388608,
  ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 8388608,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Admins read these files from the console (the Inbox signs a URL per file).
-- There is deliberately no INSERT policy: uploads come from the public API
-- route using the service-role key, which bypasses RLS, and no browser
-- session — member or admin — may write into this bucket.
DROP POLICY IF EXISTS "admin_read_board_applications" ON storage.objects;
CREATE POLICY "admin_read_board_applications" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'board-applications'
    AND public.is_admin()
  );
