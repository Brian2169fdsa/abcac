// ---------------------------------------------------------------------------
// Contract between src/lib/change-requests.ts and migration 073.
//
// The TypeScript unions in change-requests.ts and the CHECK constraints in
// 073_change_requests.sql are the same lists written twice — once for the type
// checker, once for Postgres. Nothing links them, so the day somebody adds a
// seventh status to the union and forgets the migration (or the other way
// round) the portal starts writing rows the database rejects, and the only
// symptom is a 400 from PostgREST on a staff member's submit button.
//
// These tests read the migration and derive the allowed sets and the length
// limits from the SQL itself, rather than restating them by hand, so drift in
// either direction fails here.
//
// The select lists get the same treatment: CHANGE_REQUEST_SELECT is a string,
// so a column that does not exist type-checks perfectly and fails only at
// runtime.
// ---------------------------------------------------------------------------

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  CHANGE_REQUEST_AUTHOR_ROLES,
  CHANGE_REQUEST_LIMITS,
  CHANGE_REQUEST_MESSAGE_SELECT,
  CHANGE_REQUEST_PRIORITIES,
  CHANGE_REQUEST_SELECT,
  CHANGE_REQUEST_STATUSES,
  CHANGE_REQUEST_SURFACES,
  OPEN_STATUSES,
  isClosed,
  normalizePageContext,
  parseTriage,
  priorityLabel,
  statusHelp,
  statusLabel,
  statusTone,
  surfaceForPath,
  validateDraft,
  validateReply,
  type ChangeRequestStatus,
} from "@/lib/change-requests";

const ROOT = path.join(__dirname, "..");

/** The migration with `-- ...` prose removed, so a comment never parses as SQL. */
const SQL = readFileSync(path.join(ROOT, "supabase/migrations/073_change_requests.sql"), "utf8")
  .split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n");

/** The body of a `CREATE TABLE IF NOT EXISTS public.<table> ( … );` block. */
function createTableBody(table: string): string {
  const match = new RegExp(
    `CREATE TABLE IF NOT EXISTS public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\);`,
  ).exec(SQL);
  if (!match) throw new Error(`073 creates no table public.${table}`);
  return match[1];
}

const REQUESTS = createTableBody("change_requests");
const MESSAGES = createTableBody("change_request_messages");

/** Whitespace collapsed, so a CHECK split over three lines reads as one. */
function flat(body: string): string {
  return body.replace(/\s+/g, " ");
}

/**
 * The columns a CREATE TABLE body declares. Column declarations sit at one
 * indent level; the continuation lines that carry CHECK / REFERENCES are
 * indented further, which is what keeps them out of this list.
 */
function columns(body: string): string[] {
  return body
    .split("\n")
    .map((line) => /^ {2}(\w+)\s+(?:uuid|text|jsonb|timestamptz)\b/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m[1]);
}

