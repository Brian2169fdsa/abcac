// ABCAC — labels for the admin member pickers (the "— Select member —"
// dropdowns on Send message, Create invoice, Issue certification and Request
// document).
//
// WHY: ABCAC has two accounts named "Brian Reinhart". A picker that shows the
// name alone is a coin flip — staff were invoicing and issuing credentials to
// whichever of the two the list happened to put first. Every picker now builds
// its options here, so one rule covers all of them: show the email beside the
// name, and if two options would still read the same, make them distinct.
//
// STAFF SURFACE ONLY. These labels render inside /admin. A member's email must
// not travel any further than that: never put one in a URL, a query string, a
// log line, a page <title> or an analytics event.

export interface MemberPickerProfile {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}

export interface MemberPickerOption {
  id: string;
  label: string;
}

/** Shown when a profile carries no email at all (a staff-created record). */
export const NO_EMAIL_LABEL = "no email on file";

/** Shown when a profile has neither a name nor an email. */
export const UNNAMED_MEMBER_LABEL = "Unnamed member";

/** A profile's display name, or "" when it has none. */
export function memberDisplayName(profile: MemberPickerProfile): string {
  return [profile.first_name, profile.last_name]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * One picker option's text: `Name (email)`.
 *
 * - no name  → the email stands alone, rather than printing "(email)" with an
 *   empty name in front of it;
 * - no email → "Name (no email on file)", never "Name ()" or "Name (null)",
 *   both of which the old inline label builders produced;
 * - neither  → "Unnamed member".
 */
export function memberPickerLabel(profile: MemberPickerProfile): string {
  const name = memberDisplayName(profile);
  const email = (profile.email ?? "").trim();
  if (name && email) return `${name} (${email})`;
  if (name) return `${name} (${NO_EMAIL_LABEL})`;
  if (email) return email;
  return UNNAMED_MEMBER_LABEL;
}

/**
 * Build every option for a picker, guaranteeing no two read the same.
 *
 * The email normally separates two same-named accounts by itself. When it
 * cannot — two "Brian Reinhart" rows that share an address, or two rows with no
 * email at all — the first eight characters of the account id are appended, so
 * staff always have something to tell the options apart by. (The id is already
 * public to staff: it is the /admin/members/<id> URL.)
 */
export function memberPickerOptions(profiles: MemberPickerProfile[]): MemberPickerOption[] {
  const counts = new Map<string, number>();
  for (const profile of profiles) {
    const label = memberPickerLabel(profile);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return profiles.map((profile) => {
    const label = memberPickerLabel(profile);
    return {
      id: profile.id,
      label: (counts.get(label) ?? 0) > 1 ? `${label} · ${profile.id.slice(0, 8)}` : label,
    };
  });
}
