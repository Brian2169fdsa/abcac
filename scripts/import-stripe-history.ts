/**
 * Backfill ABCAC's PRE-PORTAL Stripe payment history into the portal's payment
 * tables, so Admin -> Finance shows the real history the board paid for.
 *
 * Usage:
 *   # dry run (THE DEFAULT — reads only, writes nothing, prints the plan):
 *   STRIPE_SECRET_KEY=sk_live_... SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx scripts/import-stripe-history.ts [--out report.md]
 *
 *   # actually write:
 *   ... npx tsx scripts/import-stripe-history.ts --apply
 *
 * Flags:
 *   --apply            Perform the inserts. WITHOUT THIS NOTHING IS WRITTEN.
 *   --dry-run          Explicit no-op form of the default.
 *   --include-failed   Also import charges that never succeeded (status=failed).
 *                      Off by default: a declined card is not payment history.
 *   --since YYYY-MM-DD Only charges created on/after this date.
 *   --limit N          Stop after N charges (newest first) — for a smoke test.
 *   --out PATH         Write the plain-English report to PATH as Markdown.
 *   --proxy-credentials  Sandbox only: send placeholder bearer tokens and let an
 *                      outbound credential-injecting proxy substitute the real
 *                      keys. Never use this against a real deployment.
 *
 * ── What it does ──────────────────────────────────────────────────────────────
 * For every historical Stripe charge it creates:
 *   1. a `payment_submissions` row (form_type = 'legacy_stripe_import') holding
 *      the payer identity and the raw Stripe charge in `form_payload`, so no
 *      detail from Stripe is lost and Finance has one place to inspect it; and
 *   2. a `payments` row linked to it, carrying the money.
 *
 * ── Idempotency ───────────────────────────────────────────────────────────────
 * `payments.stripe_event_id` is UNIQUE. Each imported charge gets the synthetic,
 * deterministic id `stripe_history:<charge_id>`. The script pre-loads every such
 * id and skips charges already present; the UNIQUE index is the hard backstop if
 * two runs overlap. Re-running is therefore always safe and never double-counts.
 * The `stripe_history:` prefix also keeps imported rows distinguishable from rows
 * written by the live webhook, which stores real Stripe event ids.
 *
 * ── It never invents a member link ───────────────────────────────────────────
 * `payments.member_id` is set ONLY from a proven identity match (see MATCH TIERS
 * below). A charge whose payer cannot be proven to be a portal member is written
 * with member_id = NULL and tier `unmatched`; staff review it in Finance and
 * link it by hand. A billing NAME that merely looks like a member is reported but
 * NEVER used to link — too many real people share a name.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadEnvConfig } from "@next/env";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import https from "node:https";

loadEnvConfig(process.cwd());

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface StripeCharge {
  id: string;
  object: string;
  amount: number;
  amount_captured: number;
  amount_refunded: number;
  created: number;
  currency: string;
  customer: string | null;
  description: string | null;
  disputed: boolean;
  dispute: unknown;
  failure_code: string | null;
  failure_message: string | null;
  livemode: boolean;
  metadata: Record<string, string>;
  payment_intent: string | null;
  receipt_email: string | null;
  refunded: boolean;
  status: string;
  billing_details?: {
    email?: string | null;
    name?: string | null;
    phone?: string | null;
    address?: Record<string, string | null> | null;
  } | null;
}

interface Profile {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  stripe_customer_id: string | null;
}

interface LegacyMember {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  cert_number: string | null;
  cert_type: string | null;
}

/**
 * MATCH TIERS, strongest first. Only the tiers with `proves === true` may set
 * payments.member_id.
 */
type MatchTier =
  | "stripe_customer_id"
  | "profile_email"
  | "profile_email_gmail_normalized"
  | "profile_email_ambiguous"
  | "legacy_email"
  | "legacy_email_ambiguous"
  | "unmatched";

const TIER_PROVES_MEMBER: Record<MatchTier, boolean> = {
  stripe_customer_id: true,
  profile_email: true,
  profile_email_gmail_normalized: true,
  profile_email_ambiguous: false, // two profiles share the address — a coin flip
  legacy_email: false, // a legacy record is not a portal account
  legacy_email_ambiguous: false,
  unmatched: false,
};

