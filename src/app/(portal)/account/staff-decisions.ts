/**
 * MEMBER-FACING STAFF DECISIONS — pure helpers shared by the account pages.
 *
 * These decide WHICH staff-written values a member is shown and when, so the
 * rules live in one testable place instead of being re-derived in JSX. Nothing
 * here does I/O, and everything returned is plain text for React to escape.
 *
 * Only columns that are already member-facing are handled here:
 *   • `admin_notes` on ceu_records / documents / applications /
 *     name_change_requests / reciprocity_requests — the reviewer note staff are
 *     told is "shared with the member" and that migration 048 already copies
 *     into the member's notification.
 *   • `verification_result` on verification_requests — the outcome the member
 *     also receives as a letter — and its `admin_notes` (migration 059), the
 *     reason staff may record with the decision.
 *   • testing_requests `admin_notes` — a mixed "staff or member-facing" field,
 *     so it is only surfaced in the two states where the same text has already
 *     been sent to the member (see testingMemberNote).
 * Internal fields (profiles.account_review_notes, testing_requests.smt_notes,
 * Stripe ids, reviewer ids) are deliberately not handled anywhere in this file.
 */

/** Trimmed note text, or null when there is nothing worth rendering. */
export function staffNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

// ── CEU records ─────────────────────────────────────────────────────────────

export interface CeuDecision {
  /** The reviewer note to show, if any. */
  note: string | null;
  /** True when the record was rejected and staff recorded no reason. */
  reasonMissing: boolean;
}

/**
 * What to show under a CEU record. A note is shown on rejected records and on
 * approved ones when staff left one. Pending records show nothing: a note left
 * over from an earlier decision would read as the current one.
 */
export function ceuDecision(record: { status?: string | null; admin_notes?: unknown }): CeuDecision {
  const status = (record.status ?? "").toLowerCase();
  if (status !== "rejected" && status !== "approved") return { note: null, reasonMissing: false };
  const note = staffNote(record.admin_notes);
  return { note, reasonMissing: status === "rejected" && !note };
}

// ── Requests (name change / verification / reciprocity) ─────────────────────

/** "Verified" / "Not verified" for a decided verification request, else null. */
export function verificationOutcomeLabel(result: unknown): string | null {
  if (result === "verified") return "Verified";
  if (result === "not_verified") return "Not verified";
  return null;
}

export interface VerificationDecision {
  /** "Verified" / "Not verified", or null while the request is undecided. */
  outcome: string | null;
  /** Staff note recorded with the decision ("Note from ABCAC"), if any. */
  note: string | null;
}

/**
 * What a member is shown under a verification request. The staff note
 * (verification_requests.admin_notes, migration 059) is only surfaced once the
 * request is decided: a reopened request can still carry the note from the
 * earlier decision, and that would read as the current answer. Works on rows
 * from a database without the column (admin_notes is simply undefined).
 */
export function verificationDecision(record: {
  status?: string | null;
  verification_result?: unknown;
  admin_notes?: unknown;
}): VerificationDecision {
  const status = (record.status ?? "").toLowerCase();
  const decided = status === "completed" || status === "rejected";
  if (!decided) return { outcome: null, note: null };
  return { outcome: verificationOutcomeLabel(record.verification_result), note: staffNote(record.admin_notes) };
}

// ── Exam pre-registration (testing_requests) ────────────────────────────────

/**
 * testing_requests.admin_notes is labelled "Staff or member-facing note" in
 * the admin console, so it can hold either. It is only sent to the member
 * (email, notification, message) when staff put the request on hold or cancel
 * it — those are the only states where it is shown here.
 */
export function testingMemberNote(status: string | null | undefined, adminNotes: unknown): string | null {
  if (status !== "on_hold" && status !== "cancelled") return null;
  return staffNote(adminNotes);
}

/** One-line summary of the accommodations the member asked for on the request. */
export function accommodationsSummary(requested: unknown, detail: unknown): string {
  if (!requested) return "Not requested";
  const text = staffNote(detail);
  return text ? `Requested — ${text}` : "Requested";
}

export interface SupportingDocument {
  name: string;
  path: string;
}

/**
 * The supporting documents stored on a testing request, limited to well-formed
 * entries inside the member's own storage folder (the only paths their storage
 * policy can open anyway).
 */
export function ownSupportingDocuments(value: unknown, memberId: string): SupportingDocument[] {
  if (!Array.isArray(value) || !memberId) return [];
  const prefix = `${memberId}/`;
  const documents: SupportingDocument[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { name, path } = entry as { name?: unknown; path?: unknown };
    if (typeof path !== "string" || !path.startsWith(prefix)) continue;
    documents.push({ name: staffNote(name) ?? "Document", path });
  }
  return documents;
}

function formatDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function formatAmount(cents: number | null | undefined): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * "Paid $150.00 on Jan 5, 2026" for a paid request, "Payment refunded" for a
 * refunded one, null while unpaid (the page already shows a payment prompt).
 * The amount comes from the linked payment record and is omitted when unknown.
 */
