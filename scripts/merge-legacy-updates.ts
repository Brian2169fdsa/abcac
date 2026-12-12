/**
 * STRICTLY ADDITIVE merge of a cleaned board spreadsheet into public.legacy_members.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx scripts/merge-legacy-updates.ts path/to/members.csv \
 *       [--batch 2026-12-merge] [--apply] [--verbose]
 *
 * Why this exists (and why it is not a re-import): the existing
 * `2026-07-master` batch in legacy_members is RICHER than the newest
 * spreadsheet export for most columns (more emails, far more cert types), so
 * `import-legacy-members.ts` — which clears and replaces a whole batch — would
 * be a regression. This script instead treats the CSV as a *supplement*:
 *
 *   - It NEVER overwrites a populated column. A field is written only when the
 *     database value is NULL / empty and the CSV value is non-empty.
 *   - It NEVER replaces different data with different data. Conflicts (both
 *     sides populated, values differ) are reported and skipped.
 *   - It inserts a person only when no existing row can plausibly be the same
 *     person, and refuses to insert when the evidence is ambiguous.
 *
 * Identity matching is deliberately conservative, because this data set is
 * dirty in two specific ways:
 *   1. Cert numbers are REUSED across different people (e.g. 9010-9013, 49,
 *      50, 2032, 2078 each appear for two unrelated members), so a cert-number
 *      match alone is NOT proof of identity and is never used as one.
 *   2. Names are transposed in places — cert 1607 exists as both
 *      "King R. Randell" and "Randell R. King". The name key therefore sorts
 *      its tokens, so both spellings collapse to one key.
 *
 * Match order (first hit wins):
 *   1. email              — exact, normalized, and unambiguous on both sides
 *   2. name key + cert #  — sorted-token name key AND normalized cert number
 *   3. name key           — only when it identifies exactly one existing row
 * A CSV row that matches nothing but whose cert number collides with an
 * existing row is reported as AMBIGUOUS and left alone for a human.
 *
 * --dry-run is the DEFAULT. Nothing is written without an explicit --apply.
 */
import { createClient } from "@supabase/supabase-js";
import { loadEnvConfig } from "@next/env";
import { readFileSync } from "node:fs";

loadEnvConfig(process.cwd());

/** Columns this script is allowed to fill in on an existing row. */
const MERGEABLE_COLUMNS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "cert_type",
  "cert_number",
  "issued_date",
  "expiration_date",
  "ic_rc_level",
  "notes",
  "address_line1",
  "address_line2",
  "city",
  "state",
  "zip_code",
] as const;

type MergeableColumn = (typeof MERGEABLE_COLUMNS)[number];

const HEADER_ALIASES: Record<string, string[]> = {
  first_name: ["first name", "firstname", "first", "given name"],
  last_name: ["last name", "lastname", "last", "surname", "family name"],
  email: ["email", "e-mail", "email address", "e-mail address"],
  phone: ["phone", "phone number", "telephone", "cell", "mobile"],
  cert_type: ["cert type", "certification", "credential", "cert", "certification type", "credential type", "license type"],
  cert_number: ["cert number", "cert #", "certificate number", "certification number", "credential number", "number", "cert no", "license number"],
  issued_date: ["issued", "issue date", "issued date", "date issued", "original issue"],
  expiration_date: ["expires", "expiration", "expiration date", "expires on", "renewal date", "exp date", "exp"],
  ic_rc_level: ["ic&rc level", "icrc level", "level"],
  notes: ["notes", "comments", "remarks"],
  status: ["status", "standing", "active/inactive"],
  address_line1: ["address 1", "address1", "address", "street address", "address line 1"],
  address_line2: ["address 2", "address2", "suite", "apt", "address line 2"],
  city: ["city"],
  state: ["state", "st"],
  zip_code: ["zip code", "zip", "zipcode", "postal code"],
};

