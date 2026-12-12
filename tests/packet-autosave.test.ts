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
  packetHasSomethingToSave,
  packetSnapshot,
} from "@/lib/packet-autosave";
import type { PacketDraftState } from "@/lib/packet-autosave";
import type { DigitalFormDocument, FormAnnotation } from "@/lib/digital-form-types";
import { blankComments } from "./helpers/supabase-queries";

/**
 * Autosave on the application packet.
 *
 * The defect: a 93-to-195-field packet wrote NOTHING until the member pressed
 * Save draft, so a closed laptop threw the lot away and the page never said so.
 *
 * The defect the second time round, which is the same one from Paper mode: the
 * autosave WRITES five things — mode, documents, the attached paper packet's
 * path and name, and the linked testing request — but only ever compared the
 * documents. A member who attached their completed paper packet, switched
 * Digital → Paper, or picked their exam request, and typed into no digital
 * field, was refused twice ("nothing typed", then "unchanged") and got no
 * unload warning either, because that compared the same narrow snapshot. The
 * snapshot, the has-anything rule and the unload guard now all read the whole
 * draft, and the tests below cover each of the five fields.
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

/** A draft as the workspace holds it: digital, nothing attached, nothing typed. */
function state(overrides: Partial<PacketDraftState> = {}): PacketDraftState {
  return {
    mode: "digital",
    documents: [{ formKey: "f1", annotations: [] }],
    paperPath: null,
    paperName: null,
    testingRequestId: null,
    ...overrides,
  };
}

const FILLED = state({ documents: [doc()] });
/** A brand-new packet: the member has opened the page and done nothing at all. */
const UNTOUCHED = state();
/** What a Paper-mode member who attached their packet and typed nothing has. */
const PAPER_ATTACHED = state({
  mode: "paper",
  paperPath: "member/applications/1765000000000_packet.pdf",
  paperName: "packet.pdf",
});

function decide(overrides: Partial<Parameters<typeof autosaveDecision>[0]> = {}) {
  return autosaveDecision({
    status: "draft",
    draft: FILLED,
    hasSavedRow: false,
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
    const a = state({ documents: [doc({ formKey: "b" }), doc({ formKey: "a" })] });
    const b = state({ documents: [doc({ formKey: "a" }), doc({ formKey: "b" })] });
    // The component rebuilds `documents` in packet order on some paths and in
    // extraction order on others. A save fired by reordering would write
    // nothing at all.
    expect(packetSnapshot(a)).toBe(packetSnapshot(b));
  });

  it("is stable across the order the annotations happen to be in", () => {
    const a = state({ documents: [doc({ annotations: [ann({ id: "z" }), ann({ id: "a" })] })] });
    const b = state({ documents: [doc({ annotations: [ann({ id: "a" }), ann({ id: "z" })] })] });
    expect(packetSnapshot(a)).toBe(packetSnapshot(b));
  });

  it("notices a changed answer", () => {
    expect(packetSnapshot(FILLED)).not.toBe(
      packetSnapshot(state({ documents: [doc({ annotations: [ann({ value: "Janet" })] })] })),
    );
  });

  it("notices a form being confirmed", () => {
    // Confirming a form is a change the member would expect to survive.
    expect(packetSnapshot(FILLED)).not.toBe(
      packetSnapshot(state({ documents: [doc({ completed: true })] })),
    );
  });

  it("notices a confirmation timestamp changing on its own", () => {
    // completedAt moves with completed today, but the snapshot is what decides
    // whether a write is worth making, and a field left out of it is a change
    // that can never be saved.
    expect(
      packetSnapshot(state({ documents: [doc({ completed: true, completedAt: "2026-12-12T10:00:00.000Z" })] })),
    ).not.toBe(
      packetSnapshot(state({ documents: [doc({ completed: true, completedAt: "2026-12-12T11:00:00.000Z" })] })),
    );
  });

  it("notices a signature box being moved", () => {
    expect(packetSnapshot(FILLED)).not.toBe(
      packetSnapshot(state({ documents: [doc({ annotations: [ann({ x: 99 })] })] })),
    );
  });

  it("notices an answer being added to another form", () => {
    expect(packetSnapshot(FILLED)).not.toBe(
      packetSnapshot(state({ documents: [doc(), doc({ formKey: "f2" })] })),
    );
  });

  // ── The four fields the save writes that the snapshot used to ignore ─────

  it("notices the member switching Digital → Paper", () => {
    // The save writes `submissionMode`. A switch that the snapshot cannot see
    // is a switch that is never autosaved and never warned about.
    expect(packetSnapshot(state({ mode: "digital" }))).not.toBe(
      packetSnapshot(state({ mode: "paper" })),
    );
  });

  it("notices a paper packet being attached", () => {
    expect(packetSnapshot(state({ mode: "paper" }))).not.toBe(packetSnapshot(PAPER_ATTACHED));
  });

  it("notices the attachment being replaced by a different file", () => {
    expect(packetSnapshot(PAPER_ATTACHED)).not.toBe(
      packetSnapshot(state({ ...PAPER_ATTACHED, paperPath: "member/applications/2_other.pdf" })),
    );
  });

  it("notices only the attachment's own file name changing", () => {
    // paperFileName is a separate column and it is what the member and staff
    // read; a rename that the snapshot misses is a rename that is never saved.
    expect(packetSnapshot(PAPER_ATTACHED)).not.toBe(
      packetSnapshot(state({ ...PAPER_ATTACHED, paperName: "packet-signed.pdf" })),
    );
  });

  it("notices a testing request being linked", () => {
    expect(packetSnapshot(state())).not.toBe(
      packetSnapshot(state({ testingRequestId: "11111111-1111-4111-8111-111111111111" })),
    );
  });

  it("treats an empty testing request the same whether it is \"\" or null", () => {
    // The component holds "" for "none chosen" and the save sends null. A
    // snapshot that told them apart would fire a write with nothing in it the
    // first time the select was touched and put back.
    expect(packetSnapshot(state({ testingRequestId: "" }))).toBe(
      packetSnapshot(state({ testingRequestId: null })),
    );
  });
});

