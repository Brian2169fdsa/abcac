import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  AUTOSAVE_EDITABLE_STATUSES,
  AUTOSAVE_FAILED,
  AUTOSAVE_IDLE_MS,
  AUTOSAVE_MIN_GAP_MS,
  AUTOSAVE_SAVED,
  AUTOSAVE_SAVING,
  AUTOSAVE_UNSAVED_WARNING,
  autosaveDecision,
  autosaveDelayMs,
  packetHasContent,
  packetSnapshot,
} from "@/lib/packet-autosave";
import type { DigitalFormDocument, FormAnnotation } from "@/lib/digital-form-types";
import { blankComments } from "./helpers/supabase-queries";

/**
 * Autosave on the application packet.
 *
 * The defect: a 93-to-195-field packet wrote NOTHING until the member pressed
 * Save draft, so a closed laptop threw the lot away and the page never said so.
 *
 * The danger in fixing it: an autosave is a write the member did not ask for.
 * The worst thing it could do is fire on a packet ABCAC is already reviewing
 * and write `status: "draft"` over it — un-submitting a live application. The
 * second worst is creating an `applications` row for everyone who merely opened
 * the page. Both are refused here, and both are tested in the OVER-FIRING
 * direction as well: a decision function that said no to everything would be
 * just as broken as one that said yes, and would look greener.
 */

function ann(overrides: Partial<FormAnnotation> = {}): FormAnnotation {
  return {
    id: "a1",
    page: 1,
    x: 10,
    y: 20,
    value: "Jane",
    type: "text",
    author: "applicant",
    ...overrides,
  };
}

function doc(overrides: Partial<DigitalFormDocument> = {}): DigitalFormDocument {
  return { formKey: "f1", annotations: [ann()], ...overrides };
}

const FILLED = [doc()];
const EMPTY = [{ formKey: "f1", annotations: [] }];

function decide(overrides: Partial<Parameters<typeof autosaveDecision>[0]> = {}) {
  return autosaveDecision({
    status: "draft",
    documents: FILLED,
    savedSnapshot: "nothing-saved-yet",
    busy: false,
    inFlight: false,
    now: 1_000_000,
    lastAttemptAt: 0,
    ...overrides,
  });
}

describe("what the snapshot counts as a change", () => {
  it("is stable across the order the documents happen to be in", () => {
    const a = [doc({ formKey: "b" }), doc({ formKey: "a" })];
    const b = [doc({ formKey: "a" }), doc({ formKey: "b" })];
    // The component rebuilds `documents` in packet order on some paths and in
    // extraction order on others. A save fired by reordering would write
    // nothing at all.
    expect(packetSnapshot(a)).toBe(packetSnapshot(b));
  });

  it("is stable across the order the annotations happen to be in", () => {
    const a = [doc({ annotations: [ann({ id: "z" }), ann({ id: "a" })] })];
    const b = [doc({ annotations: [ann({ id: "a" }), ann({ id: "z" })] })];
    expect(packetSnapshot(a)).toBe(packetSnapshot(b));
  });

  it("notices a changed answer", () => {
    expect(packetSnapshot([doc()])).not.toBe(
      packetSnapshot([doc({ annotations: [ann({ value: "Janet" })] })]),
    );
  });

  it("notices a form being confirmed", () => {
    // Confirming a form is a change the member would expect to survive.
    expect(packetSnapshot([doc()])).not.toBe(packetSnapshot([doc({ completed: true })]));
  });

  it("notices a confirmation timestamp changing on its own", () => {
    // completedAt moves with completed today, but the snapshot is what decides
    // whether a write is worth making, and a field left out of it is a change
    // that can never be saved.
    expect(packetSnapshot([doc({ completed: true, completedAt: "2026-12-12T10:00:00.000Z" })])).not.toBe(
      packetSnapshot([doc({ completed: true, completedAt: "2026-12-12T11:00:00.000Z" })]),
    );
  });

  it("notices a signature box being moved", () => {
    expect(packetSnapshot([doc()])).not.toBe(
      packetSnapshot([doc({ annotations: [ann({ x: 99 })] })]),
    );
  });

  it("notices an answer being added to another form", () => {
    expect(packetSnapshot([doc()])).not.toBe(
      packetSnapshot([doc(), doc({ formKey: "f2" })]),
    );
  });

  it("counts a packet with only blank answers as having no content", () => {
    expect(packetHasContent(EMPTY)).toBe(false);
    expect(packetHasContent([doc({ annotations: [ann({ value: "   " })] })])).toBe(false);
    expect(packetHasContent(FILLED)).toBe(true);
  });
});