/** Minimal CSV parser supporting quoted fields and embedded commas/quotes. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') inQuotes = false;
      else field += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cells) => Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? "").trim()])));
}

function mapHeaders(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const header of headers) {
    const lower = header.trim().toLowerCase();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (!(field in mapping) && (lower === field || aliases.includes(lower))) {
        mapping[field] = header;
        break;
      }
    }
  }
  return mapping;
}

function toDate(raw: string): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString().slice(0, 10);
}

/** Normalize a status cell to active | inactive | review (default active). */
function toStatus(raw: string): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (["inactive", "expired", "lapsed", "red"].includes(value)) return "inactive";
  if (["review", "unknown", "pending", "yellow", "orange"].includes(value)) return "review";
  return "active";
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

function normEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * Sorted-token name key. Uppercases, drops punctuation, drops single-letter
 * initials, and sorts the remaining tokens so transposed names
 * ("King R. Randell" / "Randell R. King") collapse to the same key.
 */
function nameKey(first: unknown, last: unknown): string {
  const tokens = `${first ?? ""} ${last ?? ""}`
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
  return tokens.sort().join(" ");
}

/**
 * The two sides spell cert numbers differently: legacy_members stores the bare
 * number ("26") with the credential in its own `cert_type` column, while the
 * spreadsheet glues them together ("AADC 026", "CCS 044", "021AAC", "CCS42",
 * "CADAC 3080"). Matching therefore keys on the DIGITS only, with leading
 * zeros stripped, so "AADC 026" and "26" are the same certificate.
 */
function certDigits(value: unknown): string {
  // A handful of cert cells were mangled into dates by the spreadsheet
  // ("1905-03-19", stored in the DB as "1905-03-19 00:00:00"). Drop any
  // trailing time-of-day so the two spellings compare equal.
  const text = String(value ?? "").trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?$/, "");
  return text.replace(/\D/g, "").replace(/^0+/, "");
}

/** The letters embedded in a cert cell ("CCS 044" -> "CCS"), a credential hint. */
function certAlpha(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z]/g, "");
}

/** Index helper: map key -> list of rows. */
function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const index = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const bucket = index.get(key);
    if (bucket) bucket.push(row); else index.set(key, [row]);
  }
  return index;
}

type LegacyRow = Record<string, unknown> & { id: string };

type AmbiguityKind = "NAME_AMBIGUOUS" | "CERT_COLLISION" | "CERT_MISMATCH" | "NO_IDENTITY";

type Plan = {
  updates: { row: LegacyRow; csvIndex: number; changes: Partial<Record<MergeableColumn, string>>; matchedBy: string }[];
  inserts: { csvIndex: number; record: Record<string, unknown>; note?: string }[];
  ambiguous: { csvIndex: number; kind: AmbiguityKind; reason: string; candidates: string[] }[];
  conflicts: { csvIndex: number; rowId: string; column: MergeableColumn; dbValue: string; csvValue: string }[];
  noChange: number;
};

/**
 * Comparable form of a value, per column, so that pure formatting differences
 * are not reported as data conflicts. "24" vs "24AADC" is the same cert;
 * "602-265-0101" vs "(602) 265-0101" is the same phone.
 */
function comparable(column: MergeableColumn, value: unknown): string {
  const text = String(value ?? "").trim().toLowerCase();
  if (column === "cert_number") return certDigits(value);
  if (column === "phone" || column === "zip_code") return text.replace(/\D/g, "");
  return text.replace(/\s+/g, " ").replace(/[.,]/g, "");
}

function describe(record: Record<string, unknown>): string {
  return `${record.first_name ?? "?"} ${record.last_name ?? "?"}` +
    ` [cert ${record.cert_number ?? "-"}${record.cert_type ? " " + record.cert_type : ""}]` +
    `${record.email ? " <" + record.email + ">" : ""}`;
}