export function testingPaymentSummary(
  paymentStatus: string | null | undefined,
  paidAt: string | null | undefined,
  amountCents: number | null | undefined,
): string | null {
  const amount = formatAmount(amountCents);
  if (paymentStatus === "refunded") return amount ? `Payment refunded (${amount})` : "Payment refunded";
  if (paymentStatus !== "paid") return null;
  const day = formatDay(paidAt);
  return ["Paid", amount, day ? `on ${day}` : null].filter(Boolean).join(" ");
}

// ── Dashboard action items after a staff decision ───────────────────────────

export interface DecisionCeu {
  id: string;
  status?: string | null;
  course_name?: string | null;
  submitted_at?: string | null;
  reviewed_at?: string | null;
}
export interface DecisionDocument {
  id: string;
  status?: string | null;
  document_type?: string | null;
  uploaded_at?: string | null;
  reviewed_at?: string | null;
}
export interface DecisionApplication {
  id: string;
  status?: string | null;
  app_type?: string | null;
  cert_type?: string | null;
  submitted_at?: string | null;
  reviewed_at?: string | null;
}

/** Same shape as the dashboard's existing Action Items cards. */
export interface DecisionActionItem {
  id: "rejected-ceus" | "documents-need-attention" | "application-not-approved";
  title: string;
  detail: string;
  href: string;
  cta: string;
}

const DAY_MS = 86_400_000;

function time(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function key(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/**
 * Items that need the member's attention because staff decided against
 * something: a CEU entry or document that was not accepted, or an application
 * that was not approved.
 *
 * A decision stops being an action item once the member has replaced the
 * record (a later CEU entry for the same course, a later upload of the same
 * document type, a later application of the same kind) or, for outright
 * rejections, once it is older than `windowDays` — the record stays visible on
 * its own page, it just stops nagging. A document marked "needs revision" is
 * an open request from staff, so it stays until it is replaced.
 */
export function buildDecisionActionItems(input: {
  ceus?: DecisionCeu[] | null;
  documents?: DecisionDocument[] | null;
  applications?: DecisionApplication[] | null;
  asOf?: Date;
  windowDays?: number;
}): DecisionActionItem[] {
  const now = (input.asOf ?? new Date()).getTime();
  const cutoff = now - (input.windowDays ?? 30) * DAY_MS;
  const ceus = input.ceus ?? [];
  const documents = input.documents ?? [];
  const applications = input.applications ?? [];
  const recent = (decidedAt: number | null) => decidedAt !== null && decidedAt >= cutoff;
  const items: DecisionActionItem[] = [];

  const rejectedCeus = ceus.filter((r) => {
    if (r.status !== "rejected") return false;
    const submitted = time(r.submitted_at);
    if (!recent(time(r.reviewed_at) ?? submitted)) return false;
    const course = key(r.course_name);
    return !ceus.some(
      (other) =>
        other.id !== r.id &&
        other.status !== "rejected" &&
        course !== "" &&
        key(other.course_name) === course &&
        (time(other.submitted_at) ?? 0) > (submitted ?? 0),
    );
  });
  if (rejectedCeus.length > 0) {
    const n = rejectedCeus.length;
    items.push({
      id: "rejected-ceus",
      title: `${n} CEU ${plural(n, "entry was", "entries were")} not approved`,
      detail: `Open the CEU Tracker to see ABCAC's note on ${plural(n, "it", "each one")}.`,
      href: "/account/ceus",
      cta: "Review →",
    });
  }

  const openDocuments = documents.filter((d) => {
    if (d.status !== "rejected" && d.status !== "needs_revision") return false;
    const uploaded = time(d.uploaded_at);
    if (d.status === "rejected" && !recent(time(d.reviewed_at) ?? uploaded)) return false;
    const type = key(d.document_type);
    return !documents.some(
      (other) =>
        other.id !== d.id &&
        other.status !== "rejected" &&
        other.status !== "needs_revision" &&
        type !== "" &&
        key(other.document_type) === type &&
        (time(other.uploaded_at) ?? 0) > (uploaded ?? 0),
    );
  });
  if (openDocuments.length > 0) {
    const n = openDocuments.length;
    items.push({
      id: "documents-need-attention",
      title: `${n} document${plural(n, " needs", "s need")} your attention`,
      detail: `ABCAC did not accept ${plural(n, "a document", "some documents")} as uploaded. Check the review notes and upload a replacement.`,
      href: "/account/documents",
      cta: "Review →",
    });
  }

  const rejectedApplication = applications.find((a) => {
    if (a.status !== "rejected") return false;
    const submitted = time(a.submitted_at);
    if (!recent(time(a.reviewed_at) ?? submitted)) return false;
    return !applications.some(
      (other) =>
        other.id !== a.id &&
        key(other.app_type) === key(a.app_type) &&
        key(other.cert_type) === key(a.cert_type) &&
        // A draft has no submitted_at yet; starting one counts as moving on.
        (other.status === "draft" || (time(other.submitted_at) ?? 0) > (submitted ?? 0)),
    );
  });
  if (rejectedApplication) {
    const label = rejectedApplication.cert_type?.trim() || key(rejectedApplication.app_type).replace(/_/g, " ");
    items.push({
      id: "application-not-approved",
      title: label ? `Your ${label} application was not approved` : "Your application was not approved",
      detail: "Open Application Status for the reviewer note.",
      href: "/account/applications",
      cta: "View →",
    });
  }

  return items;
}
