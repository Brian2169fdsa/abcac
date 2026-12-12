// ABCAC — the admin console shows staff sentences, never branch names.
//
// ── The defect ──────────────────────────────────────────────────────────────
// The admin server actions answer `{ ok: false, error }` where `error` is a
// machine token — a branch name the tests pin, not English. Thirty-odd client
// components printed it verbatim, so a board member clicking Deny on a change
// request read
//
//     Update failed: bad_args
//
// and nobody reviewing a run could tell `state_moved` ("somebody else moved
// this — reload") from a bug in the portal. `src/lib/admin-action-error.ts`
// exists for exactly this and was wired into two components out of thirty-two.
//
// ── Three things have to hold, and each is tested on its own ─────────────────
//   1. `adminActionMessage` is a pure function: a known token becomes its
//      sentence, a sentence written for staff passes through UNCHANGED, and an
//      untranslated token never reaches the screen. The pass-through is the
//      property most likely to regress, because the obvious "improvement" is
//      to make the map a whitelist over everything — which would swallow the
//      useful messages (a tier gate's reason, "Testing request not found").
//   2. Every admin screen that shows a failed action's `error` renders it
//      through that function. Discovered, not listed: a hardcoded list of the
//      thirty files fixed here would pass for ever while the next component
//      shipped beside them printing a token. The allowlist below is per site
//      and each entry carries its reason.
//   3. Every token those screens can actually receive has a sentence. The
//      action modules are the source of truth and are read at test time, so a
//      new branch name in an action shows up here rather than on a screen.
//
// ── What is deliberately NOT in scope ───────────────────────────────────────
// A route handler answering `{ error: "bad_request" }` to a `fetch` caller is
// a machine-readable contract and is CORRECT as a token; translating those
// would be the regression. Nothing under src/app/api is scanned or required.
// Likewise an error consumed by another server function, logged, or branched
// on in code needs no sentence.
//
// ── Vacuity ─────────────────────────────────────────────────────────────────
// A scanner is the easiest kind of test to write so that it proves nothing: if
// the file inventory comes back empty or the matcher matches nothing, it
// passes for ever. So the population counts are asserted as positive controls
// and one file is parsed end to end. Modelled on tests/scoped-write-class.test.ts.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import {
  adminActionMessage,
  ADMIN_ACTION_FAILED,
  ADMIN_LOAD_ERROR,
  KNOWN_ACTION_TOKENS,
} from "@/lib/admin-action-error";

const ROOT = path.resolve(__dirname, "..");
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

// ─────────────────────────────────────────────────────────────────────────────
// 1. The pure function
// ─────────────────────────────────────────────────────────────────────────────

/** Database vocabulary that must never appear in staff-facing copy. */
const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b|column|\brow\b/i;

describe("adminActionMessage turns a token into a sentence", () => {
  it("gives every token in the map a sentence and not an identifier", () => {
    for (const token of KNOWN_ACTION_TOKENS) {
      const shown = adminActionMessage(token);
      expect(shown, token).not.toBe(token);
      expect(shown, token).toMatch(/[a-z] [a-z]/); // prose, not an identifier
      expect(shown, token).not.toMatch(/[a-z]_[a-z]/); // no snake_case left in it
    }
  });

  it("ends every sentence with a full stop", () => {
    for (const token of KNOWN_ACTION_TOKENS) {
      expect(adminActionMessage(token), token).toMatch(/\.$/);
    }
  });

  it("names no database object in any sentence", () => {
    for (const token of KNOWN_ACTION_TOKENS) {
      expect(adminActionMessage(token), token).not.toMatch(DB_WORDS);
    }
  });
});

