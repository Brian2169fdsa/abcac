import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { blankComments } from "./helpers/supabase-queries";

/**
 * The scanner every source-text assertion in this suite stands on.
 *
 * `blankComments` has one contract: after it runs, **a comment can never
 * satisfy an assertion about the code**, and **code is never blanked**. Both
 * directions are bugs. Refusing to blank a comment makes every absence
 * assertion weaker than it looks and lets prose in a comment satisfy a
 * presence assertion. Blanking real code is worse: the guard stops seeing the
 * code it exists to police, and it fails silently, as a pass.
 *
 * It had no test of its own, which is how a regular-expression literal
 * containing a quote character went unnoticed for so long: the `'` in
 *
 *   value.replace(/[&<>'"]/g, …)
 *
 * put the scanner into single-quoted-string mode and it then ate real code —
 * including the next line's `// comment` — looking for a closing quote.
 */

const REPO_ROOT = path.join(__dirname, "..");

/**
 * Ground truth: the comment ranges the TypeScript parser itself finds.
 *
 * An independent oracle is the point. `blankComments` hand-rolls a scanner, so
 * a test that re-derived the answer the same way would agree with it about the
 * same mistakes. tsc parses the file for real — it knows a regex literal from a
 * division, and a `//` inside a string from a comment — so comparing the two
 * both ways over all 500 files in src/ pins the contract in both directions:
 * nothing outside a comment may be blanked, and nothing inside one may survive.
 */
function parserCommentRanges(
  text: string,
  file: string,
): { ranges: { pos: number; end: number }[]; parsed: boolean } {
  // A .ts file parsed as TSX mis-reads `<T,>` and arrow generics as JSX and
  // loses comments after the error, so the kind has to follow the extension.
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const parsed =
    ((source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? []).length === 0;
  const found = new Map<string, { pos: number; end: number }>();
  const add = (ranges: readonly ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) found.set(`${range.pos}:${range.end}`, range);
  };
  const visit = (node: ts.Node) => {
    const children = node.getChildren(source);
    if (children.length === 0) {
      add(ts.getLeadingCommentRanges(text, node.pos));
      add(ts.getTrailingCommentRanges(text, node.end));
      return;
    }
    for (const child of children) visit(child);
  };
  visit(source);
  return { ranges: [...found.values()].sort((a, b) => a.pos - b.pos), parsed };
}

function tsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      tsFiles(full, out);
      continue;
    }
    if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * A deliberately independent, conservative regex-literal detector, used only to
 * answer "is the scanner being exercised at all". It must not share code with
 * the scanner or the non-vacuity floor would be circular.
 */