describe("when an autosave is due", () => {
  it("saves a draft that has been typed in and not yet saved", () => {
    // The over-firing guard: if this ever fails, every "refuses" test below is
    // passing for the wrong reason.
    expect(decide()).toEqual({ save: true });
  });

  it("saves a packet whose status is still null — nothing has been written yet", () => {
    expect(decide({ status: null })).toEqual({ save: true });
  });

  it("saves once the minimum gap has passed", () => {
    expect(decide({ lastAttemptAt: 1_000_000 - AUTOSAVE_MIN_GAP_MS })).toEqual({ save: true });
  });
});

describe("when it must not", () => {
  it("refuses a submitted packet — it would un-submit a live application", () => {
    expect(decide({ status: "submitted" })).toEqual({ save: false, because: "not-a-draft" });
  });

  it("refuses every status past draft", () => {
    for (const status of ["submitted", "under_review", "approved", "rejected"]) {
      expect(decide({ status }), status).toEqual({ save: false, because: "not-a-draft" });
    }
    // And the list of editable statuses is exactly the two that mean "still
    // the member's to change".
    expect([...AUTOSAVE_EDITABLE_STATUSES]).toEqual([null, "draft"]);
  });

  it("refuses the submitted packet FIRST, before any cheaper rule can allow it", () => {
    // A submitted packet that also looks due in every other way must still be
    // refused, and refused for the right reason.
    expect(
      decide({ status: "under_review", busy: false, inFlight: false, lastAttemptAt: 0 }),
    ).toEqual({ save: false, because: "not-a-draft" });
  });

  it("refuses a packet nobody has typed in — no ghost rows in the staff queue", () => {
    expect(decide({ documents: EMPTY })).toEqual({ save: false, because: "nothing-typed" });
  });

  it("refuses while one of its own saves is in flight", () => {
    // The first save has no id; two of them racing create two rows.
    expect(decide({ inFlight: true })).toEqual({ save: false, because: "in-flight" });
  });

  it("refuses while the member is doing something explicit", () => {
    expect(decide({ busy: true })).toEqual({ save: false, because: "busy" });
  });

  it("refuses when the packet is identical to what was last saved", () => {
    expect(decide({ savedSnapshot: packetSnapshot(FILLED) })).toEqual({
      save: false,
      because: "unchanged",
    });
  });

  it("refuses inside the minimum gap", () => {
    expect(decide({ lastAttemptAt: 1_000_000 - 1 })).toEqual({ save: false, because: "too-soon" });
  });

  it("treats a never-attempted save as not too soon, whatever the clock says", () => {
    // lastAttemptAt 0 is "never", not "at the epoch" — otherwise the very
    // first autosave of a session would be refused.
    expect(decide({ lastAttemptAt: 0, now: 5 })).toEqual({ save: true });
  });
});

describe("when to look again", () => {
  it("comes back when the floor has passed, not on the next keystroke", () => {
    const decision = decide({ lastAttemptAt: 1_000_000 - 5000 });
    expect(decision).toEqual({ save: false, because: "too-soon" });
    // A member typing steadily would otherwise never be saved at all: every
    // tick would be refused and nothing would reschedule it.
    expect(autosaveDelayMs(decision, 5000)).toBe(AUTOSAVE_MIN_GAP_MS - 5000);
  });

  it("never schedules a tick shorter than the idle wait", () => {
    const decision = decide({ lastAttemptAt: 1_000_000 - (AUTOSAVE_MIN_GAP_MS - 10) });
    expect(autosaveDelayMs(decision, AUTOSAVE_MIN_GAP_MS - 10)).toBe(AUTOSAVE_IDLE_MS);
  });

  it("uses the idle wait for every other answer", () => {
    expect(autosaveDelayMs({ save: true }, 0)).toBe(AUTOSAVE_IDLE_MS);
    expect(autosaveDelayMs({ save: false, because: "unchanged" }, 0)).toBe(AUTOSAVE_IDLE_MS);
  });

  it("waits long enough to be one save per sentence and short enough to be worth having", () => {
    expect(AUTOSAVE_IDLE_MS).toBeGreaterThanOrEqual(2000);
    expect(AUTOSAVE_IDLE_MS).toBeLessThanOrEqual(10000);
    expect(AUTOSAVE_MIN_GAP_MS).toBeGreaterThan(AUTOSAVE_IDLE_MS);
  });
});

