import type { DigitalApplicationDetails } from "@/lib/digital-form-types";
import { IN_FLIGHT_APPLICATION_STATUSES } from "@/lib/form-library";

// Shared rules for turning `applications` rows into the one digital packet the
// forms workspace should open. Extracted from the page so the draft
// save/restore round trip is unit-testable.

/** The shape the forms page selects; anything extra on the row is carried through. */
export type PacketRow = {
  id: string;
  status: string | null;
  member_notes: string | null;
  submitted_at?: string | null;
};

export type PacketCandidate<Row extends PacketRow> = { row: Row; details: DigitalApplicationDetails };

/**
 * `applications.app_type` for an initial packet is written as "initial" by the
 * digital workflow, but legacy/imported rows (and the automation workflows that
 * read them — see certificate-issuance.ts) use the older "initial_certification"
 * spelling. A lookup that matches only one spelling cannot find the member's
 * own saved packet, so every read/update of a packet row matches both.
 */
export function appTypeAliases(appType: string): string[] {
  if (appType === "initial" || appType === "initial_certification") return ["initial", "initial_certification"];
  return [appType];
}

export function parsePacketDetails(notes: string | null | undefined): DigitalApplicationDetails | null {
  if (!notes) return null;
  try {
    const details = JSON.parse(notes) as DigitalApplicationDetails;
    return details?.requestKind === "digital_application_packet" ? details : null;
  } catch {
    return null;
  }
}

/** Rows that hold a digital packet, in the order the query returned them. */
export function packetCandidates<Row extends PacketRow>(rows: Row[] | null | undefined): PacketCandidate<Row>[] {
  return (rows ?? []).flatMap((row) => {
    const details = parsePacketDetails(row.member_notes);
    return details ? [{ row, details }] : [];
  });
}

/**
 * Draft rows all carry `submitted_at = null` and `applications` has no
 * created_at column, so Postgres gives no usable order among a member's
 * drafts. The draft's own `savedAt` (written into member_notes by
 * saveDigitalApplication) is the only reliable tiebreaker — without it the page
 * can reopen an older, emptier draft and the member's typed answers look lost.
 */
export function draftsNewestFirst<Row extends PacketRow>(candidates: PacketCandidate<Row>[]): PacketCandidate<Row>[] {
  return candidates
    .filter((candidate) => (candidate.row.status ?? "draft") === "draft")
    .sort((a, b) => (b.details.savedAt ?? "").localeCompare(a.details.savedAt ?? ""));
}

export function isInFlight(status: string | null | undefined) {
  return (IN_FLIGHT_APPLICATION_STATUSES as readonly string[]).includes(status ?? "");
}

/**
 * Which packet the workspace opens. `?application=<id>` wins, then the newest
 * draft, then whatever ABCAC already has, then the newest row.
 *
 * `?new=1` only ever opens a blank packet when there is nothing to lose: no
 * in-flight packet AND no editable draft. Handing a member a blank workspace
 * while a draft exists is how a second draft row gets created for the same
 * workflow, after which the page has two rows with `submitted_at = null` and
 * can reopen the wrong one.
 */
export function choosePacket<Row extends PacketRow>(input: {
  candidates: PacketCandidate<Row>[];
  requestedId?: string | null;
  requestNew?: boolean;
}): {
  packet: PacketCandidate<Row> | null;
  draft: PacketCandidate<Row> | null;
  inFlight: PacketCandidate<Row> | null;
  startedNew: boolean;
  /**
   * An id was asked for and is not among the candidates.
   *
   * WHY THIS IS NOT A FALLBACK. It used to be: a `?application=<id>` that was
   * not in the list quietly fell through to `draft ?? inFlight ??
   * candidates[0]`, so a member who clicked one row in Application Status
   * could be handed a DIFFERENT packet, with the id they asked for still in
   * the address bar and nothing on the page saying so. They would then type a
   * whole application into the wrong record. Opening nothing and saying why is
   * the only honest answer; the caller renders that.
   */
  requestedMissing: boolean;
} {
  const { candidates } = input;
  const inFlight = candidates.find((candidate) => isInFlight(candidate.row.status)) ?? null;
  const drafts = draftsNewestFirst(candidates);
  const draft = drafts[0] ?? null;
  const requested = input.requestedId ? candidates.find((candidate) => candidate.row.id === input.requestedId) : undefined;
  const startedNew = Boolean(input.requestNew) && !inFlight && drafts.length === 0;
  const requestedMissing = Boolean(input.requestedId) && !requested;
  const packet = startedNew || requestedMissing ? null : requested ?? draft ?? inFlight ?? candidates[0] ?? null;
  return { packet, draft, inFlight, startedNew, requestedMissing };
}
