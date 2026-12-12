import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const LAYOUT = path.join(ROOT, "src/app/layout.tsx");
const FONT_DIR = path.join(ROOT, "src/app/fonts");

const layoutSource = readFileSync(LAYOUT, "utf8");

/**
 * An `import`/`require` of the given module, not a passing mention of its name.
 * Prose about the loader in a comment is not a dependency on it, so matching the
 * bare string would fail this suite on its own documentation.
 */
function importsModule(source: string, module: string): boolean {
  const spec = module.replace(/\//g, "\\/");
  return new RegExp(String.raw`(?:\bfrom|\brequire\(|\bimport\()\s*["']${spec}["']`).test(source);
}

/** Every `path: "./..."` inside the localFont src arrays, resolved from src/app. */
function declaredFontPaths(source: string): string[] {
  return [...source.matchAll(/path:\s*"(\.\/fonts\/[^"]+)"/g)].map((m) => m[1]);
}

/** Source files that could pull a font loader in. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("the build does not depend on a Google Fonts fetch", () => {
  it("never imports next/font/google anywhere under src/", () => {
    // `next/font/google` downloads the font CSS from Google while `next build`
    // runs. When that response is throttled the loader's regex returns null and
    // the build dies with "Cannot read properties of null (reading '1')" — which
    // took CI down on three unrelated PRs at once. Fonts are vendored instead,
    // so no build should ever reach for the network again.
    const offenders = sourceFiles(path.join(ROOT, "src")).filter((file) =>
      importsModule(readFileSync(file, "utf8"), "next/font/google"),
    );
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it("loads both families through next/font/local", () => {
    expect(importsModule(layoutSource, "next/font/local")).toBe(true);
    expect(layoutSource).toMatch(/localFont\(\{/);
  });

  it("tells an import of the loader apart from prose about it", () => {
    // The guard above is only worth anything if it still catches a real import.
    expect(importsModule('import { Poppins } from "next/font/google";', "next/font/google")).toBe(true);
    expect(importsModule("import x from 'next/font/google'", "next/font/google")).toBe(true);
    expect(importsModule('require("next/font/google")', "next/font/google")).toBe(true);
    expect(importsModule('await import("next/font/google")', "next/font/google")).toBe(true);
    expect(importsModule("// we no longer use `next/font/google`", "next/font/google")).toBe(false);
  });
});

describe("the vendored font files", () => {
  const declared = declaredFontPaths(layoutSource);

  it("are actually declared by the layout", () => {
    // Guards the regex above: if the src arrays are ever reshaped, the two tests
    // below would silently pass on an empty list.
    expect(declared.length).toBeGreaterThanOrEqual(5);
  });

  it("all exist on disk at the path the layout names", () => {
    const missing = declared.filter((rel) => {
      try {
        return !statSync(path.join(ROOT, "src/app", rel)).isFile();
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  it("are real woff2 payloads, not placeholders or LFS pointers", () => {
    for (const rel of declared) {
      const head = readFileSync(path.join(ROOT, "src/app", rel)).subarray(0, 4).toString("latin1");
      expect(head, `${rel} should start with the woff2 signature`).toBe("wOF2");
    }
  });

  it("ship the SIL Open Font Licence that permits redistributing them", () => {
    for (const licence of ["OFL-Poppins.txt", "OFL-Inter.txt"]) {
      const text = readFileSync(path.join(FONT_DIR, licence), "utf8");
      expect(text).toContain("SIL OPEN FONT LICENSE");
    }
  });
});

describe("the CSS custom properties the stylesheets read", () => {
  // globals.css and tailwind.config.ts consume these names. Renaming one side
  // only would leave every page silently falling back to system sans-serif.
  const globals = readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
  const tailwind = readFileSync(path.join(ROOT, "tailwind.config.ts"), "utf8");

  it.each([
    ["--font-display", "display"],
    ["--font-body", "body"],
  ])("%s is still the name the layout exposes and the styles read", (variable) => {
    expect(layoutSource).toContain(`variable: "${variable}"`);
    expect(globals).toContain(`var(${variable})`);
    expect(tailwind).toContain(`var(${variable})`);
  });
});
