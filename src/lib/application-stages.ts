// ABCAC — the ordered stages of a certification application, in ONE place.
//
// ── Why this module exists ──────────────────────────────────────────────────
// The member already had a stage view: src/app/(portal)/account/applications
// /page.tsx owned a `STEPS` tuple and a `stageIndex(status)` switch and drew a
// three-dot timeline from them. The staff console had neither, so the two sides
// of one conversation were not looking at the same thing — a member could read
// "Under Review, step 2 of 3" off their screen while the administrator on the
// phone had only a dropdown showing the word `under_review`.
//
// Giving the console its own copy of the ladder would be the bug that matters
// here: two tuples drift, and the day a fourth stage is added to one of them
// the member and the staff member are told different things about the same
// row. So the ladder and the index live here, both surfaces import them, and
// the member page's own markup is untouched — it renders exactly what it
// rendered before, from these constants instead of its own.
//
// ── The fourth state, which the member page does not have ───────────────────
// `applications.status` is `TEXT DEFAULT 'submitted'` (001_initial_schema.sql)
// — NULLABLE — and migration 058's CHECK is `status IN ('draft', 'submitted',
// 'under_review', 'approved', 'rejected')`. A CHECK constraint passes anything
// it does not evaluate to FALSE, and `NULL IN (...)` is NULL, so **NULL is a
// permitted value** and so is any value written before 058 was applied. The
// member page folds all of that into stage 0 via `default: return 0`, which is
// a reasonable thing to show one person about their own single application.
//
// It is not a reasonable thing to show staff, and `stageIndex` keeps that
// default so the member page cannot change behaviour. Instead
// `applicationStageView` below separates the cases the console has to tell
// apart:
//
//   • the status could not be READ at all      → no stage, and say so
//   • the status read fine but is not a stage  → no stage, and say so
//   • draft / rejected                         → off the ladder, by design
//   • one of the three                         → placed on the ladder
//
// supabase-js RESOLVES a failed query — `const { data } = await …` discards the
// error and leaves `data` null — so an unreadable row arrives looking exactly
// like a row that is not there, and a dropped error renders as stage 0,
// "Submitted". That is the single worst thing this screen can say: it tells an
// administrator that a packet is sitting in ABCAC's queue when the truth is
// that nothing about it could be read. Hence `readFailed` is an input here and
// not an afterthought at the call site.

/**
 * The ordered stages a submitted application moves through, as both surfaces
 * label them. `draft` and `rejected` are deliberately NOT on this ladder:
 * a draft has not entered it, and a rejection leaves it.
 */
export const APPLICATION_STAGES = ["Submitted", "Under Review", "Approved"] as const;

export type ApplicationStage = (typeof APPLICATION_STAGES)[number];

/**
 * Every value `applications.status` is allowed to hold — migration 058's
 * `applications_status_check`. NULL is not in this list and is nonetheless
 * storable (see the header); `isKnownApplicationStatus` is what callers use,
 * and it is false for NULL on purpose.
 */
export const APPLICATION_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "approved",
  "rejected",
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** True only for one of the five values the CHECK constraint names. */
export function isKnownApplicationStatus(status: unknown): status is ApplicationStatus {
  return (
    typeof status === "string" &&
    (APPLICATION_STATUSES as readonly string[]).includes(status)
  );
}

/**
 * Which rung of `APPLICATION_STAGES` a status sits on.
 *
 * Lifted verbatim from the member page, `default: return 0` included, so that
 * page renders byte-for-byte what it rendered before. The default is why this
 * function is NOT enough on its own for the staff console: it answers
 * "Submitted" for `draft`, for NULL and for a value nobody has ever heard of.
 * `applicationStageView` is the function that distinguishes those.
 */
export function stageIndex(status: string | null): number {
  switch (status) {
    case "submitted":
      return 0;
    case "under_review":
      return 1;
    case "approved":
      return 2;
    default:
      return 0;
  }
}

/**
 * What a surface should draw for one application's status.
 *
 * `unreadable` and `unplaceable` are separate cases because the two sentences
 * a reader needs are different: one says the database could not be asked, the
 * other says it answered with something the stages do not cover. Collapsing
 * them would make a transient fault and a bad row look alike, and only one of
 * those is worth investigating the record over.
 */
export type ApplicationStageView =
  /** The status could not be read. No claim is made about where it stands. */
  | { kind: "unreadable" }
  /** Read fine, but holds a value (including NULL) outside the five. */
  | { kind: "unplaceable"; status: string | null }
  /** Saved but never submitted. Off the ladder by design. */
  | { kind: "draft" }
  /** Decided against. Off the ladder by design. */
  | { kind: "rejected" }
  /** On the ladder: `index` is the current rung, `complete` once approved. */
  | { kind: "steps"; index: number; complete: boolean };

