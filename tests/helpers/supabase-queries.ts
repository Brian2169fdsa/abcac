// ABCAC — read the Supabase queries out of the source, as text.
//
// Companion to tests/helpers/db-schema.ts. That module says what the database
// has; this one says what the code asks the database for. Together they catch
// the one class of bug the whole toolchain is blind to: a column name that is
// correct TypeScript and a 400 from PostgREST.
//
// WHAT IT UNDERSTANDS. A supabase-js chain is a run of `.method(...)` calls
// hanging off `.from("table")`, so a scan forward from each `.from(` to the end
// of the statement collects the whole query. Column names appear in three
// shapes and all three are read:
//
//   .select("id, status, profiles!fk(first_name)")   — a PostgREST select list
//   .eq("status", "pending")  .order("submitted_at")  .in("id", ids)
//   .insert({ member_id: x })  .update({ status: "approved" })
//
// WHAT IT DOES NOT. Anything computed — `.select(COLUMNS)`, `.eq(col, v)`,
// `.order(sort)` — is reported as `dynamic: true` rather than guessed at. The
// caller decides what to do with those; the schema test lists them so a new one
// is visible instead of silently unchecked.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** A column reference found in a chain, with enough context to report it. */
export interface ColumnRef {
  /** The table the reference resolves against (an embed changes this). */
  table: string;
  column: string;
  /** `select` / `eq` / `order` / `insert` / … — the method that named it. */
  via: string;
  /** 1-based line in the file. */
  line: number;
}

export interface Query {
  table: string;
  file: string;
  line: number;
  /** The raw chain text, for failure messages. */
  text: string;
  columns: ColumnRef[];
  /** Methods whose column argument was an expression, not a literal. */
  dynamic: string[];
}

/** Filter/order methods whose FIRST argument is a column name. */
const COLUMN_FIRST_ARG = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
  "is",
  "in",
  "contains",
  "containedBy",
  "overlaps",
  "not",
  "order",
  "rangeGt",
  "rangeGte",
  "rangeLt",
  "rangeLte",
  "textSearch",
]);

/** Methods taking a row object (or array of them) whose keys are columns. */
const ROW_OBJECT_ARG = new Set(["insert", "update", "upsert"]);

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === "\n") line += 1;
  }
  return line;
}

/** Read the balanced body starting at the "(" at `open`. */
function balancedCall(source: string, open: number): { body: string; end: number } | null {
  if (source[open] !== "(") return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
      if (depth === 0) return { body: source.slice(open + 1, i), end: i };
    }
  }
  return null;
}

/**
 * The end of the chain that starts just after `.from("t")`.
 *
 * A chain ends at the first `;`, `,` or closing bracket that sits outside every
 * paren, brace, bracket and string opened since the start. The comma matters:
 * the dashboard fires half a dozen queries inside one `Promise.all([...])`, and
 * without that boundary every chain swallowed the ones after it and reported
 * their columns against the first chain's table — 100-odd phantom failures.
 */
function statementEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
      if (depth < 0) return i;
    } else if (depth === 0 && (ch === ";" || ch === ",")) {
      return i;
    }
  }
  return source.length;
}

