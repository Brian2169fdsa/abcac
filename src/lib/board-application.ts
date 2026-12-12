/**
 * ABCAC — the inbound Board of Directors application, normalized.
 *
 * /api/board-application is open to the public: anyone can POST JSON to it. The
 * route used to destructure `body ?? {}` and write the values straight into
 * `contact_messages`, which means the shape of the row depended on whatever the
 * caller sent. A `fullName` that arrived as an object or an array was inserted
 * as-is, Postgres rejected the row, the attachment-less retry rejected it too —
 * and the application was lost, with only a server log to show for it. Length
 * was unbounded in the same way.
 *
 * This module is the one place that decides what a valid submission is. It is
 * pure, so the rules are tested directly rather than through the route (a route
 * module may not export anything but its handlers).
 *
 * ── ONE RULE THAT IS NOT ABOUT SHAPE ──────────────────────────────────────
 * This endpoint must never answer differently because the submitted email does
 * or does not already belong to an ABCAC member. On a certification body's site
 * that answer is a membership oracle: anyone could test an email address and
 * learn whether that person holds (or has applied for) an ABCAC credential. So
 * nothing here, and nothing in the route, reads `profiles`. A duplicate and a
 * first-time applicant get the identical response, and the form's own copy
 * tells an applicant who already has an account to sign in — which is advice
 * the page can give everybody without knowing anything about them.
 */

/** Caps: long enough for a real answer, short enough that nothing is unbounded. */
export const BOARD_APPLICATION_LIMITS = {
  /** Names, emails, phone numbers, job titles. */
  shortField: 300,
  /** The free-text answers ("why join", strengths, experience). */
  longField: 5000,
  /** Certifications a candidate may tick. */
  certifications: 20,
  /** Resume + references. */
  attachments: 5,
  /** Decoded bytes per attachment — matches the 8MB the form enforces. */
  attachmentBytes: 8 * 1024 * 1024,
} as const;

export type BoardApplicationAttachment = { filename: string; content: string };

export type BoardApplicationFields = {
  fullName: string;
  preferredName: string;
  email: string;
  phone: string;
  mailingAddress: string;
  jobTitle: string;
  organization: string;
  yearsInField: string;
  certifications: string[];
  certificationOther: string;
  whyJoin: string;
  strengths: string;
  experience: string;
  quarterlyMeetings: string;
  quarterlyExplain: string;
  committees: string;
  committeesExplain: string;
};

export type NormalizedBoardApplication = {
  fields: BoardApplicationFields;
  /** Only the attachments that are safe to store and forward. */
  attachments: BoardApplicationAttachment[];
  /** How many submitted attachments were dropped, for the server log. */
  droppedAttachments: number;
};

export type BoardApplicationResult =
  | { ok: true; value: NormalizedBoardApplication }
  /** `invalid_payload`: not an object, or a field of the wrong type.
   *  `missing_fields`: the four required answers are not all usable. */
  | { ok: false; error: "invalid_payload" | "missing_fields" };

/** A scalar the applicant may legitimately have typed; anything else is junk. */
function text(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return null; // object, array, function — not something a form field holds
}

/** Decoded size of a base64 string, without decoding it. */
export function base64Bytes(content: string): number {
  const clean = content.replace(/\s/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function normalizeBoardApplication(body: unknown): BoardApplicationResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid_payload" };
  const raw = body as Record<string, unknown>;
  const { shortField, longField } = BOARD_APPLICATION_LIMITS;

  const short = (key: string) => text(raw[key], shortField);
  const long = (key: string) => text(raw[key], longField);

  const fields: Record<string, string | string[]> = {};
  for (const [key, value] of [
    ["fullName", short("fullName")],
    ["preferredName", short("preferredName")],
    ["email", short("email")],
    ["phone", short("phone")],
    ["mailingAddress", long("mailingAddress")],
    ["jobTitle", short("jobTitle")],
    ["organization", short("organization")],
    ["yearsInField", short("yearsInField")],
    ["certificationOther", short("certificationOther")],
    ["whyJoin", long("whyJoin")],
    ["strengths", long("strengths")],
    ["experience", long("experience")],
    ["quarterlyMeetings", short("quarterlyMeetings")],
    ["quarterlyExplain", long("quarterlyExplain")],
    ["committees", short("committees")],
    ["committeesExplain", long("committeesExplain")],
  ] as const) {
    if (value === null) return { ok: false, error: "invalid_payload" };
    fields[key] = value;
  }

  if (raw.certifications !== undefined && raw.certifications !== null && !Array.isArray(raw.certifications)) {
    return { ok: false, error: "invalid_payload" };
  }
  fields.certifications = (Array.isArray(raw.certifications) ? raw.certifications : [])
    .map((item) => text(item, shortField))
    .filter((item): item is string => Boolean(item))
    .slice(0, BOARD_APPLICATION_LIMITS.certifications);

  const value = fields as unknown as BoardApplicationFields;
  // The four answers ABCAC cannot act on an application without. An email that
  // is not an email is as unusable as no email at all, and is reported the same
  // way — this endpoint gives a caller no finer-grained signal than that.
  if (!value.fullName || !value.phone || !value.whyJoin) return { ok: false, error: "missing_fields" };
  if (!/^\S+@\S+\.\S+$/.test(value.email)) return { ok: false, error: "missing_fields" };

  const submitted = Array.isArray(raw.attachments) ? raw.attachments : [];
  const usable: BoardApplicationAttachment[] = [];
  for (const item of submitted) {
    if (usable.length >= BOARD_APPLICATION_LIMITS.attachments) break;
    if (!item || typeof item !== "object") continue;
    const candidate = item as { filename?: unknown; content?: unknown };
    if (typeof candidate.filename !== "string" || typeof candidate.content !== "string") continue;
    const filename = candidate.filename.trim().slice(0, 200);
    if (!filename || !candidate.content) continue;
    if (base64Bytes(candidate.content) > BOARD_APPLICATION_LIMITS.attachmentBytes) continue;
    usable.push({ filename, content: candidate.content });
  }

  return {
    ok: true,
    value: { fields: value, attachments: usable, droppedAttachments: submitted.length - usable.length },
  };
}

/** The applicant-facing summary rows, in the order the office reads them. */
export function boardApplicationSummaryRows(fields: BoardApplicationFields): [string, string][] {
  const certs = fields.certifications.join(", ");
  return [
    ["Full Name", fields.fullName],
    ["Preferred Name", fields.preferredName],
    ["Email", fields.email],
    ["Phone", fields.phone],
    ["Mailing Address", fields.mailingAddress],
    ["Current Job Title", fields.jobTitle],
    ["Organization / Employer", fields.organization],
    ["Years in Field", fields.yearsInField],
    [
      "Certifications",
      [certs, fields.certificationOther]
        .filter(Boolean)
        .join(certs && fields.certificationOther ? ", Other: " : "Other: "),
    ],
    ["Why join the Board", fields.whyJoin],
    ["Strengths / skills", fields.strengths],
    ["Certification / credentialing / ethics experience", fields.experience],
    [
      "Available for quarterly meetings",
      [fields.quarterlyMeetings, fields.quarterlyExplain].filter(Boolean).join(" — "),
    ],
    ["Willing to join committees", [fields.committees, fields.committeesExplain].filter(Boolean).join(" — ")],
  ];
}
