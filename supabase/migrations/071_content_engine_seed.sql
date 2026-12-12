-- ABCAC — CONTENT ENGINE, PART 2: DEFAULT CADENCE + TOPIC POOL
--
-- Cadence defaults come from the build spec, all times America/Phoenix:
--   blog             1/week, Tuesday            08:00
--   facebook         3/week, Mon/Wed/Fri        11:30
--   linkedin_post    3/week, Tue/Thu/Sat        09:00
--   linkedin_article 2/month, 1st + 3rd Thursday 09:00
-- Staff can change any of this from the settings screen (Chunk 2); these are
-- only the starting values. days_of_week / weekday use 0 = Sunday … 6 = Saturday.
--
-- Topic pool. The spec names three sources — the existing /blog categories,
-- ABCAC's services, and a staff backlog — under a hard rule that no two items
-- may share a topic inside 30 days. At the default cadence that is ~30 items a
-- month, of which ~8 are promos of a blog article (same topic by design), so
-- the planner needs roughly 25 DISTINCT topics in rotation at all times to fill
-- 90 days without repeating. The 8 categories and 7 services alone cannot do
-- it, so a starter backlog is seeded to make the calendar fillable on day one.
--
-- Every seeded topic is a neutral SUBJECT LINE, never a claim: no fee, hour
-- count, deadline or statistic appears here. Those live only in abcac_facts
-- (072) and must be verified before any article may quote them. Staff are
-- expected to curate, re-prioritise and replace this backlog.
--
-- Applied to the live DB via the Supabase Management API. Idempotent.

-- ═══════════════════════════════════════════════════════════════════
-- 1. Default cadence, one row per platform
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_cadence
  (platform, frequency, days_of_week, nth_occurrences, weekday, time_of_day)
VALUES
  -- 1/week, Tuesday 8:00 AM
  ('blog',             'weekly',          '{2}',     '{}',   NULL, '08:00'),
  -- 3/week, Mon/Wed/Fri 11:30 AM
  ('facebook',         'weekly',          '{1,3,5}', '{}',   NULL, '11:30'),
  -- 3/week, Tue/Thu/Sat 9:00 AM
  ('linkedin_post',    'weekly',          '{2,4,6}', '{}',   NULL, '09:00'),
  -- 2/month, 1st + 3rd Thursday 9:00 AM
  ('linkedin_article', 'monthly_nth_dow', '{}',      '{1,3}', 4,   '09:00')