async function main() {
  const args = process.argv.slice(2);
  const csvPath = args.find((a) => !a.startsWith("--") && !isFlagValue(args, a));
  const apply = args.includes("--apply");
  const verbose = args.includes("--verbose");
  const insertCertCollisions = args.includes("--insert-cert-collisions");
  const batchIndex = args.indexOf("--batch");
  const batch = batchIndex >= 0 ? args[batchIndex + 1] : `${new Date().toISOString().slice(0, 10)}-merge`;

  if (args.includes("--dry-run") && apply) {
    console.error("Refusing to run: --dry-run and --apply are mutually exclusive.");
    process.exit(1);
  }
  if (!csvPath) {
    console.error("Usage: npx tsx scripts/merge-legacy-updates.ts members.csv [--batch id] [--apply] [--verbose] [--insert-cert-collisions]");
    console.error("Dry run is the default; --apply is required to write.");
    process.exit(1);
  }

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
    process.exit(1);
  }

  console.log("=".repeat(78));
  console.log(`ABCAC legacy_members additive merge — ${apply ? "APPLY (WILL WRITE)" : "DRY RUN (no writes)"}`);
  console.log(`CSV:   ${csvPath}`);
  console.log(`Batch: ${batch} (stamped on INSERTED rows only)`);
  console.log("=".repeat(78));

  // ── 1. Parse the CSV ────────────────────────────────────────────────────
  const raw = parseCsv(readFileSync(csvPath, "utf8"));
  if (!raw.length) { console.error("No data rows parsed."); process.exit(1); }
  const mapping = mapHeaders(Object.keys(raw[0]));
  const unmapped = Object.keys(raw[0]).filter((h) => !Object.values(mapping).includes(h));
  console.log(`\nParsed ${raw.length} CSV rows. Header mapping: ${JSON.stringify(mapping)}`);
  if (unmapped.length) console.log(`Unmapped columns (kept in source_row on insert): ${unmapped.join(", ")}`);

  const csvRows = raw.map((source) => ({
    source,
    values: {
      first_name: source[mapping.first_name] || null,
      last_name: source[mapping.last_name] || null,
      email: normEmail(source[mapping.email]) || null,
      phone: source[mapping.phone] || null,
      cert_type: (source[mapping.cert_type] || "").toUpperCase() || null,
      cert_number: source[mapping.cert_number] || null,
      issued_date: toDate(source[mapping.issued_date] ?? ""),
      expiration_date: toDate(source[mapping.expiration_date] ?? ""),
      ic_rc_level: source[mapping.ic_rc_level] || null,
      notes: source[mapping.notes] || null,
      address_line1: source[mapping.address_line1] || null,
      address_line2: source[mapping.address_line2] || null,
      city: source[mapping.city] || null,
      state: source[mapping.state] || null,
      zip_code: source[mapping.zip_code] || null,
    } as Record<MergeableColumn, string | null>,
    status: toStatus(source[mapping.status] ?? ""),
  }));

  // ── 2. Read every existing legacy_members row ───────────────────────────
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const existing: LegacyRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("legacy_members").select("*").order("created_at").range(from, from + 999);
    if (error) { console.error("Could not read legacy_members:", error.message); process.exit(1); }
    existing.push(...((data ?? []) as LegacyRow[]));
    if (!data || data.length < 1000) break;
  }
  console.log(`Read ${existing.length} existing legacy_members rows.`);

  const byEmail = groupBy(existing, (r) => normEmail(r.email));
  const byName = groupBy(existing, (r) => nameKey(r.first_name, r.last_name));
  const byCert = groupBy(existing, (r) => certDigits(r.cert_number));

  // ── 3. Build the plan ───────────────────────────────────────────────────
  const plan: Plan = { updates: [], inserts: [], ambiguous: [], conflicts: [], noChange: 0 };
  const claimed = new Set<string>(); // one existing row is updated by at most one CSV row

  csvRows.forEach((csv, csvIndex) => {
    const v = csv.values;
    const nKey = nameKey(v.first_name, v.last_name);
    const cKey = certDigits(v.cert_number);

    // A credential hint, from the cert_type column or the letters glued into
    // the cert cell ("CCS 044" -> CCS).
    const typeHint = (v.cert_type || certAlpha(v.cert_number) || "").toUpperCase();

    // Build a candidate pool from the strongest available identity signal,
    // then narrow it. legacy_members holds ONE ROW PER CREDENTIAL, so a single
    // person legitimately owns several rows (Bobbe Mc Ginley has four) and the
    // cert number is what separates them.
    const unclaimed = (rows: LegacyRow[] | undefined) => (rows ?? []).filter((r) => !claimed.has(r.id));
    let pool: LegacyRow[] = [];
    const steps: string[] = [];
    if (v.email) {
      const hits = unclaimed(byEmail.get(v.email));
      if (hits.length) { pool = hits; steps.push("email"); }
    }
    if (!pool.length && nKey) {
      // Either the CSV row has no email, or every row with that address has
      // already been claimed by an earlier CSV row (several people share one
      // address in this data). Fall back to the name key.
      const hits = unclaimed(byName.get(nKey));
      if (hits.length) { pool = hits; steps.push("name"); }
    }

    let emptiedByCert = false;
    if (pool.length) {
      if (pool.length > 1 && nKey) {
        const narrowed = pool.filter((r) => nameKey(r.first_name, r.last_name) === nKey);
        if (narrowed.length) { pool = narrowed; steps.push("name"); }
      }
      if (pool.length > 1 && cKey) {
        const narrowed = pool.filter((r) => certDigits(r.cert_number) === cKey);
        if (narrowed.length) { pool = narrowed; steps.push("cert#"); }
        else { pool = []; emptiedByCert = true; }
      } else if (pool.length === 1 && cKey) {
        const only = certDigits(pool[0].cert_number);
        if (only && only !== cKey) { pool = []; emptiedByCert = true; }
        else steps.push("cert#");
      }
      if (pool.length > 1 && typeHint) {
        const narrowed = pool.filter((r) => String(r.cert_type ?? "").toUpperCase() === typeHint);
        if (narrowed.length) { pool = narrowed; steps.push("cert_type"); }
      }
    }

    const matchedBy = Array.from(new Set(steps)).join("+");

    if (pool.length > 1) {
      plan.ambiguous.push({
        csvIndex,
        kind: "NAME_AMBIGUOUS",
        reason: `matched ${pool.length} existing rows on ${matchedBy} and neither the cert # nor the credential separates them — the database itself holds near-duplicate rows here`,
        candidates: pool.map((r) => `${r.id} ${describe(r)}`),
      });
      return;
    }

    const match: LegacyRow | undefined = pool[0];

    if (!match) {
      // Nobody on file is this person-with-this-credential. Either a genuinely
      // new person, or a new credential row for someone already on file.
      if (!v.last_name && !v.email && !v.cert_number) {
        plan.ambiguous.push({ csvIndex, kind: "NO_IDENTITY", reason: "row has no email, cert # or last name — no usable identity", candidates: [] });
        return;
      }
      // Cert numbers ARE reused across unrelated people in this data set
      // (9010-9013, 49, 50, 2032, 2078, 9099, 9100 each appear twice). So a
      // cert collision with a DIFFERENT person is not proof of a duplicate —
      // but it is not proof of a new person either. Hold it for a human unless
      // --insert-cert-collisions says otherwise.
      const certHits = cKey ? byCert.get(cKey) : undefined;
      if (emptiedByCert && !insertCertCollisions) {
        // Someone with this name/email IS on file, but with a different cert
        // number. That is either a brand-new credential row for them or a
        // typo'd number. Inserting a near-duplicate person is the worst
        // outcome here, so hold it for a human.
        const near = (v.email && byEmail.get(v.email)) || (nKey && byName.get(nKey)) || [];
        plan.ambiguous.push({
          csvIndex,
          kind: "CERT_MISMATCH",
          reason: `this person is already on file, but with a different cert # — CSV says "${v.cert_number}". Either a new credential row or a bad number; not inserting a possible duplicate person`,
          candidates: near.map((r) => `${r.id} ${describe(r)}`),
        });
        return;
      }
      if (certHits && certHits.length && !insertCertCollisions) {
        plan.ambiguous.push({
          csvIndex,
          kind: "CERT_COLLISION",
          reason: `no name/email match, but cert # "${v.cert_number}" is already held by a different person — cert numbers are reused in this data set, so this may still be a new member`,
          candidates: certHits.map((r) => `${r.id} ${describe(r)}`),
        });
        return;
      }
      plan.inserts.push({
        csvIndex,
        record: { ...v, status: csv.status, source_row: csv.source, import_batch: batch },
        note: certHits && certHits.length ? `cert # also held by ${certHits.length} other row(s) — inserted because --insert-cert-collisions was passed` : undefined,
      });
      return;
    }

    claimed.add(match.id);

    // Additive fill only.
    const changes: Partial<Record<MergeableColumn, string>> = {};
    for (const column of MERGEABLE_COLUMNS) {
      const csvValue = v[column];
      if (isBlank(csvValue)) continue;
      const dbValue = match[column];
      if (isBlank(dbValue)) { changes[column] = String(csvValue); continue; }
      // Both populated. Compare in column-aware normalized form so formatting
      // noise ("24" vs "24AADC") is not reported as a data conflict.
      if (comparable(column, dbValue) !== comparable(column, csvValue)) {
        plan.conflicts.push({ csvIndex, rowId: match.id, column, dbValue: String(dbValue), csvValue: String(csvValue) });
      }
    }
    if (Object.keys(changes).length) plan.updates.push({ row: match, csvIndex, changes, matchedBy });
    else plan.noChange += 1;
  });

  // ── 4. Report ───────────────────────────────────────────────────────────
  console.log("\n" + "-".repeat(78));
  console.log(`UPDATES — fill blank fields on ${plan.updates.length} existing row(s)`);
  console.log("-".repeat(78));
  const columnTally: Record<string, number> = {};
  for (const u of plan.updates) {
    console.log(`  row ${u.row.id} (matched by ${u.matchedBy}) — CSV line ${u.csvIndex + 2}: ${describe(u.row)}`);
    for (const [column, value] of Object.entries(u.changes)) {
      console.log(`      ${column}: NULL -> "${value}"`);
      columnTally[column] = (columnTally[column] ?? 0) + 1;
    }
  }
  if (plan.updates.length) {
    console.log(`\n  Fields filled by column: ${Object.entries(columnTally).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}=${n}`).join(", ")}`);
  }

  console.log("\n" + "-".repeat(78));
  console.log(`INSERTS — ${plan.inserts.length} person(s) absent from legacy_members`);
  console.log("-".repeat(78));
  for (const i of plan.inserts) {
    console.log(`  CSV line ${i.csvIndex + 2}: ${describe(i.record)} status=${i.record.status}`);
    if (i.note) console.log(`      note: ${i.note}`);
    if (verbose) console.log(`      ${JSON.stringify(i.record)}`);
  }

  console.log("\n" + "-".repeat(78));
  console.log(`AMBIGUOUS — ${plan.ambiguous.length} CSV row(s) left untouched for human review`);
  console.log("-".repeat(78));
  const kindTally: Record<string, number> = {};
  for (const a of plan.ambiguous) kindTally[a.kind] = (kindTally[a.kind] ?? 0) + 1;
  console.log(`  By kind: ${Object.entries(kindTally).map(([k, n]) => `${k}=${n}`).join(", ") || "(none)"}`);
  for (const a of plan.ambiguous) {
    const csv = csvRows[a.csvIndex];
    console.log(`  [${a.kind}] CSV line ${a.csvIndex + 2}: ${describe({ ...csv.values })}`);
    console.log(`      ${a.reason}`);
    for (const candidate of a.candidates) console.log(`      candidate: ${candidate}`);
  }
  const heldForCert = (kindTally.CERT_COLLISION ?? 0) + (kindTally.CERT_MISMATCH ?? 0);
  if (heldForCert) {
    console.log(`\n  ${heldForCert} row(s) were held back only over the cert number.`);
    console.log(`  Review them, then re-run with --insert-cert-collisions to insert them anyway.`);
  }

  console.log("\n" + "-".repeat(78));
  console.log(`CONFLICTS — ${plan.conflicts.length} field(s) differ where BOTH sides are populated (skipped, never overwritten)`);
  console.log("-".repeat(78));
  const conflictTally: Record<string, number> = {};
  for (const c of plan.conflicts) conflictTally[c.column] = (conflictTally[c.column] ?? 0) + 1;
  console.log(`  By column: ${Object.entries(conflictTally).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}=${n}`).join(", ") || "(none)"}`);
  const shown = verbose ? plan.conflicts : plan.conflicts.slice(0, 25);
  for (const c of shown) {
    console.log(`  row ${c.rowId} ${c.column}: DB "${c.dbValue}" vs CSV "${c.csvValue}" (CSV line ${c.csvIndex + 2}) — keeping DB`);
  }
  if (!verbose && plan.conflicts.length > shown.length) {
    console.log(`  ... ${plan.conflicts.length - shown.length} more (re-run with --verbose for all)`);
  }

  console.log("\n" + "=".repeat(78));
  console.log("SUMMARY");
  console.log("=".repeat(78));
  console.log(`  CSV rows parsed ................ ${csvRows.length}`);
  console.log(`  Existing legacy_members rows .... ${existing.length}`);
  console.log(`  Rows to UPDATE (blank fills) .... ${plan.updates.length}`);
  console.log(`  Individual fields to fill ....... ${Object.values(columnTally).reduce((a, b) => a + b, 0)}`);
  console.log(`  Rows to INSERT .................. ${plan.inserts.length}`);
  console.log(`  Matched, nothing to add ......... ${plan.noChange}`);
  console.log(`  Ambiguous, skipped .............. ${plan.ambiguous.length}`);
  console.log(`  Conflicting fields, skipped ..... ${plan.conflicts.length}`);
  console.log(`  legacy_members after merge ...... ${existing.length + plan.inserts.length}`);
  console.log(`  Fields overwritten .............. 0  (this script never overwrites)`);

  if (!apply) {
    console.log("\nDRY RUN — nothing was written. Re-run with --apply to perform the merge.");
    return;
  }

  // ── 5. Apply ────────────────────────────────────────────────────────────
  console.log("\nApplying...");
  let updated = 0;
  for (const u of plan.updates) {
    const { error } = await admin.from("legacy_members").update(u.changes).eq("id", u.row.id);
    if (error) { console.error(`Update failed for ${u.row.id}:`, error.message); process.exit(1); }
    updated += 1;
    if (updated % 25 === 0) console.log(`  updated ${updated}/${plan.updates.length}`);
  }
  console.log(`  updated ${updated}/${plan.updates.length}`);

  const records = plan.inserts.map((i) => i.record);
  for (let offset = 0; offset < records.length; offset += 500) {
    const chunk = records.slice(offset, offset + 500);
    const { error } = await admin.from("legacy_members").insert(chunk);
    if (error) { console.error(`Insert failed at ${offset}:`, error.message); process.exit(1); }
    console.log(`  inserted ${Math.min(offset + 500, records.length)}/${records.length}`);
  }
  console.log(`\nMerge complete: ${updated} row(s) enriched, ${records.length} row(s) inserted as batch "${batch}".`);
}

/** True when `value` is the argument of a flag that takes one (e.g. --batch X). */
function isFlagValue(args: string[], value: string): boolean {
  const i = args.indexOf(value);
  return i > 0 && args[i - 1] === "--batch";
}

void main();
