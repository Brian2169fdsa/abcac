-- ABCAC — lock an application's paper packet in the database, and pin the
-- file a document row points at.
--
-- WHY
--   A paper packet uploaded for an application (or a Certification Sync
--   request) is stored twice: as a row in `documents`, and as
--   "paperDocumentPath" inside the application's member_notes JSON. The
--   application locks the moment it leaves 'draft' (members can only read
--   applications since 058; every save goes through the portal's server, which
--   refuses to rewrite a submitted packet). The portal's Documents page follows
--   the same rule (account/documents/packet-lock.ts + actions.ts): a document
--   that is part of a submitted application's packet cannot be renamed or
--   deleted, and the packet of a draft cannot be deleted.
--
--   The database did not follow it. A member's policy on documents is FOR ALL
--   on their own rows (members_own_docs; member_all_own_docs on a database
--   built from the original schema), and guard_document_write /
--   guard_document_delete (053, 066) only looked at the document's own status.
--   A packet is still 'pending' while ABCAC reviews the application, so with
--   their own sign-in and a direct API call a member could
--     * DELETE the documents row of a packet they had already submitted, or
--     * UPDATE it (document_type, file_name, and file_path — pointing the row
--       at a different stored file than the one they submitted),
--   hollowing out or swapping a packet that staff are reviewing.
--
-- WHAT (for a signed-in member; staff and the server are not affected)
--   1. A document whose file_path appears in the member_notes of one of the
--      SAME member's applications is that application's packet.
--        * application status is anything but 'draft' (submitted, under
--          review, decided …): the row can be neither changed nor deleted.
--        * application is still a 'draft': the row cannot be deleted (the
--          draft would point at nothing; a replacement is uploaded from the
--          application, which stores a new row and re-points the draft). Its
--          label can still be changed, as on the Documents page.
--      The match is the one packet-lock.ts makes: the trimmed file_path is
--      looked for as plain text inside member_notes (position(), not LIKE, so
--      % and _ in a file name mean nothing). It is deliberately not narrowed
--      to the JSON key "paperDocumentPath": member_notes is free text for some
--      application types and is not guaranteed to parse, the app does not
--      narrow it either, and a second, stricter rule here would let the two
--      disagree. A false lock would need one of the member's own application
--      notes to contain the full stored path of an unrelated file of theirs
--      (paths start with the member's id and carry an upload timestamp); and
--      if it ever happened the row is merely kept, never lost.
--      A member cannot unlock a packet by other means: they cannot write
--      applications (058), and file_path is pinned below.
--   2. On every member UPDATE of a document, only the label (document_type)
--      can change — that is the one column the portal's member update sends
--      (updateOwnDocumentType). id, member_id, related_cert, file_name,
--      file_path, file_size_kb and uploaded_at keep their stored values, as
--      status / admin_notes / reviewed_at already did (046). A member can no
--      longer repoint a document at another stored file, on any row.
--   Member INSERTs are untouched (the application workspace, the Documents
--   page, Certification Sync and the assistant all insert rows; none of them
--   updates or deletes one from the browser).
--
--   Everything else is the current body unchanged (053 for
--   guard_document_write, 066 for guard_document_delete): same SECURITY
--   DEFINER, search_path, admin / service_role bypass, the 066 rule that lets
--   the clean-up after a deleted account through (checked BEFORE the packet
--   rule, so deleting a user with a submitted packet still works), the same
--   "already been reviewed" messages, and the same triggers
--   (tr_guard_document_write, tr_guard_document_delete — not recreated here).
--   SECURITY DEFINER is what lets the guards read applications regardless of
--   the caller's policies.
--
-- Safe to run more than once (CREATE OR REPLACE only; no data is changed).

CREATE OR REPLACE FUNCTION public.guard_document_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_path TEXT;
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'pending';
    NEW.admin_notes := NULL;
    NEW.reviewed_at := NULL;
  ELSE
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'This document has already been reviewed and can no longer be changed.';
    END IF;
    -- Part of the packet of an application that has left 'draft' (see header).
    v_path := btrim(COALESCE(OLD.file_path, ''), E' \t\n\r\f\v');
    IF v_path <> '' AND EXISTS (
         SELECT 1 FROM public.applications a
         WHERE a.member_id = OLD.member_id
           AND a.status IS DISTINCT FROM 'draft'
           AND a.member_notes IS NOT NULL
           AND position(v_path IN a.member_notes) > 0) THEN
      RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be changed.';
    END IF;
    -- A member may change the label (document_type) only.
    NEW.id           := OLD.id;
    NEW.member_id    := OLD.member_id;
    NEW.related_cert := OLD.related_cert;
    NEW.file_name    := OLD.file_name;
    NEW.file_path    := OLD.file_path;
    NEW.file_size_kb := OLD.file_size_kb;
    NEW.uploaded_at  := OLD.uploaded_at;
    NEW.status      := OLD.status;
    NEW.admin_notes := OLD.admin_notes;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.guard_document_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_path   TEXT;
  v_locked BOOLEAN;
BEGIN
  IF public.is_admin() OR (SELECT auth.role()) = 'service_role' THEN
    RETURN OLD;
  END IF;
  -- Clean-up after the owning profile / auth user was deleted (see header).
  IF pg_trigger_depth() > 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.member_id) THEN
    RETURN OLD;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'This document has already been reviewed and can no longer be deleted.';
  END IF;
  -- Part of an application's packet (see header): never deletable by the
  -- member. When several applications refer to the file, a submitted one wins.
  v_path := btrim(COALESCE(OLD.file_path, ''), E' \t\n\r\f\v');
  IF v_path <> '' THEN
    SELECT bool_or(a.status IS DISTINCT FROM 'draft') INTO v_locked
    FROM public.applications a
    WHERE a.member_id = OLD.member_id
      AND a.member_notes IS NOT NULL
      AND position(v_path IN a.member_notes) > 0;
    IF v_locked THEN
      RAISE EXCEPTION 'This document is part of an application packet you have submitted and can no longer be deleted.';
    ELSIF v_locked IS NOT NULL THEN
      RAISE EXCEPTION 'This document is the paper packet for one of your draft applications and cannot be deleted here. Upload a replacement from the application instead.';
    END IF;
  END IF;
  RETURN OLD;
END; $$;
