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

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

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
