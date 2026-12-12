import { describe, it, expect } from "vitest";
import {
  appTypeAliases,
  choosePacket,
  draftsNewestFirst,
  packetCandidates,
  parsePacketDetails,
  type PacketRow,
} from "@/lib/digital-packet-rows";
import type { DigitalApplicationDetails } from "@/lib/digital-form-types";

function notes(overrides: Partial<DigitalApplicationDetails> = {}) {
  return JSON.stringify({
    version: 1,
    requestKind: "digital_application_packet",
    submissionMode: "digital",
    workflowKey: "initial:cac",
    workflowTitle: "CAC Initial Certification",
    credential: "CAC",
    documents: [],
    ...overrides,
  });
}

function row(over: Partial<PacketRow> & { id: string }): PacketRow {
  return { status: "draft", member_notes: notes(), submitted_at: null, ...over };
}

describe("appTypeAliases", () => {
  it("matches both spellings of the initial packet app_type", () => {
    // The digital workflow writes "initial"; legacy/imported rows carry
    // "initial_certification". A lookup must find the member's row either way.
    expect(appTypeAliases("initial").sort()).toEqual(["initial", "initial_certification"]);
    expect(appTypeAliases("initial_certification").sort()).toEqual(["initial", "initial_certification"]);
  });

  it("leaves every other app_type alone", () => {
    expect(appTypeAliases("renewal")).toEqual(["renewal"]);
    expect(appTypeAliases("testing_accommodations")).toEqual(["testing_accommodations"]);
  });
});

describe("parsePacketDetails", () => {
  it("parses a digital packet", () => {
    expect(parsePacketDetails(notes({ savedAt: "2026-12-11T21:15:00.000Z" }))?.savedAt).toBe("2026-12-11T21:15:00.000Z");
  });

  it("ignores empty, invalid and non-packet notes", () => {
    expect(parsePacketDetails(null)).toBeNull();
    expect(parsePacketDetails("")).toBeNull();
    expect(parsePacketDetails("not json")).toBeNull();
    expect(parsePacketDetails(JSON.stringify({ requestKind: "cert_sync" }))).toBeNull();
    expect(parsePacketDetails(JSON.stringify("just a member note"))).toBeNull();
  });
});

describe("packetCandidates", () => {
  it("keeps only rows that hold a digital packet, with their parsed details", () => {
    const candidates = packetCandidates([
      row({ id: "a" }),
      { id: "b", status: "draft", member_notes: "member typed this years ago", submitted_at: null },
    ]);
    expect(candidates.map((candidate) => candidate.row.id)).toEqual(["a"]);
    expect(candidates[0].details.workflowKey).toBe("initial:cac");
  });

  it("treats a null query result as no packets", () => {
    expect(packetCandidates(null)).toEqual([]);
    expect(packetCandidates(undefined)).toEqual([]);
  });
});

describe("draftsNewestFirst", () => {
  it("orders drafts by their own savedAt, newest first", () => {
    // Both drafts have submitted_at = null and `applications` has no created_at,
    // so savedAt is the only thing that can tell them apart.
    const candidates = packetCandidates([
      row({ id: "old", member_notes: notes({ savedAt: "2026-12-01T10:00:00.000Z" }) }),
      row({ id: "new", member_notes: notes({ savedAt: "2026-12-11T21:40:00.000Z" }) }),
    ]);
    expect(draftsNewestFirst(candidates).map((candidate) => candidate.row.id)).toEqual(["new", "old"]);
  });

  it("excludes anything past draft", () => {
    const candidates = packetCandidates([row({ id: "s", status: "submitted", submitted_at: "2026-12-10T00:00:00.000Z" })]);
    expect(draftsNewestFirst(candidates)).toEqual([]);
  });
});

describe("choosePacket", () => {
  it("opens the newest draft by default", () => {
    const candidates = packetCandidates([
      row({ id: "old", member_notes: notes({ savedAt: "2026-12-01T10:00:00.000Z" }) }),
      row({ id: "new", member_notes: notes({ savedAt: "2026-12-11T21:40:00.000Z" }) }),
    ]);
    expect(choosePacket({ candidates }).packet?.row.id).toBe("new");
  });

  it("opens the requested packet when ?application=<id> names one", () => {
    const candidates = packetCandidates([
      row({ id: "draft" }),
      row({ id: "sent", status: "submitted", submitted_at: "2026-12-10T00:00:00.000Z" }),
    ]);
    expect(choosePacket({ candidates, requestedId: "sent" }).packet?.row.id).toBe("sent");

    // An id that is NOT among the candidates used to fall back to the draft.
    // That was the defect: the page's list is bounded at ten, so a member with
    // more than ten packets for one workflow could click one row in
    // Application Status and be handed a different packet, with the id they
    // asked for still in the address bar and nothing saying so — and then type
    // a whole application into the wrong record. Opening nothing and saying why
    // is the only honest answer. The page reads the id on its own terms first,
    // so by the time this is reached the packet really is not theirs.
    const missing = choosePacket({ candidates, requestedId: "someone-else" });
    expect(missing.requestedMissing).toBe(true);
    expect(missing.packet).toBeNull();

    // And asking for nothing is not asking for something missing.
    expect(choosePacket({ candidates }).requestedMissing).toBe(false);
    expect(choosePacket({ candidates, requestedId: "sent" }).requestedMissing).toBe(false);
  });

  it("falls back to an in-flight packet, then to the newest row", () => {
    const inFlightOnly = packetCandidates([row({ id: "r", status: "under_review", submitted_at: "2026-12-09T00:00:00.000Z" })]);
    const chosen = choosePacket({ candidates: inFlightOnly });
    expect(chosen.packet?.row.id).toBe("r");
    expect(chosen.inFlight?.row.id).toBe("r");

    const decided = packetCandidates([row({ id: "x", status: "approved", submitted_at: "2026-11-01T00:00:00.000Z" })]);
    expect(choosePacket({ candidates: decided }).packet?.row.id).toBe("x");
    expect(choosePacket({ candidates: decided }).inFlight).toBeNull();
  });

  it("?new=1 opens a blank packet only when there is nothing to lose", () => {
    const nothing = packetCandidates([]);
    expect(choosePacket({ candidates: nothing, requestNew: true }).startedNew).toBe(true);

    // A half-typed draft must never be swapped for a blank workspace: saving
    // the blank one would orphan the draft the member already filled in.
    const withDraft = packetCandidates([row({ id: "draft" })]);
    const keptDraft = choosePacket({ candidates: withDraft, requestNew: true });
    expect(keptDraft.startedNew).toBe(false);
    expect(keptDraft.packet?.row.id).toBe("draft");

    const withInFlight = packetCandidates([row({ id: "sent", status: "submitted", submitted_at: "2026-12-10T00:00:00.000Z" })]);
    expect(choosePacket({ candidates: withInFlight, requestNew: true }).startedNew).toBe(false);

    // Decided packets are done with: a new application is allowed.
    const decided = packetCandidates([row({ id: "old", status: "approved", submitted_at: "2026-01-01T00:00:00.000Z" })]);
    expect(choosePacket({ candidates: decided, requestNew: true }).startedNew).toBe(true);
  });

  it("returns nothing when the member has no packets", () => {
    expect(choosePacket({ candidates: [] })).toEqual({ packet: null, draft: null, inFlight: null, startedNew: false, requestedMissing: false });
  });
});