/** The literals allowed by `CHECK (<column> IN ('a', 'b', …))`. */
function checkIn(body: string, column: string): string[] {
  const match = new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)`).exec(flat(body));
  if (!match) throw new Error(`073 declares no CHECK (… IN …) for ${column}`);
  return Array.from(match[1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

/**
 * Every length ceiling a CREATE TABLE body declares, as column → N, covering
 * both `length(btrim(col)) BETWEEN 1 AND N` and `length(col) <= N`.
 */
function lengthCeilings(body: string): Record<string, number> {
  const out: Record<string, number> = {};
  const re = /length\((?:btrim\()?(\w+)\)\)? (?:BETWEEN 1 AND|<=) (\d+)/g;
  for (const m of Array.from(flat(body).matchAll(re))) out[m[1]] = Number(m[2]);
  return out;
}

/** The column names in a PostgREST select list. */
function selected(list: string): string[] {
  return list.split(",").map((c) => c.trim());
}

// ---------------------------------------------------------------------------

describe("073 ↔ the unions: the same list written twice", () => {
  it("status", () => {
    expect(checkIn(REQUESTS, "status")).toEqual([...CHANGE_REQUEST_STATUSES]);
  });

  it("priority", () => {
    expect(checkIn(REQUESTS, "priority")).toEqual([...CHANGE_REQUEST_PRIORITIES]);
  });

  it("surface", () => {
    expect(checkIn(REQUESTS, "surface")).toEqual([...CHANGE_REQUEST_SURFACES]);
  });

  it("author_role, on the thread table", () => {
    expect(checkIn(MESSAGES, "author_role")).toEqual([...CHANGE_REQUEST_AUTHOR_ROLES]);
  });

  it("every column DEFAULT is itself a member of its union", () => {
    // A default outside the CHECK makes every insert that omits the column fail.
    const defaults = Array.from(flat(REQUESTS).matchAll(/(\w+) +text NOT NULL DEFAULT '([^']+)'/g)).map(
      (m) => [m[1], m[2]] as const,
    );
    expect(Object.fromEntries(defaults)).toEqual({
      status: "new",
      priority: "normal",
      surface: "admin",
    });
    expect(CHANGE_REQUEST_STATUSES).toContain("new");
    expect(CHANGE_REQUEST_PRIORITIES).toContain("normal");
    expect(CHANGE_REQUEST_SURFACES).toContain("admin");
  });
});

describe("073 ↔ CHANGE_REQUEST_LIMITS", () => {
  // CHANGE_REQUEST_LIMITS is camelCase; the columns are snake_case. The map is
  // written out so that a NEW length-constrained column cannot be waved
  // through: the next test asserts every ceiling in the migration is named here.
  const COLUMN_FOR_LIMIT: Record<keyof typeof CHANGE_REQUEST_LIMITS, { body: string; column: string }> = {
    title: { body: REQUESTS, column: "title" },
    body: { body: REQUESTS, column: "body" },
    pagePath: { body: REQUESTS, column: "page_path" },
    pageLabel: { body: REQUESTS, column: "page_label" },
    pageTitle: { body: REQUESTS, column: "page_title" },
    viewport: { body: REQUESTS, column: "viewport" },
    category: { body: REQUESTS, column: "category" },
    decisionNote: { body: REQUESTS, column: "decision_note" },
    message: { body: MESSAGES, column: "body" },
  };

  it("every limit equals the ceiling its column is given in SQL", () => {
    for (const [key, { body, column }] of Object.entries(COLUMN_FOR_LIMIT)) {
      const ceiling = lengthCeilings(body)[column];
      expect(ceiling, `073 declares no length ceiling for ${column}`).toBeDefined();
      expect(CHANGE_REQUEST_LIMITS[key as keyof typeof CHANGE_REQUEST_LIMITS], key).toBe(ceiling);
    }
  });

  it("every length-constrained column is accounted for in CHANGE_REQUEST_LIMITS", () => {
    const constrained = [
      ...Object.keys(lengthCeilings(REQUESTS)).map((c) => `change_requests.${c}`),
      ...Object.keys(lengthCeilings(MESSAGES)).map((c) => `change_request_messages.${c}`),
    ].sort();
    const covered = Object.values(COLUMN_FOR_LIMIT)
      .map(
        ({ body, column }) =>
          `${body === REQUESTS ? "change_requests" : "change_request_messages"}.${column}`,
      )
      .sort();

    // Every length-constrained column has a constant in the pure layer to
    // clamp against. `category` is the one that nearly got away: it is written
    // by a model into a 48-character column, so without a shared constant the
    // first long model answer would have been a constraint violation.
    expect(constrained).toEqual(covered);
  });

  it("the thread body and the request body share one ceiling", () => {
    // A reply is validated against CHANGE_REQUEST_LIMITS.message but stored in
    // change_request_messages.body; the two tables agreeing on 8000 is what
    // makes "trim it and send the rest as a reply" honest advice.
    expect(CHANGE_REQUEST_LIMITS.message).toBe(CHANGE_REQUEST_LIMITS.body);
  });
});

describe("the select lists name only columns that exist", () => {
  it("CHANGE_REQUEST_SELECT", () => {
    const declared = columns(REQUESTS);
    expect(declared.length).toBeGreaterThan(10); // the parse found something
    for (const column of selected(CHANGE_REQUEST_SELECT)) {
      expect(declared, `change_requests has no column "${column}"`).toContain(column);
    }
  });

  it("CHANGE_REQUEST_MESSAGE_SELECT", () => {
    const declared = columns(MESSAGES);
    for (const column of selected(CHANGE_REQUEST_MESSAGE_SELECT)) {
      expect(declared, `change_request_messages has no column "${column}"`).toContain(column);
    }
  });

  it("selects the whole row, so no surface has to widen the list later", () => {
    expect(selected(CHANGE_REQUEST_SELECT).sort()).toEqual(columns(REQUESTS).sort());
    expect(selected(CHANGE_REQUEST_MESSAGE_SELECT).sort()).toEqual(columns(MESSAGES).sort());
  });

  it("is a bare column list — no whitespace, no quoting, no duplicates", () => {
    for (const list of [CHANGE_REQUEST_SELECT, CHANGE_REQUEST_MESSAGE_SELECT]) {
      expect(list).not.toMatch(/[\s"'*()]/);
      const cols = selected(list);
      expect(new Set(cols).size).toBe(cols.length);
    }
  });
});

describe("validateDraft", () => {
  const page = { path: "/admin/renewals", surface: "admin" };

  it("accepts a plain draft and trims it", () => {
    const result = validateDraft({ title: "  Rename the column  ", body: " It says Due.\n", priority: "high", page });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe("Rename the column");
    expect(result.value.body).toBe("It says Due.");
    expect(result.value.priority).toBe("high");
    expect(result.value.page.path).toBe("/admin/renewals");
  });

  it("rejects an empty or whitespace-only title and body", () => {
    expect(validateDraft({ title: "", body: "b", page }).ok).toBe(false);
    expect(validateDraft({ title: "   \n\t ", body: "b", page }).ok).toBe(false);
    expect(validateDraft({ title: "t", body: "", page }).ok).toBe(false);
    expect(validateDraft({ title: "t", body: "  ".trim(), page }).ok).toBe(false);
    expect(validateDraft(undefined).ok).toBe(false);
    expect(validateDraft(null).ok).toBe(false);
    expect(validateDraft("a string").ok).toBe(false);
  });

  it("accepts the longest title the column takes and rejects one character more", () => {
    const at = "t".repeat(CHANGE_REQUEST_LIMITS.title);
    expect(validateDraft({ title: at, body: "b", page }).ok).toBe(true);
    expect(validateDraft({ title: at + "t", body: "b", page }).ok).toBe(false);
  });

  it("accepts the longest body the column takes and rejects one character more", () => {
    const at = "b".repeat(CHANGE_REQUEST_LIMITS.body);
    expect(validateDraft({ title: "t", body: at, page }).ok).toBe(true);
    expect(validateDraft({ title: "t", body: at + "b", page }).ok).toBe(false);
  });

  it("measures the trimmed length, as `length(btrim(…))` does", () => {
    // A title that is only over the limit because of trailing spaces must be
    // accepted here, because the database will accept it too.
    const padded = "t".repeat(CHANGE_REQUEST_LIMITS.title) + "          ";
    expect(validateDraft({ title: padded, body: "b", page }).ok).toBe(true);
  });

  it("falls back rather than rejecting on a bad priority or a missing page", () => {
    // Deliberate: a priority the widget mis-sent, or a page context an old tab
    // never collected, is not worth losing a request over.
    const noPage = validateDraft({ title: "t", body: "b", priority: "burning" });
    expect(noPage.ok).toBe(true);
    if (!noPage.ok) return;
    expect(noPage.value.priority).toBe("normal");
    expect(noPage.value.page.path).toBe("/");
    expect(CHANGE_REQUEST_PRIORITIES).toContain(noPage.value.priority);
  });
});

describe("validateReply", () => {
  it("takes either a bare string or a { body } object", () => {
    expect(validateReply("Shipped, thanks.")).toEqual({ ok: true, body: "Shipped, thanks." });
    expect(validateReply({ body: "  Any news?  " })).toEqual({ ok: true, body: "Any news?" });
  });

  it("rejects empty, whitespace-only, missing and non-string bodies", () => {
    expect(validateReply("").ok).toBe(false);
    expect(validateReply("    \n ").ok).toBe(false);
    expect(validateReply({}).ok).toBe(false);
    expect(validateReply(null).ok).toBe(false);
    expect(validateReply(undefined).ok).toBe(false);
    expect(validateReply({ body: 42 }).ok).toBe(false);
    expect(validateReply({ body: null }).ok).toBe(false);
  });

  it("rejects one character past the thread column's ceiling", () => {
    const at = "r".repeat(CHANGE_REQUEST_LIMITS.message);
    expect(validateReply(at).ok).toBe(true);
    expect(validateReply(at + "r").ok).toBe(false);
  });
});

describe("rejection messages are plain sentences", () => {
  const page = { path: "/admin", surface: "admin" };
  const rejections = [
    validateDraft(null),
    validateDraft({ title: "", body: "b", page }),
    validateDraft({ title: "   ", body: "b", page }),
    validateDraft({ title: "t", body: "  ", page }),
    validateDraft({ title: "t".repeat(400), body: "b", page }),
    validateDraft({ title: "t", body: "b".repeat(9000), page }),
    validateReply(""),
    validateReply({}),
    validateReply("r".repeat(9000)),
  ].map((r) => {
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  });

  it("there is a message for every rejection", () => {
    expect(rejections).toHaveLength(9);
    for (const message of rejections) expect(message.length).toBeGreaterThan(8);
  });

  it("no database vocabulary reaches the person who typed it", () => {
    for (const message of rejections) {
      expect(message, message).not.toMatch(/null|undefined|NaN|PGRST|constraint|violates|btrim|jsonb|column/i);
    }
  });

  it("each one reads as a sentence and says what to do", () => {
    for (const message of rejections) {
      expect(message, message).toMatch(/^[A-Z]/);
      expect(message, message).toMatch(/[.?]$/);
      expect(message, message).not.toMatch(/[{}<>[\]]|\$\{/); // no stray template holes
    }
  });
});

describe("normalizePageContext clamps, never rejects", () => {
  it("a 400-character document title survives as a truncated title", () => {
    const context = normalizePageContext({ path: "/admin/members", title: "T".repeat(400) });
    expect(context.title).toHaveLength(CHANGE_REQUEST_LIMITS.pageTitle);
    expect(context.title?.startsWith("TTT")).toBe(true);
  });

  it("clamps every field to its column ceiling", () => {
    const context = normalizePageContext({
      path: "/admin/" + "p".repeat(900),
      label: "L".repeat(500),
      title: "T".repeat(500),
      viewport: "1920x1080-but-much-longer-than-allowed",
    });
    expect(context.path).toHaveLength(CHANGE_REQUEST_LIMITS.pagePath);
    expect(context.label).toHaveLength(CHANGE_REQUEST_LIMITS.pageLabel);
    expect(context.title).toHaveLength(CHANGE_REQUEST_LIMITS.pageTitle);
    expect(context.viewport).toHaveLength(CHANGE_REQUEST_LIMITS.viewport);
  });

  it("derives the surface from the path when the browser did not send one", () => {
    expect(normalizePageContext({ path: "/admin/renewals" }).surface).toBe("admin");
    expect(normalizePageContext({ path: "/account/invoices" }).surface).toBe("portal");
    expect(normalizePageContext({ path: "/directory" }).surface).toBe("site");
    expect(normalizePageContext({ path: "/admin/x", surface: "nonsense" }).surface).toBe("admin");
    expect(normalizePageContext({ path: "/admin/x", surface: 7 }).surface).toBe("admin");
    // An explicitly sent, valid surface is kept.
    expect(normalizePageContext({ path: "/directory", surface: "portal" }).surface).toBe("portal");
  });

  it("the derived surface is always a value the CHECK allows", () => {
    const paths = ["/", "/admin", "/account", "/blog/x", "/login", "/admin/members/abc", "/account/ceus"];
    for (const path of paths) {
      expect(CHANGE_REQUEST_SURFACES).toContain(surfaceForPath(path));
      expect(CHANGE_REQUEST_SURFACES).toContain(normalizePageContext({ path }).surface);
    }
  });

  it("never returns undefined for a declared field, whatever it is handed", () => {
    const junk: unknown[] = [undefined, null, {}, "a string", 42, [], { path: null }, { path: 7 }, { label: {} }];
    for (const raw of junk) {
      const context = normalizePageContext(raw);
      expect(Object.keys(context).sort()).toEqual(["label", "path", "surface", "title", "viewport"]);
      for (const [key, value] of Object.entries(context)) {
        expect(value, `${key} on ${JSON.stringify(raw)}`).not.toBeUndefined();
      }
      expect(typeof context.path).toBe("string");
      expect(context.path.length).toBeGreaterThan(0); // "/" at worst — the column is NOT NULL
      expect(context.path.length).toBeLessThanOrEqual(CHANGE_REQUEST_LIMITS.pagePath);
    }
  });

  it("blank optional fields become null, not an empty string", () => {
    const context = normalizePageContext({ path: "/admin", label: "   ", title: "", viewport: "  " });
    expect(context.label).toBeNull();
    expect(context.title).toBeNull();
    expect(context.viewport).toBeNull();
  });
});

describe("the label helpers are total", () => {
  it("every status has a label, a help line and a tone", () => {
    for (const status of CHANGE_REQUEST_STATUSES) {
      expect(statusLabel(status), status).toBeTruthy();
      expect(statusHelp(status), status).toMatch(/[.?]$/);
      expect(statusTone(status), status).toMatch(/text-/);
    }
    // Distinct labels and help lines — two statuses reading the same would make
    // the chip useless.
    expect(new Set(CHANGE_REQUEST_STATUSES.map(statusLabel)).size).toBe(CHANGE_REQUEST_STATUSES.length);
    expect(new Set(CHANGE_REQUEST_STATUSES.map(statusHelp)).size).toBe(CHANGE_REQUEST_STATUSES.length);
  });

  it("every priority has a label", () => {
    for (const priority of CHANGE_REQUEST_PRIORITIES) expect(priorityLabel(priority), priority).toBeTruthy();
    expect(new Set(CHANGE_REQUEST_PRIORITIES.map(priorityLabel)).size).toBe(CHANGE_REQUEST_PRIORITIES.length);
  });

  it("a value the database holds but the union does not returns something sane", () => {
    // Rows outlive deploys: a status removed from the union is still in the
    // table, and the console must render it rather than print "undefined".
    for (const bad of [null, undefined, "", "archived", "NEW", 7, {}, []] as unknown[]) {
      const label = statusLabel(bad as string);
      const help = statusHelp(bad as string);
      const tone = statusTone(bad as string);
      expect(label).toBeTruthy();
      expect(label).not.toMatch(/undefined|null/i);
      expect(help).toBeTruthy();
      expect(help).not.toMatch(/undefined|null/i);
      expect(tone).toBeTruthy();
      expect(tone).not.toMatch(/undefined|null/i);
      expect(priorityLabel(bad as string)).toBe("Normal");
    }
  });
});

describe("isClosed and OPEN_STATUSES partition the statuses", () => {
  it("no gap: every status is either open or closed", () => {
    for (const status of CHANGE_REQUEST_STATUSES) {
      const open = OPEN_STATUSES.includes(status);
      expect(open === !isClosed(status), `${status} is in neither or both halves`).toBe(true);
    }
  });

  it("no overlap, and nothing invented", () => {
    expect([...OPEN_STATUSES].sort()).toEqual(["accepted", "in_progress", "needs_info", "new"]);
    expect(CHANGE_REQUEST_STATUSES.filter(isClosed)).toEqual(["shipped", "declined"]);
    expect(new Set(OPEN_STATUSES).size).toBe(OPEN_STATUSES.length);
    for (const status of OPEN_STATUSES) expect(CHANGE_REQUEST_STATUSES).toContain(status);
    // The two halves add up to the whole set and no more.
    const closed = CHANGE_REQUEST_STATUSES.filter(isClosed) as ChangeRequestStatus[];
    expect([...OPEN_STATUSES, ...closed].sort()).toEqual([...CHANGE_REQUEST_STATUSES].sort());
  });

  it("an unrecognised status is not reported as closed", () => {
    // An open queue that silently hides unknown rows is worse than one that
    // shows them: the owner would never answer them.
    for (const bad of [null, undefined, "", "archived", 7] as unknown[]) {
      expect(isClosed(bad as string), String(bad)).toBe(false);
    }
  });
});

describe("parseTriage reads a free-form jsonb column defensively", () => {
  it("keeps the fields it understands", () => {
    const triage = parseTriage({
      summary: "Rename the Due column.",
      category: "copy",
      files: ["src/app/(admin)/admin/renewals/page.tsx"],
      effort: "small",
      questions: ["Which heading?"],
      model: "claude-opus-5",
      at: "2026-12-12T00:00:00.000Z",
      somethingElse: "ignored",
    });
    expect(triage).toEqual({
      summary: "Rename the Due column.",
      category: "copy",
      files: ["src/app/(admin)/admin/renewals/page.tsx"],
      effort: "small",
      questions: ["Which heading?"],
      model: "claude-opus-5",
      at: "2026-12-12T00:00:00.000Z",
    });
  });

  it("is null for junk: arrays, strings, numbers, nothing at all", () => {
    for (const junk of [null, undefined, "", "a summary", 7, true, [], ["a"], [{ summary: "x" }], {}] as unknown[]) {
      expect(parseTriage(junk), JSON.stringify(junk) ?? "undefined").toBeNull();
    }
  });

  it("is null when every field is the wrong type — nested nonsense included", () => {
    expect(
      parseTriage({
        summary: { text: "nested" },
        category: ["copy"],
        effort: 3,
        model: null,
        at: new Date(),
        files: "src/a.ts,src/b.ts",
        questions: { 0: "a" },
      }),
    ).toBeNull();
  });

  it("drops non-string entries from files and questions", () => {
    const triage = parseTriage({
      files: ["src/a.ts", 7, null, { path: "src/b.ts" }, "src/c.ts", ["src/d.ts"]],
      questions: ["Which page?", 1, undefined, "Which column?"],
    });
    expect(triage?.files).toEqual(["src/a.ts", "src/c.ts"]);
    expect(triage?.questions).toEqual(["Which page?", "Which column?"]);
  });

  it("caps both arrays so a runaway model answer cannot flood a render", () => {
    const triage = parseTriage({
      files: Array.from({ length: 200 }, (_, i) => `src/f${i}.ts`),
      questions: Array.from({ length: 200 }, (_, i) => `q${i}`),
    });
    expect(triage?.files).toHaveLength(25);
    expect(triage?.questions).toHaveLength(10);
    expect(triage?.files?.[0]).toBe("src/f0.ts"); // the cap takes the first, not a random slice
  });

  it("a partly usable object keeps only what is usable, and stays null-free", () => {
    const triage = parseTriage({ summary: "Fine.", files: 7, questions: null });
    expect(triage).toEqual({ summary: "Fine." });
    expect(triage && "files" in triage).toBe(false);
    expect(triage && "questions" in triage).toBe(false);
  });

  it("an array that filters down to nothing reads as no triage at all", () => {
    // The console draws a triage block whenever parseTriage returns something.
    // An array of junk must therefore not survive as an empty list: that would
    // be a triage panel with nothing in it, which reads as "the assistant had
    // no opinion" when the truth is "the assistant returned nonsense".
    expect(parseTriage({ files: [7, null] })).toBeNull();
    expect(parseTriage({ questions: [{}] })).toBeNull();
    // A usable field alongside a junk one still gives a triage, minus the junk.
    expect(parseTriage({ summary: "s", files: [7] })).toEqual({ summary: "s" });
  });

  it("clamps a model-written category to the column's 48 characters", () => {
    const long = "x".repeat(200);
    expect(parseTriage({ category: long })?.category).toHaveLength(48);
    expect(parseTriage({ category: "   " })).toBeNull();
  });
});
