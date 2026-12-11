-- 067_rate_limit_hits.sql
--
-- Durable rate limiting for the public endpoints and the assistant.
--
-- WHY
--   The per-IP limits on POST /api/contact, POST /api/verification, the
--   /verify and /directory lookups (src/lib/public-rate-limit.ts) and the
--   per-caller limit on POST /api/assistant (src/lib/assistant/rate-limit.ts)
--   were counted in memory, per serverless instance. On Vercel a burst is
--   spread over many instances and every cold start begins at zero, so the
--   real limit was "N per instance", not "N per caller".
--
-- WHAT
--   * public.rate_limit_hits — one row per (bucket, key, fixed window) with a
--     counter. `key` is a SHA-256 hash made by the server
--     (src/lib/durable-rate-limit.ts); no IP address or user id is stored.
--   * public.rate_limit_hit(bucket, key, window_seconds) — counts one request
--     in the current window and returns the new count, in ONE atomic
--     INSERT … ON CONFLICT DO UPDATE, so two instances can never both read
--     "1". When it opens a new window it also deletes that bucket + key's
--     older windows. Windows are aligned to the clock of the database
--     (floor(epoch / window_seconds)), so every instance agrees on them.
--     The caller must use one window length per bucket name (the server puts
--     the length in the name, e.g. "contact:60s"): the clean-up treats every
--     earlier row of the same bucket + key as expired.
--   * public.rate_limit_purge() — deletes every row whose window started more
--     than two days ago (the longest window is one day) and returns how many.
--     Called once a day from the existing Vercel cron route
--     (/api/cron/reminders). pg_cron is deliberately not used: 047 retired
--     the only pg_cron schedule and the Vercel cron is the supported path.
--
-- WHO MAY USE IT
--   Only the server (service_role). The table has row-level security ON and
--   NO policy, and every privilege is revoked from anon / authenticated, so a
--   browser can neither read nor write it. Both functions are SECURITY DEFINER
--   with a pinned search_path and EXECUTE is granted to service_role only.
--
-- The portal keeps working without this migration: when the function is
-- missing or slow the server falls back to the in-memory counters.
--
-- Idempotent: safe to run any number of times. Nothing existing is changed.

CREATE TABLE IF NOT EXISTS public.rate_limit_hits (
  bucket       TEXT        NOT NULL,
  key          TEXT        NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  count        INTEGER     NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, key, window_start)
);

COMMENT ON TABLE public.rate_limit_hits IS
  'Fixed-window request counters for rate limiting. key is a SHA-256 hash (no IP address or user id is stored). Server only: RLS on, no policies. Migration 067.';

-- The daily purge deletes by age alone.
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_window_start
  ON public.rate_limit_hits (window_start);

ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;

-- No policy on purpose: with RLS on and no policy, anon / authenticated can
-- reach no row. The revoke takes away the table privileges as well.
REVOKE ALL ON TABLE public.rate_limit_hits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_bucket         TEXT,
  p_key            TEXT,
  p_window_seconds INTEGER
)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
BEGIN
  IF p_bucket IS NULL OR p_bucket = '' OR length(p_bucket) > 64
     OR p_key IS NULL OR p_key = '' OR length(p_key) > 128
     OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'rate_limit_hit: invalid bucket, key or window';
  END IF;

  v_window_start := to_timestamp(
    floor(extract(epoch FROM clock_timestamp()) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.rate_limit_hits AS h (bucket, key, window_start, count)
  VALUES (p_bucket, p_key, v_window_start, 1)
  ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = h.count + 1
  RETURNING h.count INTO v_count;

  -- First request of a new window: drop this caller's finished windows.
  IF v_count = 1 THEN
    DELETE FROM public.rate_limit_hits
    WHERE bucket = p_bucket AND key = p_key AND window_start < v_window_start;
  END IF;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.rate_limit_purge()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  DELETE FROM public.rate_limit_hits
  WHERE window_start < now() - INTERVAL '2 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rate_limit_purge()                  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.rate_limit_purge()                  TO service_role;