/** A double- or single-quoted literal that makes up the WHOLE argument. */
function soleLiteral(arg: string): string | null {
  const text = arg.trim();
  const m = /^(["'])((?:[^\\]|\\.)*?)\1$/.exec(text);
  return m ? m[2] : null;
}

/**
 * Parse a PostgREST select list into column references, following embeds.
 *
 *   "id, status, profiles!fk(first_name,last_name)"
 *     → id@<table>, status@<table>, first_name@profiles, last_name@profiles
 *
 * `count` / `*` / `alias:col` / `col::cast` / a JSON path (`details->>x`) are
 * all handled: the part checked against the schema is the base column.
 */
export function parseSelectList(
  select: string,
  table: string,
): { table: string; column: string }[] {
  const out: { table: string; column: string }[] = [];

  const walk = (text: string, scope: string) => {
    let depth = 0;
    let item = "";
    const items: string[] = [];
    for (const ch of text) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === "," && depth === 0) {
        items.push(item);
        item = "";
        continue;
      }
      item += ch;
    }
    if (item.trim()) items.push(item);

    for (const raw of items) {
      const entry = raw.trim();
      if (!entry) continue;

      const paren = entry.indexOf("(");
      if (paren !== -1 && entry.endsWith(")")) {
        // An embed: `relation(...)`, `relation!hint(...)`, `alias:relation(...)`.
        let head = entry.slice(0, paren).trim();
        const inner = entry.slice(paren + 1, -1);
        const colon = head.lastIndexOf(":");
        if (colon !== -1) head = head.slice(colon + 1).trim();
        const bang = head.indexOf("!");
        // `count(...)` and the aggregate forms name no relation.
        const relation = (bang === -1 ? head : head.slice(0, bang)).trim();
        if (!relation || /^(count|sum|avg|min|max)$/i.test(relation)) continue;
        // An embed may target a table under a different name via a FK hint of
        // the form `profiles!fk(...)` — the relation itself is the table.
        walk(inner, relation);
        continue;
      }

      // `alias:column`, `column::cast`, `column->>'x'`, `column.field`.
      let name = entry;
      const colon = name.indexOf(":");
      if (colon !== -1 && name[colon + 1] !== ":") name = name.slice(colon + 1);
      name = name.split("::")[0];
      name = name.split("->")[0];
      name = name.trim().replace(/^"|"$/g, "");
      if (!name || name === "*" || name === "count") continue;
      if (!/^[a-z_][a-z0-9_]*$/i.test(name)) continue;
      out.push({ table: scope, column: name });
    }
  };

  walk(select, table);
  return out;
}

/** Keys of an inline object literal (one level, best effort). */
function objectKeys(body: string): { keys: string[]; dynamic: boolean } {
  const trimmed = body.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!trimmed.startsWith("{")) return { keys: [], dynamic: true };
  const block = balancedCall(`(${trimmed.slice(1)}`, 0);
  const inner = block ? block.body : trimmed.slice(1, -1);

  const keys: string[] = [];
  let dynamic = false;
  let depth = 0;
  let quote: string | null = null;
  let atKeyPosition = true;
  let token = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") {
      depth += 1;
      continue;
    }
    if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
      continue;
    }
    if (depth === 0 && ch === ":" && atKeyPosition) {
      const name = token.trim();
      if (/^[a-z_][a-z0-9_]*$/i.test(name)) keys.push(name);
      else if (name) dynamic = true;
      token = "";
      atKeyPosition = false;
      continue;
    }
    if (depth === 0 && ch === ",") {
      if (atKeyPosition && token.trim()) dynamic = true; // shorthand / spread
      token = "";
      atKeyPosition = true;
      continue;
    }
    token += ch;
  }
  if (atKeyPosition && token.trim()) dynamic = true;
  return { keys, dynamic };
}

/**
 * Blank out `//` and block comments, keeping every byte position and newline so
 * line numbers and offsets stay exact.
 *
 * This is not cosmetic. A chain ends at the first top-level comma, and these
 * chains are commented INSIDE the chain:
 *
 *   sb.from("certifications")
 *     // …second FK into profiles (revoked_by) in
 *     // migration 062, so this embed must name one.
 *     .select("…")
 *
 * The comma in "062, so" is at depth 0, so the chain was cut off before
 * `.select(...)` and the query was never scanned at all — which is how the
 * ambiguous-embed guard passed against a deliberately reintroduced bug. A test
 * that silently stops looking is worse than no test.
 *
 * REGULAR-EXPRESSION LITERALS. A regex is skipped whole, as an opaque token,
 * because its contents are not any of the things they look like: `/[&<>'"]/g`
 * holds a quote that opens no string, and `/^https?:\/\//` holds a `//` that
 * starts no comment. Reading that `'` as a string open desynchronised the
 * scanner and it ate real code — the next line's `// comment` included —
 * looking for a quote that was never coming, which left every assertion over
 * that region weaker than it looked. See tests/blank-comments-scanner.test.ts.
 */
