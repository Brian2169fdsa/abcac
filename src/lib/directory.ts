// ABCAC — public credential directory + verification lookup.
//
// Reads the `directory_credentials` VIEW (migrations 035 + 062), which is the
// privacy boundary: it exposes only name + credential + status + dates for
// ACTIVE certifications of APPROVED accounts that have NOT opted out — no
// email/phone/DOB/SSN/address/notes can leak, because those columns aren't in
// the view. Pending, rejected and deactivated accounts, and pending / expired /
// revoked credential rows, are excluded by the view itself. The view is granted
// to anon, so the public site reads it with the ordinary (anon) server client;
// no service role. Functions take the client as an argument so they're
// unit-testable.
//
// A credential whose status is still `active` but whose expiration date has
// passed stays in the view; both public pages label it "Expired" through
// `publicStatus` (nothing flips the row's status automatically).

import type { SupabaseClient } from "@supabase/supabase-js";

export interface PublicCredential {
  cert_number: string;
  cert_type: string;
  status: string;
  issued_date: string | null;
  expiration_date: string | null;
  full_name: string;
  last_name: string | null;
}

const VIEW = "directory_credentials";
const SELECT = "cert_number,cert_type,status,issued_date,expiration_date,full_name,last_name";

/** Longest certificate number / name fragment accepted from a public visitor. */
export const MAX_PUBLIC_QUERY_LENGTH = 64;
/** Shortest name fragment the /verify name search will run (no 1-letter sweeps). */
export const MIN_NAME_QUERY_LENGTH = 2;
/** Certificate numbers are unique per credential type only (migration 045). */
export const MAX_CERT_MATCHES = 10;

