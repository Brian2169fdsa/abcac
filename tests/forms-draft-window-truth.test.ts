import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { landedPacketRow } from "./helpers/packet-write-echo";
import { blankComments } from "./helpers/supabase-queries";

// ---------------------------------------------------------------------------
// The draft window: which of a member's draft rows saveDigitalApplication is
// allowed to see before it decides whether to reuse one or insert a new one.
//
// The decision is made in JavaScript, not SQL: a row counts as a packet only
// once `member_notes` parses as one, and the ordering key (`details.savedAt`)
// lives inside that same JSON text. So every row the database drops before
// handing them over is a row the decision never sees, and the read used to be
// an UNORDERED `.limit(5)` — two separate ways to lose the member's draft:
//
//   * PostgREST promises no order without one, so which five came back was
//     arbitrary; `draftsNewestFirst` can only sort what it was handed.
//   * `packetCandidates` discards legacy free-text drafts AFTER the limit, so
//     five legacy rows for one workflow filled the window and the member's
//     real packet draft was never in it.
//
// Both end the same way: the save INSERTS a second draft row for one workflow,
// both rows carry `submitted_at = null`, `applications` has no `created_at`,
// and the page can no longer tell which row the member just typed into. That
// is the "my saved draft came back empty" report, manufactured by this read.
//
// These tests pin the window from both directions: a packet inside it is
// reused, a full window with no packet is logged rather than passed off as
// "this member has no draft", and a window that is NOT full stays quiet.
// ---------------------------------------------------------------------------

const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => adminRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserId: async () => "m1" }));
vi.mock("@/lib/clickup", () => ({ pushTaskToClickUp: async () => {} }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true }));

import { saveDigitalApplication } from "@/app/(portal)/account/forms/actions";
import { getFormWorkflow, getWorkflowForms } from "@/lib/form-library";
import { getNativeFormSchema, makeNativeAnnotation } from "@/lib/native-form-schemas";
import type { DigitalFormDocument } from "@/lib/digital-form-types";

const SOURCE = "src/app/(portal)/account/forms/actions.ts";
const WORKFLOW = getFormWorkflow("initial:cac")!;
const PACKET = getWorkflowForms(WORKFLOW);
const GENERAL = getNativeFormSchema("initial-general")!;
const LAST_NAME = GENERAL.sections.flatMap((section) => section.fields ?? []).find((field) => field.id === "name-last")!;

/** The number the source actually uses, read from the source so the two cannot drift. */
const DRAFT_WINDOW = Number(/const DRAFT_WINDOW = (\d+);/.exec(readFileSync(SOURCE, "utf8"))![1]);

function typedPacket(value = "Reinhart"): DigitalFormDocument[] {
  return PACKET.map((form) => ({
    formKey: form.key,
    annotations: form.key === "initial-general" ? [makeNativeAnnotation(GENERAL, LAST_NAME, 1, value, "applicant")] : [],
  }));
}

/** A draft row holding a real digital packet, as a previous save wrote it. */
function packetRow(id: string, savedAt: string) {
  return {
    id,
    status: "draft",
    submitted_at: null,
    member_notes: JSON.stringify({
      version: 1,
      requestKind: "digital_application_packet",
      submissionMode: "digital",
      workflowKey: "initial:cac",
      workflowTitle: WORKFLOW.title,
      credential: WORKFLOW.certType,
      documents: [],
      savedAt,
    }),
  };
}

/** A legacy draft row carrying the member's own free-text notes, not a packet. */
function legacyRow(id: string) {
  return { id, status: "draft", submitted_at: null, member_notes: "Called the office about my hours." };
}

/** The applications read answers with `rows`; writes land and return an id. */
function setup(rows: unknown[] | null, writtenId = "app-new"): ResultFor {
  const resolver: ResultFor = (table, op) => {
    if (table !== "applications") return { data: null };
    if (op === "select") return { data: rows };
    // The write comes back holding what it wrote — see landedPacketRow.
    return landedPacketRow(adminRef.current, op === "update" ? "update" : "insert", writtenId);
  };
  adminRef.current = makeClient({ id: "m1" }, resolver);
  return resolver;
}

const save = () =>
  saveDigitalApplication({
    workflowKey: "initial:cac",
    submissionMode: "digital",
    status: "draft",
    documents: typedPacket(),
  });

let errors: string[] = [];

beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the window is ordered as well as bounded", () => {
  it("orders the draft read, so which rows survive the limit is not arbitrary", async () => {
    setup([]);
    await save();
    const orders = adminRef.current!.modifiersFor("applications", "order");
    expect(orders).toHaveLength(1);
    expect(orders[0].arg).toBe("submitted_at");
    expect(orders[0].options).toMatchObject({ ascending: false, nullsFirst: true });
  });

  it("bounds the draft read at DRAFT_WINDOW rows", async () => {
    setup([]);
    await save();
    expect(adminRef.current!.modifiersFor("applications", "limit").map((m) => m.arg)).toEqual([DRAFT_WINDOW]);
  });

  it("reads a window wide enough that legacy rows cannot plausibly fill it", () => {
    // 5 was the old value and is reachable by a single workflow's legacy
    // drafts. The point of the number is that it is not.
    expect(DRAFT_WINDOW).toBeGreaterThan(5);
  });
});

