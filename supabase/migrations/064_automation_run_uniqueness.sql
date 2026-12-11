-- 064_automation_run_uniqueness.sql
--
-- One automation run per (workflow, entity) — enforced by the database.
--
-- WHY
--   The automation sweep (src/lib/automation/sweep.ts) decides "already
--   processed" by reading automation_runs for (workflow, entity_id) and then
--   calling dispatch(), which inserts the run row and only afterwards executes
--   the action. That read-then-insert is not atomic: when the daily cron sweep
--   and a staff member's "Run sweep now" overlap, both can pass the read and
--   both can act on the same entity (two reminder emails, two reply emails,
--   two attempts at the same write).
--
--   dispatch() already refuses to act when it cannot record the run
--   (`run_not_recorded`: "no run row -> no write"). A unique index therefore
--   turns the overlap into: first insert wins and acts, second insert is
--   rejected and does nothing. No application change is needed for safety.
--
-- WHAT
--   A partial UNIQUE index on exactly the key the code already dedups on:
--   (workflow, entity_id). Deliberately NOT covered:
--     * entity_id IS NULL — the reminders bridge mirrors every delivered
--       reminder as a run with no entity id (its own key is reminder_log).
--     * workflow = 'invoice_generation' — its dedup is a rolling time window
--       (one run per certification per renewal cycle, see
--       sweepInvoiceGeneration), so the same certification legitimately gets a
--       new run every cycle. A rolling window cannot be expressed as a unique
--       index; that workflow keeps its existing guard (the create_invoice
--       executor refuses a second unpaid invoice for the same certification).
--
-- EXISTING DATA
--   Nothing is deleted or rewritten. If duplicates already exist the index is
--   NOT created and a NOTICE lists how many keys are affected; resolve them by
--   hand (keep the run that acted) and re-run this migration.
--
-- Idempotent: safe to run any number of times.

DO $$
DECLARE
  duplicate_keys INTEGER;
BEGIN
  IF to_regclass('public.automation_runs') IS NULL THEN
    RAISE NOTICE '064: public.automation_runs does not exist (migration 031 not applied) - nothing to do.';
    RETURN;
  END IF;

  IF to_regclass('public.uq_automation_runs_workflow_entity') IS NOT NULL THEN
    RAISE NOTICE '064: uq_automation_runs_workflow_entity already exists - nothing to do.';
    RETURN;
  END IF;

  SELECT count(*) INTO duplicate_keys
  FROM (
    SELECT 1
    FROM public.automation_runs
    WHERE entity_id IS NOT NULL
      AND workflow <> 'invoice_generation'
    GROUP BY workflow, entity_id
    HAVING count(*) > 1
  ) AS dup;

  IF duplicate_keys > 0 THEN
    RAISE NOTICE '064: % (workflow, entity_id) pair(s) already have more than one automation run. The unique index was NOT created and no row was changed. List them with: SELECT workflow, entity_id, count(*) FROM public.automation_runs WHERE entity_id IS NOT NULL AND workflow <> ''invoice_generation'' GROUP BY 1, 2 HAVING count(*) > 1; - resolve them, then re-run this migration.', duplicate_keys;
    RETURN;
  END IF;

  EXECUTE $ddl$
    CREATE UNIQUE INDEX uq_automation_runs_workflow_entity
      ON public.automation_runs (workflow, entity_id)
      WHERE entity_id IS NOT NULL AND workflow <> 'invoice_generation'
  $ddl$;

  EXECUTE $ddl$
    COMMENT ON INDEX public.uq_automation_runs_workflow_entity IS
      'One automation run per (workflow, entity): the sweep dedup key (src/lib/automation/sweep.ts). Excludes entity-less runs (reminders bridge) and invoice_generation (deduped per renewal window). Migration 064.'
  $ddl$;

  RAISE NOTICE '064: created uq_automation_runs_workflow_entity.';
END
$$;