export function blankComments(code: string): string {
  let out = "";
  let i = 0;
  // The last significant token, for the regex-vs-division decision below:
  // "" at the start of input, a word (identifier / number / keyword), a
  // punctuator (or "=>"), or VALUE_TOKEN for a completed string or regex.
  let prev = "";
  while (i < code.length) {
    const two = code.slice(i, i + 2);
    if (two === "//") {
      while (i < code.length && code[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (two === "/*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      for (; i < stop; i += 1) out += code[i] === "\n" ? "\n" : " ";
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      const end = stringLiteralEnd(code, i);
      if (end !== -1) {
        out += code.slice(i, end);
        i = end;
        prev = VALUE_TOKEN;
        continue;
      }
      // Not a string after all — an apostrophe in JSX text, as in
      // `stay on top of what's due next.` Reading it as a string open sent the
      // scanner hunting for a closing quote through the rest of the file, and
      // the `{/* … */}` comments it passed on the way were never blanked.
      out += code[i];
      prev = VALUE_TOKEN;
      i += 1;
      continue;
    }
    if (code[i] === "/" && regexCanStart(prev)) {
      const end = regexLiteralEnd(code, i);
      if (end !== -1) {
        out += code.slice(i, end);
        i = end;
        prev = VALUE_TOKEN;
        continue;
      }
    }
    if (WORD_CHARACTER.test(code[i])) {
      // Consume the whole identifier / number / keyword, so the decision below
      // can ask what the word WAS (`return` permits a regex, `count` divides).
      let end = i;
      while (end < code.length && WORD_CHARACTER.test(code[end])) end += 1;
      prev = code.slice(i, end);
      out += prev;
      i = end;
      continue;
    }
    const ch = code[i];
    out += ch;
    if (!/\s/.test(ch)) prev = ch === ">" && prev === "=" ? "=>" : ch;
    i += 1;
  }
  return out;
}

/**
 * The index just past the string literal starting at `start` (a quote), or -1
 * when the text there does not close.
 *
 * A `'` or `"` literal cannot hold a raw newline, so one that reaches the end
 * of its line is not a string at all; a backtick literal may span lines, and is
 * only rejected if it never closes. Same fail-safe rule as the regex scan: a
 * token is only skipped over when it is certainly a token.
 */
function stringLiteralEnd(code: string, start: number): number {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "\\") {
      i += 1; // an escaped anything, a line continuation included
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n" && quote !== "`") return -1;
  }
  return -1;
}

/** Marks a completed string or regex literal: a value, so a `/` after it divides. */
const VALUE_TOKEN = "\u0000value";

const WORD_CHARACTER = /[A-Za-z0-9_$]/;

/** Keywords after which a `/` opens a regex literal rather than dividing. */
const REGEX_AFTER_WORD = new Set([
  "return",
  "typeof",
  "instanceof",
  "case",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
  "do",
  "else",
]);

/**
 * Punctuators after which a `/` is division, not the start of a regex.
 *
 * `)` and `]` close a value. `<` and `>` are here for JSX, which this repo is
 * full of: `</div>` puts a `/` directly after a `<`, and `<p>a</p><p>b</p>` on
 * one line would otherwise read as a regex `/p><p>b</` with flags `p` and
 * swallow the markup between the two closing tags. `=>` is checked before this
 * set, so an arrow body may still open a regex: `(s) => /^x/.test(s)`.
 *
 * `}` is the genuinely ambiguous one — it ends a block (regex may follow) or an
 * object literal / template hole (division follows). It is treated as division,
 * for two reasons. First, in .tsx `}` is overwhelmingly a JSX expression
 * container or prop value, and `<Foo a={1} /><Bar b={2} />` on one line would
 * otherwise read the `/` of the first self-closing tag as a regex and swallow
 * the second element. Second, that is the fail-safe direction: reading a regex
 * as division can only leave a comment unblanked, which an assertion sees as
 * extra text, whereas reading division as a regex skips over real code as an
 * opaque token and could hide a `//` that then never gets blanked. A regex
 * literal as the first token after a `}` (`function f() {}` then `/^a$/`) is
 * not written anywhere in this repository.
 */
const DIVISION_AFTER_PUNCTUATOR = new Set([")", "]", "}", ">", "<"]);

function regexCanStart(prev: string): boolean {
  if (prev === "") return true; // start of input
  if (prev === "=>") return true;
  if (prev === VALUE_TOKEN) return false;
  if (WORD_CHARACTER.test(prev[0])) return REGEX_AFTER_WORD.has(prev);
  return !DIVISION_AFTER_PUNCTUATOR.has(prev);
}

/**
 * The index just past the regex literal starting at `start` (a `/`), flags
 * included, or -1 when the text there is not one.
 *
 * The second half of failing safe: even in a position where a regex is allowed,
 * the token is only skipped when it really closes on the same line. A regex
 * literal cannot contain an unescaped newline, so `a / b;` followed by end of
 * line is rejected and falls through to being read as division — which is what
 * keeps a `/`-bearing expression from eating the `// comment` after it.
 */
