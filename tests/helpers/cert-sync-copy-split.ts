// ABCAC — which of src/lib/cert-sync-refusal-copy.ts's exports each test file
// reviews.
//
// The module's copy is reviewed in two places, because its two halves are
// proved by different means: the REFUSALS, in tests/cert-sync-refusal-cause.ts,
// against scenarios that all return `ok: false`; and the SUCCESS sentences,
// plus the pure chooser between them, in tests/cert-sync-success-truth.test.ts,
// against saves that return `ok: true`.
//
// The list lives here rather than in either test file so that both can import
// it without importing each other — a test file that imports another test file
// registers its suites twice. Each side cross-checks this list against its own
// independently written fixture, in both directions, and pins its length, so
// an export cannot be reviewed in neither file and this list cannot be
// shortened to make room for one.

/** Reviewed in tests/cert-sync-success-truth.test.ts, not in the refusal file. */
export const REVIEWED_IN_SUCCESS_TRUTH = [
  "CERT_SYNC_DRAFT_SAVED",
  "CERT_SYNC_SUBMITTED",
  "CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN",
  "certSyncSavedNotice",
] as const;
