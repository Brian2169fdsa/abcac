-- ABCAC — CONTENT ENGINE, PART 3: SEED abcac_facts (ALL UNVERIFIED)
--
-- The content engine may state an ABCAC fee, CE-hour count, credential
-- requirement or timeline ONLY by quoting a row in this table. Nothing here is
-- invented: every row is transcribed from what the site publishes today, with
-- source_url pointing at the page (or the data file) it came from:
--   fees              → src/data/products.json via src/lib/catalog.ts, the
--                       single source of truth the public pages render from
--   CE hours          → src/lib/ceu-compliance.ts + migration 041
--   credential reqs   → the credential cards on /initial-certification
--   exam formats      → the exam table and FAQ on /testing
--   contact / org     → src/lib/site-config.ts
--
-- EVERY ROW LANDS verified = FALSE, which is the point: the writer will refuse
-- to publish an unverified number, so no article can quote any of this until
-- ABCAC staff confirm each entry on the facts screen (Chunk 2). Transcription
-- is not verification — several of these values were last reviewed when the
-- marketing site was built, and the CPRS-A expanded name is known to still
-- need confirming (see credential.cprs_a.name below).
--
-- Applied to the live DB via the Supabase Management API. Idempotent.
-- ON CONFLICT DO NOTHING deliberately: re-running must never overwrite — or
-- silently re-verify — a value staff have already reviewed or corrected.

