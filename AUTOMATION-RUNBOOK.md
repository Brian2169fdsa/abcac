# ABCAC Automation — Operations Runbook

How the automation decision engine works, what each workflow does, how to turn
things on safely, and what to do when something looks wrong. Companion to the
code in `src/lib/automation/` and the admin console at `/admin/automation`.

---

## 1. Architecture in one page

```
trigger (sweep / event) ──► dispatch(workflow, entity)
                              │
                              ├─ global pause?  workflow enabled?  ──► skip (recorded nowhere)
                              │
                              ├─ 1) DETERMINISTIC RULE (TS + Postgres, zero-model)
                              │     decisive+auto  ──► execute via REGISTRY ──► audit log
                              │     decisive+escalate ─► Needs-Attention queue
                              │
                              └─ 2) AGENT EVAL (Claude) when the rule is silent
                                    confidence ≥ auto-threshold     ──► execute via REGISTRY
                                    confidence ≥ propose-threshold  ──► pending_approval (human click)
                                    otherwise / anomalies           ──► escalate
```

Safety invariants (enforced in code, not convention):

- **Whitelist-only writes** — an automated action is a `{handler, args}` pair
  whose handler MUST exist in `registry.ts`. Unknown handlers fail closed.
  Models never compose SQL or touch tables directly.
- **H1 claim-before-execute** — approving a proposal atomically claims the run
  row; two admins double-clicking cannot double-execute.
- **H2 kill switches cover approvals** — a proposal staged before a pause or
  disable will NOT fire on approval.
- **H3 arg cross-check** — a staged write must target the same member/entity
  the run is about; mismatch fails the run.
- **M1 re-validation at execute time** — executors re-read the row; if a human
  already moved it, the executor refuses (`state_moved`) instead of overwriting.
- **Audit everything** — every run lands in `automation_runs`; every execution
  also writes `admin_audit_log` with actor_type system/agent, before/after
  payloads, rule or model version, and confidence.

## 2. Workflow inventory

| Workflow | Type | Action when enabled | Status |
|---|---|---|---|
| `credential_verification` | deterministic | auto-answer verification requests from cert records | **built** |
| `ceu_review` | deterministic (vision later) | auto-approve clean CEUs, escalate the rest | **built** |
| `dunning` | deterministic | payment reminder for invoices unpaid > 14 days | **built** |
| `invoice_generation` | deterministic | renewal invoice for certs expiring ≤ 60 days | **built** |
| `doc_request` | deterministic | request the missing required doc on in-review applications | **built** |
| `payment_reconciliation` | deterministic | match completed payments → mark invoice paid | **built** |
| `certificate_issuance` | deterministic + paid-guard | extend renewed certs 2 yrs; initial issuance escalates | **built** |
| `reciprocity` | escalate-only | permanent human gate — never automated | **built** |
| `refund_void` | escalate-only | permanent human gate — never automated | **built** |
| `account_approval` | agent (Claude) | approve clean member accounts; never auto-rejects | **built** |
| `name_change` | agent (Claude) | apply simple name changes (propose-capped) | **built** |
| `cert_sync` | deterministic | enable Certification Sync + approve clean cert-sync applications | **built** |
| `reminders` | deterministic (audit wrapper) | mirror each legacy reminder send into run history (delivery stays with the legacy runner — never gated by this flag) | **built** |
| `inbox_faq` | agent (Claude) | email FAQ answers to public contact-form messages (auto ≥ 0.90; rest escalate) | **built** |
| `inbox_member` | escalate-only triage | triage member messages (portal + contact form) with member context; member match always wins over `inbox_faq` | **built** |
| `print_request` | deterministic | when a member PAYS for the $25 printed-certificate product (a paid `payments` row, slug `printed-certificate-copy`), open the staff fulfillment task "Mail printed certificate" (visible to the member, marker-idempotent via `[print_request:<paymentId>]` in the task detail); no certification on record → escalate (nothing to print) | **built** |

Everything ships **disabled** (`automation_config.enabled = false`). A workflow
with no evaluator that gets dispatched simply escalates (`no_evaluator`).

### 2a. Rule versions and anomaly flags

_Read from `src/lib/automation/workflows/*` on 2026-12-11. Each run row
(`automation_runs.rule_version` / `model_version`, `anomaly_flags`) and each
audit row carries these values. Bump the version constant whenever a rule's
decision logic changes, and update this table in the same change._

