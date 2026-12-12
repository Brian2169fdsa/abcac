// The one deep element walker this suite renders React trees with.
//
// ── Why this exists ─────────────────────────────────────────────────────────
// Most of the page-level tests in this suite assert on what a member or an
// administrator would SEE, by walking the element tree a server component
// returned and collecting every string in it. Fourteen of them grew their own
// copy of that walker, and every copy had the same hole: it descended through
// `element.props` and nothing else. For an element whose `type` is a function —
// `<MemberProgressPanel requirement={…} />`, `<ReceiptDownload payment={…} />`,
// any of the cards a page is actually built from — that walks the PROPS and
// never the component's output, so nothing the component itself prints is ever
// seen.
//
// That is not a smaller assertion, it is a different one. `expect(text).toContain
// ("Not yet met")` passes when the page hands the panel a requirement object
// whose `label` happens to be that string, and fails to notice that the panel
// prints something else entirely; `expect(text).not.toContain("does not exist")`
// passes for every page whose leak is one component deeper than the walker
// reached. A whole-page claim made with a props-only walker is decoration.
//
// So an element whose `type` is a function is CALLED with its props and its
// OUTPUT is walked. Lifted from the walker in
// tests/admin-progress-panel-requirement-truth.test.ts, which has carried this
// behaviour (and the group that pins it) since that file was written.
//
// ── What it does with what it cannot render ─────────────────────────────────
// Client components that use hooks throw when called outside a renderer, and
// an async server component returns a promise the synchronous walker cannot
// unwrap. Both degrade to the props walk — which is all the shallow walker ever
// did — so this walker is never weaker than the one it replaces, and a
// `<CheckoutForm amountCents={…} />` still contributes its props.
//
// `deepPrintedStringsAsync` is the same walk for a caller that can await: it
// awaits an async component's output and walks that instead of degrading.

type Element = { type?: unknown; props?: Record<string, unknown> };

/**
 * Calling a hook-using client component makes React log "Warning: Invalid hook
 * call …" through `console.error` before it throws. That warning is an artefact
 * of this walker, not of the page under test, and several files in this suite
 * assert on exactly what a render logged — so it is dropped while a component
 * is being invoked, and every other log still goes through to whatever
 * `console.error` the test installed.
 */
function invoke(type: (p: unknown) => unknown, props: unknown): unknown {
  const original = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes("Invalid hook call")) return;
    original(...args);
  };
  try {
    return type(props);
  } finally {
    console.error = original;
  }
}

const isThenable = (value: unknown): value is Promise<unknown> =>
  typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

/**
 * Every string the tree would print, child components RENDERED. Props are
 * walked for anything that cannot be rendered (see the note above).
 */
