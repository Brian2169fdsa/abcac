-- ABCAC — CONTENT ENGINE, PART 1: DATA MODEL (ships fully inert)
--
-- Plans, writes, illustrates, schedules and publishes blog + social content.
-- This migration creates ONLY the tables, constraints, RLS and the storage
-- bucket. Nothing in it generates, schedules or publishes anything: the writer
-- (Chunk 3), images (Chunk 4), the publisher (Chunk 5) and the social
-- connectors (Chunks 6-7) land later. Every row this chunk's planner creates is
-- status 'planned'.
--
-- Shape notes (adapted to ABCAC's existing schema):
--   • There is no members/admins table — both are public.profiles keyed by
--     portal_role, so every actor FK points at profiles(id), as in 031.
--   • The public blog at /blog is currently FILE-BASED (content/blog/*.md plus
--     three legacy posts inlined in src/lib/blog.ts — 13 articles, 8
--     categories). content_items carries the same frontmatter fields as those
--     files (slug/excerpt/tags/target_reader/author/reading_time/
--     regulatory_review) so Chunk 5 can merge published rows into
--     getKnowledgePosts() instead of standing up a second blog system.
--   • Social tokens are encrypted in the APPLICATION layer (AES-256-GCM, see
--     src/lib/content/crypto.ts) because this project installs no pgcrypto /
--     pgsodium. The DB only ever sees ciphertext.
--
-- Applied to the live DB via the Supabase Management API. Idempotent.
-- Production is at 057; 058-069 are reserved for work in flight elsewhere.

-- ═══════════════════════════════════════════════════════════════════
-- 1. content_settings — single-row global switchboard
--    Singleton pattern copied from automation_global (031).
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_settings (
  id                    BOOLEAN PRIMARY KEY DEFAULT TRUE,
  -- All cadence times are interpreted in this zone. Arizona does not observe
  -- DST, but the planner resolves the offset through the IANA database rather
  -- than assuming -07:00, so changing this value keeps working.
  timezone              TEXT    NOT NULL DEFAULT 'America/Phoenix',
  -- Chunk 8 pause switch: when TRUE, no due item may be generated or published.
  paused                BOOLEAN NOT NULL DEFAULT FALSE,
  -- Chunk 5/8: publish approved items automatically at scheduled_at.
  auto_publish          BOOLEAN NOT NULL DEFAULT FALSE,
  -- No two items may share a topic inside this window (either direction).
  min_topic_gap_days    INTEGER NOT NULL DEFAULT 30,
  -- How far ahead the planner fills the calendar.
  planning_horizon_days INTEGER NOT NULL DEFAULT 90,
  -- Chunk 8 failure alerts. NULL until staff supply an address.
  alert_email           TEXT,
  -- Chunk 4 image style guide, fed to the image prompt builder.
  image_style_guide     TEXT,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by            UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT content_settings_singleton CHECK (id = TRUE),
  CONSTRAINT content_settings_gap_sane  CHECK (min_topic_gap_days BETWEEN 0 AND 365),
  CONSTRAINT content_settings_horizon_sane CHECK (planning_horizon_days BETWEEN 1 AND 730)
);

ALTER TABLE public.content_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_settings" ON public.content_settings;
CREATE POLICY "admin_all_content_settings" ON public.content_settings
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

INSERT INTO public.content_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 2. content_cadence — per-platform schedule staff can change
--    Deviation from the build spec's table list: the spec folds cadence into
--    content_settings, but cadence is per-platform and staff-editable, so a
--    relational row per platform beats a JSON blob (queryable, constrainable,
--    one RLS policy). Defaults are seeded in 071.
--
--    Two shapes:
--      weekly          → days_of_week, e.g. {1,3,5} for Mon/Wed/Fri
--      monthly_nth_dow → nth_occurrences + weekday, e.g. {1,3} + 4 for the
--                        1st and 3rd Thursday
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_cadence (
  platform        TEXT PRIMARY KEY,
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  frequency       TEXT    NOT NULL,
  -- ISO-ish day numbering, 0 = Sunday … 6 = Saturday (matches JS getDay()).
  days_of_week    SMALLINT[] NOT NULL DEFAULT '{}',
  nth_occurrences SMALLINT[] NOT NULL DEFAULT '{}',
  weekday         SMALLINT,
  -- Local wall-clock time in content_settings.timezone.
  time_of_day     TIME    NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT content_cadence_platform_valid CHECK (
    platform IN ('blog', 'facebook', 'linkedin_post', 'linkedin_article')
  ),
  CONSTRAINT content_cadence_frequency_valid CHECK (
    frequency IN ('weekly', 'monthly_nth_dow')
  ),
  -- Each shape must carry the fields it actually uses.
  CONSTRAINT content_cadence_shape_complete CHECK (
    (frequency = 'weekly'          AND array_length(days_of_week, 1) >= 1)
    OR
    (frequency = 'monthly_nth_dow' AND array_length(nth_occurrences, 1) >= 1 AND weekday IS NOT NULL)
  ),
  CONSTRAINT content_cadence_weekday_range CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6)
);

ALTER TABLE public.content_cadence ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_cadence" ON public.content_cadence;
CREATE POLICY "admin_all_content_cadence" ON public.content_cadence
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 3. abcac_facts — the ONLY permitted source for ABCAC specifics
--    Fees, CE hours, credential requirements and timelines may come from here
--    and nowhere else. The writer (Chunk 3) is forbidden from stating an ABCAC
--    number that is not a row in this table, and the accuracy check blocks a
--    draft that does. Every row seeded in 072 is verified = FALSE until staff
--    confirm it.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.abcac_facts (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  -- 'fee' | 'ce_hours' | 'credential_requirement' | 'timeline' | 'exam' | 'contact' | 'other'
  fact_type   TEXT NOT NULL DEFAULT 'other',
  label       TEXT,
  source_url  TEXT,
  notes       TEXT,
  verified    BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT abcac_facts_type_valid CHECK (
    fact_type IN ('fee', 'ce_hours', 'credential_requirement', 'timeline', 'exam', 'contact', 'other')
  ),
  -- A fact cannot claim to be verified without a human attached to it.
  CONSTRAINT abcac_facts_verified_has_actor CHECK (
    verified = FALSE OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_abcac_facts_unverified ON public.abcac_facts (verified, fact_type);

ALTER TABLE public.abcac_facts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_abcac_facts" ON public.abcac_facts;
CREATE POLICY "admin_all_abcac_facts" ON public.abcac_facts
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- A changed value loses its verification: staff must re-confirm the new number
-- before any article may quote it. Without this a verified $150 could be edited
-- to $950 and keep its green check.
CREATE OR REPLACE FUNCTION public.guard_abcac_fact_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value AND NEW.verified = OLD.verified AND NEW.verified THEN
    NEW.verified    := FALSE;
    NEW.verified_by := NULL;
    NEW.verified_at := NULL;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_abcac_fact_update ON public.abcac_facts;
CREATE TRIGGER trg_guard_abcac_fact_update
  BEFORE UPDATE ON public.abcac_facts
  FOR EACH ROW EXECUTE FUNCTION public.guard_abcac_fact_update();

-- ═══════════════════════════════════════════════════════════════════
-- 4. content_topics — the topic pool the planner draws from
--    Sources: the 8 existing blog categories, ABCAC's services, and a backlog
--    staff can add to. Seeded in 071.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_topics (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  topic      TEXT NOT NULL,
  -- 'blog_category' | 'service' | 'backlog'
  source     TEXT NOT NULL DEFAULT 'backlog',
  -- Maps onto an existing /blog category when there is a natural home.
  category   TEXT,
  -- Lower sorts first when several topics are equally stale.
  priority   INTEGER NOT NULL DEFAULT 100,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  notes      TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_topics_source_valid CHECK (source IN ('blog_category', 'service', 'backlog'))
);
-- Topic text is the planner's dedupe key, so it must be unique.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_topics_topic ON public.content_topics (lower(topic));
CREATE INDEX IF NOT EXISTS idx_content_topics_active ON public.content_topics (active, priority);

ALTER TABLE public.content_topics ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_topics" ON public.content_topics;
CREATE POLICY "admin_all_content_topics" ON public.content_topics
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 5. content_images — one row per generated/uploaded illustration
--    Chunk 4 fills these. storage_path points into the content-images bucket.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_images (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  storage_path TEXT NOT NULL,
  alt_text     TEXT NOT NULL,
  prompt       TEXT,
  -- 'openai' | 'upload' | 'stock'
  source       TEXT NOT NULL DEFAULT 'openai',
  width        INTEGER,
  height       INTEGER,
  mime_type    TEXT,
  created_by   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_images_source_valid CHECK (source IN ('openai', 'upload', 'stock')),
  -- Alt text is an accessibility requirement on the public blog, not optional.
  CONSTRAINT content_images_alt_present CHECK (length(btrim(alt_text)) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_images_path ON public.content_images (storage_path);

ALTER TABLE public.content_images ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_images" ON public.content_images;
CREATE POLICY "admin_all_content_images" ON public.content_images
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ═══════════════════════════════════════════════════════════════════
-- 6. content_items — the calendar. One row per planned/drafted/published post
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.content_items (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  platform         TEXT NOT NULL,
  -- `topic` is the free text the no-repeat rule dedupes on, and survives the
  -- topic row being retired. `topic_id` links back to the pool entry it was
  -- drawn from, so staff can see which backlog entries are in play.
  topic            TEXT,
  topic_id         UUID REFERENCES public.content_topics(id) ON DELETE SET NULL,
  category         TEXT,
  title            TEXT,
  body             TEXT,
  image_id         UUID REFERENCES public.content_images(id) ON DELETE SET NULL,
  scheduled_at     TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'planned',

  -- Promotion link: a Facebook / LinkedIn post promoting a blog article points
  -- at that article. NULL for a standalone post.
  parent_item_id   UUID REFERENCES public.content_items(id) ON DELETE CASCADE,

  -- The slot the planner created this row for. Immutable once set, so
  -- rescheduling (which moves scheduled_at) never makes the planner re-create
  -- the slot on its next run. This is the idempotency key.
  planned_slot     TIMESTAMPTZ,

  -- ── Blog frontmatter mirror (matches src/lib/blog.ts Article) ──
  slug             TEXT,
  excerpt          TEXT,
  tags             TEXT[] NOT NULL DEFAULT '{}',
  target_reader    TEXT,
  author           TEXT,
  reading_time     TEXT,
  regulatory_review BOOLEAN NOT NULL DEFAULT FALSE,

  -- ── Accuracy enforcement (rules live here even though the writer is Chunk 3) ──
  -- Public sources cited by the body. [{ "url": ..., "title": ... }, ...]
  sources          JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- abcac_facts keys this body relies on. Chunk 3 populates it; the check below
  -- refuses to let an item advance while a key is missing from abcac_facts.
  fact_keys        TEXT[] NOT NULL DEFAULT '{}',
  -- Set when the accuracy check has actually run against this body.
  accuracy_checked_at TIMESTAMPTZ,
  -- Non-empty means the check found a problem (unsourced fee, invented stat...).
  accuracy_flags   TEXT[] NOT NULL DEFAULT '{}',
  -- Clinical or legal advice: must cite a public source and always get a human.
  requires_source  BOOLEAN NOT NULL DEFAULT FALSE,

  -- ── Publication / failure bookkeeping ──
  external_post_id TEXT,
  external_url     TEXT,
  error            TEXT,
  skip_reason      TEXT,
  created_by       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT content_items_platform_valid CHECK (
    platform IN ('blog', 'facebook', 'linkedin_post', 'linkedin_article')
  ),
  CONSTRAINT content_items_status_valid CHECK (
    status IN ('planned', 'drafting', 'needs_review', 'approved', 'scheduled',
               'published', 'failed', 'skipped')
  ),
  -- A row may not be its own parent.
  CONSTRAINT content_items_not_self_parent CHECK (parent_item_id IS NULL OR parent_item_id <> id),
  -- Only a social post can promote something; a blog article is never a promo.
  CONSTRAINT content_items_promo_platform CHECK (
    parent_item_id IS NULL OR platform IN ('facebook', 'linkedin_post')
  ),
  -- sources must be a JSON array so the length checks below are meaningful.
  CONSTRAINT content_items_sources_is_array CHECK (jsonb_typeof(sources) = 'array'),
  -- Published rows must carry their timestamp, and vice versa.
  CONSTRAINT content_items_published_has_time CHECK (
    (status = 'published') = (published_at IS NOT NULL)
  ),
  -- A skipped row must say why.
  CONSTRAINT content_items_skip_has_reason CHECK (
    status <> 'skipped' OR length(btrim(coalesce(skip_reason, ''))) > 0
  ),
  -- ACCURACY GATE: nothing may reach an outward-facing state until the accuracy
  -- check has run clean. This is the schema-level half of the Chunk 3 rules —
  -- it holds even if a future code path forgets to call the checker.
  CONSTRAINT content_items_accuracy_gate CHECK (
    status NOT IN ('approved', 'scheduled', 'published')
    OR (accuracy_checked_at IS NOT NULL AND coalesce(array_length(accuracy_flags, 1), 0) = 0)
  ),
  -- Clinical / legal advice must cite at least one public source before it can
  -- be approved, and must have been signed off by a human.
  CONSTRAINT content_items_advice_needs_source CHECK (
    status NOT IN ('approved', 'scheduled', 'published')
    OR requires_source = FALSE
    OR (jsonb_array_length(sources) > 0 AND approved_by IS NOT NULL)
  ),
  -- Nothing is approved/scheduled/published without a named human approver.
  CONSTRAINT content_items_approval_has_actor CHECK (
    status NOT IN ('approved', 'scheduled', 'published') OR approved_by IS NOT NULL
  ),
  -- A blog article needs a slug before it can be scheduled onto /blog.
  CONSTRAINT content_items_blog_needs_slug CHECK (
    platform <> 'blog'
    OR status NOT IN ('scheduled', 'published')
    OR length(btrim(coalesce(slug, ''))) > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_content_items_calendar  ON public.content_items (scheduled_at, platform);
CREATE INDEX IF NOT EXISTS idx_content_items_status    ON public.content_items (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_content_items_topic     ON public.content_items (lower(topic), scheduled_at);
CREATE INDEX IF NOT EXISTS idx_content_items_topic_id  ON public.content_items (topic_id);
CREATE INDEX IF NOT EXISTS idx_content_items_parent    ON public.content_items (parent_item_id);
-- Idempotency: the planner may run as often as it likes without duplicating a
-- slot. Partial, so hand-created items (planned_slot NULL) are unconstrained.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_slot
  ON public.content_items (platform, planned_slot)
  WHERE planned_slot IS NOT NULL;
-- One promo per platform per article.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_one_promo_per_platform
  ON public.content_items (parent_item_id, platform)
  WHERE parent_item_id IS NOT NULL;
-- A published blog slug must be unique across the engine (it becomes a URL).
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_items_blog_slug
  ON public.content_items (slug)
  WHERE platform = 'blog' AND slug IS NOT NULL;

ALTER TABLE public.content_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_content_items" ON public.content_items;
CREATE POLICY "admin_all_content_items" ON public.content_items
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Write guard: keeps planned_slot immutable, refuses a fact key that is not a
-- real abcac_facts row, and stamps updated_at. The CHECK constraints above
-- cover the per-row invariants; this covers the ones that need a lookup or the
-- previous value.
CREATE OR REPLACE FUNCTION public.guard_content_item_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  missing TEXT[];
BEGIN
  -- planned_slot is the planner's idempotency key: it may be set once and
  -- never moved. Rescheduling changes scheduled_at instead.
  IF TG_OP = 'UPDATE'
     AND OLD.planned_slot IS NOT NULL
     AND NEW.planned_slot IS DISTINCT FROM OLD.planned_slot THEN
    RAISE EXCEPTION 'content_items.planned_slot is immutable (reschedule via scheduled_at)';
  END IF;

  -- Every fact key an outward-facing item leans on must exist in abcac_facts.
  -- This is the hard floor under "ABCAC facts may come ONLY from abcac_facts":
  -- a body citing a fee key that was never seeded cannot be approved.
  IF NEW.status IN ('approved', 'scheduled', 'published')
     AND coalesce(array_length(NEW.fact_keys, 1), 0) > 0 THEN
    SELECT array_agg(k) INTO missing
    FROM unnest(NEW.fact_keys) AS k
    WHERE NOT EXISTS (SELECT 1 FROM public.abcac_facts f WHERE f.key = k);

    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'content_items references unknown abcac_facts keys: %', missing;
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_content_item_write ON public.content_items;
CREATE TRIGGER trg_guard_content_item_write
  BEFORE INSERT OR UPDATE ON public.content_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_content_item_write();

-- ═══════════════════════════════════════════════════════════════════
-- 7. social_connections — Facebook Page / LinkedIn org tokens
--    Ciphertext only. The plaintext token never exists in the database and
--    never leaves the server: src/lib/content/crypto.ts seals it with
--    AES-256-GCM under CONTENT_TOKEN_ENCRYPTION_KEY.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.social_connections (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  platform              TEXT NOT NULL,
  -- Human label for the admin UI ("ABCAC Facebook Page").
  account_label         TEXT,
  -- Facebook Page id, or LinkedIn organization URN.
  external_account_id   TEXT,
  -- AES-256-GCM sealed blob (version.iv.tag.ciphertext, base64url).
  access_token_cipher   TEXT,
  refresh_token_cipher  TEXT,
  -- Non-secret SHA-256 prefix of the plaintext, so staff can tell two tokens
  -- apart in the UI without the UI ever receiving one.
  token_fingerprint     TEXT,
  expires_at            TIMESTAMPTZ,
  scopes                TEXT[] NOT NULL DEFAULT '{}',
  connected_by          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  connected_at          TIMESTAMPTZ,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT social_connections_platform_valid CHECK (platform IN ('facebook', 'linkedin'))
);
-- One live connection per platform.
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_connections_platform
  ON public.social_connections (platform);

ALTER TABLE public.social_connections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_all_social_connections" ON public.social_connections;
CREATE POLICY "admin_all_social_connections" ON public.social_connections
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Defence in depth on top of RLS: strip the cipher columns from the roles a
-- browser can ever hold. Admins keep full metadata access through the portal,
-- but a stolen admin JWT cannot select the sealed token — only the server's
-- service_role key can, and that never reaches the client. Column-level grants
-- require dropping the table-wide SELECT first.
REVOKE SELECT ON public.social_connections FROM anon, authenticated;
GRANT SELECT (
  id, platform, account_label, external_account_id, token_fingerprint,
  expires_at, scopes, connected_by, connected_at, updated_at
) ON public.social_connections TO authenticated;

-- ═══════════════════════════════════════════════════════════════════
-- 8. Storage bucket for generated illustrations
--    Public read: these are blog images on a public site. Writes are admin-only
--    and size/type capped at the storage layer, as in 054.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO storage.buckets (id, name, public)
VALUES ('content-images', 'content-images', TRUE)
ON CONFLICT (id) DO NOTHING;

UPDATE storage.buckets
SET file_size_limit    = 10485760, -- 10MB
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
WHERE id = 'content-images';

DROP POLICY IF EXISTS "public_read_content_images" ON storage.objects;
CREATE POLICY "public_read_content_images" ON storage.objects
  FOR SELECT USING (bucket_id = 'content-images');

DROP POLICY IF EXISTS "admin_write_content_images" ON storage.objects;
CREATE POLICY "admin_write_content_images" ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'content-images' AND public.is_admin());

DROP POLICY IF EXISTS "admin_update_content_images" ON storage.objects;
CREATE POLICY "admin_update_content_images" ON storage.objects
  FOR UPDATE USING (bucket_id = 'content-images' AND public.is_admin());

DROP POLICY IF EXISTS "admin_delete_content_images" ON storage.objects;
CREATE POLICY "admin_delete_content_images" ON storage.objects
  FOR DELETE USING (bucket_id = 'content-images' AND public.is_admin());
