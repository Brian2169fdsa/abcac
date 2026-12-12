// ABCAC — what a page would actually PRINT, collected from the element tree.
//
// Node environment, no jsdom, no react-testing-library (project rule). Server
// components are async functions and panels are plain functions, so a test
// calls them and walks the returned element tree for the strings a reader
// would see.
//
// ── THE TRAP THIS MODULE EXISTS TO CLOSE ────────────────────────────────────
// Several test files in this suite grew their own `printedStrings` walker, and
// the shared shape of it stopped at any element with `props`: it walked the
// PROPS and returned, never calling `element.type(element.props)`. So nothing
// a CHILD component renders was ever seen. A whole-page
// `expect(text).not.toContain("…")` written with that walker passes while the
// page prints the string in full — the assertion proves nothing and looks
// like it proves everything.
//
// `deepPrintedStrings` CALLS a function component and walks its output. Client
// components that use hooks throw when called outside a renderer; those fall
// back to the props walk, which is exactly what the shallow walker would have
// done, so this is never weaker than the shallow one.
//
// ── THE SECOND TRAP: PROPS ARE NOT PRINTED TEXT ─────────────────────────────
// Walking props means a value handed to a component as a prop lands in the
// output whether or not anything renders it. Never assert that a page "prints"
// something by matching a value that only ever reaches a component as a prop —
// assert on a sentence the component itself writes, or render that component.

/** Depth ceiling, so a cyclic or self-referential tree cannot hang a test. */
const MAX_DEPTH = 60;

/**
 * The shallow walk: strings reachable through props, children never rendered.
 *
 * Exported only so a test can PROVE the deep walker sees something this one
 * does not. Do not write assertions with it.
 */
export function shallowPrintedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > MAX_DEPTH || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) shallowPrintedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) shallowPrintedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") shallowPrintedStrings(value, out, depth + 1);
    }
  }
  return out;
}

/**
 * Every string the tree would print, children rendered.
 *
 * An element whose `type` is a function is called and its output walked; a
 * throw (a hook outside a renderer, most often) degrades to the props walk.
 */
export function deepPrintedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > MAX_DEPTH || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) deepPrintedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;

  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.props && typeof element.type === "function") {
    try {
      const rendered = (element.type as (p: unknown) => unknown)(element.props);
      return deepPrintedStrings(rendered, out, depth + 1);
    } catch {
      for (const value of Object.values(element.props)) deepPrintedStrings(value, out, depth + 1);
      return out;
    }
  }
  if (element.props) {
    for (const value of Object.values(element.props)) deepPrintedStrings(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") deepPrintedStrings(value, out, depth + 1);
  }
  return out;
}

/** Collapse every run of whitespace, the way a sentence reads on screen. */
export const normalizeSpace = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * The tree's text as one string, adjacent pieces joined.
 *
 * JSX splits a sentence across lines and expressions, so this is what a
 * `toContain` for a sentence has to run against.
 */
export function deepCollapsed(node: unknown): string {
  return normalizeSpace(deepPrintedStrings(node).join(""));
}

/**
 * The same strings, kept APART by a separator.
 *
 * `deepCollapsed` joins with "" and so can manufacture a sentence out of two
 * unrelated neighbours — handy for reading a sentence, useless for proving one
 * is absent. Separator-joined output cannot do that, so an `not.toContain` is
 * safer here.
 */
export function deepSeparatorJoined(node: unknown, separator = " ␟ "): string {
  return deepPrintedStrings(node)
    .map((piece) => normalizeSpace(piece))
    .filter((piece) => piece.length > 0)
    .join(separator);
}

/** `deepCollapsed` for an async (server) component's returned tree. */
export async function deepCollapsedAsync(node: unknown | Promise<unknown>): Promise<string> {
  return deepCollapsed(await node);
}

/** `deepSeparatorJoined` for an async (server) component's returned tree. */
export async function deepSeparatorJoinedAsync(
  node: unknown | Promise<unknown>,
  separator = " ␟ ",
): Promise<string> {
  return deepSeparatorJoined(await node, separator);
}

/** `deepPrintedStrings` for an async (server) component's returned tree. */
export async function deepPrintedStringsAsync(node: unknown | Promise<unknown>): Promise<string[]> {
  return deepPrintedStrings(await node);
}
