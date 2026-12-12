// Allowlists that pin ONE occurrence of a pattern in a source file, without
// keying on its line number.
//
// ── Why this exists ─────────────────────────────────────────────────────────
// Two scanners in this suite enumerate source occurrences — an admin screen
// that prints a failed action's token, a member-facing read that drops its
// `error` — and each carries a small allowlist of occurrences that are
// deliberately exempt, with the reason. Those allowlists used to be keyed
// `<file>:<line>`. A line number pins one occurrence, which is the property
// worth having, but it is also invalidated by any edit ABOVE the occurrence:
// a four-line import addition moved an allowlisted read from :86 to :89 and
// produced two failures at once ("this read is unguarded and unlisted" and
// "this allowlist entry is stale"), neither of which named the edit or said
// that nothing about the read itself had changed.
//
// Keying on the FILE alone would end the false failures and gut the test: a
// new unguarded read in an already-listed file would be waved through for
// ever. So the key here is the file plus the occurrence's own source text,
// whitespace-collapsed:
//
//   src/app/(portal)/account/forms/actions.ts :: const { data: application } = await admin.from("applications")...
//
// That moves freely down the file, still pins one occurrence, and still goes
// stale when the occurrence is deleted or genuinely rewritten — which is when
// the entry's reason needs re-reading by a human anyway.
//
// ── The text is not unique on its own ───────────────────────────────────────
// Identical statements repeat inside one file (three `flash(false,
// adminActionMessage(res.error));` in member-cert-manage.tsx; two
// `{ data: application }` pre-checks in forms/actions.ts). So a key may carry
// a 1-based occurrence index — `<file> #2 :: <text>` — and an entry that
// matches more than one occurrence WITHOUT an index resolves to nothing and is
// reported as ambiguous. Ambiguity is never resolved by guessing: an unindexed
// entry allowlists an occurrence only when it is the only one it could mean.

/**
 * The normalizing every key and every occurrence goes through: runs of
 * whitespace become one space, and whitespace before a `.` goes away, so
 * re-wrapping a long `admin.from(...).select(...).eq(...)` chain over more or
 * fewer lines does not invalidate a key either.
 */
export function collapse(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\s+\./g, ".").trim();
}

/** One place a scanner's pattern matched. `line` is reported, never keyed on. */
export interface SourceOccurrence {
  /** Repository-relative and forward-slashed, as the key spells it. */
  file: string;
  /** 1-based, for the failure message only. */
  line: number;
  /** The matched source text. Collapsed on the way in. */
  text: string;
}

const SEP = " :: ";

/** The key for an occurrence; `index` above 1 writes the `#n` discriminator. */
export function occurrenceKey(file: string, text: string, index = 1): string {
  const head = index > 1 ? `${file} #${index}` : file;
  return `${head}${SEP}${collapse(text)}`;
}

interface ParsedKey {
  file: string;
  /** null when the key carries no `#n` and so must match exactly one. */
  index: number | null;
  text: string;
}

function parseKey(entry: string): ParsedKey | null {
  const at = entry.indexOf(SEP);
  if (at === -1) return null;
  let file = entry.slice(0, at).trim();
  const text = collapse(entry.slice(at + SEP.length));
  if (!file || !text) return null;
  let index: number | null = null;
  const indexed = /^(.*?)\s+#(\d+)$/.exec(file);
  if (indexed) {
    file = indexed[1].trim();
    index = Number(indexed[2]);
    if (!file || index < 1) return null;
  }
  return { file, index, text };
}

export interface AllowlistResolution<O extends SourceOccurrence> {
  /**
   * True when an entry pins exactly this occurrence. Occurrences are matched by
   * identity, because two of them can share a file, a line AND their text (two
   * `{ data }` groups destructured off one `Promise.all`) and one entry must
   * never cover both. So this throws rather than answer about an occurrence
   * from a second scan: enumerate once and pass that array around.
   */
  isAllowed(occurrence: O): boolean;
  /** How many occurrences the allowlist resolved to. One per healthy entry. */
  readonly resolvedCount: number;
  /** Keys that are not `<file> :: <text>` at all. */
  readonly malformed: string[];
  /** Keys that match nothing any more: deleted, fixed, or rewritten. */
  readonly stale: string[];
  /** Keys that could mean more than one occurrence, so mean none. */
  readonly ambiguous: string[];
  /**
   * A sentence to append to an offender's own message when that offender is
   * the reason an entry came out ambiguous — so the two failures agree about
   * what happened instead of each telling half of it.
   */
  noteFor(occurrence: O): string;
}

