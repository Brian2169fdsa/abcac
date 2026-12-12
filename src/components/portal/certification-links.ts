// Links into the Certification hub (/account/certification) with the path —
// and, when known, the credential — already chosen. Pure, no "use client", so
// server pages (Renewals, the dashboard) and the hub itself share one mapping.
//
// A member who clicks "Start Renewal" next to their CADAC should not have to
// pick "Recertification" and then "CAC / CADAC / AADC" again.

/** Renewal packets, by the workflow key the forms page opens (src/lib/form-library.ts). */
const RENEWAL_WORKFLOWS = ["renewal:counselor", "renewal:ccs", "renewal:ccjp", "renewal:cprs", "renewal:cps"];
/** Initial-application packets. */
const INITIAL_WORKFLOWS = [
  "initial:cac", "initial:cadac", "initial:aadc", "initial:ccs",
  "initial:ccjp", "initial:cprs", "initial:cps", "initial:pra",
];

export type CertificationPath = "initial" | "renewal";

/** The renewal packet for a credential the member holds ("CADAC" → "renewal:counselor"), or "". */
export function renewalWorkflowForCredential(certType: string | null | undefined): string {
  const type = (certType ?? "").trim().toUpperCase();
  if (["CAC", "CADAC", "AADC"].includes(type)) return "renewal:counselor";
  const key = `renewal:${type.toLowerCase()}`;
  return RENEWAL_WORKFLOWS.includes(key) ? key : "";
}

/** The initial-application packet for a credential ("CAC" → "initial:cac", "PR-A" → "initial:pra"), or "". */
export function initialWorkflowForCredential(certType: string | null | undefined): string {
  const key = `initial:${(certType ?? "").trim().toLowerCase().replace(/-/g, "")}`;
  return INITIAL_WORKFLOWS.includes(key) ? key : "";
}

/** The packet to preselect for a path + credential, or "" when the credential has none on that path. */
export function workflowForCredential(path: CertificationPath | null | undefined, certType: string | null | undefined): string {
  if (path === "renewal") return renewalWorkflowForCredential(certType);
  if (path === "initial") return initialWorkflowForCredential(certType);
  return "";
}

/** Reads ?path= from the hub URL; anything else means "let the member choose". */
export function parseCertificationPath(value: string | null | undefined): CertificationPath | null {
  return value === "initial" || value === "renewal" ? value : null;
}

/**
 * /account/certification with the path chosen, plus the credential when it has
 * a packet on that path. An unknown credential still opens the right path and
 * leaves the credential for the member to pick.
 */
export function certificationHubHref(path: CertificationPath, certType?: string | null): string {
  const credential = workflowForCredential(path, certType) && certType
    ? `&credential=${encodeURIComponent(certType.trim())}`
    : "";
  return `/account/certification?path=${path}${credential}`;
}
