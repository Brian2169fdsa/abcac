/**
 * Seeded test accounts. The local stack seeds these to match
 * e2e/fixtures/SEED-CONTRACT.md; nothing here is created by the suite.
 *
 * Every value can be overridden by environment variable:
 *   E2E_<ROLE>_EMAIL        default <role>@test.local
 *   E2E_<ROLE>_PASSWORD     default E2E_PASSWORD, else Test-Passw0rd!
 *   E2E_<ROLE>_FIRST_NAME / E2E_<ROLE>_LAST_NAME
 *   E2E_HOLDER_CERT_TYPE / E2E_HOLDER_CERT_NUMBER
 *   E2E_HOLDER_INVOICE_NUMBER / E2E_HOLDER_INVOICE_DESCRIPTION
 *   E2E_CANDIDATE_EXAM_CODE
 */
export type Role = "applicant" | "pending" | "holder" | "candidate" | "expired" | "staff" | "superadmin";

export const ROLES: Role[] = ["applicant", "pending", "holder", "candidate", "expired", "staff", "superadmin"];

export interface Account {
  role: Role;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  /** "First Last", as the portal top bar and the admin lists show it. */
  fullName: string;
}

export const DEFAULT_PASSWORD = "Test-Passw0rd!";

const DEFAULT_NAMES: Record<Role, [string, string]> = {
  applicant: ["Avery", "Applicant"],
  pending: ["Parker", "Pending"],
  holder: ["Harper", "Holder"],
  candidate: ["Casey", "Candidate"],
  expired: ["Emery", "Expired"],
  staff: ["Sam", "Staff"],
  superadmin: ["Sasha", "Superadmin"],
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function account(role: Role): Account {
  const key = role.toUpperCase();
  const firstName = env(`E2E_${key}_FIRST_NAME`) ?? DEFAULT_NAMES[role][0];
  const lastName = env(`E2E_${key}_LAST_NAME`) ?? DEFAULT_NAMES[role][1];
  return {
    role,
    email: env(`E2E_${key}_EMAIL`) ?? `${role}@test.local`,
    password: env(`E2E_${key}_PASSWORD`) ?? env("E2E_PASSWORD") ?? DEFAULT_PASSWORD,
    firstName,
    lastName,
    fullName: `${firstName} ${lastName}`,
  };
}

export const accounts: Record<Role, Account> = {
  applicant: account("applicant"),
  pending: account("pending"),
  holder: account("holder"),
  candidate: account("candidate"),
  expired: account("expired"),
  staff: account("staff"),
  superadmin: account("superadmin"),
};

/** Roles that are approved members (land on the full portal after sign-in). */
export const MEMBER_ROLES: Role[] = ["applicant", "holder", "candidate", "expired"];
/** Roles that can open the Admin Console. */
export const STAFF_ROLES: Role[] = ["staff", "superadmin"];

/** Seeded records the journeys look up by value. */
export const seed = {
  holder: {
    /** Must be CAC, CADAC or AADC: journey 5 files the counselor recertification packet. */
    certType: env("E2E_HOLDER_CERT_TYPE") ?? "CADAC",
    certNumber: env("E2E_HOLDER_CERT_NUMBER") ?? "E2E-CADAC-0001",
    invoiceNumber: env("E2E_HOLDER_INVOICE_NUMBER") ?? "INV-E2E-0001",
    invoiceDescription: env("E2E_HOLDER_INVOICE_DESCRIPTION") ?? "E2E seeded records fee",
    /** Subject of the one staff-authored message the holder already has. */
    messageSubject: env("E2E_HOLDER_MESSAGE_SUBJECT") ?? "E2E seeded welcome message",
  },
  candidate: {
    examCode: env("E2E_CANDIDATE_EXAM_CODE") ?? "ADC",
  },
};