describe("what counts as having something to save", () => {
  it("counts an answer typed into a digital form", () => {
    expect(packetHasSomethingToSave(FILLED)).toBe(true);
  });

  it("counts an attached paper packet, with nothing typed anywhere", () => {
    // This is the member testing tomorrow: they attach the completed packet
    // and touch no digital field. It was their whole application's worth of
    // work and the old rule called it "nothing typed".
    expect(packetHasSomethingToSave(PAPER_ATTACHED)).toBe(true);
  });

  it("counts Paper mode being chosen, before any file is attached", () => {
    expect(packetHasSomethingToSave(state({ mode: "paper" }))).toBe(true);
  });

  it("counts a linked testing request", () => {
    expect(
      packetHasSomethingToSave(state({ testingRequestId: "11111111-1111-4111-8111-111111111111" })),
    ).toBe(true);
  });

  it("counts a confirmed form even if every field in it is blank", () => {
    expect(
      packetHasSomethingToSave(state({ documents: [{ formKey: "f1", annotations: [], completed: true }] })),
    ).toBe(true);
  });

  it("refuses a brand-new packet nobody has touched", () => {
    // The over-refusing direction of the same rule: if this were true, every
    // member who merely opened the page would get an `applications` row.
    expect(packetHasSomethingToSave(UNTOUCHED)).toBe(false);
  });

  it("refuses whitespace standing in for an answer, a path or a request id", () => {
    expect(packetHasSomethingToSave(state({ documents: [doc({ annotations: [ann({ value: "   " })] })] }))).toBe(false);
    expect(packetHasSomethingToSave(state({ paperPath: "   ", paperName: "  " }))).toBe(false);
    expect(packetHasSomethingToSave(state({ testingRequestId: "   " }))).toBe(false);
  });

  it("does not count Digital mode, which is where every packet starts", () => {
    expect(packetHasSomethingToSave(state({ mode: "digital" }))).toBe(false);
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

  // ── The Paper-mode member, in every way they can reach the server ────────

  it("saves a Paper-mode member's attached packet with nothing typed anywhere", () => {
    // The defect, as one test. Both of the old refusals ("nothing typed", then
    // "unchanged") fell on exactly this member.
    expect(decide({ status: null, draft: PAPER_ATTACHED, hasSavedRow: false })).toEqual({ save: true });
  });

  it("saves the switch to Paper mode on its own", () => {
    expect(
      decide({ draft: state({ mode: "paper" }), savedSnapshot: packetSnapshot(state({ mode: "digital" })) }),
    ).toEqual({ save: true });
  });

  it("saves a newly linked testing request with nothing else changed", () => {
    const linked = state({ testingRequestId: "11111111-1111-4111-8111-111111111111" });
    expect(decide({ draft: linked, savedSnapshot: packetSnapshot(state()) })).toEqual({ save: true });
  });

  it("saves an attachment added to a packet that was already saved", () => {
    expect(
      decide({
        draft: PAPER_ATTACHED,
        hasSavedRow: true,
        savedSnapshot: packetSnapshot(state({ mode: "paper" })),
      }),
    ).toEqual({ save: true });
  });

  it("saves a saved draft that the member has cleared back to empty", () => {
    // The row exists, so there is no ghost to create, and deleting every
    // answer is a change the member means. Under the old "nothing typed" rule
    // this could never be autosaved at all.
    expect(
      decide({ draft: UNTOUCHED, hasSavedRow: true, savedSnapshot: packetSnapshot(FILLED) }),
    ).toEqual({ save: true });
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

  it("refuses a submitted PAPER packet with an unsaved attachment too", () => {
    // Widening what counts as a change must not widen what counts as a draft.
    expect(decide({ status: "under_review", draft: PAPER_ATTACHED, hasSavedRow: true })).toEqual({
      save: false,
      because: "not-a-draft",
    });
  });

  it("refuses a packet nobody has touched — no ghost rows in the staff queue", () => {
    expect(decide({ draft: UNTOUCHED, hasSavedRow: false })).toEqual({
      save: false,
      because: "nothing-to-save",
    });
  });

  it("refuses a packet whose only answers are whitespace", () => {
    expect(
      decide({ draft: state({ documents: [doc({ annotations: [ann({ value: "  " })] })] }), hasSavedRow: false }),
    ).toEqual({ save: false, because: "nothing-to-save" });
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

  it("refuses an attached paper packet that is already saved", () => {
    // The other direction of the widening: once the attachment IS saved, the
    // widened snapshot must stop firing on it, or every tick is a wasted write
    // for the rest of the member's session.
    expect(
      decide({ draft: PAPER_ATTACHED, hasSavedRow: true, savedSnapshot: packetSnapshot(PAPER_ATTACHED) }),
    ).toEqual({ save: false, because: "unchanged" });
  });

  it("refuses an empty saved draft that is already saved empty", () => {
    expect(
      decide({ draft: UNTOUCHED, hasSavedRow: true, savedSnapshot: packetSnapshot(UNTOUCHED) }),
    ).toEqual({ save: false, because: "unchanged" });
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

describe("the order the rules are asked in", () => {
  it("refuses the submitted packet FIRST, before any cheaper rule can allow it", () => {
    // A submitted packet that also looks due in every other way must still be
    // refused, and refused for the right reason.
    expect(
      decide({ status: "under_review", busy: false, inFlight: false, lastAttemptAt: 0 }),
    ).toEqual({ save: false, because: "not-a-draft" });
  });

  it("refuses a submitted packet before noticing it is also empty", () => {
    // If "nothing to save" came first, the reason for refusing a live
    // application would be the harmless one and the dangerous rule would be
    // the one nobody could see firing.
    expect(decide({ status: "approved", draft: UNTOUCHED, hasSavedRow: false })).toEqual({
      save: false,
      because: "not-a-draft",
    });
  });

  it("refuses a submitted packet before noticing it is also unchanged", () => {
    expect(decide({ status: "submitted", savedSnapshot: packetSnapshot(FILLED) })).toEqual({
      save: false,
      because: "not-a-draft",
    });
  });

  it("refuses the untouched packet before looking at the clock or the flags", () => {
    expect(
      decide({
        draft: UNTOUCHED,
        hasSavedRow: false,
        inFlight: true,
        busy: true,
        lastAttemptAt: 1_000_000 - 1,
        savedSnapshot: packetSnapshot(UNTOUCHED),
      }),
    ).toEqual({ save: false, because: "nothing-to-save" });
  });

  it("reports an in-flight save before the member's own busy action", () => {
    // Both are true while an autosave overlaps a Save draft; the one that
    // would create a second row is the one worth naming.
    expect(decide({ inFlight: true, busy: true })).toEqual({ save: false, because: "in-flight" });
  });

  it("reports an unchanged packet before the minimum gap", () => {
    // "Too soon" is the only refusal the component reschedules on. Reporting it
    // for a packet that has not changed would have the timer wake up again for
    // nothing, every gap, for the rest of the session.
    expect(
      decide({ savedSnapshot: packetSnapshot(FILLED), lastAttemptAt: 1_000_000 - 1 }),
    ).toEqual({ save: false, because: "unchanged" });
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
    expect(autosaveDelayMs({ save: false, because: "nothing-to-save" }, 0)).toBe(AUTOSAVE_IDLE_MS);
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

  it("hands the decision the WHOLE draft, not just the documents", () => {
    // The defect in one line of plumbing: `documents: current.documents` here
    // is an autosave that cannot see an attachment, a mode or a linked
    // testing request, all three of which it then writes.
    const call = code.slice(code.indexOf("autosaveDecision({"), code.indexOf("if (decision.save)"));
    expect(call).toContain("draft: current,");
    expect(call).not.toMatch(/documents:\s*current\.documents/);
  });

  it("tells the decision whether a row already exists, so rule 2 can stand down", () => {
    const call = code.slice(code.indexOf("autosaveDecision({"), code.indexOf("if (decision.save)"));
    expect(call).toContain("hasSavedRow: current.applicationId !== null,");
  });

  it("snapshots BEFORE the await, so typing during a save is not marked saved", () => {
    const body = code.slice(code.indexOf("async function autosaveNow"));
    const snapshot = body.indexOf("const snapshot = packetSnapshot");
    const await_ = body.indexOf("await saveDigitalApplication");
    expect(snapshot).toBeGreaterThan(-1);
    expect(snapshot).toBeLessThan(await_);
  });

  it("snapshots the whole draft state it is about to send, not the documents alone", () => {
    const body = code.slice(code.indexOf("async function autosaveNow"), code.indexOf("useEffect(() => {\n    let handle"));
    expect(body).toMatch(/const snapshot = packetSnapshot\(current\);/);
    expect(body).not.toMatch(/packetSnapshot\(\s*current\.documents\s*\)/);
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

  it("keeps both baselines on the same widened snapshot as the decision", () => {
    // The first baseline is taken at mount and the second by the explicit
    // save. Either one left on the narrow snapshot would make the very first
    // comparison of the session disagree with every later one.
    expect(code).toContain(
      "const savedSnapshotRef = useRef(packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId }))",
    );
    expect(code).toContain(
      "savedSnapshotRef.current = packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId })",
    );
    expect(code).not.toMatch(/packetSnapshot\(\s*documents\s*\)/);
  });

  it("reads the current values through a ref, not a stale closure", () => {
    expect(code).toContain("latestRef.current = {");
    expect(code).toContain("const current = latestRef.current");
  });

  it("re-arms the timer on the mode and the testing request as well", () => {
    // Without these two in the list, choosing Paper or picking a testing
    // request did not even start the clock: the next tick came only when
    // something else the list did watch happened to change.
    const afterTimer = code.slice(code.indexOf("handle = setTimeout(tick, AUTOSAVE_IDLE_MS)"));
    const deps = /\}, \[([^\]]*)\]\);/.exec(afterTimer);
    expect(deps).not.toBeNull();
    const names = (deps?.[1] ?? "").split(",").map((name) => name.trim());
    expect(names).toContain("documents");
    expect(names).toContain("status");
    expect(names).toContain("busy");
    expect(names).toContain("mode");
    expect(names).toContain("paperPath");
    expect(names).toContain("paperName");
    expect(names).toContain("testingRequestId");
    expect(names).toContain("applicationId");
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
    expect(guard).toContain("event.preventDefault()");
    expect(code).toContain('removeEventListener("beforeunload"');
  });

  it("warns on the same widened comparison the autosave decides on", () => {
    // The browser warning and the autosave have to agree about what is
    // unsaved. Comparing the documents here is what let a Paper-mode member
    // close the tab on an unsaved attachment in silence.
    const guard = code.slice(code.indexOf("onBeforeUnload = ("), code.indexOf("window.addEventListener"));
    expect(guard).toContain("packetSnapshot(current) === savedSnapshotRef.current");
    expect(guard).not.toMatch(/packetSnapshot\(\s*current\.documents\s*\)/);
  });

  // ── Rule 4, from the other side: the explicit actions themselves ────────
  //
  // The decision function refuses to autosave while `busy` is set. That is
  // only worth anything if every function that writes sets `busy` BEFORE it
  // awaits. `inviteSigner` used to set it AFTER its own first save, so the
  // autosave timer could fire into that window and two first saves would race.
  // Both carry no id, and neither can see a row the other has not inserted
  // yet, so both insert: two drafts for one workflow, which is the state
  // actions.ts is built to avoid.

  /** The body of one of the workspace's write functions, comments blanked. */
  function writeFunction(name: string): string {
    const starts = ["async function uploadPaper(", "async function save(", "async function inviteSigner(", "async function revokeSigner("];
    const at = code.indexOf(`async function ${name}(`);
    expect(at, name).toBeGreaterThan(-1);
    const ends = starts.map((start) => code.indexOf(start, at + 10)).filter((index) => index > at);
    return code.slice(at, ends.length ? Math.min(...ends) : code.length);
  }

  it("shuts the autosave out before it awaits, in every function that writes", () => {
    for (const name of ["uploadPaper", "save", "inviteSigner"]) {
      const body = writeFunction(name);
      const busy = body.search(/setBusy\(/);
      const awaited = body.search(/\bawait /);
      expect(busy, `${name}: no setBusy at all`).toBeGreaterThan(-1);
      expect(awaited, `${name}: no await at all`).toBeGreaterThan(-1);
      // If this ever reverses, that function's own first write races the
      // autosave's and the member gets two draft rows for one workflow.
      expect(busy, `${name}: awaits before shutting the autosave out`).toBeLessThan(awaited);
    }
  });

  it("hands busy back on every failure path, so the page cannot lock up", () => {
    // The other direction of the same change: raising the flag earlier means
    // more exits to lower it on. A missed one disables Save draft, Submit,
    // Upload and Invite for the rest of the session.
    for (const name of ["uploadPaper", "save", "inviteSigner"]) {
      const body = writeFunction(name);
      const busy = body.search(/setBusy\(/);
      const after = body.slice(busy);
      const exits = [...after.matchAll(/\breturn;/g)];
      for (const exit of exits) {
        const before = after.slice(Math.max(0, (exit.index ?? 0) - 60), exit.index);
        expect(before, `${name}: an early return past setBusy that never clears it`).toContain("setBusy(null)");
      }
    }
  });

  it("sends the whole packet on the invite's own first save, not the documents alone", () => {
    // Omitting these wrote null over a member's attachment and over their
    // linked testing request, on the one save they did not ask for.
    const body = writeFunction("inviteSigner");
    expect(body).toContain("submissionMode: mode,");
    expect(body).toContain("paperDocumentPath: paperPath,");
    expect(body).toContain("paperFileName: paperName,");
    expect(body).toContain("testingRequestId: isTestingAccommodations ? (testingRequestId || null) : undefined,");
    expect(body).not.toMatch(/submissionMode:\s*"digital"/);
  });

  it("moves the autosave baseline on the invite's own first save", () => {
    // It is a save of this packet like any other. Without this the autosave's
    // very next tick rewrites the same answers for nothing.
    const body = writeFunction("inviteSigner");
    expect(body).toContain(
      "savedSnapshotRef.current = packetSnapshot({ mode, documents, paperPath, paperName, testingRequestId })",
    );
  });

  it("shows the member which of the three states it is in", () => {
    expect(code).toContain("AUTOSAVE_SAVING");
    expect(code).toContain("AUTOSAVE_SAVED");
    expect(code).toContain("AUTOSAVE_FAILED");
    expect(code).toContain('role="status"');
  });
});
