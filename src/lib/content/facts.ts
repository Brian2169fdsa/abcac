// ABCAC — abcac_facts reader.
//
// The accuracy rule this table exists for: an ABCAC fee, CE-hour count,
// credential requirement or timeline may appear in generated content ONLY by
// quoting a row here, and only once staff have marked that row verified.
//
// This module is the read side. The writer and the accuracy check that enforces
// the rule against a draft body are Chunk 3; the schema-level half of the
// enforcement is already live in migration 070 (the accuracy gate on
// content_items, plus the trigger that refuses an unknown fact key on any
// outward-facing row).

import type { SupabaseClient } from "@supabase/supabase-js";

export interface AbcacFact {
  key: string;
  value: string;
  factType: string;
  label: string | null;
  sourceUrl: string | null;
  notes: string | null;
  verified: boolean;
}

interface FactRow {
  key: string;
  value: string;
  fact_type: string | null;
  label: string | null;
  source_url: string | null;
  notes: string | null;
  verified: boolean | null;
}

const toFact = (row: FactRow): AbcacFact => ({
  key: row.key,
  value: row.value,
  factType: row.fact_type ?? "other",
  label: row.label,
  sourceUrl: row.source_url,
  notes: row.notes,
  verified: row.verified ?? false,
});

const SELECT = "key, value, fact_type, label, source_url, notes, verified";

/** Every fact, ordered by type then key. */
export async function listFacts(sb: SupabaseClient): Promise<AbcacFact[]> {
  const { data } = await sb.from("abcac_facts").select(SELECT).order("fact_type").order("key");
  return ((data as FactRow[] | null) ?? []).map(toFact);
}

/**
 * Only the facts the writer is allowed to quote. An unverified row is
 * deliberately invisible here: until staff confirm it, the engine must behave
 * as though ABCAC has published no such number.
 */
export async function listVerifiedFacts(sb: SupabaseClient): Promise<AbcacFact[]> {
  const { data } = await sb
    .from("abcac_facts")
    .select(SELECT)
    .eq("verified", true)
    .order("fact_type")
    .order("key");
  return ((data as FactRow[] | null) ?? []).map(toFact);
}

/** Verified facts keyed for lookup, for the Chunk 3 prompt builder. */
export async function verifiedFactMap(sb: SupabaseClient): Promise<Map<string, AbcacFact>> {
  const facts = await listVerifiedFacts(sb);
  return new Map(facts.map((fact) => [fact.key, fact]));
}

export interface FactVerificationStatus {
  total: number;
  verified: number;
  unverified: number;
  /** True while nothing is confirmed — the writer cannot quote any ABCAC number. */
  blocked: boolean;
}

/**
 * Progress on staff confirmation, for the settings screen and the Chunk 1
 * acceptance check. `blocked` is the state this chunk ships in by design.
 */
export async function factVerificationStatus(
  sb: SupabaseClient,
): Promise<FactVerificationStatus> {
  const facts = await listFacts(sb);
  const verified = facts.filter((fact) => fact.verified).length;
  return {
    total: facts.length,
    verified,
    unverified: facts.length - verified,
    blocked: verified === 0,
  };
}