interface PlannedCharge {
  charge: StripeCharge;
  email: string | null;
  payerName: string | null;
  tier: MatchTier;
  memberId: string | null;
  profile: Profile | null;
  legacy: LegacyMember | null;
  nameOnlyHint: string | null;
  slug: string | null;
  slugCandidates: string[];
  productName: string;
  status: "paid" | "refunded" | "failed";
  refundKind: "none" | "partial" | "full";
  eventId: string;
  alreadyImported: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// HTTP (proxy-aware — Node's https module ignores HTTPS_PROXY on its own)
// ─────────────────────────────────────────────────────────────────────────────

async function makeAgent(): Promise<https.Agent | undefined> {
  const proxy =
    process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.ALL_PROXY ?? process.env.all_proxy;
  if (!proxy) return undefined;
  try {
    const { HttpsProxyAgent } = (await import("https-proxy-agent")) as {
      HttpsProxyAgent: new (p: string) => https.Agent;
    };
    return new HttpsProxyAgent(proxy);
  } catch {
    console.warn("! HTTPS_PROXY is set but https-proxy-agent is not installed — going direct.");
    return undefined;
  }
}

let agent: https.Agent | undefined;

function httpRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  return new Promise((res, rej) => {
    const req = https.request(url, { method, headers, agent }, (r) => {
      let chunks = "";
      r.on("data", (c) => (chunks += c));
      r.on("end", () =>
        res({
          status: r.statusCode ?? 0,
          body: chunks,
          headers: Object.fromEntries(
            Object.entries(r.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")]),
          ),
        }),
      );
    });
    req.on("error", rej);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const httpGet = (url: string, headers: Record<string, string>) => httpRequest(url, "GET", headers);

/**
 * A `fetch` built on node:https so it honours the proxy agent. Node's global
 * fetch (undici) ignores HTTPS_PROXY, which would make supabase-js bypass a
 * proxied egress path entirely. Only installed when a proxy agent is in use.
 */
const proxyFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET") ?? "GET";
  const headers: Record<string, string> = {};
  new Headers(init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined)).forEach(
    (v, k) => {
      headers[k] = v;
    },
  );
  const body =
    typeof init?.body === "string" ? init.body : init?.body === undefined || init?.body === null ? undefined : String(init.body);
  if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
  const r = await httpRequest(url, method, headers, body);
  // 204/205/304 must not carry a body.
  const hasBody = ![204, 205, 304].includes(r.status);
  return new Response(hasBody ? r.body : null, { status: r.status, headers: r.headers });
};

// ─────────────────────────────────────────────────────────────────────────────
// Email normalization
// ─────────────────────────────────────────────────────────────────────────────

/** Lowercase + trim. Returns null for anything empty. */
function normEmail(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  return v || null;
}

/**
 * Gmail-equivalent form: strip a `+tag` and, for gmail/googlemail only, the dots
 * in the local part. Those two really are the same mailbox at Google, so this is
 * a provable identity, not a guess. Used only as a SECOND pass and only when it
 * lands on exactly one profile.
 */
function gmailNormalize(email: string | null): string | null {
  if (!email || !email.includes("@")) return email;
  const [localRaw, domain] = email.split("@", 2);
  let local = localRaw.split("+", 1)[0];
  if (domain === "gmail.com" || domain === "googlemail.com") local = local.replaceAll(".", "");
  return local && domain ? `${local}@${domain}` : email;
}

function splitName(full: string | null): { first: string; last: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts[0], last: parts[parts.length - 1] };
}

function money(cents: number, currency = "usd"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}

const isoDay = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 10);

// ─────────────────────────────────────────────────────────────────────────────
// Catalog: amount -> slug, ONLY when the amount identifies one product
// ─────────────────────────────────────────────────────────────────────────────

interface CatalogEntry {
  slug: string;
  name: string;
  cents: number;
}