function regexLiteralEnd(code: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "\n") return -1;
    if (ch === "\\") {
      i += 1; // `\/` and `\\` are literal, not a terminator
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      // Inside a character class a `/` is literal: `/[a/b]/`.
      inClass = true;
      continue;
    }
    if (ch === "/") {
      let end = i + 1;
      while (end < code.length && /[a-z]/i.test(code[end])) end += 1; // flags
      return end;
    }
  }
  return -1; // unterminated
}

/** Every supabase-js query chain in one source file. */
export function extractQueries(file: string, source?: string): Query[] {
  const code = blankComments(source ?? readFileSync(file, "utf8"));
  const queries: Query[] = [];

  const fromRe = /\.from\(\s*(["'])([a-z_][a-z0-9_]*)\1\s*\)/g;
  for (let m = fromRe.exec(code); m; m = fromRe.exec(code)) {
    // `supabase.storage.from("bucket")` is a Storage bucket, not a table.
    // Buckets in this repo are hyphenated ("member-documents"), which the
    // table pattern already rejects, but a single-word bucket would slip
    // through and be checked against the schema.
    if (/\.storage\s*$/.test(code.slice(Math.max(0, m.index - 40), m.index))) continue;
    const table = m[2];
    const chainStart = m.index + m[0].length;
    const chainEnd = statementEnd(code, chainStart);
    const chain = code.slice(chainStart, chainEnd);

    const columns: ColumnRef[] = [];
    const dynamic: string[] = [];

    const callRe = /\.([a-zA-Z_][a-zA-Z0-9_]*)\(/g;
    for (let c = callRe.exec(chain); c; c = callRe.exec(chain)) {
      const method = c[1];
      const open = chainStart + c.index + c[0].length - 1;
      const call = balancedCall(code, open);
      if (!call) continue;
      const at = lineOf(code, open);

      if (method === "select") {
        // `.select("*", { count: "exact" })` and the prettier-wrapped
        // `.select(\n  "a, b",\n)` both put the list in the FIRST argument.
        const literal = resolveString(splitArgs(call.body)[0] ?? "", file, code);
        if (literal === null) {
          if (call.body.trim() !== "") dynamic.push("select");
        } else {
          for (const ref of parseSelectList(literal, table)) {
            columns.push({ ...ref, via: "select", line: at });
          }
        }
      } else if (COLUMN_FIRST_ARG.has(method)) {
        const firstArg = splitArgs(call.body)[0] ?? "";
        const literal = resolveString(firstArg, file, code);
        if (literal === null) dynamic.push(method);
        else {
          // `.order("profiles(last_name)")` and `.eq("profiles.id", x)` both
          // reference an embedded table, not this one.
          const ref = resolveFilterColumn(literal, table);
          if (ref) columns.push({ ...ref, via: method, line: at });
        }
      } else if (method === "or" || method === "and") {
        const literal = resolveString(splitArgs(call.body)[0] ?? "", file, code);
        if (literal === null) dynamic.push(method);
        else {
          for (const column of parseLogicalFilter(literal)) {
            columns.push({ table, column, via: method, line: at });
          }
        }
      } else if (method === "filter") {
        const literal = resolveString(splitArgs(call.body)[0] ?? "", file, code);
        if (literal === null) dynamic.push(method);
        else {
          const ref = resolveFilterColumn(literal, table);
          if (ref) columns.push({ ...ref, via: method, line: at });
        }
      } else if (ROW_OBJECT_ARG.has(method)) {
        const firstArg = splitArgs(call.body)[0] ?? "";
        const { keys, dynamic: isDynamic } = objectKeys(firstArg);
        if (isDynamic) dynamic.push(method);
        for (const key of keys) columns.push({ table, column: key, via: method, line: at });
      }

      callRe.lastIndex = call.end - chainStart;
    }

    queries.push({
      table,
      file,
      line: lineOf(code, m.index),
      text: chain.slice(0, 400).replace(/\s+/g, " ").trim(),
      columns,
      dynamic: [...new Set(dynamic)],
    });
  }

  return queries;
}

/** A filter/order column, resolved through an embedded-table prefix. */
function resolveFilterColumn(
  literal: string,
  table: string,
): { table: string; column: string } | null {
  const text = literal.trim();
  // `.order("profiles(last_name)")` — order inside an embed.
  const embed = /^([a-z_][a-z0-9_]*)\(([a-z_][a-z0-9_]*)\)$/i.exec(text);
  if (embed) return { table: embed[1], column: embed[2] };
  // `.eq("profiles.account_status", x)` — filter on an embed.
  const dotted = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)$/i.exec(text);
  if (dotted) return { table: dotted[1], column: dotted[2] };
  const bare = /^([a-z_][a-z0-9_]*)$/i.exec(text.split("->")[0].trim());
  if (bare) return { table, column: bare[1] };
  return null;
}

/** Split a call body on top-level commas. */
function splitArgs(body: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      current += ch;
      if (ch === "\\") {
        current += body[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    if (ch === ")" || ch === "}" || ch === "]") depth -= 1;
    if (ch === "," && depth === 0) {
      args.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) args.push(current);
  return args;
}

/**
 * Column names inside a PostgREST logical filter string, as passed to `.or()`:
 *
 *   "status.eq.pending,first_name.ilike.%ada%"      → status, first_name
 *   "and(status.eq.active,expiration_date.lt.now)"  → status, expiration_date
 *
 * An embedded reference (`profiles.last_name.ilike.x`) is skipped rather than
 * guessed at: PostgREST resolves it against the embed, which this parser has no
 * way to name from the string alone.
 */
export function parseLogicalFilter(filter: string): string[] {
  const out: string[] = [];

  const walk = (text: string) => {
    let depth = 0;
    let term = "";
    const terms: string[] = [];
    for (const ch of text) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === "," && depth === 0) {
        terms.push(term);
        term = "";
        continue;
      }
      term += ch;
    }
    if (term.trim()) terms.push(term);

    for (const raw of terms) {
      const entry = raw.trim();
      if (!entry) continue;
      const group = /^(?:not\.)?(?:and|or)\(([\s\S]*)\)$/i.exec(entry);
      if (group) {
        walk(group[1]);
        continue;
      }
      const parts = entry.split(".");
      // `col.op.value` — anything shorter is not a filter term; anything whose
      // first two segments are both plain identifiers followed by an operator
      // is an embedded reference we cannot resolve.
      if (parts.length < 3) continue;
      if (!/^[a-z_][a-z0-9_]*$/i.test(parts[0])) continue;
      if (!POSTGREST_OPERATORS.has(parts[1].toLowerCase())) continue;
      out.push(parts[0]);
    }
  };

  walk(filter);
  return [...new Set(out)];
}

/** The operator names a `.or()` term can use between column and value. */
const POSTGREST_OPERATORS = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
  "match",
  "imatch",
  "in",
  "is",
  "isdistinct",
  "fts",
  "plfts",
  "phfts",
  "wfts",
  "cs",
  "cd",
  "ov",
  "sl",
  "sr",
  "nxr",
  "nxl",
  "adj",
  "not",
]);

// ── Resolving a select list that is not written inline ──────────────────────
//
// Several admin queries pass a shared constant rather than a literal, because
// the string is subtle enough to be worth naming once:
//
//   .select(AUDIT_LOG_SELECT)                 // src/lib/audit-log.ts
//   .select(`id, ${CERT_SCHEDULE_SELECT}`)    // src/lib/schedules.ts
//   .or(AUTOMATION_SCOPE_OR)
//
// Those are exactly the queries most worth checking — a shared constant is
// reused on several pages, so one wrong column there breaks several screens at
// once. So the resolver follows a plain `const NAME = "..."` (or a template
// built from other such constants) across src/, and gives up rather than
// guessing on anything else.

/** name → string value, for every `const NAME = "<literal>"` under src/. */
let constCache: Map<string, string> | null = null;

const CONST_SOURCE_GLOB_DIRS = ["src"];

function collectConstants(): Map<string, string> {
  if (constCache) return constCache;

  const raw = new Map<string, string>();
  const ambiguous = new Set<string>();

  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        visit(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      for (const [name, value] of declaredStrings(readFileSync(full, "utf8"))) {
        if (raw.has(name) && raw.get(name) !== value) ambiguous.add(name);
        raw.set(name, value);
      }
    }
  };

  for (const dir of CONST_SOURCE_GLOB_DIRS) {
    visit(path.join(__dirname, "..", "..", dir));
  }

  // A name defined twice with different values cannot be resolved by name.
  for (const name of ambiguous) raw.delete(name);

  // Expand `${OTHER}` references, a few passes deep.
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false;
    for (const [name, value] of raw) {
      if (!value.includes("${")) continue;
      const next = value.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (whole, ref) =>
        raw.has(ref) ? raw.get(ref)! : whole,
      );
      if (next !== value) {
        raw.set(name, next);
        changed = true;
      }
    }
    if (!changed) break;
  }

  constCache = raw;
  return raw;
}