ON CONFLICT (platform) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 2. Source topics — the 8 categories already live on /blog
--    (7 from content/blog/*.md plus "ABCAC Updates" from the legacy posts
--    inlined in src/lib/blog.ts)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority) VALUES
  ('ABCAC Updates',                            'blog_category', 'ABCAC Updates',                            10),
  ('Arizona Local Landscape',                  'blog_category', 'Arizona Local Landscape',                  10),
  ('Certification & Licensure Fundamentals',   'blog_category', 'Certification & Licensure Fundamentals',   10),
  ('Clinical & Treatment',                     'blog_category', 'Clinical & Treatment',                     10),
  ('Current Changes, Policy & Compliance',     'blog_category', 'Current Changes, Policy & Compliance',     10),
  ('Exams & Testing',                          'blog_category', 'Exams & Testing',                          10),
  ('Reciprocity & Interstate Mobility',        'blog_category', 'Reciprocity & Interstate Mobility',        10),
  ('Technology & AI',                          'blog_category', 'Technology & AI',                          10)
ON CONFLICT DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 3. Service topics — the seven ABCAC services named in the build spec
--    CPRS-A: staff confirmed this is the credential's current short name, so
--    it is the label the engine uses. Note that the public site still
--    publishes it as CPRS (Certified Peer Recovery Specialist) on
--    /initial-certification — that page is outside this feature's scope, so
--    the wording there is left for staff to reconcile separately.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority, notes) VALUES
  ('Initial certification', 'service', 'Certification & Licensure Fundamentals', 20, NULL),
  ('Certification renewal', 'service', 'Certification & Licensure Fundamentals', 20, NULL),
  ('Exams',                 'service', 'Exams & Testing',                        20, NULL),
  ('Reciprocity',           'service', 'Reciprocity & Interstate Mobility',      20, NULL),
  ('CEU',                   'service', 'Current Changes, Policy & Compliance',   20, NULL),
  ('Certification Sync',    'service', 'ABCAC Updates',                          20, NULL),
  ('CPRS-A',                'service', 'Certification & Licensure Fundamentals', 20,
   'Short name confirmed by staff as CPRS-A. The public site still says CPRS on /initial-certification; reconcile that page separately. The credential''s full expanded name is not yet confirmed — see credential.cprs_a.name in abcac_facts.')
ON CONFLICT DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- 4. Starter backlog — enough distinct subjects to fill 90 days under the
--    30-day no-repeat rule. Subject lines only; no numbers, no claims.
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.content_topics (topic, source, category, priority) VALUES
  -- Certification & licensure
  ('Choosing between the CAC and CADAC credential',          'backlog', 'Certification & Licensure Fundamentals', 50),
  ('What the AADC credential adds for licensed clinicians',  'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Clinical Supervisor path',                 'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Criminal Justice Professional path',        'backlog', 'Certification & Licensure Fundamentals', 50),
  ('The Certified Prevention Specialist path',               'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Documenting supervised work experience',                 'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Common reasons an application is returned',              'backlog', 'Certification & Licensure Fundamentals', 50),
  ('Reading your credential requirements before you apply',  'backlog', 'Certification & Licensure Fundamentals', 50),

  -- Exams & testing
  ('What the ADC examination covers',                        'backlog', 'Exams & Testing',                        50),
  ('Remote proctoring vs. an in-person testing centre',      'backlog', 'Exams & Testing',                        50),
  ('Preparing your space for a remote-proctored exam',       'backlog', 'Exams & Testing',                        50),
  ('Using the IC&RC candidate guide to study',               'backlog', 'Exams & Testing',                        50),
  ('What happens after you sit the exam',                    'backlog', 'Exams & Testing',                        50),

  -- CEU & renewal compliance
  ('Building a CEU plan across your renewal cycle',          'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Which CEU activities count toward renewal',              'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Ethics and cultural-diversity CEU categories explained', 'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Becoming an ABCAC-endorsed CEU provider',                'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Keeping renewal documentation audit-ready',              'backlog', 'Current Changes, Policy & Compliance',    50),
  ('Uploading CEU certificates in the member portal',        'backlog', 'ABCAC Updates',                           50),

  -- Reciprocity & mobility
  ('Transferring an IC&RC credential into Arizona',          'backlog', 'Reciprocity & Interstate Mobility',       50),
  ('Taking your ABCAC credential to another state',          'backlog', 'Reciprocity & Interstate Mobility',       50),
  ('How IC&RC member boards recognise each other',           'backlog', 'Reciprocity & Interstate Mobility',       50),

  -- Arizona landscape
  ('Where ABCAC certification fits in Arizona behavioural health', 'backlog', 'Arizona Local Landscape',           50),
  ('Working with AZBBHE as a certified counsellor',          'backlog', 'Arizona Local Landscape',                 50),
  ('Rural and tribal practice in Arizona',                   'backlog', 'Arizona Local Landscape',                 50),
  ('Employer expectations for Arizona addiction counsellors', 'backlog', 'Arizona Local Landscape',                50),

  -- Clinical & treatment
  ('Supervision as a professional development tool',         'backlog', 'Clinical & Treatment',                    50),
  ('Peer recovery support in the treatment team',            'backlog', 'Clinical & Treatment',                    50),
  ('Documentation habits that protect your clients',         'backlog', 'Clinical & Treatment',                    50),

  -- Technology & AI
  ('Choosing clinical software that respects confidentiality', 'backlog', 'Technology & AI',                       50),
  ('Telehealth practicalities for addiction counselling',    'backlog', 'Technology & AI',                         50),

  -- ABCAC service / portal
  ('Getting the most out of the ABCAC member portal',        'backlog', 'ABCAC Updates',                           50),
  ('Finding a certified counsellor in the public directory', 'backlog', 'ABCAC Updates',                           50),
  ('Requesting a credential verification letter',            'backlog', 'ABCAC Updates',                           50)
ON CONFLICT DO NOTHING;
