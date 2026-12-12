// ABCAC — no admin control is drawn for a role that cannot use it.
//
// ── The defect this exists for ──────────────────────────────────────────────
// The `staff` tier (migration 064) opens the admin console read-only: every
// mutating server action gates on isAdminRole(), which is false for staff, and
// the RLS policies are SELECT-only. The server side was right; the UI was not.
// Roughly sixteen controls in the member cockpit alone were drawn for a staff
// user, who clicked and got a refusal — or worse, on an UPDATE, got nothing at
// all, because RLS matches zero rows and PostgREST returns no error, so the
// control reported success and the record had not moved.
//
// ── Why this is an ENUMERATION and not a list of filenames ──────────────────
// A hardcoded list of the components that were broken in December 2026 would
// pass forever while the next unguarded control shipped beside it. So this test
// DISCOVERS the population instead: every `"use client"` component under the
// admin route group or src/components/admin that either imports a `"use server"`
// module or writes through the browser Supabase client. Each of those must
// consult the one write capability. Add a control that writes and does not, and
// this fails on the day it is added.
//
// There is no jsdom and no react-testing-library here, so this is a source-text
// test and makes no claim about what renders — only that the capability is
// consulted, which is the thing that was missing.
//
// ── The second defect, and the second half of this file ─────────────────────
// #204 scored a component as "gated" if it took a boolean gate prop. That is
// not the same as being gated. `/admin/content/[id]` rendered
//
//     <ItemControls ... canEdit />
//
// and `canEdit` with no value is JSX shorthand for `canEdit={true}`, so the
// four `disabled={!canEdit || ...}` guards inside the component reduced to
// their other condition and the prop that LOOKED like the gate was inert. A
// threaded boolean is also a second definition of "may write", which the rule
// in admin-capabilities.tsx forbids. The scanners below enumerate three shapes
// of that mistake across the console:
//
//   1. a gate-shaped attribute handed a literal or a JSX shorthand at a call
//      site, in the direction that OPENS the control (`canX`/`canX={true}`,
//      or `disabled={false}`);
//   2. a gate-shaped prop declared by a component and then never read in its
//      body — the guard deleted, the prop left behind;
//   3. a positive capability prop crossing a server component into a client
//      one, which by construction cannot have come from useCanWrite().
//
// The scan is bracket-balanced so an attribute whose value is an expression,
// an arrow function or nested JSX is stepped over rather than mis-read, and
// comments are blanked first so prose about `canEdit` cannot register.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import { blankComments } from "./helpers/supabase-queries";

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");

/** Every file under `dir`, recursively. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");
const read = (file: string) => readFileSync(file, "utf8");

const isClient = (source: string) => /^\s*["']use client["']/m.test(source);
const isServerActions = (source: string) => /^\s*["']use server["']/m.test(source);

/**
 * Every server-action module in the app, by path without extension. Found by
 * the `"use server"` directive rather than by filename: `approve-account.ts`
 * and `link-legacy-record.ts` are server actions and neither is called
 * `actions.ts`, and both front components that were missing a gate.
 */
const SERVER_ACTION_MODULES = new Set(
  walk(SRC)
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) => isServerActions(read(f)))
    .map((f) => f.replace(/\.tsx?$/, "")),
);

/** `@/x` and `./x` import specifiers, resolved to a path without extension. */
function resolveSpecifier(fromFile: string, spec: string): string | null {
  if (spec.startsWith("@/")) return path.join(SRC, spec.slice(2));
  if (spec.startsWith(".")) return path.resolve(path.dirname(fromFile), spec);
  return null;
}