const LOOKS_LIKE_REGEX_LITERAL =
  /(?:^|[(,=:[!&|?;]|=>|\breturn\b|\btypeof\b|\bcase\b|\bof\b|\bnew\b)\s*\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*/;

describe("blankComments — offset and newline invariants", () => {
  it("preserves length, line count, and blanks only to spaces or newlines", () => {
    const source = [
      'const a = "keep";',
      "// a comment",
      "/* a block",
      "   comment */",
      "const b = 2;",
      "",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).toHaveLength(source.length);
    expect(blanked.split("\n")).toHaveLength(source.split("\n").length);
    for (let i = 0; i < source.length; i += 1) {
      if (blanked[i] === source[i]) continue;
      expect(blanked[i] === " " || blanked[i] === "\n").toBe(true);
      if (source[i] === "\n") expect(blanked[i]).toBe("\n");
    }
  });
});

describe("blankComments — comments are always blanked", () => {
  it("blanks a line comment that follows a regex containing quote characters", () => {
    const source = [
      "function escape(value) {",
      "  return value.replace(/[&<>'\"`]/g, (c) => c);",
      "  // probe-aa11 quote-bearing regex must not desynchronise the scanner",
      '  return "after";',
      "}",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-aa11");
    // …and the code around it is untouched.
    expect(blanked).toContain("return value.replace(/[&<>'\"`]/g, (c) => c);");
    expect(blanked).toContain('return "after";');
  });

  it("blanks a line comment that follows a regex containing // and /*", () => {
    const lines = [
      'const url = raw.replace(/^https?:\\/\\//, "");',
      "// probe-bb22 regex held a // sequence",
      'const open = raw.replace(/\\/\\*[\\s\\S]*?\\*\\//g, " ");',
      "// probe-cc33 regex held a /* and a */ sequence",
      "const done = 1;",
    ];
    const blanked = blankComments(lines.join("\n"));

    expect(blanked).not.toContain("probe-bb22");
    expect(blanked).not.toContain("probe-cc33");
    // The other direction, and the one that bites hardest: the `//` at the end
    // of `\/\//` was read as a comment start and the REST OF THE CODE LINE was
    // blanked. Four files in this repo strip comments with exactly these two
    // regexes, and the guards built on them were reading a truncated line.
    expect(blanked).toContain(lines[0]);
    expect(blanked).toContain(lines[2]);
    expect(blanked).toContain(lines[4]);
  });

  it("blanks a block comment after a regex whose class or escape holds a slash and a quote", () => {
    // If the regex token ends early — at the `/` inside the character class, or
    // at the escaped `\/` — the quote left behind opens a string, and the
    // string runs over the block comment to the quote on the far side of it.
    // The comment then survives, which is the whole failure this guards.
    const cases: [string, string][] = [
      ["probe-mm11", "const ok = /[/']/.test(s); /* probe-mm11 */ const t = 'z';"],
      ["probe-nn22", "const ok = /\\/'/.test(s); /* probe-nn22 */ const t = 'z';"],
      ["probe-oo33", 'const ok = /["/]/.test(s); /* probe-oo33 */ const t = "z";'],
    ];
    for (const [probe, line] of cases) {
      const blanked = blankComments(`${line}\n`);
      expect(blanked, line).not.toContain(probe);
      expect(blanked, line).toContain(line.slice(0, line.indexOf("/*")));
      expect(blanked, line).toContain(line.slice(line.indexOf("*/") + 2));
    }
  });

  it("blanks a block comment that follows a regex containing a quote", () => {
    const source = [
      "const re = /['\"]/g;",
      "/* probe-dd44",
      "   still a comment */",
      "const after = 2;",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-dd44");
    expect(blanked).toContain("const re = /['\"]/g;");
    expect(blanked).toContain("const after = 2;");
  });

  it("does not let an apostrophe in JSX text open a string", () => {
    // The second desynchroniser the repo-wide oracle turned up. A `'` or `"`
    // literal cannot hold a raw newline, so an apostrophe in prose is not a
    // string open; reading it as one sent the scanner looking for a closing
    // quote through the rest of the file, past every comment on the way.
    const source = [
      "export function Panel() {",
      "  return (",
      '    <div className="space-y-8">',
      "      <p>Track CEU progress and stay on top of what's due next.</p>",
      "      {/* probe-pp44 CEU analytics */}",
      "      <p>Here's the renewal schedule.</p>",
      '      <section aria-labelledby="ceu">{null}</section>',
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-pp44");
    expect(blanked).toContain("stay on top of what's due next.");
    expect(blanked).toContain("Here's the renewal schedule.");
    expect(blanked).toContain('<section aria-labelledby="ceu">{null}</section>');
  });

  it("blanks a JSX comment that follows a self-closing tag", () => {
    // `{…}` ends a JSX prop, so the `/` of `/>` divides rather than opening a
    // regex. Were it read as a regex it would run to the `/` of the `{/*` just
    // after it, eat that comment's opener, and leave the prose behind as code.
    const source = [
      "const el = (",
      "  <>",
      "    <Foo a={1} />{/* probe-rr66 */}",
      "    <Bar b={2} />",
      "  </>",
      ");",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-rr66");
    expect(blanked).toContain("<Foo a={1} />");
    expect(blanked).toContain("<Bar b={2} />");
  });

  it("treats a slash with no partner on its line as a plain character", () => {
    // The termination fail-safe. A regex literal cannot span a line, so a `/`
    // in a regex-permitting position that does not close on its own line is
    // not a regex — and must not be allowed to run on and swallow the opener
    // of the comment below it.
    const source = [
      "const el = (",
      "  <p>",
      "    Billed monthly at a rate of: /",
      "    {/* probe-ss77 per unit */}",
      "    unit shipped /day.",
      "  </p>",
      ");",
    ].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-ss77");
    expect(blanked).toContain("Billed monthly at a rate of: /");
    expect(blanked).toContain("unit shipped /day.");
  });

  it("does not let a quote inside a line comment open a string", () => {
    const source = ["// it's a \"quoted\" probe-ee55 word", 'const kept = "yes";'].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-ee55");
    expect(blanked).toContain('const kept = "yes";');
  });

  it("does not let a quote inside a block comment open a string", () => {
    const source = ["/* it's a \"quoted\" probe-ff66 word */", 'const kept = "yes";'].join("\n");
    const blanked = blankComments(source);

    expect(blanked).not.toContain("probe-ff66");
    expect(blanked).toContain('const kept = "yes";');
  });

  it("blanks a comment after a regex with a character class, an escaped slash, and flags", () => {
    const source = [
      "const r1 = /[a/b]/;",
      "// probe-gg77 class held a slash",
      "const r2 = /a\\/b/;",
      "// probe-hh88 escaped slash",
      "const r3 = /x/gi;",
      "// probe-ii99 flags",
      "const r4 = /[\"']/gu;",
      "// probe-jj00 class held quotes and flags",
      "const done = 3;",
    ].join("\n");
    const blanked = blankComments(source);

    for (const probe of ["probe-gg77", "probe-hh88", "probe-ii99", "probe-jj00"]) {
      expect(blanked).not.toContain(probe);
    }
    expect(blanked).toContain("const r1 = /[a/b]/;");
    expect(blanked).toContain("const r2 = /a\\/b/;");
    expect(blanked).toContain("const r3 = /x/gi;");
    expect(blanked).toContain("const r4 = /[\"']/gu;");
    expect(blanked).toContain("const done = 3;");
  });

  it("blanks a comment after a regex in each regex-permitting position", () => {
    const cases = [
      "foo(/a'b/);",
      "foo(1, /a'b/);",
      "const x = /a'b/;",
      "const o = { k: /a'b/ };",
      "const arr = [/a'b/];",
      "if (!/a'b/.test(s)) {}",
      "const y = a && /a'b/.test(s);",
      "const z = a || /a'b/.test(s);",
      "const w = a ? /a'b/ : b;",
      "return /a'b/.test(s);",
      "const t = typeof /a'b/;",
      "const f = (s) => /a'b/.test(s);",
      "const g = list.filter((s) => /a'b/.test(s));",
    ];
    for (const line of cases) {
      const source = `${line}\n// probe-kkaa ${line.length}\nconst tail = 0;\n`;
      const blanked = blankComments(source);
      expect(blanked, line).not.toContain("probe-kkaa");
      expect(blanked, line).toContain("const tail = 0;");
    }
  });
});

describe("blankComments — code is never blanked", () => {
  it("leaves a // inside a string literal alone", () => {
    const source = [
      'const a = "scheme://host/path // not a comment";',
      "const b = 'another // not a comment';",
      "const c = `a third // not a comment`;",
      "const d = 4;",
    ].join("\n");
    const blanked = blankComments(source);
    expect(blanked).toBe(source);
  });

  it("leaves a /* */ inside a string literal alone", () => {
    const source = [
      'const a = "/* not a comment */";',
      "const b = '/* nor this */';",
      "const c = `/* nor this */`;",
      "const d = 4;",
    ].join("\n");
    const blanked = blankComments(source);
    expect(blanked).toBe(source);
  });

  it("treats division as division and does not swallow the rest of the line", () => {
    const cases = [
      "const r = a / b / c;",
      "const r = x = (y) / 2;",
      "const r = arr[0] / n;",
      "const r = f() / 2;",
      "const r = 10 / 2 / 5;",
      "const r = total / count;",
      "const r = obj.count / obj.total / 2;",
      "const r = (a + b) / (c + d) / 2;",
      "const r = `x` . length / 2;",
      'const r = "x".length / 2 / 1;',
    ];
    for (const line of cases) {
      // A trailing comment on the SAME line must still be blanked, and the code
      // before it must survive byte for byte.
      const source = `${line} // probe-llbb tail\nconst next = "sentinel";\n`;
      const blanked = blankComments(source);
      expect(blanked, line).not.toContain("probe-llbb");
      expect(blanked, line).toContain(line);
      expect(blanked, line).toContain('const next = "sentinel";');
    }
  });

  it("leaves a template literal with ${…}, a nested string and a nested // alone", () => {
    const source = [
      "const t = `x ${ obj[\"a // b\"] } y // z`;",
      "const u = `p ${ fn('q /* r */') } s`;",
      "const v = 5;",
    ].join("\n");
    const blanked = blankComments(source);
    expect(blanked).toBe(source);
  });

  it("leaves JSX closing tags and self-closing tags alone", () => {
    const source = [
      "const a = <div>{x}</div>;",
      "const b = <><Foo a={1} /><Bar b={2} /></>;",
      "const c = <span>Pass/Fail and N/A</span>;",
      "const d = <p>{total}/{count}</p>;",
      "const e = 6;",
    ].join("\n");
    const blanked = blankComments(source);
    expect(blanked).toBe(source);
  });

  it("does not blank code that merely contains comment-looking text in strings", () => {
    const source = 'const s = "// not a comment"; const r = /a\'b/; const t = "/* nor this */";\n';
    expect(blankComments(source)).toBe(source);
  });
});

describe("blankComments — the real file that exposed the bug", () => {
  const target = path.join(REPO_ROOT, "src/app/(portal)/account/forms/actions.ts");

  it("blanks a probe comment inserted after the escapeHtml regex line", () => {
    const source = readFileSync(target, "utf8");
    const lines = source.split("\n");
    const index = lines.findIndex((line) => line.includes("value.replace(/[&<>'\"]/g"));
    expect(index, "the escapeHtml regex line moved — update this test").toBeGreaterThan(-1);

    const probe = "probe-escape-html-zqx47";
    const spliced = [...lines.slice(0, index + 1), `  // ${probe}`, ...lines.slice(index + 1)].join(
      "\n",
    );
    expect(spliced).toContain(probe);

    const blanked = blankComments(spliced);
    expect(blanked).not.toContain(probe);
    // And the regex line itself is still code, byte for byte.
    expect(blanked).toContain(lines[index]);
  });

  it("blanks a probe comment inserted at the end of every regex-bearing statement in src/", () => {
    // The repo-wide form of the test above. A probe is only inserted where an
    // insertion point is unambiguously at statement level: the line ends in `;`
    // and, independently of the scanner, nothing is open at that point (block
    // comments balanced, backticks even).
    const probe = "probe-sweep-zqx47";
    const failures: string[] = [];
    let probed = 0;

    for (const file of tsFiles(path.join(REPO_ROOT, "src"))) {
      const source = readFileSync(file, "utf8");
      const lines = source.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        if (!LOOKS_LIKE_REGEX_LITERAL.test(lines[i])) continue;
        if (!lines[i].trimEnd().endsWith(";")) continue;
        const before = lines.slice(0, i + 1).join("\n");
        const opens = (before.match(/\/\*/g) ?? []).length;
        const closes = (before.match(/\*\//g) ?? []).length;
        if (opens !== closes) continue;
        if ((before.match(/`/g) ?? []).length % 2 !== 0) continue;

        const spliced = [...lines.slice(0, i + 1), `// ${probe}`, ...lines.slice(i + 1)].join("\n");
        probed += 1;
        if (blankComments(spliced).includes(probe)) {
          failures.push(`${path.relative(REPO_ROOT, file)}:${i + 1}`);
        }
      }
    }

    expect(probed, "no probe sites found — the sweep tests nothing").toBeGreaterThan(80);
    expect(failures).toEqual([]);
  });
});

describe("blankComments — repo-wide invariants", () => {
  const files = tsFiles(path.join(REPO_ROOT, "src"));

  it("is actually exercised: many src/ files contain a regex literal", () => {
    const withRegex = files.filter((file) =>
      LOOKS_LIKE_REGEX_LITERAL.test(readFileSync(file, "utf8")),
    );
    expect(files.length).toBeGreaterThan(200);
    expect(withRegex.length).toBeGreaterThan(80);
  });

  it("blanks every comment and nothing but comments, in every source file", () => {
    const unblanked: string[] = [];
    const overblanked: string[] = [];
    const unparsable: string[] = [];
    let commentsChecked = 0;

    const everything = [
      ...files,
      ...tsFiles(path.join(REPO_ROOT, "tests")),
      ...tsFiles(path.join(REPO_ROOT, "scripts")),
    ];

    for (const file of everything) {
      const source = readFileSync(file, "utf8");
      const blanked = blankComments(source);
      const where = path.relative(REPO_ROOT, file);
      if (blanked.length !== source.length) {
        overblanked.push(`${where}: length changed`);
        continue;
      }

      const oracle = parserCommentRanges(source, file);
      if (!oracle.parsed) {
        // The oracle only means something on a file tsc can parse; a file it
        // cannot is reported rather than quietly skipped.
        unparsable.push(where);
        continue;
      }

      const isComment = new Uint8Array(source.length);
      for (const range of oracle.ranges) {
        commentsChecked += 1;
        for (let i = range.pos; i < range.end; i += 1) isComment[i] = 1;
      }

      for (let i = 0; i < source.length; i += 1) {
        const changed = blanked[i] !== source[i];
        if (changed && !isComment[i]) {
          overblanked.push(`${where}:${i} blanked code ${JSON.stringify(context(source, i))}`);
        }
        // Inside a comment, a space stays a space and a newline a newline; any
        // other character must have been blanked out.
        if (!changed && isComment[i] && !/\s/.test(source[i])) {
          unblanked.push(`${where}:${i} kept comment ${JSON.stringify(context(source, i))}`);
        }
      }
    }

    expect(commentsChecked, "no comments found — the oracle tests nothing").toBeGreaterThan(8000);
    expect(unparsable).toEqual([]);
    expect(overblanked.slice(0, 8)).toEqual([]);
    expect(unblanked.slice(0, 8)).toEqual([]);
  });
});

function context(source: string, index: number): string {
  return source.slice(Math.max(0, index - 30), index + 30);
}
