// What a packet write that LANDED hands back.
//
// `saveDigitalApplication` asks its own columns back in the statement that
// writes them (`PACKET_PROOF_COLUMNS` = "id,status,member_notes") and reports
// "saved" only when the row that came back holds this save. That is the guard
// against a BEFORE trigger — migration 029's `guard_application_write()` pins
// `status` for a caller that is not `is_admin()` or the service role — which
// rewrites NEW, still counts as an affected row, and so produces a returned
// row, a null `error`, and a member told their packet is submitted over a row
// that is still a draft.
//
// `makeClient`'s resolver is given only the table and the op, so a stub cannot
// echo a payload it never sees. It does not have to: the fake pushes the chain's
// RecordedCall (payload included) before the chain resolves, so the write
// currently being answered is the last recorded call for that table and op.
// This reads it back out, which is exactly what a database that stored the row
// would return.
//
// A test about the write NOT landing does not use this — it answers with the
// row it means (an old status, a different packet, no row at all) and asserts
// the refusal.

import type { FakeClient, QueryResult } from "./supabase-fake";

/** The write's own payload, as the fake recorded it a moment ago. */
export function lastWritePayload(
  client: FakeClient | null | undefined,
  table: string,
  op: "insert" | "update",
): Record<string, unknown> {
  const calls = client?.callsFor(table, op) ?? [];
  return (calls[calls.length - 1]?.payload as Record<string, unknown> | undefined) ?? {};
}

/**
 * `{ data: { id, status, member_notes } }` for the write being answered: the
 * row as a database that accepted it would hand it back.
 */
export function landedPacketRow(
  client: FakeClient | null | undefined,
  op: "insert" | "update",
  id: string,
  table = "applications",
): QueryResult {
  const payload = lastWritePayload(client, table, op);
  return { data: { id, status: payload.status ?? null, member_notes: payload.member_notes ?? null } };
}