/** `const NAME = "<literal>"` / `` `<literal>` `` declarations in one file. */
function declaredStrings(code: string): [string, string][] {
  const out: [string, string][] = [];
  const re =
    /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]*?)?=\s*(["'`])((?:[^\\]|\\.)*?)\2\s*(?:as\s+const)?\s*;/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    out.push([m[1], m[3]]);
  }
  return out;
}

/**
 * The string an argument expression evaluates to, or null when it cannot be
 * determined. Handles a literal, a named constant, and a template literal
 * built only from literals and named constants.
 */
export function resolveString(expr: string, _file: string, localCode: string): string | null {
  const text = expr.trim();
  if (!text) return null;

  const literal = soleLiteral(text);
  if (literal !== null && !literal.includes("${")) return literal;

  const consts = collectConstants();
  // Prefer a definition in the file doing the query.
  const local = new Map(declaredStrings(localCode));

  const lookup = (name: string): string | undefined => local.get(name) ?? consts.get(name);

  // A bare identifier.
  const ident = /^([A-Za-z_$][\w$]*)$/.exec(text);
  if (ident) {
    const value = lookup(ident[1]);
    return value !== undefined && !value.includes("${") ? value : (value ?? null);
  }

  // A template literal whose holes are all resolvable names.
  const template = /^`((?:[^\\]|\\.)*?)`$/.exec(text);
  const body = template ? template[1] : literal;
  if (body === null || body === undefined) return null;
  if (!body.includes("${")) return body;

  let unresolved = false;
  const filled = body.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (whole, name) => {
    const value = lookup(name);
    if (value === undefined) {
      unresolved = true;
      return whole;
    }
    return value;
  });
  if (unresolved || filled.includes("${")) return null;
  return filled;
}

