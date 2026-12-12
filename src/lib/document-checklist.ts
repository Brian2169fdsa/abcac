// ABCAC — the document taxonomy and the "required documents" checklist.
//
// Two things used to live inside components and drifted apart:
//
//   * the list of document types a member may upload (components/document-
//     upload.tsx), and
//   * the per-credential checklist of documents a packet actually needs
//     (account/documents/page.tsx), which the member DASHBOARD did not read at
//     all — the dashboard only counted staff-raised document_requests, so it
//     reported "Required documents submitted" while the Documents page showed
//     four items still "Needed".
//
// Both now come from here, so the dashboard step, the Documents page checklist
// and the upload form cannot disagree. Everything in this module is pure.

/**
 * The document types a member may file against. `documents.document_type` is
 * free text in the schema (001, and see migration 058), but an upload should
 * still carry one of these instead of whatever free text a staff member typed
 * into a document request.
 */
export const STANDARD_DOCUMENT_TYPES = [
  "Education Verification (Degree/Transcript)",
  "Experience Documentation (Hours Log)",
  "Training Verification (Certificate)",
  "Supervision Agreement",
  "CEU Certificate of Completion",
  "ID / Government Photo ID",
  "IC&RC Reciprocity Documents",
  "Other",
] as const;

export type StandardDocumentType = (typeof STANDARD_DOCUMENT_TYPES)[number];

/** The catch-all every unrecognized request falls back to. */
export const FALLBACK_DOCUMENT_TYPE: StandardDocumentType = "Other";

/** Trimmed + lower-cased, for keyword comparison. */
function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Keywords that map free text onto a standard type. Order matters: the first
 * standard type whose keywords appear in the text wins.
 */
const TYPE_KEYWORDS: Array<{ type: StandardDocumentType; keywords: string[] }> = [
  { type: "Education Verification (Degree/Transcript)", keywords: ["education", "transcript", "degree", "diploma"] },
  { type: "Experience Documentation (Hours Log)", keywords: ["experience", "hours log", "work history", "employment"] },
  { type: "CEU Certificate of Completion", keywords: ["ceu", "continuing education"] },
  { type: "Training Verification (Certificate)", keywords: ["training"] },
  { type: "Supervision Agreement", keywords: ["supervision", "supervisor", "supervisee"] },
  { type: "ID / Government Photo ID", keywords: ["photo id", "government id", "driver", "passport", "identification"] },
  { type: "IC&RC Reciprocity Documents", keywords: ["ic&rc", "icrc", "reciprocity"] },
];

/**
 * Map the free text of a document_requests row onto a standard document type,
 * so an upload made against a request stores a real type (and points at the
 * request through `documents.request_id`) instead of smuggling the request's
 * wording through `document_type`.
 *
 * An exact standard type is returned unchanged; anything unrecognized becomes
 * "Other" — the request itself still carries the staff wording.
 */
export function standardDocumentTypeFor(requestLabel: string | null | undefined): StandardDocumentType {
  const text = norm(requestLabel);
  if (!text) return FALLBACK_DOCUMENT_TYPE;
  const exact = STANDARD_DOCUMENT_TYPES.find((t) => norm(t) === text);
  if (exact) return exact;
  const byKeyword = TYPE_KEYWORDS.find((entry) => entry.keywords.some((k) => text.includes(k)));
  return byKeyword?.type ?? FALLBACK_DOCUMENT_TYPE;
}

// ── Required-documents checklist ─────────────────────────────────────────────

export interface ChecklistRequirement {
  /** Member-facing label. */
  label: string;
  /** Keywords matched against an uploaded document_type (normalized). */
  keywords: string[];
}

const ID_ITEM: ChecklistRequirement = { label: "Government Photo ID", keywords: ["photo id", "government id", "driver", "passport", "identification"] };
const EDU_ITEM: ChecklistRequirement = { label: "Education Verification (transcript)", keywords: ["education", "transcript", "degree", "diploma"] };
const EXP_ITEM: ChecklistRequirement = { label: "Experience Documentation (hours log)", keywords: ["experience", "hours log", "work history"] };
const TRAIN_ITEM: ChecklistRequirement = { label: "Training Verification (certificate)", keywords: ["training"] };
const SUP_ITEM: ChecklistRequirement = { label: "Clinical Supervision Documentation", keywords: ["supervision", "supervisor"] };

export const DEFAULT_CHECKLIST: ChecklistRequirement[] = [ID_ITEM, EDU_ITEM, EXP_ITEM, TRAIN_ITEM];

export const CREDENTIAL_CHECKLIST: Record<string, ChecklistRequirement[]> = {
  CAC: [ID_ITEM, EDU_ITEM, EXP_ITEM],
  CADAC: [ID_ITEM, EDU_ITEM, EXP_ITEM],
  AADC: [ID_ITEM, EDU_ITEM, EXP_ITEM],
  CCS: [ID_ITEM, EDU_ITEM, EXP_ITEM, SUP_ITEM],
  CCJP: [ID_ITEM, EDU_ITEM, EXP_ITEM],
  CPRS: [ID_ITEM, EDU_ITEM, EXP_ITEM, TRAIN_ITEM],
  CPS: [ID_ITEM, EDU_ITEM, EXP_ITEM, TRAIN_ITEM],
};

/** The checklist that applies to a member, by their most recent credential. */
export function requirementsFor(credential: string | null | undefined): ChecklistRequirement[] {
  const key = (credential ?? "").trim().toUpperCase();
  return CREDENTIAL_CHECKLIST[key] ?? DEFAULT_CHECKLIST;
}

/** The fields of a `documents` row this module needs. */
export interface ChecklistDocument {
  document_type?: string | null;
  status?: string | null;
}

export interface ChecklistEntry extends ChecklistRequirement {
  /** A document of this kind is on file (whatever its review status). */
  present: boolean;
  /** Review status of the document counted, or null when none is on file. */
  status: string | null;
  /**
   * The requirement is met: a document is on file and was not rejected. A
   * rejected upload leaves the requirement outstanding — the member has to
   * send another one, which is exactly what the checklist must say.
   */
  satisfied: boolean;
}

/**
 * Match the member's uploads against their checklist. For each requirement the
 * best document wins: an approved or pending upload counts, a rejected one
 * only reports the rejection.
 */
export function buildDocumentChecklist(
  docs: ChecklistDocument[],
  credential: string | null | undefined,
): ChecklistEntry[] {
  return requirementsFor(credential).map((item) => {
    const matching = docs.filter((d) => {
      const type = norm(d.document_type);
      return Boolean(type) && item.keywords.some((k) => type.includes(k));
    });
    const accepted = matching.find((d) => norm(d.status) === "approved")
      ?? matching.find((d) => norm(d.status) !== "rejected");
    const counted = accepted ?? matching[0];
    return {
      ...item,
      present: Boolean(counted),
      status: counted?.status ?? null,
      satisfied: Boolean(accepted),
    };
  });
}

/** How many checklist requirements are still outstanding (0 = checklist done). */
export function countOutstandingRequiredDocuments(
  docs: ChecklistDocument[],
  credential: string | null | undefined,
): number {
  return buildDocumentChecklist(docs, credential).filter((entry) => !entry.satisfied).length;
}