/**
 * Classify one application's status for display.
 *
 * `readFailed` wins over everything, and it has to: on a failed read `status`
 * is null, and null is indistinguishable from a row that genuinely holds null.
 * The caller knows which it is — it is the one holding the `error` — so the
 * caller passes it, and this function never has to guess.
 */
export function applicationStageView(
  status: string | null | undefined,
  options: { readFailed?: boolean } = {},
): ApplicationStageView {
  if (options.readFailed) return { kind: "unreadable" };
  const value = status ?? null;
  if (!isKnownApplicationStatus(value)) return { kind: "unplaceable", status: value };
  if (value === "draft") return { kind: "draft" };
  if (value === "rejected") return { kind: "rejected" };
  return { kind: "steps", index: stageIndex(value), complete: value === "approved" };
}

/** "Under Review" for a status on the ladder; null for one that is not. */
export function applicationStageLabel(status: string | null | undefined): ApplicationStage | null {
  const view = applicationStageView(status);
  return view.kind === "steps" ? APPLICATION_STAGES[view.index] : null;
}

/** "2 of 3" for a status on the ladder; null for one that is not. */
export function applicationStagePosition(status: string | null | undefined): string | null {
  const view = applicationStageView(status);
  return view.kind === "steps" ? `${view.index + 1} of ${APPLICATION_STAGES.length}` : null;
}

// ───────────────────────────────────────────────────────────────────────────
// STAFF-FACING FAULT COPY
//
// Same job as REQUIREMENT_UNAVAILABLE_STAFF_NOTE in src/lib/ceu-compliance.ts
// and written to the same rule: name the false readings the screen invites and
// refuse them, name the actions they would lead to and refuse those too, and
// quote no figure that the failed read was supposed to supply.
//
// These are staff sentences, in the third person about the member. None of
// them is shown to a member — the member portal has its own copy, in the
// second person, and printing one of these there would read as a statement
// about the staff member's own application.
// ───────────────────────────────────────────────────────────────────────────

/**
 * The application's own status could not be read.
 *
 * The reading this refuses is stage zero. A dropped error leaves `status` null,
 * `stageIndex(null)` is 0, and a trail drawn from it says "Submitted" —
 * i.e. it asserts that this packet is in ABCAC's review queue, on a read that
 * returned nothing. The two actions that follow from believing it are naming a
 * stage to the member and moving the status to the next one, so both are
 * refused by name.
 */
export const APPLICATION_STAGE_UNREADABLE_STAFF_NOTE =
  "This application's status could not be read just now, so no stage is shown for it. That is not a statement that it is a draft, that it has not been submitted, or that it is at the first stage — do not change its status, and do not tell the member where their application stands, on the strength of this screen. Reload in a moment.";

/**
 * The status was read and is not one of the five.
 *
 * Distinct from the note above because nothing is broken in the request: the
 * row really does hold this value, and the right response is to look at the
 * record rather than to reload. It still refuses stage zero, and it still
 * refuses telling the member a stage, because the trail above shows none.
 */
export const APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE =
  "This application's recorded status is not one of the stages ABCAC tracks, so no stage is shown for it. That is not a statement that it is a draft or that it has not been submitted. Check the record itself before changing the status, and do not tell the member where their application stands from this screen alone.";

/**
 * The status-change history could not be read.
 *
 * The reading this refuses is "nothing has happened to this application".
 * An empty history beside a status is an invitation to re-decide the
 * application, which is the one thing a reviewer must not do on a failed read.
 */
export const APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE =
  "The record of who moved this application, and when, could not be read just now. That is not a statement that nobody has moved it, or that the status shown is the one it was filed with — do not re-decide the application on the strength of this screen. Reload in a moment.";

/**
 * The history read returned no rows, and the viewer's access cannot read the
 * audit log at all.
 *
 * Migration 064 gives `admin_audit_log` no staff SELECT policy, on purpose, and
 * says so: "A staff user opening the Audit page therefore sees an empty table
 * rather than other people's actions." RLS filters rows; it does not raise an
 * error. So for the limited-staff tier an empty history is what a FULL history
 * looks like, and the empty-history sentence below would be a plain lie to
 * them. This one is printed instead.
 */
export const APPLICATION_HISTORY_HIDDEN_STAFF_NOTE =
  "The audit log is not readable with your access, so no history is listed here. That is not a statement that nobody has moved this application. Ask an ABCAC administrator for its history rather than concluding the status above has never been changed.";