export function deepPrintedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) deepPrintedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;

  const element = node as Element;
  if (element.props && typeof element.type === "function") {
    try {
      const rendered = invoke(element.type as (p: unknown) => unknown, element.props);
      if (!isThenable(rendered)) return deepPrintedStrings(rendered, out, depth + 1);
      // An async server component: nothing to walk synchronously.
    } catch {
      // Hooks outside a renderer, or anything else.
    }
    for (const value of Object.values(element.props)) deepPrintedStrings(value, out, depth + 1);
    return out;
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

/** `deepPrintedStrings`, awaiting async components instead of degrading. */
export async function deepPrintedStringsAsync(
  node: unknown,
  out: string[] = [],
  depth = 0,
): Promise<string[]> {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (isThenable(node)) return deepPrintedStringsAsync(await node, out, depth + 1);
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) await deepPrintedStringsAsync(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;

  const element = node as Element;
  if (element.props && typeof element.type === "function") {
    try {
      const rendered = await invoke(element.type as (p: unknown) => unknown, element.props);
      return await deepPrintedStringsAsync(rendered, out, depth + 1);
    } catch {
      for (const value of Object.values(element.props)) {
        await deepPrintedStringsAsync(value, out, depth + 1);
      }
      return out;
    }
  }
  if (element.props) {
    for (const value of Object.values(element.props)) {
      await deepPrintedStringsAsync(value, out, depth + 1);
    }
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") await deepPrintedStringsAsync(value, out, depth + 1);
  }
  return out;
}

/**
 * What a reader SEES: adjacent text nodes concatenated, then every run of
 * whitespace collapsed to one space. This is the form in which a sentence that
 * JSX split around an interpolation ("1", " of these ", "2", " row", "s") is
 * still a sentence.
 */
export const deepCollapsed = (node: unknown): string =>
  deepPrintedStrings(node).join("").replace(/\s+/g, " ").trim();

/** `deepCollapsed`, awaiting async components. */
export const deepCollapsedAsync = async (node: unknown): Promise<string> =>
  (await deepPrintedStringsAsync(node)).join("").replace(/\s+/g, " ").trim();

/**
 * The strings joined by a separator no rendered text contains, so a match
 * cannot be an accident of two adjacent nodes running together. Deliberately
 * blind to a JSX-split sentence — use `deepCollapsed` for those.
 */
export const deepSeparatorJoined = (node: unknown): string =>
  deepPrintedStrings(node).join("\u0000");

// ── The strict walk ─────────────────────────────────────────────────────────
//
// The walkers above degrade to the props walk for an element they cannot
// render, which is the right default: it is never weaker than the shallow
// walker it replaced, and for `not.toContain` it is strictly harder to pass —
// seeing MORE than a reader does cannot let a leak through.
//
// It is the wrong default for the opposite assertion. "The refusal is on the
// screen" must not be satisfiable by a string the page merely handed a
// component that never ran, which is exactly the hole the note at the top of
// this file describes, one step along: a props fallback cannot tell
// `<DataTable empty="No invoices." />` with the printing `<td>` from the same
// element without it.
//
// So the strict walk contributes NOTHING for an element whose component threw
// or whose promise it could not await. What comes back is only text some
// component actually printed. Positive page-level assertions belong here;
// negative ones are strongest in the lenient walk above. A test that uses both
// against one tree says precisely what it means.

/** `deepPrintedStringsAsync`, contributing nothing for what it cannot render. */
export async function deepPrintedStringsStrictAsync(
  node: unknown,
  out: string[] = [],
  depth = 0,
): Promise<string[]> {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (isThenable(node)) return deepPrintedStringsStrictAsync(await node, out, depth + 1);
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) await deepPrintedStringsStrictAsync(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;

  const element = node as Element;
  if (element.props && typeof element.type === "function") {
    try {
      const rendered = await invoke(element.type as (p: unknown) => unknown, element.props);
      return await deepPrintedStringsStrictAsync(rendered, out, depth + 1);
    } catch {
      // Deliberately NOT the props fallback: a component that could not run
      // printed nothing, and this walk reports what was printed.
      return out;
    }
  }
  if (element.props) {
    for (const value of Object.values(element.props)) {
      await deepPrintedStringsStrictAsync(value, out, depth + 1);
    }
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") await deepPrintedStringsStrictAsync(value, out, depth + 1);
  }
  return out;
}

/** `deepCollapsedAsync`, over the strict walk: only what was really printed. */
export const deepCollapsedStrictAsync = async (node: unknown): Promise<string> =>
  (await deepPrintedStringsStrictAsync(node)).join("").replace(/\s+/g, " ").trim();

/**
 * The first element in the tree whose `type` is `component`, or null.
 *
 * For the cases where a value can ONLY ever reach a component as a prop — an
 * array handed to a client component that cannot run in this environment —
 * there is no printed text to assert on, and a test has to say that it is
 * pinning a prop rather than hide it inside a text match that happens to walk
 * props. This finds the element to assert on.
 */
export function findElement(
  node: unknown,
  component: unknown,
  depth = 0,
): { props: Record<string, unknown> } | null {
  if (depth > 60 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, component, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const element = node as Element;
  if (element.type === component && element.props) return { props: element.props };
  if (element.props) {
    for (const value of Object.values(element.props)) {
      const hit = findElement(value, component, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value === "function") continue;
    const hit = findElement(value, component, depth + 1);
    if (hit) return hit;
  }
  return null;
}