describe("adminActionMessage leaves staff copy alone", () => {
  // THE property this module exists to protect. If someone later turns the map
  // into a whitelist over every value, these are the messages that vanish —
  // and they are the useful ones.
  it("passes a sentence an action wrote for staff straight through", () => {
    const written = "Enter the SMT candidate or registration reference.";
    expect(adminActionMessage(written)).toBe(written);
  });

  it("passes a tier gate's multi-clause reason through unchanged", () => {
    const gate = "This candidate is not eligible yet: the application fee is unpaid.";
    expect(adminActionMessage(gate)).toBe(gate);
  });

  it("passes the module's own generic sentences through unchanged", () => {
    // Several actions return ADMIN_ACTION_FAILED directly after logAndMask.
    expect(adminActionMessage(ADMIN_ACTION_FAILED)).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage(ADMIN_LOAD_ERROR)).toBe(ADMIN_LOAD_ERROR);
  });
});

describe("adminActionMessage never lets an untranslated token reach a screen", () => {
  it("replaces a bare token nobody has translated with the generic sentence", () => {
    // A new branch name appears in the actions all the time, and
    // "Update failed: widget_exploded" is never the right thing to show.
    expect(adminActionMessage("widget_exploded")).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage("forbidden2")).toBe(ADMIN_ACTION_FAILED);
  });

  it("falls back when there is no error text at all", () => {
    expect(adminActionMessage(undefined)).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage(null)).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage("")).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage("   ")).toBe(ADMIN_ACTION_FAILED);
  });

  it("trims before it looks the token up", () => {
    expect(adminActionMessage("  forbidden\n")).toBe(adminActionMessage("forbidden"));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The copy, by kind
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Tokens that are NOT failures of the person reading them: somebody else got
 * there first and nothing was written. The sentence has to say so, or a staff
 * member reads an ordinary concurrent edit as a bug — or worse, as something
 * they did wrong — and raises it.
 */
const LOST_RACES = [
  "state_moved",
  "certifications_changed",
  "already_claimed",
  "not_pending",
  "not_escalated",
  "invoice_not_payable",
];

describe("a lost race does not read as the staff member's mistake", () => {
  it("says somebody or something else moved, or that it is no longer waiting", () => {
    for (const token of LOST_RACES) {
      expect(adminActionMessage(token), token).toMatch(
        /somebody else|another staff member|already|no longer|changed after/i,
      );
    }
  });

  it("tells them to go and look rather than to try again", () => {
    for (const token of LOST_RACES) {
      expect(adminActionMessage(token), token).toMatch(/reload|review the application again/i);
    }
  });

  it("blames nothing on them and claims no failure of theirs", () => {
    for (const token of LOST_RACES) {
      expect(adminActionMessage(token), token).not.toMatch(/you cannot|could not be saved|invalid/i);
    }
  });
});

describe("use_revoke_action is an instruction, not a failure", () => {
  it("names the control to use instead", () => {
    const shown = adminActionMessage("use_revoke_action");
    expect(shown).toMatch(/Revoke/);
    expect(shown).toMatch(/instead|rather than/i);
  });
});

describe("every sentence says what to do next", () => {
  // The exemplar in the module header: "This run is no longer waiting on a
  // decision — reload the page." The three generic sentences are exempt: they
  // ARE the "we cannot tell you more" copy and already point at the server log.
  const GENERIC = new Set(["execute_failed", "reject_failed", "planner_failed"]);

  // Either an instruction ("reload the page", "shorten it") or a stated
  // constraint the staff member can satisfy ("must be between 0 and 1").
  const NEXT_STEP =
    /reload|sign in|ask an|ask another|ask one|try again|retry|contact ABCAC|must be|enter |edit |choose |correct it|shorten|use revoke|open it|check the|issue the|run the|confirm it|review the|see what|see where/i;

  it("gives a next step for every token that is not the generic fallback", () => {
    const silent = KNOWN_ACTION_TOKENS.filter(
      (t) => !GENERIC.has(t) && !NEXT_STEP.test(adminActionMessage(t)),
    );
    expect(
      silent,
      "Each of these tokens has a sentence that says what happened but not what the\n"
        + "staff member should do about it. Add the next step, in the voice of\n"
        + '"This run is no longer waiting on a decision — reload the page."',
    ).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The screens
// ─────────────────────────────────────────────────────────────────────────────

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/**
 * Where an admin client component reads a failed action result's error. The
 * three names cover every shape in the console (`res`, `result`, `r`); the
 * sites are one statement per line throughout, which is what makes a
 * line-level check sound here rather than merely convenient.
 */
const READS_ERROR = /\b(?:res|result|r)\.error\b/;

interface Site {
  file: string;
  line: number;
  text: string;
}

const ADMIN_DIRS = [
  path.join(ROOT, "src/components/admin"),
  path.join(ROOT, "src/app/(admin)"),
];

/**
 * Files an unmerged branch owns, excluded wholesale so that gating this branch
 * against that one cannot fail on a line neither branch has yet.
 *
 * As of this commit none of the three contains a site at all, so nothing is
 * being waved through: the entry exists only because PR #215
 * (claude/silent-write-failures) rewrites their write paths and may add error
 * returns there. DELETE this list once #215 has merged and put the three files
 * back in the scan.
 */
const OWNED_BY_OPEN_PR = [
  "src/components/admin/account-approval-actions.tsx",
  "src/components/admin/app-status-control.tsx",
  "src/components/admin/fulfill-request-button.tsx",
];

const CLIENT_COMPONENTS = ADMIN_DIRS.flatMap((d) => walk(d))
  .filter((f) => !f.endsWith("page.tsx"))
  .filter((f) => readFileSync(f, "utf8").startsWith('"use client"'))
  .filter((f) => !OWNED_BY_OPEN_PR.includes(rel(f)));

const SITES: Site[] = CLIENT_COMPONENTS.flatMap((file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .map((text, i) => ({ file, line: i + 1, text: text.trim() }))
    .filter((s) => READS_ERROR.test(s.text)),
);

const key = (s: Site) => `${rel(s.file)}:${s.line}`;

/** Translated at the point of display, which is what this task is about. */
const TRANSLATES = (text: string) => text.includes("adminActionMessage(");

/**
 * Sites that deliberately do NOT call adminActionMessage, each with the reason.
 * Two kinds, and nothing else belongs here:
 *
 *   • MASKED INSTEAD — the action returns provider text on purpose so the
 *     caller can log the real reason, so the UI's job is to mask it, not to
 *     translate it. logAndMask is the right call there.
 *   • LOCAL EQUIVALENT — a helper in the same file that does the same job with
 *     context-specific copy. These are checked for real below rather than
 *     taken on trust: the helper's own definition must fall through to
 *     adminActionMessage or carry the same bare-token guard.
 */
const ALLOWED_WITHOUT_TRANSLATION: Record<string, string> = {
  "src/components/admin/review-actions.tsx:148":
    "MASKED INSTEAD. decideDocument deliberately returns describeError(error) — the raw "
    + "provider sentence, code and hint — so its caller can log the real reason; "
    + "tests/document-decision.test.ts pins that. The UI is therefore the masking "
    + "boundary, and tests/admin-review-actions-errors.test.ts pins the logAndMask call.",
  "src/components/admin/change-request-controls.tsx:267":
    "LOCAL EQUIVALENT. errorText() in the same file maps all ten tokens its one action "
    + "module returns to change-request-specific copy and already carries the bare-token "
    + "guard, so no token can reach this screen. Checked below, not trusted.",
  "src/app/(admin)/admin/content/[id]/item-controls.tsx:59":
    "LOCAL EQUIVALENT. explain() is a one-line alias in the same file over the content "
    + "calendar's own copy, falling through to adminActionMessage. Checked below.",
};

describe("the admin error scanner is reading something", () => {
  it("found the admin client components", () => {
    expect(CLIENT_COMPONENTS.length).toBeGreaterThanOrEqual(45);
  });

  it("found a plausible number of places a failed action's error is shown", () => {
    expect(SITES.length).toBeGreaterThanOrEqual(45);
    expect(new Set(SITES.map((s) => rel(s.file))).size).toBeGreaterThanOrEqual(28);
  });

  it("reads one file end to end, so a matcher that stopped working is visible", () => {
    // A positive control. member-cert-manage.tsx has four display sites: three
    // plain and one behind the revoke-specific map.
    const file = path.join(ROOT, "src/components/admin/member-cert-manage.tsx");
    const mine = SITES.filter((s) => s.file === file);
    expect(mine).toHaveLength(4);
    expect(mine.every((s) => TRANSLATES(s.text))).toBe(true);
    expect(mine.filter((s) => s.text.includes("REVOKE_ERRORS["))).toHaveLength(1);
  });

  it("reaches both halves of the console, components and route folders", () => {
    const files = SITES.map((s) => rel(s.file));
    expect(files.some((f) => f.startsWith("src/components/admin/"))).toBe(true);
    expect(files.some((f) => f.startsWith("src/app/(admin)/"))).toBe(true);
  });
});

describe("every admin screen shows a failed action's error as a sentence", () => {
  it("or the site is allowlisted with a reason", () => {
    const offenders = SITES.filter(
      (s) => !TRANSLATES(s.text) && !ALLOWED_WITHOUT_TRANSLATION[key(s)],
    );
    expect(
      offenders.map((s) => `${key(s)}  ${s.text}`),
      "This renders an admin action's machine token straight onto a staff screen —\n"
        + '"Update failed: bad_args". Wrap it in adminActionMessage() from\n"'
        + 'src/lib/admin-action-error.ts", which translates a token and passes a written\n'
        + "sentence through. Do not change what the action returns: the tokens are branch\n"
        + "names and the action tests pin them.",
    ).toEqual([]);
  });

  it("and the rule is the rule, not the exception", () => {
    const translated = SITES.filter((s) => TRANSLATES(s.text));
    expect(translated.length).toBeGreaterThanOrEqual(45);
    expect(Object.keys(ALLOWED_WITHOUT_TRANSLATION).length).toBeLessThan(translated.length / 8);
  });
});

describe("ALLOWED_WITHOUT_TRANSLATION has no stale or unchecked entries", () => {
  const untranslated = new Set(SITES.filter((s) => !TRANSLATES(s.text)).map(key));

  it("every entry still names a site that does not translate", () => {
    for (const entry of Object.keys(ALLOWED_WITHOUT_TRANSLATION)) {
      expect(
        untranslated.has(entry),
        `${entry} is allowlisted but is no longer an untranslated display site — it `
          + "moved, was fixed, or was deleted. Drop the entry.",
      ).toBe(true);
    }
  });

  it("every reason is a sentence, not a shrug", () => {
    for (const [entry, reason] of Object.entries(ALLOWED_WITHOUT_TRANSLATION)) {
      expect(reason.length, entry).toBeGreaterThan(80);
    }
  });

  it("the two LOCAL EQUIVALENT helpers really do fall back safely", () => {
    // Without this the two allowlist entries would be assertions of good faith.
    const controls = readFileSync(
      path.join(ROOT, "src/components/admin/change-request-controls.tsx"),
      "utf8",
    );
    // errorText's own guard: an unrecognised BARE token becomes the plain
    // sentence, and only a written message is returned as given.
    expect(controls).toMatch(/if \(!code \|\| \/\^\[a-z0-9_\]\+\$\/\.test\(code\)\) return GENERIC_ERROR;/);

    const item = readFileSync(
      path.join(ROOT, "src/app/(admin)/admin/content/[id]/item-controls.tsx"),
      "utf8",
    );
    expect(item).toContain("MESSAGES[code] ?? adminActionMessage(code)");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Coverage: every token those screens can receive has a sentence
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The modules behind the screens that have NO local copy of their own, so the
 * central map is the only thing between their tokens and a staff member.
 *
 * The three automation engine files are included because the queue's action
 * forwards their error verbatim: `executeApprovedRun` is where `bad_args` and
 * `state_moved` come from, and automation/actions.ts returns
 * `result.error ?? "execute_failed"` without looking at it.
 *
 * Modules whose screen keeps its own context-specific map — content/actions.ts,
 * invoice-actions.ts, refund-actions.ts, change-requests/actions.ts,
 * link-legacy-record.ts — are NOT required here. Their copy names the thing
 * being changed ("Only ABCAC staff can change the topic pool"), which the
 * central map cannot do, and each falls through to adminActionMessage for
 * anything it misses.
 */
const UNTRANSLATED_ELSEWHERE = [
  "src/app/(admin)/admin/automation/actions.ts",
  "src/app/(admin)/admin/automation/config/config-actions.ts",
  "src/app/(admin)/admin/members/[id]/billing-actions.ts",
  "src/app/(admin)/admin/members/[id]/cert-actions.ts",
  "src/app/(admin)/admin/members/[id]/cockpit-actions.ts",
  "src/app/(admin)/admin/members/[id]/notify-actions.ts",
  "src/app/(admin)/admin/members/[id]/profile-actions.ts",
  "src/app/(admin)/admin/members/[id]/records-actions.ts",
  "src/app/(admin)/admin/members/[id]/reminder-actions.ts",
  "src/app/(admin)/admin/members/[id]/supervision-actions.ts",
  "src/app/(admin)/admin/members/[id]/task-actions.ts",
  "src/lib/automation/dispatch.ts",
  "src/lib/automation/registry.ts",
  "src/lib/automation/workflows/cert-sync-apply.ts",
];

const TOKEN_LITERAL = /error:\s*"([a-z0-9_]+)"/g;

function tokensIn(file: string): string[] {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  return [...source.matchAll(TOKEN_LITERAL)].map((m) => m[1]);
}

const REACHABLE = new Map<string, string[]>();
for (const file of UNTRANSLATED_ELSEWHERE) {
  for (const token of tokensIn(file)) {
    REACHABLE.set(token, [...(REACHABLE.get(token) ?? []), file]);
  }
}

describe("the token inventory is read off the actions, not hardcoded", () => {
  it("found tokens in every module listed", () => {
    for (const file of UNTRANSLATED_ELSEWHERE) {
      expect(tokensIn(file).length, `${file} yielded no tokens — the matcher broke`).toBeGreaterThan(0);
    }
  });

  it("found the tokens this task was reported for", () => {
    // Positive control with the names from the bug report, so a matcher that
    // silently stopped finding anything cannot leave this suite green.
    for (const token of ["bad_args", "state_moved", "use_revoke_action", "forbidden"]) {
      expect([...REACHABLE.keys()], token).toContain(token);
    }
    expect(REACHABLE.size).toBeGreaterThanOrEqual(25);
  });
});

describe("every token that can reach an untranslated screen has a sentence", () => {
  it("leaves none of them to be printed raw", () => {
    const known = new Set(KNOWN_ACTION_TOKENS);
    const missing = [...REACHABLE.entries()]
      .filter(([token]) => !known.has(token))
      .map(([token, files]) => `${token} (${files.map((f) => f.split("/").pop()).join(", ")})`);
    expect(
      missing,
      "These tokens can reach a staff screen that has no copy of its own, so\n"
        + "adminActionMessage would show the generic sentence instead of saying what\n"
        + "happened. Give each one a sentence in TOKEN_MESSAGES in\n"
        + '"src/lib/admin-action-error.ts" — what happened, and what to do next.',
    ).toEqual([]);
  });
});

describe("TOKEN_MESSAGES has not grown entries nothing returns", () => {
  it("every token in the map is still returned somewhere under src/", () => {
    // Guards the other direction: a map that accumulates dead tokens stops
    // being a usable inventory of what a screen can say.
    const everything = walkAll(path.join(ROOT, "src"))
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const dead = KNOWN_ACTION_TOKENS.filter((t) => !everything.includes(`"${t}"`));
    expect(
      dead,
      "No action returns these any more. Drop them from TOKEN_MESSAGES.",
    ).toEqual([]);
  });
});

function walkAll(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walkAll(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}
