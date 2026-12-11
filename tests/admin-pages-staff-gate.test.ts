import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

// Static guard over the source: every page under /admin must call
// `await requireStaff()` itself, before it touches any data. The layout and the
// middleware also check the role, but a layout is not re-rendered on client
// navigation and several admin pages read with the service-role client, so a
// page must never depend on them alone. A new admin page without the gate
// fails here.

const root = path.resolve(__dirname, "..");
const adminDir = path.join(root, "src/app/(admin)/admin");

function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? pages(full) : entry.name === "page.tsx" ? [full] : [];
  });
}

const rel = (file: string) => path.relative(root, file);
const GATE = /\bawait requireStaff\(\)/;
// Anything that reads or writes data, or awaits other work.
const DATA_ACCESS = /\bawait\b|createSupabase\w*\(|\.from\(/;

/** Problems with one page's gate; empty when it is gated correctly. */
function gateProblems(source: string): string[] {
  const problems: string[] = [];
  if (!/import\s*\{[^}]*\brequireStaff\b[^}]*\}\s*from\s*"@\/lib\/auth\/current-user"/.test(source)) {
    problems.push("does not import requireStaff from @/lib/auth/current-user");
  }
  const start = source.search(/^export default async function\b/m);
  if (start === -1) {
    problems.push("has no `export default async function` page component");
    return problems;
  }
  // The component body starts after the parameter list: the first `) {` at the
  // end of a line.
  const bodyStart = source.slice(start).search(/\)\s*\{\s*$/m);
  const body = source.slice(start + Math.max(0, bodyStart));
  const gate = body.search(GATE);
  if (gate === -1) {
    problems.push("its page component never calls `await requireStaff()`");
    return problems;
  }
  if (DATA_ACCESS.test(body.slice(0, gate))) {
    problems.push("touches data (or awaits something) before `await requireStaff()`");
  }
  return problems;
}

describe("admin pages are staff-gated in the page itself", () => {
  const files = pages(adminDir);

  it("finds the admin pages", () => {
    expect(files.length).toBeGreaterThanOrEqual(30);
  });

  it("every admin page calls requireStaff() before any data access", () => {
    const failures = files.flatMap((file) =>
      gateProblems(fs.readFileSync(file, "utf8")).map((problem) => `${rel(file)}: ${problem}`),
    );
    expect(failures).toEqual([]);
  });

  it("the check itself rejects an ungated or late-gated page", () => {
    const imp = 'import { requireStaff } from "@/lib/auth/current-user";\n';
    expect(gateProblems("export default async function P() {\n  const sb = createSupabaseServerClient();\n  return null;\n}\n")).not.toEqual([]);
    expect(gateProblems(`${imp}export default async function P() {\n  const sb = createSupabaseServerClient();\n  await requireStaff();\n  return null;\n}\n`)).not.toEqual([]);
    expect(gateProblems(`${imp}export default function P() {\n  return null;\n}\n`)).not.toEqual([]);
    expect(gateProblems(`${imp}export default async function P({\n  params,\n}: {\n  params: { id: string };\n}) {\n  const viewer = await requireStaff();\n  return null;\n}\n`)).toEqual([]);
  });
});
