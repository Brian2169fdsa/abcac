/**
 * Splitting one full name into the three columns `profiles` keeps.
 *
 * WHY THIS FILE EXISTS
 *   A name change request stores what the member typed as ONE string,
 *   `name_change_requests.new_name`. `profiles` keeps `first_name`,
 *   `middle_name` and `last_name`, and those three are what prints on a
 *   certificate. Something has to split the one into the three.
 *
 *   Until now TWO things did, and they disagreed:
 *
 *     decide-request.ts (an admin clicking Approve)
 *       "Maria de la Cruz" → first "Maria", middle "de", last "la Cruz"
 *     parseFullName in automation/registry.ts (the automation applying it)
 *       "Maria de la Cruz" → first "Maria", middle "de la", last "Cruz"
 *
 *   So the same approved request printed a different name on the certificate
 *   depending on which path applied it. Whichever rule is right, two cannot be.
 *   This is the one rule; both call sites use it.
 *
 * WHAT THE RULE IS, AND WHAT IT CANNOT DO
 *   A full name cannot be split correctly by any rule, in any language. What a
 *   rule CAN do is be right about the cases that actually turn up on an ABCAC
 *   roster and never silently mangle the rest:
 *
 *     1. One token is a first name, nothing else. ("Cher")
 *     2. Two tokens are first and last. ("Jane Smith")
 *     3. A SUFFIX ("Jr", "Sr", "II".."V", with or without a full stop) belongs
 *        with the surname, never read as one. "Hank Williams Jr" has the
 *        surname "Williams Jr", not "Jr".
 *     4. A surname PARTICLE ("de", "de la", "van", "van der", "von", "del",
 *        "dos", "mac", "o'", …) starts the surname and takes everything after
 *        it. "Maria de la Cruz" has the surname "de la Cruz" — the half that
 *        both old versions got wrong, and the half that ends up on a
 *        certificate.
 *     5. Anything else with three or more tokens: the middle tokens are middle
 *        names and the last token is the surname. ("Jane Anne Marie Smith")
 *
 *   It is still a heuristic. A member whose surname is two plain words with no
 *   particle ("Mary Lou Van Houten" typed without the particle casing, say) is
 *   split wrongly, and no rule can tell. That is why the admin console shows
 *   the name it wrote — see decide-request.ts — so a human can correct it in
 *   the member cockpit rather than discovering it on a printed certificate.
 */

/** Suffixes that are part of a surname, lowercased and without punctuation. */
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

/**
 * Tokens that BEGIN a surname. Everything from the first of these onwards is
 * the surname, so a particle chain ("de la", "van der") needs no special case.
 */
const PARTICLES = new Set([
  "de", "del", "della", "der", "di", "da", "das", "dos", "du",
  "la", "le", "lo", "las", "los",
  "van", "von", "ter", "ten",
  "bin", "binte", "bint", "ibn", "al", "el",
  "mac", "mc", "fitz", "ap", "ben", "abu",
  "st", "ste", "san", "santa",
  "o", // O' Brien typed with a space
]);

export interface SplitName {
  first: string;
  middle: string | null;
  last: string;
}

const bare = (token: string) => token.replace(/[.,'’]/g, "").toLowerCase();

/**
 * Split a full name into first / middle / last.
 *
 * Always returns all three keys, `middle` explicitly null when there is none,
 * so a caller writing a patch cannot leave a stale middle name behind.
 */
export function splitFullName(full: string): SplitName {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  // The only length that needs its own answer: `parts[0]` would be undefined.
  // A single token falls through correctly — `rest` is empty, so the general
  // case below returns that token as the first name and nothing else.
  if (parts.length === 0) return { first: "", middle: null, last: "" };

  const first = parts[0];
  const rest = parts.slice(1);

  // Rule 4 — the first particle after the first name opens the surname.
  //
  // No guard against a particle in LAST place ("Robert De"), because it does
  // not need one: the surname is then that one token and everything before it
  // is the middle name, which is exactly what rule 5 below would have said.
  // The two agree, so a condition separating them would be a branch no test
  // could ever distinguish.
  const particleAt = rest.findIndex((token) => PARTICLES.has(bare(token)));
  if (particleAt >= 0) {
    const middle = rest.slice(0, particleAt).join(" ");
    return { first, middle: middle || null, last: rest.slice(particleAt).join(" ") };
  }

  // Rule 3 — trailing suffixes ride with the surname.
  let end = rest.length;
  while (end > 1 && SUFFIXES.has(bare(rest[end - 1]))) end -= 1;

  // Rule 5 — middles in the middle, surname (plus any suffixes) at the end.
  const middle = rest.slice(0, end - 1).join(" ");
  return { first, middle: middle || null, last: rest.slice(end - 1).join(" ") };
}

/**
 * The patch `profiles` takes, with `middle_name` ALWAYS present.
 *
 * Omitting it on a name with no middle name would keep the old one: "Mary Jane
 * Smith" becoming "Mary Smith" would leave "Jane" in place and the certificate
 * would still read "Mary Jane Smith".
 */
export function nameColumns(full: string): {
  first_name: string;
  middle_name: string | null;
  last_name: string;
} {
  const split = splitFullName(full);
  return { first_name: split.first, middle_name: split.middle, last_name: split.last };
}

/** The name as it will read once written, for showing a human what was done. */
export function joinSplitName(split: SplitName): string {
  return [split.first, split.middle, split.last].filter(Boolean).join(" ");
}