| Workflow | Rule version | Agent prompt version | Anomaly flags it can raise (any flag ⇒ escalate) |
|---|---|---|---|
| `credential_verification` | `credver-2` | — | `no_cert_number`, `past_expiration`, `account_deactivated` |
| `ceu_review` | `ceu-1` | `vision-1` (document parse, when enabled) | `future_dated`, `implausible_hours`; from the document parse: `parse_error` plus whatever the model reports |
| `dunning` | `dunning-1` | — | `account_deactivated` |
| `invoice_generation` | `invgen-1` | — | `account_deactivated` |
| `doc_request` | `docreq-1` | — | `account_deactivated` |
| `payment_reconciliation` | `payrec-1` | — | `ambiguous_invoice_match` |
| `certificate_issuance` | `certissue-3` | — | `approved_unpaid`, `renewal_payment_not_for_this_term`, `renewal_already_approved`, `renewal_history_unreadable`, `no_active_certification`, `ambiguous_certification`, `no_expiration_on_record`, `no_renewal_schedule`, `account_deactivated` (initial issuance escalates with no flag) |
| `cert_sync` | `certsync-2` | — | `no_sync_plan`, `multiple_pending_cert_sync`, `no_payment_on_record`, `payment_not_settled`, `account_deactivated` |
| `reciprocity` | `recip-1` | — | `missing_entity`, `not_found` (always escalates) |
| `refund_void` | `refund-1` | — | `missing_entity`, `not_found` (always escalates) |
| `account_approval` | `acct-1` | `acct-agent-1` | `incomplete_profile`, `model_error`, `parse_error` |
| `name_change` | `namechg-1` | `namechg-agent-1` | `nothing_to_change`, `no_supporting_document`, `model_error`, `parse_error` |
| `inbox_faq` | `inboxfaq-1` | `inboxfaq-agent-1` | `no_reply_address`, `member_sender`, `sensitive_content`, `unknown_faq_id`, `incomplete_reply`, `model_error`, `parse_error` |
| `inbox_member` | `inboxmem-1` | — | `account_not_approved`, `no_member_match` (always escalates) |
| `print_request` | `print-1` | — | `no_certification_to_print` |
| `reminders` | `reminders-bridge-1` | — | none (records a delivered reminder) |

Engine-level flag: `no_evaluator` (a workflow was dispatched with no rule or
agent registered). `model_version` is stored as `<model id>/<prompt version>`.

What the less obvious flags mean:

- `account_deactivated` — staff deactivated the member. Automation never bills,
  nudges or changes the credentials of a deactivated account. The sweeps skip
  such members without recording a run (so work resumes on reactivation); the
  flag appears only when a row reaches a rule some other way.
- `approved_unpaid` — the application is approved but no paid invoice or
  completed payment was found. Check Finance.
- `renewal_payment_not_for_this_term` — the only payment on record predates the
  current term or names another credential; the certification may already have
  been extended.
- `renewal_already_approved` — staff already approved this renewal; no
  automated extension, nothing further needed unless that is wrong.
- `renewal_history_unreadable` — earlier renewals could not be read; extend by
  hand after checking it was not already renewed.
- `ambiguous_invoice_match` — one payment matches more than one unpaid invoice
  of the same amount. Mark the right invoice paid by hand.
- `payment_not_settled` / `no_payment_on_record` — a Certification Sync request
  whose fee is missing, refunded or disputed.
- `member_sender` — the contact-form sender matches a member profile; it
  belongs to `inbox_member` and never gets an automatic FAQ reply.
- `sensitive_content` — the message contains complaint, dispute or legal terms
  and always goes to a person.

## 3. Triggers

- **Daily sweep** — `/api/cron/reminders` (Vercel cron, 14:00 UTC) runs
  `runAutomationSweep()` after the reminder pass. Each scan is skipped unless
  its workflow is enabled, so disabled workflows cost nothing.
- **On-demand sweep** — `GET /api/cron/automation-sweep` with
  `Authorization: Bearer $CRON_SECRET`, or the **Run sweep now** button in the
  admin console (admin-authed, no secret needed).
- **Daily digest** — `/api/cron/automation-digest` (13:00 UTC) emails a summary
  of runs/queue to admins.

> **Deployment prerequisite:** `CRON_SECRET` must be set in Vercel for the cron
> routes to run at all (they fail closed with 503 until then).

### 3a. One run per entity (overlapping sweeps)

The sweep skips an entity that already has a run for the same workflow
(`existingRunEntityIds` in `sweep.ts`). That check is a read followed by an
insert, so the daily cron and a **Run sweep now** click that overlap could both
pass it. Migration `064_automation_run_uniqueness.sql` closes the gap in the
database: a unique index on `(workflow, entity_id)` lets exactly one of the two
inserts succeed. The loser cannot act, because `dispatch()` never executes
without a recorded run — it returns `failed` with `run_not_recorded` and writes
nothing.

- Not covered by the index: runs with no entity id (the `reminders` mirror —
  its once-only guard is `reminder_log`), and `invoice_generation`, which is
  deduplicated per renewal window (the same certification is billed again next
  cycle). That workflow relies on its executor refusing a second unpaid invoice
  for the same certification.