/** Normalize a cert number for exact lookup (trim, collapse spaces, upper). */
export function normalizeCertNumber(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

/** Escape PostgREST ilike wildcards in user input so they're matched literally. */
export function escapeLike(raw: string): string {
  return raw.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
}

/**
 * The exact-match ilike pattern for a visitor-supplied certificate number, or
 * null when it must not be looked up. `%`, `_` and `\` are escaped; `*` cannot
 * be escaped (PostgREST always rewrites it to `%`), so any input containing it
 * is refused — otherwise `?cert=*` or `?cert=AZ*` would turn an exact
 * verification into a wildcard sweep of the register.
 */
export function certLookupPattern(raw: string): string | null {
  const cn = normalizeCertNumber(raw);
  if (!cn || cn.length > MAX_PUBLIC_QUERY_LENGTH || cn.includes("*")) return null;
  return escapeLike(cn);
}

/**
 * Clean a visitor-supplied name fragment for a `%…%` ilike search: PostgREST's
 * `*` wildcard is dropped, whitespace collapsed, and the length capped. Returns
 * "" when nothing searchable is left.
 */
export function cleanNameQuery(raw: string): string {
  return raw.replace(/\*/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PUBLIC_QUERY_LENGTH).trim();
}

/** True when a name fragment is long enough for the /verify name search. */
export function isSearchableName(raw: string): boolean {
  return cleanNameQuery(raw).replace(/[\s'’.,\-%_\\]/g, "").length >= MIN_NAME_QUERY_LENGTH;
}

/**
 * Verify credentials by certification number. Returns every publicly listed
 * credential with exactly that number — usually one, but numbers are only
 * unique per credential type (historical "PS #52" and "AADC #52" both exist), so
 * a bare number can match several; `certType` narrows it to one. An empty array
 * covers unknown, opted-out, withdrawn and non-approved alike ("not verified").
 */
export async function lookupCredentials(
  sb: SupabaseClient,
  certNumber: string,
  certType?: string,
): Promise<PublicCredential[]> {
  return (await lookupCredentialsResult(sb, certNumber, certType)).rows;
}

export interface CredentialLookup {
  rows: PublicCredential[];
  /**
   * Set (to true) only when the register could not be read at all — a network
   * or database error. The public pages must say "temporarily unavailable" in
   * that case: "not found" would wrongly read as "this person is not certified".
   */
  unavailable?: true;
}

/** `lookupCredentials`, but tells a failed read apart from "no match". */
export async function lookupCredentialsResult(
  sb: SupabaseClient,
  certNumber: string,
  certType?: string,
): Promise<CredentialLookup> {
  const pattern = certLookupPattern(certNumber);
  if (!pattern) return { rows: [] };
  try {
    let q = sb.from(VIEW).select(SELECT).ilike("cert_number", pattern); // exact value, ilike for case-insensitivity
    const type = certType?.trim();
    if (type) q = q.eq("cert_type", type);
    const { data, error } = await q
      .order("cert_type", { ascending: true })
      .limit(MAX_CERT_MATCHES);
    if (error) return { rows: [], unavailable: true };
    return { rows: (data as PublicCredential[] | null) ?? [] };
  } catch {
    return { rows: [], unavailable: true };
  }
}

export interface DirectoryQuery {
  name?: string;
  certType?: string;
  limit?: number;
  offset?: number;
}

export interface DirectoryPage {
  rows: PublicCredential[];
  total: number;
  /** Set (to true) only when the register could not be read; see CredentialLookup. */
  unavailable?: true;
}

/** Search the public directory by name and/or credential type, paginated. */
export async function searchDirectory(
  sb: SupabaseClient,
  query: DirectoryQuery = {},
): Promise<DirectoryPage> {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const offset = Math.max(query.offset ?? 0, 0);

  try {
    let q = sb.from(VIEW).select(SELECT, { count: "exact" });
    const name = cleanNameQuery(query.name ?? "");
    if (name) q = q.ilike("full_name", `%${escapeLike(name)}%`);
    const certType = query.certType?.trim();
    if (certType && certType.toLowerCase() !== "all") q = q.eq("cert_type", certType);

    const { data, count, error, status } = await q
      .order("last_name", { ascending: true })
      .order("full_name", { ascending: true })
      .order("cert_number", { ascending: true }) // stable pages when names tie
      .range(offset, offset + limit - 1);

    // 416 / PGRST103 = a page past the last row (someone typed ?page=9999).
    // That is an empty page of a working register, not an outage.
    if (error && status !== 416 && error.code !== "PGRST103") return { rows: [], total: 0, unavailable: true };
    return { rows: (data as PublicCredential[] | null) ?? [], total: count ?? 0 };
  } catch {
    return { rows: [], total: 0, unavailable: true };
  }
}

/** Distinct credential types offered (for the directory filter + display). */
export const CREDENTIAL_TYPES = [
  "CAC",
  "CADAC",
  "AADC",
  "CCJP",
  "CCS",
  "CPS",
  "CPRS",
] as const;

/**
 * Human-readable label for a member's public-directory listing state, derived
 * from `profiles.directory_opt_out`. Shared by the member control and the admin
 * read-only indicator so both describe the state identically.
 */
export function directoryListingLabel(optOut: boolean | null | undefined): "Listed" | "Opted out" {
  return optOut ? "Opted out" : "Listed";
}

/** Arizona observes MST (UTC−7) all year — no daylight saving time. */
const ARIZONA_UTC_OFFSET_HOURS = -7;

/** Today's calendar date at the board (Arizona), as YYYY-MM-DD. */
export function arizonaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + ARIZONA_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
}

/**
 * True when an expiration date (YYYY-MM-DD…) is before today in Arizona. A
 * credential is valid THROUGH its expiration date, so the day itself is not
 * past. Missing or unparseable dates are treated as "no expiration".
 */
export function isPastExpiration(expiration: string | null | undefined, now: Date = new Date()): boolean {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(expiration ?? "");
  return m ? m[1] < arizonaToday(now) : false;
}

/** True when a credential is valid today (active + not past expiration). */
export function isCurrentlyValid(
  cred: Pick<PublicCredential, "status" | "expiration_date">,
  now: Date = new Date(),
): boolean {
  return cred.status === "active" && !isPastExpiration(cred.expiration_date, now);
}

/**
 * The one status the public pages show for a listed credential. The view only
 * returns `active` rows, so this is "active" or — once the expiration date has
 * passed — "expired". Anything else (should a non-active row ever appear) is
 * reported as "inactive", never as active.
 */
export type PublicStatus = "active" | "expired" | "inactive";

export function publicStatus(
  cred: Pick<PublicCredential, "status" | "expiration_date">,
  now: Date = new Date(),
): PublicStatus {
  if (cred.status === "active") return isPastExpiration(cred.expiration_date, now) ? "expired" : "active";
  return cred.status === "expired" ? "expired" : "inactive";
}

export const PUBLIC_STATUS_LABEL: Record<PublicStatus, string> = {
  active: "Active",
  expired: "Expired",
  inactive: "Not active",
};

/** Public verify-page link for a credential (relative; prefix with the site origin). */
export function verifyPath(certNumber: string, certType?: string | null): string {
  const sp = new URLSearchParams({ cert: certNumber });
  if (certType) sp.set("type", certType);
  return `/verify?${sp.toString()}`;
}