/**
 * Resolve `allowlist`'s keys against the occurrences it is allowed to exempt.
 *
 * `occurrences` must be the non-compliant ones only (the untranslated sites,
 * the unguarded reads) and in a stable scan order: that is the population an
 * entry may name, and the population `#n` counts within.
 *
 * `noun` names one occurrence in the failure text ("untranslated display
 * site"), and `fix` says what to do with an entry that no longer resolves.
 */
export function resolveSourceAllowlist<O extends SourceOccurrence>(
  occurrences: readonly O[],
  allowlist: Record<string, string>,
  { noun, fix }: { noun: string; fix: string },
): AllowlistResolution<O> {
  const groups = new Map<string, O[]>();
  for (const occurrence of occurrences) {
    const group = occurrenceKey(occurrence.file, occurrence.text);
    groups.set(group, [...(groups.get(group) ?? []), occurrence]);
  }

  const malformed: string[] = [];
  const stale: string[] = [];
  const ambiguous: string[] = [];
  const allowed = new Set<O>();
  const claimedBy = new Map<O, string>();
  const ambiguousGroups = new Map<string, string[]>();

  /** What the file does hold now, so a stale entry is one edit from fixed. */
  const livingIn = (file: string): string => {
    const living = occurrences.filter((o) => o.file === file);
    if (living.length === 0) return `No ${noun} is left in ${file} at all.`;
    return (
      `${file} now holds ${living.length} ${noun}(s):\n`
      + living.map((o) => `    line ${o.line}: ${collapse(o.text)}`).join("\n")
    );
  };

  for (const entry of Object.keys(allowlist)) {
    const parsed = parseKey(entry);
    if (!parsed) {
      malformed.push(
        `"${entry}" is not an allowlist key. Write "<repository-relative file>${SEP}<the `
        + `occurrence's source text>", and "<file> #2${SEP}<text>" for the second of two `
        + "identical ones. Line numbers are not keys here.",
      );
      continue;
    }
    const group = occurrenceKey(parsed.file, parsed.text);
    const matches = groups.get(group) ?? [];
    if (matches.length === 0) {
      stale.push(
        `This entry matches no ${noun} any more:\n    ${entry}\n  It was deleted, it was `
        + `fixed, or its text changed. ${livingIn(parsed.file)}\n  ${fix}`,
      );
      continue;
    }
    if (parsed.index === null && matches.length > 1) {
      ambiguous.push(
        `This entry could mean any of ${matches.length} identical ${noun}s, so it exempts `
        + `none of them:\n    ${entry}\n  They are at line(s) `
        + `${matches.map((m) => m.line).join(", ")}. Say which one by writing `
        + `"${parsed.file} #n${SEP}..." with n from 1 to ${matches.length}, counting down `
        + "the file. Add one entry, with its own reason, per occurrence you mean.",
      );
      ambiguousGroups.set(group, [...(ambiguousGroups.get(group) ?? []), entry]);
      continue;
    }
    const index = parsed.index ?? 1;
    if (index > matches.length) {
      stale.push(
        `This entry names occurrence #${index} but ${parsed.file} holds only `
        + `${matches.length} like it:\n    ${entry}\n  ${livingIn(parsed.file)}\n  ${fix}`,
      );
      continue;
    }
    const match = matches[index - 1];
    const already = claimedBy.get(match);
    if (already !== undefined) {
      ambiguous.push(
        `Two entries name the same ${noun} (${match.file} line ${match.line}):\n`
        + `    ${already}\n    ${entry}\n  Keep one, with the reason that is true.`,
      );
      continue;
    }
    claimedBy.set(match, entry);
    allowed.add(match);
  }

  const population = new Set<O>(occurrences);

  return {
    isAllowed: (occurrence: O) => {
      if (!population.has(occurrence)) {
        throw new Error(
          `isAllowed was handed a ${noun} the allowlist was not resolved against `
          + `(${occurrence.file} line ${occurrence.line}). Enumerate once and ask about `
          + "those objects, or an entry silently exempts nothing.",
        );
      }
      return allowed.has(occurrence);
    },
    resolvedCount: allowed.size,
    malformed,
    stale,
    ambiguous,
    noteFor: (occurrence: O) => {
      const entries = ambiguousGroups.get(occurrenceKey(occurrence.file, occurrence.text));
      if (!entries) return "";
      return (
        `  (An allowlist entry names this text but not which of the identical `
        + `occurrences it means, so it exempts none: ${entries.join(" / ")})`
      );
    },
  };
}
