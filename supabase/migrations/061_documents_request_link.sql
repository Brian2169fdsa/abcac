-- ABCAC — make the documents/document_requests link a database fact
--
-- Migration 058 added documents.request_id and tried to clear the live CHECK
-- constraint that was rejecting the descriptive labels the app writes into
-- documents.document_type. It did that by name:
--
--   ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_document_type_check;
--   ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_type_check;
--
-- Both names were GUESSES — the constraint exists only in the deployed
-- database, PostgREST exposes no pg_constraint, and every DROP there carries
-- IF EXISTS, so if the live constraint is called something else both statements
-- silently did nothing and the 400s on POST /rest/v1/documents remain. This
-- migration drops it by DEFINITION instead of by name: any CHECK constraint on
-- public.documents that mentions document_type goes, whatever it is called.
--
-- document_type stays plain TEXT, as 001 declares and as 058 explains: the
-- column carries human labels, and a staff-requested upload now identifies what
-- it answers through request_id (below) rather than through its wording.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     WHERE ns.nspname = 'public'
       AND rel.relname = 'documents'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%document_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.documents DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'dropped CHECK constraint % on public.documents (document_type is free text)', c.conname;
  END LOOP;
END $$;

-- Re-assert 058's additive column and index. Both are IF NOT EXISTS, so this is
-- a no-op where 058 has already been applied and closes the gap where it has
-- not: the application now WRITES documents.request_id when a member uploads
-- against a staff request (see src/lib/document-fulfillment.ts), so the column
-- has to exist wherever that code runs.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS request_id UUID
    REFERENCES public.document_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_documents_request
  ON public.documents (request_id)
  WHERE request_id IS NOT NULL;

-- A member may only point an upload at one of their OWN open requests. RLS on
-- documents already restricts the row to auth.uid() = member_id (009/014), but
-- nothing stopped a crafted insert from naming another member's request id and
-- flipping it closed. Enforced in the database so it holds for every writer.
CREATE OR REPLACE FUNCTION public.guard_document_request_link() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_owner UUID;
BEGIN
  IF NEW.request_id IS NULL THEN RETURN NEW; END IF;
  SELECT member_id INTO v_owner FROM public.document_requests WHERE id = NEW.request_id;
  IF v_owner IS NULL OR v_owner IS DISTINCT FROM NEW.member_id THEN
    RAISE EXCEPTION 'documents.request_id must reference a document request belonging to the same member';
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS tr_guard_document_request_link ON public.documents;
CREATE TRIGGER tr_guard_document_request_link
  BEFORE INSERT OR UPDATE OF request_id, member_id ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_request_link();