/** A mutating PostgREST call — the other way a client component writes. */
const MUTATION = /\.(insert|upsert|update|delete|rpc)\(/;

interface WriteComponent {
  file: string;
  /** Server-action modules it imports. */
  actions: string[];
  /** True when it writes through createSupabaseBrowserClient(). */
  postgrest: boolean;
  source: string;
}

function writeComponents(): WriteComponent[] {
  const roots = [path.join(SRC, "app", "(admin)"), path.join(SRC, "components", "admin")];
  const found: WriteComponent[] = [];
  for (const root of roots) {
    for (const file of walk(root)) {
      if (!file.endsWith(".tsx")) continue;
      const source = read(file);
      if (!isClient(source)) continue;

      const specifiers = [...source.matchAll(/import\s+[^;]*?from\s+["']([^"']+)["']/g)].map(
        (m) => m[1],
      );
      const actions = specifiers.filter((spec) => {
        const resolved = resolveSpecifier(file, spec);
        return resolved !== null && SERVER_ACTION_MODULES.has(resolved);
      });
      const postgrest = /createSupabaseBrowserClient/.test(source) && MUTATION.test(source);

      if (actions.length === 0 && !postgrest) continue;
      found.push({ file: rel(file), actions, postgrest, source });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

const COMPONENTS = writeComponents();

const CAPABILITIES = read(path.join(SRC, "components", "admin", "admin-capabilities.tsx"));
const LAYOUT = read(path.join(SRC, "app", "(admin)", "admin", "layout.tsx"));

describe("the scan finds the controls it is supposed to be checking", () => {
  // A parser that silently matches nothing passes every assertion below. These
  // three keep the enumeration honest.
  it("finds the server-action modules", () => {
    expect(SERVER_ACTION_MODULES.size).toBeGreaterThanOrEqual(15);
    const names = [...SERVER_ACTION_MODULES].map((m) => rel(m));
    expect(names).toContain("src/app/(admin)/admin/content/actions");
    expect(names).toContain("src/app/(admin)/admin/approvals/approve-account");
  });

  it("finds a substantial population of write-capable client components", () => {
    expect(COMPONENTS.length).toBeGreaterThanOrEqual(40);
  });

  it("finds both ways a client component writes", () => {
    expect(COMPONENTS.filter((c) => c.actions.length > 0).length).toBeGreaterThanOrEqual(25);
    expect(COMPONENTS.filter((c) => c.postgrest).length).toBeGreaterThanOrEqual(10);
  });
});

describe("every write-capable admin control consults the write capability", () => {
  it("names useCanWrite or ReadOnlyFieldset, in every one of them", () => {
    const ungated = COMPONENTS.filter(
      (c) => !/\buseCanWrite\b/.test(c.source) && !/\bReadOnlyFieldset\b/.test(c.source),
    ).map((c) => c.file);
    // ReadOnlyFieldset reads the capability itself (one unconditional
    // useContext), so a component that wraps its write region in one has
    // consulted it just as surely as a component that calls the hook.
    expect(ungated).toEqual([]);
  });

  it("imports the capability from the one module that defines it", () => {
    for (const c of COMPONENTS) {
      if (!/\buseCanWrite\b|\bReadOnlyFieldset\b/.test(c.source)) continue;
      if (c.file === "src/components/admin/admin-capabilities.tsx") continue;
      expect(c.source, c.file).toContain('from "@/components/admin/admin-capabilities"');
    }
  });

  it("says what is unavailable, rather than going silently blank", () => {
    // Both branches of the rule put a reason on screen: the notice that
    // replaces a hidden control, or the notice ReadOnlyFieldset renders above a
    // disabled region. A component that consults the capability and shows
    // nothing would leave a limited-staff reader with an empty box.
    for (const c of COMPONENTS) {
      if (!/\buseCanWrite\b/.test(c.source)) continue;
      if (c.file === "src/components/admin/admin-capabilities.tsx") continue;
      expect(c.source, c.file).toMatch(/ReadOnlyNotice|ReadOnlyFieldset/);
    }
  });
});

describe("there is exactly one definition of 'may write'", () => {
  it("only admin-capabilities.tsx defines the capability", () => {
    const definers = COMPONENTS.filter(
      (c) =>
        c.file !== "src/components/admin/admin-capabilities.tsx" &&
        /export function (useCanWrite|ReadOnlyNotice|ReadOnlyFieldset)\b/.test(c.source),
    ).map((c) => c.file);
    expect(definers).toEqual([]);
  });

  it("no admin client component decides the question from a role itself", () => {
    // A control that re-derived "am I an admin?" from portal_role would be a
    // second definition, free to drift from the provider and from the server.
    for (const c of COMPONENTS) {
      expect(c.source, c.file).not.toMatch(/\bisAdminRole\b|portal_role\s*===/);
    }
  });

  it("the provider is fed from isAdminRole in the admin layout", () => {
    expect(LAYOUT).toContain("<AdminCapabilitiesProvider canWrite={canWrite}>");
    expect(LAYOUT).toMatch(/const canWrite = isAdminRole\(profile\.portal_role\);/);
  });

  it("the rule is written down in that one module", () => {
    expect(CAPABILITIES).toContain("THE WRITE-GATE RULE FOR THE ADMIN CONSOLE");
    expect(CAPABILITIES).toContain("export function useCanWrite");
    expect(CAPABILITIES).toContain("export function ReadOnlyNotice");
    expect(CAPABILITIES).toContain("export function ReadOnlyFieldset");
  });

  it("ReadOnlyFieldset disables natively and is transparent to a writer", () => {
    const fieldset = CAPABILITIES.slice(CAPABILITIES.indexOf("export function ReadOnlyFieldset"));
    // One unconditional hook, then a pass-through for a writer: no hook-order
    // change between renders, and an admin's markup is untouched.
    expect(fieldset).toMatch(/const canWrite = useCanWrite\(\);\s*\n\s*if \(canWrite\) return <>\{children\}<\/>;/);
    // The whole mechanism: a disabled fieldset, which the browser inherits down
    // to every descendant control, including ones added to the region later.
    expect(fieldset).toContain("<fieldset disabled");
    expect(fieldset).toContain("<ReadOnlyNotice action={action} />");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// A dead gate: the prop is there, the guard is not.
// ───────────────────────────────────────────────────────────────────────────

const OPEN = "([{";
const CLOSE = ")]}";

/** The index of the delimiter closing the one at `start`, or -1. */
function matchDelim(code: string, start: number): number {
  let depth = 0;
  for (let i = start; i < code.length; i += 1) {
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      i += 1;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === "\\") i += 1;
        i += 1;
      }
      continue;
    }
    if (OPEN.includes(c)) depth += 1;
    else if (CLOSE.includes(c)) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Characters that may precede a JSX `<`. This is what keeps `useState<string>`
 * and `Record<string, string>` from being read as tags: a type argument's `<`
 * follows an identifier character.
 */
const BEFORE_TAG = new Set([" ", "\t", "\n", "\r", "(", "{", "[", ",", ">", "=", "&", "|", "?", ":", "+", "!"]);

type AttrKind = "shorthand" | "literal-true" | "literal-false" | "expression" | "string";

interface Attr {
  tag: string;
  name: string;
  kind: AttrKind;
  line: number;
}

/**
 * Every attribute of every JSX opening tag in `code`.
 *
 * Attributes are read at brace depth 0 inside the tag, so `prop={() => f(x)}`
 * and `prop={<Inner flag />}` are stepped over whole — the inner tag is then
 * visited on its own, as a tag, rather than contributing `flag` to the outer
 * one. A scan that reaches `;` or a second `<` at depth 0 was not looking at a
 * tag (a bare `a < b` comparison) and is discarded.
 */
function jsxAttributes(code: string): Attr[] {
  const out: Attr[] = [];
  for (let i = 0; i < code.length; i += 1) {
    if (code[i] !== "<") continue;
    if (!BEFORE_TAG.has(i === 0 ? "\n" : code[i - 1])) continue;
    const head = /^<([A-Za-z][A-Za-z0-9._]*)(?=[\s/>])/.exec(code.slice(i, i + 200));
    if (!head) continue;
    const tag = head[1];

    let j = i + head[0].length;
    let depth = 0;
    let discard = false;
    const attrs: { name: string; kind: AttrKind; at: number }[] = [];

    while (j < code.length) {
      const c = code[j];
      if (depth === 0 && (c === ">" || (c === "/" && code[j + 1] === ">"))) break;
      if (depth === 0 && (c === ";" || c === "<")) {
        discard = true;
        break;
      }
      if (c === '"' || c === "'" || c === "`") {
        const quote = c;
        j += 1;
        while (j < code.length && code[j] !== quote) {
          if (code[j] === "\\") j += 1;
          j += 1;
        }
        j += 1;
        continue;
      }
      if (OPEN.includes(c)) {
        depth += 1;
        j += 1;
        continue;
      }
      if (CLOSE.includes(c)) {
        depth -= 1;
        j += 1;
        continue;
      }
      if (depth === 0 && /[A-Za-z_$]/.test(c)) {
        const name = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(code.slice(j))![0];
        let k = j + name.length;
        while (k < code.length && /\s/.test(code[k])) k += 1;
        if (code[k] !== "=") {
          // No value at all: JSX shorthand, which means `={true}`.
          attrs.push({ name, kind: "shorthand", at: j });
          j += name.length;
          continue;
        }
        k += 1;
        while (k < code.length && /\s/.test(code[k])) k += 1;
        if (code[k] !== "{") {
          attrs.push({ name, kind: "string", at: j });
          j = k;
          continue;
        }
        const end = matchDelim(code, k);
        const expr = code.slice(k + 1, end === -1 ? code.length : end).trim();
        attrs.push({
          name,
          kind: expr === "true" ? "literal-true" : expr === "false" ? "literal-false" : "expression",
          at: j,
        });
        j = end === -1 ? code.length : end + 1;
        continue;
      }
      j += 1;
    }

    if (discard) continue;
    for (const a of attrs) {
      out.push({ tag, name: a.name, kind: a.kind, line: code.slice(0, a.at).split("\n").length });
    }
  }
  return out;
}

interface PropParams {
  /** The names destructured out of the first parameter. */
  names: string[];
  /** The function body, for asking whether a name is ever read. */
  body: string;
  line: number;
}

/**
 * Every `({ a, b }: { ... }) { ... }` / `({ a, b }) => { ... }` parameter
 * destructure in `code`, with the body that follows it. Bracket-balanced, so
 * a nested component declared inside another is found as its own entry and a
 * prop read only by the OUTER component does not count as read by the inner.
 */
function propParams(code: string): PropParams[] {
  const out: PropParams[] = [];
  for (let i = 0; i < code.length; i += 1) {
    if (code[i] !== "(") continue;
    let open = i + 1;
    while (open < code.length && /\s/.test(code[open])) open += 1;
    if (code[open] !== "{") continue;

    const paramsEnd = matchDelim(code, i);
    const patternEnd = matchDelim(code, open);
    if (paramsEnd === -1 || patternEnd === -1) continue;

    let k = paramsEnd + 1;
    while (k < code.length && /\s/.test(code[k])) k += 1;
    if (code.slice(k, k + 2) === "=>") {
      k += 2;
      while (k < code.length && /\s/.test(code[k])) k += 1;
    }
    if (code[k] !== "{") continue;
    const bodyEnd = matchDelim(code, k);
    if (bodyEnd === -1) continue;

    const pattern = code.slice(open + 1, patternEnd);
    const names = [...pattern.matchAll(/(?:^|,)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?=,|$|:|=)/g)].map(
      (m) => m[1],
    );
    out.push({ names, body: code.slice(k + 1, bodyEnd), line: code.slice(0, i).split("\n").length });
  }
  return out;
}

/**
 * Gate-shaped prop names, by which value OPENS the control.
 *
 * POSITIVE: `true` means "may change this". A literal `true` is therefore a
 * dead gate. Deliberately narrow — `can`/`may`/`allow` plus the three bare
 * adjectives — because `isX`/`hasX`/`showX` in this codebase name record state
 * and presentation (`isBlog`, `isBoard`, `showLegend`), not capability, and a
 * sweep that cried wolf on those would be turned off.
 *
 * NEGATIVE: `false` means "may change this", so a literal `false` is the dead
 * gate and a literal `true` fails CLOSED and is fine. That asymmetry is why
 * `<option disabled>`, `<fieldset disabled>` in ReadOnlyFieldset and the
 * always-`readOnly` admin form review are not flagged: all three are shorthand
 * for `true` on a negative name, which takes capability away, never grants it.
 */
const POSITIVE_GATE = /^(?:(?:can|may|allow)[A-Z]|editable$|writable$|mutable$)/;
const NEGATIVE_GATE = /^(?:disabled|readOnly|readonly|isDisabled|isReadOnly|locked|isLocked|frozen|inert)$/;

function gateDirection(name: string): "positive" | "negative" | null {
  if (POSITIVE_GATE.test(name)) return "positive";
  if (NEGATIVE_GATE.test(name)) return "negative";
  return null;
}

/** True when this attribute value hands the gate a constant that opens it. */
function opensTheGate(name: string, kind: AttrKind): boolean {
  const direction = gateDirection(name);
  if (direction === "positive") return kind === "shorthand" || kind === "literal-true";
  if (direction === "negative") return kind === "literal-false";
  return false;
}

const ADMIN_TSX = [path.join(SRC, "app", "(admin)"), path.join(SRC, "components", "admin")]
  .flatMap((root) => walk(root))
  .filter((f) => f.endsWith(".tsx"))
  .sort();

/** Source with comments blanked, so prose naming a gate cannot register. */
const ADMIN_CODE = new Map(ADMIN_TSX.map((f) => [rel(f), blankComments(read(f))]));

function literalGateCallSites(): string[] {
  const out: string[] = [];
  for (const [file, code] of ADMIN_CODE) {
    for (const a of jsxAttributes(code)) {
      if (!opensTheGate(a.name, a.kind)) continue;
      out.push(`${file}:${a.line}  <${a.tag} ${a.name}${a.kind === "shorthand" ? "" : `={${a.kind === "literal-true"}}`}>`);
    }
  }
  return out;
}

function deadGateProps(): string[] {
  const out: string[] = [];
  for (const [file, code] of ADMIN_CODE) {
    for (const params of propParams(code)) {
      for (const name of params.names) {
        if (gateDirection(name) === null) continue;
        if (new RegExp(`\\b${name}\\b`).test(params.body)) continue;
        out.push(`${file}:${params.line}  prop ${name} is declared and never read`);
      }
    }
  }
  return out;
}

/**
 * A positive capability prop handed from a server component to a client one.
 * `useCanWrite()` is a client hook, so a boolean that crosses this boundary
 * cannot have come from it: it is a second definition of some capability, and
 * it is the exact shape the `canEdit` defect had. Each one needs a reason.
 */
function serverSuppliedCapabilities(): string[] {
  const out: string[] = [];
  for (const [file, code] of ADMIN_CODE) {
    if (isClient(code)) continue;
    for (const a of jsxAttributes(code)) {
      if (gateDirection(a.name) !== "positive") continue;
      if (!/^[A-Z]/.test(a.tag)) continue;
      out.push(`${file}:${a.line}  <${a.tag} ${a.name}>`);
    }
  }
  return out;
}

/**
 * The capability props a server component is allowed to hand down, and why
 * each cannot come from the context instead. Anything else must read
 * useCanWrite() in the client component. Kept honest by the staleness test
 * below: an entry that stops being live has to be deleted.
 */
const ALLOWED_SERVER_SUPPLIED: Record<string, string> = {
  // Re-keyed from :68 — the honest-count work added imports and two helpers
  // above it. The entry is keyed by line, so it goes stale whenever this file
  // grows; the "no stale entries" test below is what catches that.
  "src/app/(admin)/admin/layout.tsx:109":
    "the provider itself — this is the one definition of 'may write' entering the client tree, read from isAdminRole() on the server. Everything else reads it back out with useCanWrite().",
  "src/app/(admin)/admin/automation/config/page.tsx:56":
    "canPause is isSuperadmin(role), a NARROWER capability than 'may write' that the context does not carry; the panel is additionally wrapped in ReadOnlyFieldset, so a non-writer is stopped by the gate and a non-superadmin writer is told 'Superadmin only'.",
};

describe("the dead-gate scanners find what they are supposed to find", () => {
  it("reads the admin console's JSX at all", () => {
    expect(ADMIN_TSX.length).toBeGreaterThanOrEqual(60);
    const attrs = [...ADMIN_CODE.values()].flatMap((code) => jsxAttributes(code));
    expect(attrs.length).toBeGreaterThanOrEqual(1000);
    // The shapes the sweep depends on being distinguishable.
    const kinds = new Set(attrs.map((a) => a.kind));
    expect(kinds).toContain("shorthand");
    expect(kinds).toContain("expression");
    expect(kinds).toContain("string");
  });

  it("tells a literal gate from a derived one, and knows which direction opens it", () => {
    // Positive control. Without this the sweeps below could pass by parsing
    // nothing, which is how a dead-gate test would itself go dead.
    const sample = [
      '<ItemControls itemId={item.id} canEdit />',
      '<Panel canWrite={true} />',
      '<Panel canWrite={useCanWrite()} />',
      '<Row disabled={false} />',
      '<option disabled>Pick one</option>',
      '<Editor readOnly />',
      '<Button disabled={pending || !reason.trim()} onClick={() => act(() => f(x))} />',
      '<Wrap render={<Inner canEdit />} />',
    ].join("\n");
    const attrs = jsxAttributes(sample);
    const opened = attrs.filter((a) => opensTheGate(a.name, a.kind)).map((a) => `${a.tag}.${a.name}`);
    // The shorthand, the literal true, the literal false — and the shorthand
    // on the tag nested inside an attribute value, found as its own tag.
    expect(opened).toEqual([
      "ItemControls.canEdit",
      "Panel.canWrite",
      "Row.disabled",
      "Inner.canEdit",
    ]);
    // Not flagged: a derived value, and `true` on a negative name, which only
    // ever takes capability away.
    expect(attrs.some((a) => a.tag === "option" && a.name === "disabled" && a.kind === "shorthand")).toBe(true);
    expect(attrs.some((a) => a.tag === "Editor" && a.name === "readOnly" && a.kind === "shorthand")).toBe(true);
    // The arrow function in an attribute value is stepped over, not mined for
    // attributes of its own.
    expect(attrs.filter((a) => a.tag === "Button").map((a) => a.name)).toEqual(["disabled", "onClick"]);
  });

  it("tells a read gate prop from an abandoned one", () => {
    // Positive control for the inverse shape, including the nesting case: the
    // inner component must not be credited with the outer one's read.
    const sample = `
      function Inner({ canEdit, label }: { canEdit: boolean; label: string }) {
        return <input disabled={!canEdit} aria-label={label} />;
      }
      function Orphan({ canEdit, label }: { canEdit: boolean; label: string }) {
        return <input disabled={pending} aria-label={label} />;
      }
      const Arrow = ({ canWrite }: { canWrite: boolean }) => {
        return <Inner canEdit={canWrite} label="x" />;
      };
    `;
    const dead = propParams(sample)
      .flatMap((p) => p.names.filter((n) => gateDirection(n) !== null && !new RegExp(`\\b${n}\\b`).test(p.body)));
    expect(dead).toEqual(["canEdit"]);
    // And the parameter scan saw all three components, not just the first.
    expect(propParams(sample).length).toBeGreaterThanOrEqual(3);
  });
});

describe("no admin gate prop is a decoy", () => {
  it("no gate-shaped attribute is handed a constant that opens it", () => {
    const offenders = literalGateCallSites();
    expect(
      offenders,
      "a boolean gate fed a literal or a JSX shorthand is not a gate: the guards "
        + "inside the component reduce to their other conditions and the control stays "
        + "live for a viewer who cannot use it. Read the capability with useCanWrite(), "
        + "or wrap the region in ReadOnlyFieldset, and delete the prop:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });

  it("no gate-shaped prop is declared and then never read", () => {
    const offenders = deadGateProps();
    expect(
      offenders,
      "a gate prop with no reader is the guard deleted and the prop left behind. "
        + "Either read it or remove it, so the signature stops advertising a gate "
        + "the body does not apply:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });

  it("no server component invents a capability for a client control", () => {
    const offenders = serverSuppliedCapabilities().filter((o) => {
      const key = o.split(/\s\s/)[0];
      return !ALLOWED_SERVER_SUPPLIED[key];
    });
    expect(
      offenders,
      "useCanWrite() is a client hook, so a capability boolean threaded in from a "
        + "server component cannot have come from it — it is a second definition of "
        + "the question. Read the capability in the client component, or list it in "
        + "ALLOWED_SERVER_SUPPLIED with the reason the context cannot answer it:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });

  it("ALLOWED_SERVER_SUPPLIED has no stale entries", () => {
    const live = new Set(serverSuppliedCapabilities().map((o) => o.split(/\s\s/)[0]));
    for (const key of Object.keys(ALLOWED_SERVER_SUPPLIED)) {
      expect(
        live.has(key),
        `${key} is allowlisted but is no longer a server-supplied capability prop — drop the entry`,
      ).toBe(true);
    }
  });

  it("the one control this class was found on carries its gate and no decoy", () => {
    const controls = read(path.join(SRC, "app", "(admin)", "admin", "content", "[id]", "item-controls.tsx"));
    const page = read(path.join(SRC, "app", "(admin)", "admin", "content", "[id]", "page.tsx"));
    // Branch 2 of the rule: the datetime input carries the item's current
    // scheduled date and the text input carries the skip reason, so the region
    // stays on screen and goes dead rather than disappearing.
    expect(controls).toContain('<ReadOnlyFieldset action="Rescheduling and skipping items">');
    // Every control in the region, including "Put back on the calendar", is
    // covered by the fieldset and gates on work-in-flight only.
    // The decoy is gone from the code. The comment in there still names it,
    // on purpose, so nobody re-adds the prop — hence blankComments.
    expect(blankComments(controls)).not.toMatch(/\bcanEdit\b/);
    expect(blankComments(page)).not.toMatch(/\bcanEdit\b/);
  });
});

describe("no admin control holds state nothing reads", () => {
  // The same shape of defect one level down: SendReminderButton carried a
  // `const [, setBusy] = useState(false)` whose value was discarded at the
  // destructure, so the two setBusy() calls around the action re-rendered the
  // button and changed nothing. `pending` from useTransition was already the
  // flag the button read. A write-only piece of state reads as a second,
  // independent in-flight flag and invites a guard to be hung off it.
  //
  // useTransition is NOT included: discarding its `pending` and keeping only
  // `startTransition` is a real and common use of it.
  it("no useState in the admin console discards its value", () => {
    const offenders: string[] = [];
    for (const [file, code] of ADMIN_CODE) {
      for (const m of code.matchAll(/const\s*\[\s*,\s*(set[A-Za-z0-9_$]*)\s*\]\s*=\s*useState\b/g)) {
        offenders.push(`${file}:${code.slice(0, m.index).split("\n").length}  ${m[1]} has no reader`);
      }
    }
    expect(
      offenders,
      "a useState whose value is discarded is a write-only flag: every setter call "
        + "re-renders and nothing can read the result. Use the state, or delete it:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });
});