function loadCatalog(): CatalogEntry[] {
  const path = resolve(process.cwd(), "src/data/products.json");
  const raw = JSON.parse(readFileSync(path, "utf8")) as { products: { slug: string; name: string; price: number }[] };
  return raw.products.map((p) => ({ slug: p.slug, name: p.name, cents: Math.round(p.price * 100) }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Stripe
// ─────────────────────────────────────────────────────────────────────────────

async function fetchAllCharges(bearer: string, limit: number | null): Promise<StripeCharge[]> {
  const out: StripeCharge[] = [];
  let startingAfter: string | null = null;
  for (let page = 1; page <= 200; page++) {
    const qs = new URLSearchParams({ limit: "100" });
    if (startingAfter) qs.set("starting_after", startingAfter);
    const { status, body } = await httpGet(`https://api.stripe.com/v1/charges?${qs}`, {
      Authorization: `Bearer ${bearer}`,
      "Stripe-Version": "2024-06-20",
    });
    if (status === 401 || status === 403) {
      throw new Error(
        `Stripe rejected the credential (HTTP ${status}). The key is invalid or lacks read access to charges — ` +
          `fix the key before re-running. Nothing was read or written.`,
      );
    }
    if (status !== 200) throw new Error(`Stripe GET /v1/charges failed: HTTP ${status} ${body.slice(0, 300)}`);
    const parsed = JSON.parse(body) as { data: StripeCharge[]; has_more: boolean };
    out.push(...parsed.data);
    console.log(`  Stripe page ${page}: ${parsed.data.length} charges (${out.length} so far)`);
    if (limit !== null && out.length >= limit) return out.slice(0, limit);
    if (!parsed.has_more || parsed.data.length === 0) break;
    startingAfter = parsed.data[parsed.data.length - 1].id;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Supabase helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Page through a table so a >1000-row table is never silently truncated. */
async function selectAll<T>(admin: SupabaseClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await admin.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`select ${table} failed: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * The `payments` columns added by migration 057_payment_refunds_disputes.sql.
 * They may be unavailable (see probeSchema), so every write of them is guarded:
 * we degrade loudly rather than crash halfway through a write run.
 */
const OPTIONAL_PAYMENT_COLUMNS = [
  "stripe_charge_id",
  "stripe_payment_intent",
  "amount_refunded_cents",
  "refund_status",
  "refunded_at",
  "refund_reason",
  "failure_code",
  "failure_message",
  "failed_at",
] as const;

interface SchemaProbe {
  /** Columns PostgREST will accept in an INSERT payload — writable. */
  writable: Set<string>;
  /** Columns that exist in Postgres but are absent from PostgREST's schema cache. */
  stale: string[];
  /** Columns that do not exist in the database at all. */
  absent: string[];
}

/**
 * Work out which of migration 057's `payments` columns this importer may write.
 *
 * Two separate things can go wrong, and they need different advice:
 *
 *  - the column does not exist (migration 057 never applied); or
 *  - the column exists in Postgres but PostgREST's cached schema predates it.
 *    Naming such a column in a SELECT still works (the name is passed through to
 *    Postgres), but naming it in an INSERT is rejected with PGRST204, because
 *    PostgREST validates the payload against its cache. A stale cache is also
 *    why `select=*` can come back missing real columns.
 *
 * Either way the column is not writable, so we omit it and say which case it is.
 * A stale cache is fixed without a migration — reload it from the Supabase SQL
 * editor with:  NOTIFY pgrst, 'reload schema';
 */
async function probeSchema(admin: SupabaseClient): Promise<SchemaProbe> {
  const writable = new Set<string>();
  const stale: string[] = [];
  const absent: string[] = [];

  // What PostgREST's schema cache believes `payments` looks like: `select=*` is
  // expanded from the cache, so a real column missing here is a stale entry.
  const { data: wildcard } = await admin.from("payments").select("*").limit(1);
  const cached = new Set<string>(Object.keys((wildcard?.[0] as Record<string, unknown> | undefined) ?? {}));

  for (const col of OPTIONAL_PAYMENT_COLUMNS) {
    const { error } = await admin.from("payments").select(col).limit(1);
    const existsInDb = !error;
    if (!existsInDb) {
      absent.push(col);
    } else if (cached.size > 0 && !cached.has(col)) {
      stale.push(col);
    } else {
      writable.add(col);
    }
  }
  return { writable, stale, absent };
}

// ─────────────────────────────────────────────────────────────────────────────
// Matching
// ─────────────────────────────────────────────────────────────────────────────

function buildPlan(
  charges: StripeCharge[],
  profiles: Profile[],
  legacy: LegacyMember[],
  catalog: CatalogEntry[],
  importedEventIds: Set<string>,
): PlannedCharge[] {
  const profileByEmail = new Map<string, Profile[]>();
  const profileByGmail = new Map<string, Profile[]>();
  const profileByCustomer = new Map<string, Profile>();
  for (const p of profiles) {
    const e = normEmail(p.email);
    if (e) {
      (profileByEmail.get(e) ?? profileByEmail.set(e, []).get(e)!).push(p);
      const g = gmailNormalize(e)!;
      (profileByGmail.get(g) ?? profileByGmail.set(g, []).get(g)!).push(p);
    }
    if (p.stripe_customer_id) profileByCustomer.set(p.stripe_customer_id, p);
  }
  const legacyByEmail = new Map<string, LegacyMember[]>();
  for (const l of legacy) {
    const e = normEmail(l.email);
    if (e) (legacyByEmail.get(e) ?? legacyByEmail.set(e, []).get(e)!).push(l);
  }
  const memberNames = new Set<string>();
  for (const p of profiles) memberNames.add(`${normEmail(p.first_name)}|${normEmail(p.last_name)}`);
  for (const l of legacy) memberNames.add(`${normEmail(l.first_name)}|${normEmail(l.last_name)}`);

  const catalogByCents = new Map<number, CatalogEntry[]>();
  for (const c of catalog) (catalogByCents.get(c.cents) ?? catalogByCents.set(c.cents, []).get(c.cents)!).push(c);

  return charges.map((charge) => {
    const bd = charge.billing_details ?? {};
    const email = normEmail(bd.email) ?? normEmail(charge.receipt_email);
    const payerName = (bd.name ?? "").trim() || null;

    let tier: MatchTier = "unmatched";
    let profile: Profile | null = null;
    let legacyRow: LegacyMember | null = null;

    const byCustomer = charge.customer ? profileByCustomer.get(charge.customer) : undefined;
    const exact = email ? profileByEmail.get(email) : undefined;
    const relaxed = email ? profileByGmail.get(gmailNormalize(email)!) : undefined;
    const legacyHit = email ? legacyByEmail.get(email) : undefined;

    if (byCustomer) {
      tier = "stripe_customer_id";
      profile = byCustomer;
    } else if (exact && exact.length === 1) {
      tier = "profile_email";
      profile = exact[0];
    } else if (exact && exact.length > 1) {
      tier = "profile_email_ambiguous";
    } else if (relaxed && relaxed.length === 1) {
      tier = "profile_email_gmail_normalized";
      profile = relaxed[0];
    } else if (relaxed && relaxed.length > 1) {
      tier = "profile_email_ambiguous";
    } else if (legacyHit && legacyHit.length === 1) {
      tier = "legacy_email";
      legacyRow = legacyHit[0];
    } else if (legacyHit && legacyHit.length > 1) {
      tier = "legacy_email_ambiguous";
      legacyRow = legacyHit[0];
    }

    // Reported for staff, never used to link.
    let nameOnlyHint: string | null = null;
    if (!TIER_PROVES_MEMBER[tier] && payerName) {
      const { first, last } = splitName(payerName);
      if (first && last && memberNames.has(`${first.toLowerCase()}|${last.toLowerCase()}`)) nameOnlyHint = payerName;
    }

    const candidates = catalogByCents.get(charge.amount) ?? [];
    const slug = candidates.length === 1 ? candidates[0].slug : null;
    const productName =
      candidates.length === 1
        ? candidates[0].name
        : `Historical Stripe payment ${money(charge.amount, charge.currency)} (${isoDay(charge.created)})`;

    const refundKind: PlannedCharge["refundKind"] =
      charge.amount_refunded <= 0 ? "none" : charge.refunded || charge.amount_refunded >= charge.amount ? "full" : "partial";
    const status: PlannedCharge["status"] =
      charge.status !== "succeeded" ? "failed" : refundKind === "full" ? "refunded" : "paid";

    return {
      charge,
      email,
      payerName,
      tier,
      memberId: TIER_PROVES_MEMBER[tier] ? (profile?.id ?? null) : null,
      profile,
      legacy: legacyRow,
      nameOnlyHint,
      slug,
      slugCandidates: candidates.map((c) => c.slug),
      productName,
      status,
      refundKind,
      eventId: `stripe_history:${charge.id}`,
      alreadyImported: importedEventIds.has(`stripe_history:${charge.id}`),
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Writing
// ─────────────────────────────────────────────────────────────────────────────

function submissionRow(p: PlannedCharge) {
  const bd = p.charge.billing_details ?? {};
  const { first, last } = splitName(p.payerName);
  return {
    member_id: p.memberId,
    form_type: "legacy_stripe_import",
    linked_record_type: null,
    linked_record_id: null,
    // NOT NULL columns — fall back to an explicit marker, never a guess.
    product_slug: p.slug ?? "unclassified-historical-payment",
    product_name: p.productName,
    payer_first_name: first || "(unknown)",
    payer_last_name: last || "(unknown)",
    payer_email: p.email ?? "(unknown)",
    payer_phone: (bd.phone ?? "").trim() || "(not captured)",
    reference_number: p.charge.id,
    notes:
      `Imported from pre-portal Stripe history. Match tier: ${p.tier}.` +
      (p.memberId ? "" : " NOT LINKED TO A MEMBER — needs staff review.") +
      (p.nameOnlyHint ? ` Billing name "${p.nameOnlyHint}" resembles a member but was not used to link.` : "") +
      (p.slug ? "" : ` Product not identifiable from the amount (candidates: ${p.slugCandidates.join(", ") || "none"}).`),
    form_payload: {
      source: "stripe_history_import",
      stripe_charge_id: p.charge.id,
      stripe_payment_intent: p.charge.payment_intent,
      stripe_customer: p.charge.customer,
      charge_created: new Date(p.charge.created * 1000).toISOString(),
      charge_status: p.charge.status,
      amount: p.charge.amount,
      amount_captured: p.charge.amount_captured,
      amount_refunded: p.charge.amount_refunded,
      refund_kind: p.refundKind,
      failure_code: p.charge.failure_code,
      failure_message: p.charge.failure_message,
      description: p.charge.description,
      billing_details: bd,
      stripe_metadata: p.charge.metadata,
      match: {
        tier: p.tier,
        matched_profile_id: p.profile?.id ?? null,
        matched_legacy_member_id: p.legacy?.id ?? null,
        matched_legacy_cert_number: p.legacy?.cert_number ?? null,
        name_only_hint: p.nameOnlyHint,
        linked: Boolean(p.memberId),
      },
      slug_candidates: p.slugCandidates,
    },
    status: p.status === "refunded" ? "refunded" : p.status === "failed" ? "cancelled" : "paid",
    stripe_session_id: p.charge.id,
    amount_cents: p.charge.amount,
    currency: p.charge.currency,
    paid_at: p.status === "paid" || p.status === "refunded" ? new Date(p.charge.created * 1000).toISOString() : null,
  };
}

function paymentRow(p: PlannedCharge, submissionId: string | null, columns: Set<string>) {
  const row: Record<string, unknown> = {
    member_id: p.memberId,
    payment_submission_id: submissionId,
    stripe_session_id: p.charge.id,
    stripe_event_id: p.eventId, // UNIQUE — the idempotency key
    slug: p.slug,
    product_name: p.productName,
    amount_cents: p.charge.amount,
    currency: p.charge.currency,
    mode: "payment",
    credential_level: null,
    exam_mode: null,
    status: p.status,
  };
  if (columns.has("stripe_charge_id")) row.stripe_charge_id = p.charge.id;
  if (columns.has("stripe_payment_intent")) row.stripe_payment_intent = p.charge.payment_intent;
  if (p.charge.amount_refunded > 0) {
    if (columns.has("amount_refunded_cents")) row.amount_refunded_cents = p.charge.amount_refunded;
    if (columns.has("refund_status")) row.refund_status = p.refundKind;
    if (columns.has("refunded_at")) row.refunded_at = new Date(p.charge.created * 1000).toISOString();
  }
  if (p.status === "failed") {
    if (columns.has("failure_code")) row.failure_code = p.charge.failure_code;
    if (columns.has("failure_message")) row.failure_message = p.charge.failure_message;
    if (columns.has("failed_at")) row.failed_at = new Date(p.charge.created * 1000).toISOString();
  }
  return row;
}

async function applyImport(admin: SupabaseClient, plan: PlannedCharge[], columns: Set<string>) {
  let imported = 0;
  let skipped = 0;
  let failed = 0;
  for (const p of plan) {
    if (p.alreadyImported) {
      skipped++;
      continue;
    }
    // The submission carries the payer identity; insert it first so the payment
    // can point at it. A submission orphaned by a later failure is harmless —
    // it holds no money and is visible to staff.
    let submissionId: string | null = null;
    const { data: sub, error: subError } = await admin
      .from("payment_submissions")
      .insert(submissionRow(p))
      .select("id")
      .single();
    if (subError) {
      console.error(`  ! ${p.charge.id}: payment_submissions insert failed — ${subError.message}`);
    } else {
      submissionId = (sub as { id: string }).id;
    }

    const { error } = await admin.from("payments").insert(paymentRow(p, submissionId, columns));
    if (!error) {
      imported++;
      continue;
    }
    const code = (error as { code?: string }).code;
    if (code === "23505" || /duplicate key|unique/i.test(error.message ?? "")) {
      console.log(`  = ${p.charge.id}: already imported (UNIQUE stripe_event_id) — skipped`);
      skipped++;
    } else {
      console.error(`  ! ${p.charge.id}: payments insert failed — ${error.message}`);
      failed++;
    }
  }
  return { imported, skipped, failed };
}

// ─────────────────────────────────────────────────────────────────────────────
// Report
// ─────────────────────────────────────────────────────────────────────────────

function buildReport(
  plan: PlannedCharge[],
  allCharges: StripeCharge[],
  profiles: Profile[],
  legacy: LegacyMember[],
  probe: SchemaProbe,
  opts: { apply: boolean; includeFailed: boolean; since: string | null; paymentEventsReachable: boolean },
): string {
  const L: string[] = [];
  const sum = (rows: PlannedCharge[]) => rows.reduce((t, p) => t + p.charge.amount, 0);
  const count = (t: MatchTier) => plan.filter((p) => p.tier === t).length;
  const tiers = Array.from(new Set(plan.map((p) => p.tier))).sort((a, b) => count(b) - count(a));
  const toImport = plan.filter((p) => !p.alreadyImported);
  const linked = toImport.filter((p) => p.memberId);
  const unlinked = toImport.filter((p) => !p.memberId);
  const times = allCharges.map((c) => c.created);

  L.push("# ABCAC — pre-portal Stripe history: import dry run", "");
  L.push(`Generated ${new Date().toISOString()} — **${opts.apply ? "APPLY" : "DRY RUN (nothing written)"}**`, "");

  L.push("## Plain English", "");
  L.push(
    `The live Stripe account holds **${allCharges.length} charges** running from **${isoDay(Math.min(...times))}** to ` +
      `**${isoDay(Math.max(...times))}**. Of those, **${allCharges.filter((c) => c.status === "succeeded").length} succeeded** and ` +
      `**${allCharges.filter((c) => c.status !== "succeeded").length} never went through**. This run would bring ` +
      `**${toImport.length} charges** into the portal, worth **${money(sum(toImport))}** gross.`,
  );
  L.push("");
  L.push(
    `Of those, **${linked.length}** can be tied to a real portal member with proof (an email that matches exactly one ` +
      `\`profiles\` row, or a Stripe customer id already stored on a profile) — **${money(sum(linked))}**. The other ` +
      `**${unlinked.length}** (**${money(sum(unlinked))}**) carry a payer email that matches nothing we can stand behind, so they ` +
      `are written with **no member link** and flagged for staff to assign by hand. The script never guesses: a billing name ` +
      `that merely looks like a member's is reported, not used.`,
  );
  L.push("");
  L.push(
    `The historical charges came through the old Snipcart storefront, so they carry **no ABCAC metadata at all** — no member ` +
      `email key, no certificate number, no product slug. The only identity on them is the card's billing email and name. ` +
      `That is the ceiling on how well this can ever be matched automatically.`,
  );
  L.push("");

  L.push("## 1. What Stripe actually holds", "");
  L.push("| Measure | Value |", "| --- | --- |");
  L.push(`| Charges (all statuses) | ${allCharges.length} |`);
  L.push(`| Succeeded | ${allCharges.filter((c) => c.status === "succeeded").length} |`);
  L.push(`| Failed / never captured | ${allCharges.filter((c) => c.status !== "succeeded").length} |`);
  L.push(`| Date range | ${isoDay(Math.min(...times))} → ${isoDay(Math.max(...times))} |`);
  L.push(`| Currencies | ${Array.from(new Set(allCharges.map((c) => c.currency))).join(", ")} |`);
  L.push(`| Live mode | ${Array.from(new Set(allCharges.map((c) => c.livemode))).join(", ")} |`);
  L.push(
    `| Gross succeeded volume | ${money(allCharges.filter((c) => c.status === "succeeded").reduce((t, c) => t + c.amount, 0))} |`,
  );
  L.push(`| Refunded | ${money(allCharges.reduce((t, c) => t + c.amount_refunded, 0))} |`);
  L.push(`| Charges with any refund | ${allCharges.filter((c) => c.amount_refunded > 0).length} |`);
  L.push(`| Disputed charges | ${allCharges.filter((c) => c.disputed || c.dispute).length} |`);
  L.push(`| Charges with a Stripe customer attached | ${allCharges.filter((c) => c.customer).length} |`);
  L.push(`| Distinct Stripe customers on charges | ${new Set(allCharges.filter((c) => c.customer).map((c) => c.customer)).size} |`);
  L.push(
    `| Distinct payer emails | ${new Set(allCharges.map((c) => normEmail(c.billing_details?.email)).filter(Boolean)).size} |`,
  );
  L.push("");
  const metaKeys = new Map<string, number>();
  for (const c of allCharges) for (const k of Object.keys(c.metadata ?? {})) metaKeys.set(k, (metaKeys.get(k) ?? 0) + 1);
  L.push("### Charge metadata keys found", "");
  if (metaKeys.size === 0) L.push("_No metadata on any charge._");
  else for (const [k, n] of Array.from(metaKeys).sort((a, b) => b[1] - a[1])) L.push(`- \`${k}\` — on ${n} charges`);
  L.push("");
  L.push(
    "**None of these identify an ABCAC member or product.** They are Snipcart / native-ecommerce plumbing ids, " +
      "so metadata cannot be used for matching.",
  );
  L.push("");

  L.push("## 2. How reliably a charge can be matched to a member", "");
  L.push(`Reference data read: **${profiles.length} profiles** (${profiles.filter((p) => normEmail(p.email)).length} with an email, `);
  L.push(
    `${profiles.filter((p) => p.stripe_customer_id).length} with a \`stripe_customer_id\`), ` +
      `**${legacy.length} legacy_members** (${legacy.filter((l) => normEmail(l.email)).length} with an email).`,
  );
  L.push("");
  L.push("| Match tier | Charges | Share | Gross | Links a member? |", "| --- | --- | --- | --- | --- |");
  for (const t of tiers) {
    const rows = plan.filter((p) => p.tier === t);
    L.push(
      `| \`${t}\` | ${rows.length} | ${((rows.length / plan.length) * 100).toFixed(1)}% | ${money(sum(rows))} | ${
        TIER_PROVES_MEMBER[t] ? "yes" : "**no — staff review**"
      } |`,
    );
  }
  L.push("");
  const hints = plan.filter((p) => p.nameOnlyHint);
  L.push(
    `Unlinked charges whose billing **name alone** resembles a member: **${hints.length}**. These are listed below for staff ` +
      `but are deliberately **not** linked — a shared name is not proof.`,
  );
  L.push("");

  L.push("## 3. What the import would write", "");
  L.push(`- Charges considered: **${plan.length}**${opts.includeFailed ? " (failed charges included)" : " (succeeded only)"}`);
  if (opts.since) L.push(`- Filtered to charges on/after **${opts.since}**`);
  L.push(`- Already imported (skipped): **${plan.filter((p) => p.alreadyImported).length}**`);
  L.push(`- New \`payments\` rows: **${toImport.length}** (${money(sum(toImport))} gross)`);
  L.push(`- New \`payment_submissions\` rows: **${toImport.length}** (one per charge, holding payer identity + raw charge)`);
  L.push(`- With \`member_id\` set: **${linked.length}** · left NULL for review: **${unlinked.length}**`);
  L.push(`- Status \`paid\`: **${toImport.filter((p) => p.status === "paid").length}** · \`refunded\`: **${toImport.filter((p) => p.status === "refunded").length}** · \`failed\`: **${toImport.filter((p) => p.status === "failed").length}**`);
  L.push(
    `- Product slug resolved from amount: **${toImport.filter((p) => p.slug).length}** · left NULL (amount ambiguous or ` +
      `unknown): **${toImport.filter((p) => !p.slug).length}**`,
  );
  L.push(
    `- Refunds carried over: **${toImport.filter((p) => p.refundKind === "full").length}** full (status \`refunded\`) · ` +
      `**${toImport.filter((p) => p.refundKind === "partial").length}** partial (status stays \`paid\`, tracked by ` +
      `\`amount_refunded_cents\` + \`refund_status = 'partial'\`, exactly as migration 057 intends, so revenue ` +
      `reporting never silently loses them)`,
  );
  L.push("");
  const unwritable = [...probe.stale, ...probe.absent];
  if (unwritable.length || !opts.paymentEventsReachable) {
    L.push("### Schema / API blockers", "");
    if (probe.absent.length) {
      L.push(
        `These \`payments\` columns from migration **057_payment_refunds_disputes.sql** do **not exist** in the ` +
          `database: ${probe.absent.map((m) => `\`${m}\``).join(", ")}. Apply migration 057.`,
        "",
      );
    }
    if (probe.stale.length) {
      L.push(
        `These \`payments\` columns **exist in Postgres but are missing from PostgREST's schema cache**: ` +
          `${probe.stale.map((m) => `\`${m}\``).join(", ")}. A \`SELECT\` that names them works, but an \`INSERT\` ` +
          `that names them is rejected (PGRST204), and \`select=*\` silently returns the table without them — which is ` +
          `why the live \`payments\` table *looks* like it predates migration 057 when it does not.`,
        "",
        "**Fix without a migration** — run this once in the Supabase SQL editor, then re-run this script:",
        "",
        "```sql",
        "NOTIFY pgrst, 'reload schema';",
        "```",
        "",
      );
    }
    if (!opts.paymentEventsReachable) {
      L.push(
        "`public.payment_events` (also from migration 057) is **not reachable over the REST API** — the same stale " +
          "cache. This importer does not write to it, so it does not block the backfill, but the live Stripe webhook's " +
          "refund / dispute / failure handlers write there, so they are silently degraded right now too.",
        "",
      );
    }
    L.push(
      `Until the above is resolved, this import omits those columns. The Stripe charge id is still recorded in ` +
        `\`payments.stripe_session_id\` and \`payment_submissions.reference_number\`, and the full raw charge in ` +
        `\`payment_submissions.form_payload\`, so **no Stripe data is lost** — but refund amounts would not land in ` +
        `their reporting columns.`,
      "",
    );
    const partials = toImport.filter((p) => p.refundKind === "partial");
    if (partials.length && !probe.writable.has("amount_refunded_cents")) {
      L.push(`Partial refunds affected (**${partials.length}**) — they would import as plain \`paid\`:`, "");
      for (const p of partials)
        L.push(
          `- \`${p.charge.id}\` ${isoDay(p.charge.created)} ${money(p.charge.amount)} charged, ` +
            `${money(p.charge.amount_refunded)} refunded`,
        );
      L.push("");
    }
  } else {
    L.push("All migration-057 columns are present and writable; refund state will be recorded in full.", "");
  }

  L.push("## 4. Amounts that could not be identified as a product", "");
  const byAmount = new Map<number, PlannedCharge[]>();
  for (const p of toImport) (byAmount.get(p.charge.amount) ?? byAmount.set(p.charge.amount, []).get(p.charge.amount)!).push(p);
  L.push("| Amount | Charges | Catalog match |", "| --- | --- | --- |");
  for (const [amt, rows] of Array.from(byAmount).sort((a, b) => b[1].length - a[1].length)) {
    const c = rows[0].slugCandidates;
    const verdict =
      c.length === 1
        ? `\`${c[0]}\``
        : c.length > 1
          ? `**ambiguous** — ${c.map((s: string) => `\`${s}\``).join(", ")}`
          : "**no catalog product at this price**";
    L.push(`| ${money(amt)} | ${rows.length} | ${verdict} |`);
  }
  L.push("");

  if (unlinked.length) {
    L.push(`## 5. Unlinked charges needing staff review (${unlinked.length})`, "");
    L.push("| Charge | Date | Amount | Status | Payer email | Payer name | Tier | Name-only hint |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const p of unlinked.sort((a, b) => b.charge.created - a.charge.created)) {
      L.push(
        `| \`${p.charge.id}\` | ${isoDay(p.charge.created)} | ${money(p.charge.amount)} | ${p.status} | ${p.email ?? "—"} | ` +
          `${p.payerName ?? "—"} | \`${p.tier}\` | ${p.nameOnlyHint ? `⚠ ${p.nameOnlyHint}` : "—"} |`,
      );
    }
    L.push("");
  }

  if (linked.length) {
    L.push(`## 6. Charges that would be linked to a member (${linked.length})`, "");
    L.push("| Charge | Date | Amount | Status | Payer email | Member | Tier |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const p of linked.sort((a, b) => b.charge.created - a.charge.created)) {
      L.push(
        `| \`${p.charge.id}\` | ${isoDay(p.charge.created)} | ${money(p.charge.amount)} | ${p.status} | ${p.email ?? "—"} | ` +
          `${p.profile?.first_name ?? ""} ${p.profile?.last_name ?? ""} (\`${p.memberId}\`) | \`${p.tier}\` |`,
      );
    }
    L.push("");
  }

  L.push("## Re-running", "");
  L.push(
    "Each imported charge is stamped `payments.stripe_event_id = \"stripe_history:<charge_id>\"`. That column is UNIQUE, " +
      "and the script pre-loads every such id and skips it. Re-running — in dry run or with `--apply` — therefore never " +
      "double-counts, and a run interrupted halfway can simply be repeated.",
  );
  L.push("");
  return L.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const includeFailed = args.includes("--include-failed");
  const proxyCreds = args.includes("--proxy-credentials");
  const flagValue = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? (args[i + 1] ?? null) : null;
  };
  const out = flagValue("--out");
  const since = flagValue("--since");
  const limitRaw = flagValue("--limit");
  const limit = limitRaw ? Number(limitRaw) : null;
  if (limit !== null && (!Number.isFinite(limit) || limit <= 0)) {
    console.error("--limit must be a positive number.");
    process.exit(1);
  }
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    console.error("--since must be YYYY-MM-DD.");
    process.exit(1);
  }

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const stripeKey = process.env.STRIPE_SECRET_KEY;

  // `--proxy-credentials` is a sandbox affordance: a credential-injecting egress
  // proxy swaps these placeholders for the real secrets. Outside such a sandbox
  // the real keys are required.
  const stripeBearer = stripeKey ?? (proxyCreds ? "proxy-injected" : null);
  const supabaseKey = serviceKey ?? (proxyCreds ? (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? null) : null);
  const supabaseAuth = serviceKey ?? (proxyCreds ? "proxy-injected" : null);

  if (!stripeBearer) {
    console.error("STRIPE_SECRET_KEY is required (or pass --proxy-credentials in a credential-injecting sandbox).");
    process.exit(1);
  }
  if (!url || !supabaseKey || !supabaseAuth) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (or --proxy-credentials with the anon key set).");
    process.exit(1);
  }

  agent = await makeAgent();

  console.log(apply ? "MODE: APPLY — rows WILL be written." : "MODE: DRY RUN (default) — nothing will be written.");
  if (proxyCreds) console.log("Using placeholder bearer tokens; an egress proxy is expected to inject the real keys.");

  console.log("\nReading Stripe charges…");
  let charges = await fetchAllCharges(stripeBearer, limit);
  console.log(`  ${charges.length} charges read.`);
  const allCharges = charges;

  if (since) {
    const cutoff = Date.parse(`${since}T00:00:00Z`) / 1000;
    charges = charges.filter((c) => c.created >= cutoff);
    console.log(`  ${charges.length} on/after ${since}.`);
  }
  if (!includeFailed) {
    const before = charges.length;
    charges = charges.filter((c) => c.status === "succeeded");
    console.log(`  ${charges.length} succeeded (${before - charges.length} failed charges excluded; --include-failed to keep them).`);
  }

  const admin = createClient(url, supabaseKey, {
    auth: { persistSession: false },
    global: {
      headers: { Authorization: `Bearer ${supabaseAuth}`, apikey: supabaseKey },
      ...(agent ? { fetch: proxyFetch } : {}),
    },
  });

  console.log("\nReading portal reference data…");
  const profiles = await selectAll<Profile>(admin, "profiles", "id,email,first_name,last_name,stripe_customer_id");
  const legacy = await selectAll<LegacyMember>(admin, "legacy_members", "id,email,first_name,last_name,cert_number,cert_type");
  const existing = await selectAll<{ stripe_event_id: string | null }>(admin, "payments", "stripe_event_id");
  const importedEventIds = new Set(
    existing.map((r) => r.stripe_event_id).filter((v): v is string => Boolean(v && v.startsWith("stripe_history:"))),
  );
  console.log(
    `  ${profiles.length} profiles, ${legacy.length} legacy_members, ${existing.length} existing payments ` +
      `(${importedEventIds.size} already from this importer).`,
  );

  const probe = await probeSchema(admin);
  if (probe.absent.length) console.warn(`! payments has no such columns (apply migration 057): ${probe.absent.join(", ")}`);
  if (probe.stale.length) {
    console.warn(`! payments columns exist but are missing from PostgREST's schema cache: ${probe.stale.join(", ")}`);
    console.warn("  They cannot be written until the cache is reloaded:  NOTIFY pgrst, 'reload schema';");
  }
  // Informational: the live webhook writes refund/dispute events here.
  const { error: eventsError } = await admin.from("payment_events").select("id").limit(1);
  const paymentEventsReachable = !eventsError;
  if (!paymentEventsReachable) console.warn(`! payment_events is not reachable over the REST API: ${eventsError?.message}`);

  const catalog = loadCatalog();
  const plan = buildPlan(charges, profiles, legacy, catalog, importedEventIds);

  const toImport = plan.filter((p) => !p.alreadyImported);
  const linked = toImport.filter((p) => p.memberId);
  console.log("\n── Plan ─────────────────────────────────────────────");
  const tierCounts = new Map<MatchTier, number>();
  for (const p of plan) tierCounts.set(p.tier, (tierCounts.get(p.tier) ?? 0) + 1);
  for (const [t, n] of Array.from(tierCounts).sort((a, b) => b[1] - a[1]))
    console.log(`  ${t.padEnd(32)} ${String(n).padStart(4)}  ${TIER_PROVES_MEMBER[t] ? "linked" : "UNLINKED (staff review)"}`);
  console.log(`  ${"".padEnd(32)} ----`);
  console.log(`  already imported (skip)          ${String(plan.length - toImport.length).padStart(4)}`);
  console.log(`  would insert                     ${String(toImport.length).padStart(4)}  ${money(toImport.reduce((t, p) => t + p.charge.amount, 0))}`);
  console.log(`    with member_id                 ${String(linked.length).padStart(4)}`);
  console.log(`    unlinked for staff review      ${String(toImport.length - linked.length).padStart(4)}`);

  const report = buildReport(plan, allCharges, profiles, legacy, probe, {
    apply,
    includeFailed,
    since,
    paymentEventsReachable,
  });
  if (out) {
    writeFileSync(out, report, "utf8");
    console.log(`\nReport written to ${out}`);
  }

  if (!apply) {
    console.log("\nDRY RUN — nothing was written. Re-run with --apply to import.");
    if (!out) console.log("(Pass --out report.md to save the full per-charge report.)");
    return;
  }

  console.log("\nApplying…");
  const result = await applyImport(admin, plan, probe.writable);
  console.log(`\nDone. imported=${result.imported} skipped=${result.skipped} failed=${result.failed}`);
  if (result.failed) process.exitCode = 1;
}

void main().catch((err) => {
  console.error(`\nFATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