// ── Write chains, for the scoped-write guard ────────────────────────────────
//
// `extractQueries` above answers "which columns does this ask for", and
// truncates each chain's text for failure messages. The scoped-write guard
// needs a different thing: the WHOLE chain of every UPDATE/DELETE, so it can
// see whether the statement asked for the rows it touched. Separate function,
// same primitives, no truncation.

export interface WriteChain {
  table: string;
  op: "update" | "delete";
  file: string;
  /** 1-based line of the `.from("table")` that starts the chain. */
  line: number;
  /** The whole chain text, from after `.from(...)` to the end of the statement. */
  text: string;
  /** Filter columns applied in the chain, in order: `.eq`/`.is`/`.in`/`.neq`/… */
  filters: string[];
  /** True when the chain asks for the affected rows back. */
  hasSelect: boolean;
}

/** Every UPDATE / DELETE chain in one source file. */
export function extractWriteChains(file: string, source?: string): WriteChain[] {
  const code = blankComments(source ?? readFileSync(file, "utf8"));
  const out: WriteChain[] = [];

  const fromRe = /\.from\(\s*(["'])([a-z_][a-z0-9_]*)\1\s*\)/g;
  for (let m = fromRe.exec(code); m; m = fromRe.exec(code)) {
    if (/\.storage\s*$/.test(code.slice(Math.max(0, m.index - 40), m.index))) continue;
    const chainStart = m.index + m[0].length;
    const chain = code.slice(chainStart, statementEnd(code, chainStart));

    const methods: string[] = [];
    const filters: string[] = [];
    let hasSelect = false;
    const callRe = /\.([a-zA-Z_][a-zA-Z0-9_]*)\(/g;
    for (let c = callRe.exec(chain); c; c = callRe.exec(chain)) {
      const method = c[1];
      methods.push(method);
      const open = chainStart + c.index + c[0].length - 1;
      const call = balancedCall(code, open);
      if (method === "select") hasSelect = true;
      if (call && COLUMN_FIRST_ARG.has(method)) {
        const literal = soleLiteral(splitArgs(call.body)[0] ?? "");
        filters.push(literal ?? "<dynamic>");
      }
      if (call) callRe.lastIndex = call.end - chainStart;
    }

    const op = methods.find((x) => x === "update" || x === "delete" || x === "insert" || x === "select" || x === "upsert");
    if (op !== "update" && op !== "delete") continue;

    out.push({
      table: m[2],
      op,
      file,
      line: lineOf(code, m.index),
      text: chain,
      filters,
      hasSelect,
    });
  }

  return out;
}