describe("the copy the member reads", () => {
  it("never blames them and never names the database", () => {
    for (const line of [AUTOSAVE_SAVING, AUTOSAVE_SAVED, AUTOSAVE_FAILED, AUTOSAVE_UNSAVED_WARNING]) {
      for (const word of ["error", "null", "supabase", "postgres", "RLS", "constraint", "500"]) {
        expect(line.toLowerCase()).not.toContain(word.toLowerCase());
      }
    }
  });

  it("tells a member whose autosave failed that nothing is lost and what to do", () => {
    expect(AUTOSAVE_FAILED).toContain("Nothing you have typed is lost");
    expect(AUTOSAVE_FAILED).toContain("Save draft");
  });
});

describe("the component's wiring, as written", () => {
  const WORKSPACE = "src/components/digital-application-workspace.tsx";
  const source = readFileSync(path.join(__dirname, "..", WORKSPACE), "utf8");
  const code = blankComments(source);

  it("writes the literal draft status, never the status state", () => {
    // `status: status` here would be the un-submit bug, straight through the
    // decision function's only blind spot: it decides WHETHER to save, not
    // what gets written.
    const call = code.slice(code.indexOf("async function autosaveNow"), code.indexOf("useEffect(() => {\n    let handle"));
    expect(call).toContain('status: "draft",');
    expect(call).not.toMatch(/status:\s*(status|current\.status)\b/);
  });

  it("asks the shared decision function rather than re-deciding inline", () => {
    expect(code).toContain("autosaveDecision({");
    expect(code).toContain("savedSnapshot: savedSnapshotRef.current");
    expect(code).toContain("inFlight: inFlightRef.current");
    expect(code).toContain("busy: current.busy !== null");
  });

  it("snapshots BEFORE the await, so typing during a save is not marked saved", () => {
    const body = code.slice(code.indexOf("async function autosaveNow"));
    const snapshot = body.indexOf("const snapshot = packetSnapshot");
    const await_ = body.indexOf("await saveDigitalApplication");
    expect(snapshot).toBeGreaterThan(-1);
    expect(snapshot).toBeLessThan(await_);
  });

  it("advances the baseline only on a successful save", () => {
    const body = code.slice(code.indexOf("async function autosaveNow"));
    const failure = body.indexOf('setAutosave("failed")');
    const baseline = body.indexOf("savedSnapshotRef.current = snapshot");
    expect(failure).toBeLessThan(baseline);
    // And the failure path returns, so it cannot fall through to it.
    expect(body.slice(failure, baseline)).toContain("return;");
  });

  it("does not turn a failed autosave into the member's problem", () => {
    const body = code.slice(code.indexOf("async function autosaveNow"), code.indexOf("useEffect(() => {\n    let handle"));
    // setError would interrupt someone mid-sentence over a save they never
    // asked for, and nothing they typed is lost.
    expect(body).not.toContain("setError(");
    expect(body).toContain('setAutosave("failed")');
  });

  it("keeps the explicit save's baseline in step", () => {
    expect(code).toContain("savedSnapshotRef.current = packetSnapshot(documents)");
  });

  it("reads the current values through a ref, not a stale closure", () => {
    expect(code).toContain("latestRef.current = {");
    expect(code).toContain("const current = latestRef.current");
  });

  it("reschedules itself after a 'too soon' refusal", () => {
    // Without this the floor becomes a ceiling: a member typing steadily is
    // refused on every tick and nothing ever comes back to save them.
    expect(code).toContain('if (decision.because === "too-soon")');
    expect(code).toContain("setTimeout(tick, autosaveDelayMs(decision, Date.now() - lastAttemptRef.current))");
  });

  it("clears its timer on unmount", () => {
    expect(code).toContain("clearTimeout(handle)");
  });

  it("warns on leaving only when there is something unsaved and the packet is still editable", () => {
    const guard = code.slice(code.indexOf("onBeforeUnload = ("), code.indexOf("window.addEventListener"));
    expect(guard).toContain("AUTOSAVE_EDITABLE_STATUSES.includes(current.status)");
    expect(guard).toContain("packetSnapshot(current.documents) === savedSnapshotRef.current");
    expect(guard).toContain("event.preventDefault()");
    expect(code).toContain('removeEventListener("beforeunload"');
  });

  it("shows the member which of the three states it is in", () => {
    expect(code).toContain("AUTOSAVE_SAVING");
    expect(code).toContain("AUTOSAVE_SAVED");
    expect(code).toContain("AUTOSAVE_FAILED");
    expect(code).toContain('role="status"');
  });
});