-- ═══════════════════════════════════════════════════════════════════
-- FEES  (US dollars; source of truth is products.json / Stripe price map)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('fee.initial_certification_application_and_exam', '$375', 'fee',
   'Initial certification — full application + exam fee', '/initial-certification', NULL),
  ('fee.initial_certification_application_and_exam_remote', '$425', 'fee',
   'Initial certification — full application + exam fee, remote-proctored', '/initial-certification', NULL),
  ('fee.certification_only_already_passed_icrc_exam', '$150', 'fee',
   'Certification only, where the IC&RC exam is already passed', '/initial-certification', NULL),
  ('fee.certification_renewal_two_year', '$150', 'fee',
   'Two-year credential renewal fee', '/certification-renewal', NULL),
  ('fee.certification_sync_per_month_moved', '$15', 'fee',
   'Certification Sync — one-time fee per month moved forward', '/certification-sync',
   'Charged per month of alignment, not once per request.'),
  ('fee.printed_certificate_copy', '$25', 'fee',
   'Printed certificate copy — processing and mailing', '/blog/digital-certificates', NULL),
  ('fee.icrc_reciprocity_transfer', '$150', 'fee',
   'IC&RC reciprocity transfer', '/reciprocity', NULL),
  ('fee.testing_azbbhe_licensure', '$225', 'fee',
   'Testing for licensure with AZBBHE', '/testing', NULL),
  ('fee.testing_azbbhe_licensure_remote', '$275', 'fee',
   'Testing for licensure with AZBBHE, remote-proctored', '/testing', NULL),
  ('fee.remote_proctoring_surcharge', '$50', 'fee',
   'Remote proctoring fee, in addition to the exam cost', '/testing',
   'Stated on /testing as an add-on. Cross-check against the $425/$275 remote prices so the two are not double-counted in an article.'),
  ('fee.ceu_endorsement_up_to_8_contact_hours', '$250', 'fee',
   'CEU workshop endorsement, up to 8 contact hours', '/ceu', NULL),
  ('fee.ceu_endorsement_9_to_15_contact_hours', '$375', 'fee',
   'CEU workshop endorsement, 9-15 contact hours', '/ceu', NULL),
  ('fee.ceu_endorsement_over_15_contact_hours', '$500', 'fee',
   'CEU workshop endorsement, more than 15 contact hours', '/ceu', NULL),
  ('fee.ceu_provider_annual_credential', '$500 per year', 'fee',
   'Annual credential fee for approved CEU providers', '/ceu', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- CONTINUING EDUCATION  (src/lib/ceu-compliance.ts; per-credential overrides
-- may exist in cert_schedules, so an article must not imply these are universal
-- without checking that table)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('ce.renewal_total_hours', '40', 'ce_hours',
   'Total CE hours required per renewal cycle', '/ceu',
   'ABCAC default. cert_schedules can override per credential; confirm before stating as universal.'),
  ('ce.renewal_ethics_hours', '3', 'ce_hours',
   'Ethics CE hours required per renewal cycle', '/ceu', NULL),
  ('ce.renewal_cultural_diversity_hours', '3', 'ce_hours',
   'Cultural diversity CE hours required per renewal cycle', '/ceu', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- TIMELINES
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('timeline.renewal_cycle', 'every two years (24 months)', 'timeline',
   'ABCAC credential renewal cycle', '/certification-renewal', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- CREDENTIAL REQUIREMENTS  (verbatim from the /initial-certification cards)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('credential.cac.name', 'Certified Addiction Counselor', 'credential_requirement',
   'CAC — credential name', '/initial-certification', NULL),
  ('credential.cac.requirements',
   'High school diploma or GED, 200-250 hours of addiction and behavioral sciences education, and 2 years or 4,000 hours of work experience.',
   'credential_requirement', 'CAC — eligibility requirements', '/initial-certification', NULL),

  ('credential.cadac.name', 'Certified Alcohol & Drug Abuse Counselor', 'credential_requirement',
   'CADAC — credential name', '/initial-certification', NULL),
  ('credential.cadac.requirements',
   'Bachelor''s degree, 200 hours of addiction and counseling studies, and 3 years or 6,000 hours of work experience.',
   'credential_requirement', 'CADAC — eligibility requirements', '/initial-certification', NULL),

  ('credential.aadc.name', 'Advanced Alcohol & Drug Counselor', 'credential_requirement',
   'AADC — credential name', '/initial-certification', NULL),
  ('credential.aadc.requirements',
   'Master''s degree, 180 hours of education in alcohol and drug counseling, and 2,000 hours of supervised work experience.',
   'credential_requirement', 'AADC — eligibility requirements', '/initial-certification', NULL),

  ('credential.cprs_a.name', 'Certified Peer Recovery Specialist', 'credential_requirement',
   'CPRS-A — credential name', '/initial-certification',
   'Short name confirmed by staff as CPRS-A. The value here is the EXPANDED name exactly as /initial-certification publishes it, which has no "-A" in it — deliberately not altered, since the correct expanded form is not something this seed can invent. Staff must supply or confirm it before any article states the credential''s full name.'),
  ('credential.cprs_a.requirements',
   'High school diploma or GED, 46 hours of education in advocacy, mentoring, recovery support, and ethics, and 500 hours of supervised practical experience.',
   'credential_requirement', 'CPRS-A — eligibility requirements', '/initial-certification', NULL),

  ('credential.ccs.name', 'Certified Clinical Supervisor', 'credential_requirement',
   'CCS — credential name', '/initial-certification', NULL),
  ('credential.ccs.requirements',
   'A current reciprocal-level AODA credential, qualifying counseling experience, 4,000 hours of clinical supervisory experience, and 30 hours of clinical-supervision education.',
   'credential_requirement', 'CCS — eligibility requirements', '/initial-certification', NULL),

  ('credential.ccjp.name', 'Certified Criminal Justice Professional', 'credential_requirement',
   'CCJP — credential name', '/initial-certification', NULL),
  ('credential.ccjp.requirements',
   'Education and experience aligned with criminal justice and substance-use treatment. Contact ABCAC for credential-specific guidance.',
   'credential_requirement', 'CCJP — eligibility requirements', '/initial-certification',
   'The site deliberately does not publish numeric CCJP requirements. An article must not fill that gap with a number.'),

  ('credential.cps.name', 'Certified Prevention Specialist', 'credential_requirement',
   'CPS — credential name', '/initial-certification', NULL),
  ('credential.cps.requirements',
   'High school diploma or GED, 120 hours of prevention-specific education including 6 ethics hours, 2,000 hours of supervised prevention experience, and 120 hours of direct supervision.',
   'credential_requirement', 'CPS — eligibility requirements', '/initial-certification', NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- EXAMS  (IC&RC designations, from the /testing table and FAQ)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('exam.adc.format',  '150 questions, 3 hours', 'exam', 'ADC exam format (CAC / CADAC)', '/testing', NULL),
  ('exam.aadc.format', '150 questions, 3 hours', 'exam', 'AADC exam format (AADC / LAAC / LIAC)', '/testing', NULL),
  ('exam.cs.format',   '150 questions, 3 hours', 'exam', 'CS exam format (CCS)', '/testing', NULL),
  ('exam.ccjp.format', '60 questions, 1.5 hours', 'exam', 'CCJP exam format', '/testing', NULL),
  ('exam.pr.format',   '75 questions, 2 hours', 'exam', 'PR exam format (CPRS-A)', '/testing', NULL),
  ('exam.ps.format',   '150 questions, 3 hours', 'exam', 'PS exam format (CPS)', '/testing', NULL),
  ('exam.delivery_vendor', 'Prometric', 'exam',
   'IC&RC exam delivery partner', '/testing', NULL),
  ('exam.scored_question_split', '125 scored questions plus 25 pretest questions', 'exam',
   'ADC scored/pretest split', '/blog/icrc-exam-prep',
   'Stated in the legacy "Preparing for your IC&RC certification exam" post. Confirm against the current IC&RC candidate guide; IC&RC owns this number, not ABCAC.')
ON CONFLICT (key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════
-- ORGANISATION / CONTACT  (src/lib/site-config.ts)
-- ═══════════════════════════════════════════════════════════════════
INSERT INTO public.abcac_facts (key, value, fact_type, label, source_url, notes) VALUES
  ('org.legal_name', 'Arizona Board for Certification of Addiction Counselors', 'contact',
   'Organisation legal name', '/', NULL),
  ('org.short_name', 'ABCAC', 'contact', 'Organisation short name', '/', NULL),
  ('org.icrc_membership',
   'ABCAC is an independent member board of the International Certification & Reciprocity Consortium (IC&RC).',
   'contact', 'IC&RC membership statement', '/ic-rc', NULL),
  ('contact.email', 'abcac@abcac.org', 'contact', 'Public contact email', '/contact', NULL),
  ('contact.phone', '480-980-1770', 'contact', 'Public contact phone', '/contact', NULL),
  ('contact.mailing_address', 'PO Box 83165, Phoenix, AZ 85071', 'contact',
   'Public mailing address', '/contact', NULL),
  ('org.trust_line', 'Trusted by 1,200+ certified addictions counselors', 'other',
   'Marketing trust line', '/',
   'A COUNT CLAIM. The engine is forbidden from inventing statistics; this one is already published but unsubstantiated here. Verify against the real member count or retire it before any article repeats it.')
ON CONFLICT (key) DO NOTHING;