- If duplicates already exist when 064 runs, it creates nothing, changes
  nothing, and prints a NOTICE with the query that lists them. Resolve them and
  run it again.

### 3b. The reminder pass

`runRemindersForMembers` (`src/lib/reminders-runner.ts`) runs before the sweep
in the same 60-second function:

- Members are loaded 100 at a time (six paged queries per batch), and reminders
  already in `reminder_log` are found with one lookup per batch.
- Accounts that are `deactivated`, `rejected` or `pending` get nothing — no
  log row either, so reminders resume once the account is approved.
- Renewal and CEU reminders follow the member's notification preferences.
  Document-request and to-do reminders have no preference column and are
  always sent.
- A 40-second time budget stops the pass cleanly. The response then has
  `stoppedEarly: true`; whatever was not sent goes out on the next run (a
  reminder is only claimed in `reminder_log` immediately before it is sent).

## 4. Enabling a workflow (the safe order)

1. Confirm the global pause is OFF and thresholds look right in
   `/admin/automation/config`.
2. Enable ONE workflow. Prefer this order: `credential_verification` →
   `doc_request` → `dunning` → `invoice_generation` → `payment_reconciliation`
   → `ceu_review` → `certificate_issuance` → agent workflows last.
3. Press **Run sweep now** and watch the run history: every row should be
   `auto_executed` with a sensible summary, or a justified escalation.
4. Spot-check 2–3 affected members (did the invoice/message/request appear
   exactly once?).
5. Leave it running for a daily cycle before enabling the next one.

Rollback: toggle the workflow off (stops new runs AND blocks approval of
already-staged proposals), or flip the global pause to stop everything.

## 5. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Sweep returns `{paused: true}` | global pause on | `/admin/automation/config` |
| Workflow shows `skipped: disabled` | per-workflow toggle off | enable it (see §4) |
| Run status `failed`, error `state_moved` | a human changed the row between staging and execution — by design | nothing; review the row |
| `arg_mismatch:*` | staged args pointed at a different member/entity than the run | investigate the rule; this is the H3 guard firing |
| `handler_not_whitelisted:*` | a rule staged an unknown handler | code bug — fix the rule; nothing executed |
| Escalation `no_evaluator` | workflow enabled but no rule/agent registered | expected for unbuilt workflows; disable it |
| Agent workflows always escalate | `ANTHROPIC_API_KEY` unset | set the key in Vercel; deterministic workflows are unaffected |
| Nothing runs daily | `CRON_SECRET` unset in Vercel | set it; verify with the on-demand route |
| Run result `failed`, error `run_not_recorded` | the run row could not be written — most often the other sweep recorded the same entity first (migration 064) | nothing; the other run handled it. If it repeats for every entity, check the database |
| Reminders response shows `stoppedEarly: true` | the 40-second budget ran out (a large first run) | nothing; the rest go out on the next run. Press nothing twice — each reminder is sent once |
| Refunded payment, invoice still "paid" | the invoice is not tied to the payment (marked paid by hand with no payment recorded) | the webhook follows the payment intent, the payment's own reference (invoices closed by `payment_reconciliation`) and the payment form's linked invoice, always within the same member; an invoice linked in none of these ways must be corrected by hand |

## 5a. Related switches outside the engine

- **Assistant staff actions** — `ASSISTANT_STAFF_WRITES_ENABLED` (default off).
  While off, the staff assistant can look things up, plan and draft, but the
  tools that approve or reject accounts and CEUs, issue certifications, decide
  verifications, send messages or create invoices are not offered and are
  refused if called. Set it to `true` only after deciding the assistant may act.
- **Edge Function links** — the `events` and `admin-notify` Supabase functions
  read their own `SITE_URL` secret (`supabase secrets set SITE_URL=…`); it must
  be the same host as the app's `NEXT_PUBLIC_SITE_URL`. Unset, their emails are
  sent without links.

## 6. Adding a new workflow (developer checklist)

1. Module in `src/lib/automation/workflows/<name>.ts` — exported rule (and/or
   agent) + `RULE_VERSION` + tunable constants. Add its version and anomaly
   flags to the table in §2a.
2. New write? Add a vetted executor to `registry.ts` (before/after capture,
   idempotent, `state_moved` guard). Never widen an existing executor.
3. Register in `workflows/index.ts`; scan-triggered? add a `sweepX` + `SCANS`
   entry in `sweep.ts`.
4. Tests: rule paths, executor idempotency/state-moved, sweep dispatch+dedup
   (pattern: `tests/automation-workflows-batch2.test.ts`). A workflow whose
   entity legitimately gets a second run (like `invoice_generation`) must be
   excluded from the unique index of migration 064 in a new migration.
5. Ship disabled. Enable via §4 only after verifying on real data.