/**
 * The history read succeeded, the viewer may read the audit log, and there is
 * genuinely no entry for this application.
 *
 * This sentence is allowed to say that no entry is recorded, because that is
 * true and a reviewer needs to know it. It is NOT allowed to say that nobody
 * moved the application, because the log does not support that claim for three
 * independent reasons, and all three are named here rather than left for the
 * reader to remember:
 *
 *   • A member's own submission (draft → submitted, written by
 *     src/app/(portal)/account/forms/actions.ts) is never audited. Every
 *     application therefore starts with no entry at all.
 *   • The audit insert in src/components/admin/app-status-control.tsx is
 *     wrapped in a try/catch marked "best-effort", so a status change whose
 *     log write failed left the status moved and no entry behind.
 *   • Entries predating that insert do not exist.
 *
 * Refusing to state a true absence would be its own bug — a reviewer who
 * cannot tell "no entry" from "not checked" is no better off. So the absence is
 * stated, and the inference is refused.
 */
export const APPLICATION_HISTORY_EMPTY_STAFF_NOTE =
  "No staff status change is recorded in the audit log for this application. That is not proof the status above was never changed by hand: a member's own submission is never recorded in the audit log, and a change whose log entry failed to write is absent from it too.";

/**
 * The history read was bounded and the bound was reached, so an application
 * showing no entry may simply have had its entries fall outside the window.
 *
 * This is the branch that makes the bound safe. The history is read for a whole
 * page of applications in one query ordered newest-first, so a bound that bites
 * drops the OLDEST entries — which belong to particular applications, not to
 * all of them evenly. Printing APPLICATION_HISTORY_EMPTY_STAFF_NOTE under those
 * rows would state an absence the read cannot support, which is the same class
 * of lie as stage zero on a failed read. So when the bound is reached, every
 * entry-less row says this instead.
 */
export const APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE =
  "More audit entries exist for the applications on this page than were read, so no history is listed for this one. That is not a statement that nobody has moved it — its entries may be among the ones not read. Open Audit Log for the full record.";

/**
 * Printed once above the list when the bounded history read hit its bound.
 *
 * Same rule as src/lib/admin-list-window.ts: a partial list never presents
 * itself as whole.
 */
export function applicationHistoryTruncatedNote(shown: number, total: number): string {
  return `Showing the ${shown} most recent audit entries of ${total} for the applications on this page. The rest are not listed here, not missing — the full record is under Audit Log.`;
}

/** The `action` value src/components/admin/app-status-control.tsx writes. */
export const APPLICATION_STATUS_AUDIT_ACTION = "application_status";

/** The `target_table` value every application audit row carries. */
export const APPLICATION_AUDIT_TARGET_TABLE = "applications";

// ─────────────────────────────────────────────────────────────────────────────
// "EVERY APPLICATION THAT IS NOT A DRAFT" — as a PostgREST filter
// ─────────────────────────────────────────────────────────────────────────────
//
// `applications.status` is `TEXT DEFAULT 'submitted'` (migration 001:105) —
// NULLABLE. And in SQL, `status <> 'draft'` evaluates to NULL, not TRUE, when
// `status IS NULL`, so PostgREST drops that row. A `.neq("status", "draft")`
// filter therefore means "not a draft AND the status is known", which is not
// what either staff list asking for it wanted.
//
// THE ASYMMETRY IS THE PROBLEM. Every reader in the member portal treats an
// unset status as submitted — `status ?? "submitted"` in
// applications-status-chip.tsx, account/page.tsx and payments/page.tsx, and an
// explicit `a.status === null || a.status === "submitted"` on the pay block at
// account/applications/page.tsx:215. So a NULL-status row shows the member a
// submitted application with a Pay button, and showed staff nothing at all:
// a member could pay a fee for an application no queue listed.
//
// HOW LIVE IS THIS TODAY? Honestly: latent. `status` has a default, so an
// INSERT that omits the column gets 'submitted', and both application writers
// (`account/forms/actions.ts:174`, `account/certification-sync/
// save-certification-sync.ts`) set it explicitly. A NULL needs an explicit
// `status: null` or a row written outside the app — a legacy import, or a hand
// edit in the Supabase table editor, which is how the owner has corrected rows
// before. The fix costs one filter, and the alternative is trusting that
// nobody ever writes one.
//
// Expressed as one exported constant rather than typed at each call site,
// because the failure is invisible in a code review: both spellings look
// correct, and only the SQL three-valued logic tells them apart.
// `tests/admin-application-visibility.test.ts` pins every staff list on
// `applications` to this constant.
export const APPLICATIONS_NOT_DRAFT_OR = "status.is.null,status.neq.draft";
