// Matching helpers for the imported legacy member roster: normalize the messy
// real-world identifiers (emails, free-text cert numbers) and decide whether a
// signup corresponds to a historical record. Pure functions — used by the
// import script, the invite script, and the admin approvals view.

import { formatDate } from "@/lib/format";

export interface LegacyMemberRecord {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  cert_type: string | null;
  cert_number: string | null;
  expiration_date: string | null;
  claimed_by: string | null;
}

export const CREDENTIAL_TYPES = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS"] as const;

export function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

/** Strip a person's name down to something comparable: case, punctuation and
 *  doubled spaces out ("  Pat  O'Jones-Smith " -> "pat ojonessmith"). */
export function normalizePersonName(
  first: string | null | undefined,
  last: string | null | undefined,
): string {
  return [first, last]
    .map((part) => (part ?? "").toLowerCase().replace(/[^a-z]/g, ""))
    .filter(Boolean)
    .join(" ");
}

/** Strip a cert number down to its comparable core (drop credential prefixes,
 *  separators, and leading zeros): "CADAC-04471" -> "4471". */
export function normalizeCertNumber(raw: string | null | undefined): string {
  let value = (raw ?? "").trim().toUpperCase();
  for (const credential of CREDENTIAL_TYPES) {
    if (value.startsWith(credential)) {
      value = value.slice(credential.length);
      break;
    }
  }
  value = value.replace(/[^0-9A-Z]/g, "").replace(/^0+(?=\d)/, "");
  return value;
}

/** Tokenize a member's free-text self-reported numbers ("CADAC 4471, 887"). */
export function selfReportedTokens(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(/[,;\n]+/)
    .map((token) => normalizeCertNumber(token))
    .filter((token) => token.length >= 2);
}

/** How a signup was tied to a roster record. Email and cert number identify a
 *  person; a name on its own only suggests one. */
export type LegacyMatchBasis = "email" | "cert_number" | "name";

export interface LegacyMatch {
  record: LegacyMemberRecord;
  matchedBy: LegacyMatchBasis;
  /** `exact` for an email or cert-number hit, `possible` for a name-only one. */
  confidence: "exact" | "possible";
  /** Set on a name-only match when more than one person on the roster carries
   *  that name, so staff are told to check before linking. */
  ambiguous: boolean;
}

export interface LegacySignup {
  email: string | null | undefined;
  submittedCertNumbers: string | null | undefined;
  /** The names the member typed at signup. Optional — omitted, no name matching
   *  happens at all (a nameless signup must never match the whole roster). */
  firstName?: string | null;
  lastName?: string | null;
}

const BASIS_RANK: Record<LegacyMatchBasis, number> = { email: 0, cert_number: 1, name: 2 };

/**
 * Match a signup against the legacy roster, strongest basis first.
 *
 * Each roster record is returned at most once, on the strongest basis that hits
 * it: the member's email (people keep their address), then a cert number they
 * self-reported at signup, then — only as a "possible" match — their name, which
 * is how staff find someone who signed up with a new email and could not
 * remember their number. A name match where two different people on the roster
 * share that name is flagged `ambiguous`: it is a prompt to check, not a link to
 * make.
 */
export function matchLegacyRecords(
  records: LegacyMemberRecord[],
  signup: LegacySignup,
): LegacyMatch[] {
  const email = normalizeEmail(signup.email);
  const tokens = new Set(selfReportedTokens(signup.submittedCertNumbers));
  const name = normalizePersonName(signup.firstName, signup.lastName);

  // Does this name belong to more than one person on the roster? Distinct
  // non-empty emails are the only reliable tell: one person holding several
  // credentials has several rows under one address, two people who happen to
  // share a name have two addresses.
  const emailsForName = new Set(
    records
      .filter((record) => name && normalizePersonName(record.first_name, record.last_name) === name)
      .map((record) => normalizeEmail(record.email))
      .filter(Boolean),
  );
  const nameIsAmbiguous = emailsForName.size > 1;

  const matches: LegacyMatch[] = [];
  for (const record of records) {
    if (email && normalizeEmail(record.email) === email) {
      matches.push({ record, matchedBy: "email", confidence: "exact", ambiguous: false });
      continue;
    }
    const recordNumber = normalizeCertNumber(record.cert_number);
    if (recordNumber && tokens.has(recordNumber)) {
      matches.push({ record, matchedBy: "cert_number", confidence: "exact", ambiguous: false });
      continue;
    }
    if (name && normalizePersonName(record.first_name, record.last_name) === name) {
      matches.push({ record, matchedBy: "name", confidence: "possible", ambiguous: nameIsAmbiguous });
    }
  }
  // Stable sort: exact hits above possible ones, record order kept within a basis.
  return matches
    .map((match, index) => ({ match, index }))
    .sort((a, b) =>
      BASIS_RANK[a.match.matchedBy] - BASIS_RANK[b.match.matchedBy] || a.index - b.index,
    )
    .map(({ match }) => match);
}

/** What the match was found on, in words for the admin chip. */
export function describeLegacyMatchBasis(match: LegacyMatch): string {
  if (match.matchedBy === "email") return "same email";
  if (match.matchedBy === "cert_number") return "cert number they reported";
  return match.ambiguous ? "name only — more than one on the roster" : "name only";
}

/**
 * The four fields the Legacy Member Records page shows for a roster row — name,
 * email, credential (type + number) and expiration — so the Approvals queue can
 * show staff the same identifying detail they would go to that page to read,
 * instead of a name and nothing else. Dates go through @/lib/format, like every
 * other date the app renders.
 */
export function legacyRecordFields(record: LegacyMemberRecord): {
  name: string;
  email: string;
  credential: string;
  expires: string;
} {
  return {
    name: [record.first_name, record.last_name].filter(Boolean).join(" ") || "Unnamed record",
    email: (record.email ?? "").trim() || "no email on file",
    credential:
      [record.cert_type, record.cert_number ? `#${record.cert_number}` : null]
        .filter(Boolean)
        .join(" ") || "no credential on file",
    expires: record.expiration_date ? formatDate(record.expiration_date) : "no expiration on file",
  };
}

/** One-line human summary of a legacy record for admin display. */
export function describeLegacyRecord(record: LegacyMemberRecord): string {
  const name = [record.first_name, record.last_name].filter(Boolean).join(" ") || "Unnamed record";
  const credential = [record.cert_type, record.cert_number ? `#${record.cert_number}` : null].filter(Boolean).join(" ");
  const expires = record.expiration_date ? `expires ${record.expiration_date}` : "no expiration on file";
  return [name, credential, expires].filter(Boolean).join(" · ");
}