describe("a packet draft inside the window is reused, never duplicated", () => {
  it("updates the member's existing packet draft instead of inserting a second one", async () => {
    setup([packetRow("app-draft", "2026-12-01T00:00:00.000Z")]);
    const result = await save();
    expect(result).toMatchObject({ ok: true });
    const client = adminRef.current!;
    expect(client.callsFor("applications", "insert")).toHaveLength(0);
    const updates = client.callsFor("applications", "update");
    expect(updates).toHaveLength(1);
    expect(updates[0].filters).toEqual(
      expect.arrayContaining([
        { col: "id", val: "app-draft" },
        { col: "member_id", val: "m1" },
      ]),
    );
  });

  it("finds the packet even when legacy free-text drafts come back alongside it", async () => {
    setup([legacyRow("legacy-1"), legacyRow("legacy-2"), packetRow("app-draft", "2026-12-01T00:00:00.000Z"), legacyRow("legacy-3")]);
    await save();
    const client = adminRef.current!;
    expect(client.callsFor("applications", "insert")).toHaveLength(0);
    expect(client.callsFor("applications", "update")[0].filters).toContainEqual({ col: "id", val: "app-draft" });
  });

  it("reuses the NEWEST packet draft when the member somehow has two", async () => {
    setup([packetRow("older", "2026-11-01T00:00:00.000Z"), packetRow("newest", "2026-12-05T00:00:00.000Z")]);
    await save();
    expect(adminRef.current!.callsFor("applications", "update")[0].filters).toContainEqual({ col: "id", val: "newest" });
  });

  it("never overwrites a legacy free-text draft — that row is not a packet", async () => {
    setup([legacyRow("legacy-1")]);
    const result = await save();
    expect(result).toMatchObject({ ok: true, id: "app-new" });
    const client = adminRef.current!;
    expect(client.callsFor("applications", "update")).toHaveLength(0);
    expect(client.callsFor("applications", "insert")).toHaveLength(1);
  });
});

describe("a full window with no packet in it is reported, not assumed away", () => {
  it("logs that the window was exhausted, naming the member and workflow", async () => {
    setup(Array.from({ length: DRAFT_WINDOW }, (_, index) => legacyRow(`legacy-${index}`)));
    const result = await save();
    // The member's typing is still saved: a duplicate draft an admin can clear
    // up beats throwing away what they just entered.
    expect(result).toMatchObject({ ok: true, id: "app-new" });
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(1);
    const line = errors.find((text) => text.includes("draft window full"));
    expect(line, `no window-full log among: ${JSON.stringify(errors)}`).toBeTruthy();
    expect(line).toContain("m1");
    expect(line).toContain("initial:cac");
    expect(line).toContain(String(DRAFT_WINDOW));
  });

  it("says a duplicate is possible rather than claiming the member had no draft", async () => {
    setup(Array.from({ length: DRAFT_WINDOW }, (_, index) => legacyRow(`legacy-${index}`)));
    await save();
    const line = errors.find((text) => text.includes("draft window full"))!;
    expect(line).toMatch(/duplicate/i);
    expect(line).not.toMatch(/no draft exists|has no draft|member has none/i);
  });

  // The other direction: the log must not fire when the window was not full,
  // or every member with no draft at all would produce one.
  it("stays quiet when the member genuinely has no draft rows", async () => {
    setup([]);
    const result = await save();
    expect(result).toMatchObject({ ok: true, id: "app-new" });
    expect(errors.filter((text) => text.includes("draft window full"))).toEqual([]);
  });

  it("stays quiet when the window came back part-filled", async () => {
    setup(Array.from({ length: DRAFT_WINDOW - 1 }, (_, index) => legacyRow(`legacy-${index}`)));
    await save();
    expect(errors.filter((text) => text.includes("draft window full"))).toEqual([]);
  });

  it("stays quiet when the window is full but a packet WAS found in it", async () => {
    const rows = Array.from({ length: DRAFT_WINDOW - 1 }, (_, index) => legacyRow(`legacy-${index}`));
    rows.push(packetRow("app-draft", "2026-12-01T00:00:00.000Z"));
    setup(rows);
    await save();
    expect(errors.filter((text) => text.includes("draft window full"))).toEqual([]);
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(0);
  });
});

describe("a failed read is still not 'you have no draft'", () => {
  it("refuses the save rather than inserting a duplicate when the window read errors", async () => {
    adminRef.current = makeClient({ id: "m1" }, (table, op) => {
      if (table !== "applications") return { data: null };
      if (op === "select") return { data: null, error: { message: "upstream timeout" } };
      return landedPacketRow(adminRef.current, op === "update" ? "update" : "insert", "app-new");
    });
    const result = await save();
    expect(result.ok).toBe(false);
    expect(adminRef.current!.callsFor("applications", "insert")).toHaveLength(0);
    // supabase-js RESOLVES a failed query, so this error only reaches the
    // member because it is bound and checked — nothing throws.
    expect(result.ok === false && result.error).not.toMatch(/upstream timeout/);
  });
});

describe("the source says what it does", () => {
  const source = blankComments(readFileSync(SOURCE, "utf8"));

  it("no longer carries the unordered limit(5)", () => {
    expect(source).not.toContain(".limit(5)");
  });

  // Scoped to THIS chain on purpose. A bare /\.order\("submitted_at"/ passes on
  // the unrelated read further down the same file, so it stayed green with the
  // draft window's own .order deleted — a test passing for the wrong reason.
  it("orders the draft read itself, in the same statement as its bound", () => {
    const chain = /\.eq\("status", "draft"\)([\s\S]{0,200}?)\.limit\(DRAFT_WINDOW\)/.exec(source);
    expect(chain, "the draft-window chain is no longer recognisable").toBeTruthy();
    expect(chain![1]).toMatch(/\.order\("submitted_at",\s*\{\s*ascending:\s*false,\s*nullsFirst:\s*true\s*\}\)/);
  });

  it("uses the named constant for the bound", () => {
    expect(source).toContain(".limit(DRAFT_WINDOW)");
  });

  it("reports the exhausted window from code", () => {
    expect(source).toMatch(/draft window full/);
  });
});
