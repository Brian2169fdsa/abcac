// Stripe metadata limits: at most 50 keys, keys up to 40 characters, values up
// to 500 characters. A request that breaks any of them is rejected outright, so
// a long invoice description (copied into metadata as `product_name`) would
// make the invoice impossible to pay online. This keeps every checkout inside
// the limits without dropping anything the webhook relies on.

export const STRIPE_METADATA_MAX_KEYS = 50;
export const STRIPE_METADATA_MAX_KEY_LENGTH = 40;
export const STRIPE_METADATA_MAX_VALUE_LENGTH = 500;

function clampValue(value: unknown): string {
  const text = String(value ?? "");
  return text.length > STRIPE_METADATA_MAX_VALUE_LENGTH ? `${text.slice(0, STRIPE_METADATA_MAX_VALUE_LENGTH - 1)}…` : text;
}

function usableKey(key: string): boolean {
  return key.length > 0 && key.length <= STRIPE_METADATA_MAX_KEY_LENGTH && !/[[\]]/.test(key);
}

/**
 * Build a metadata object Stripe will accept.
 *
 * `required` is what the server set (ids the webhook reads): every entry is
 * kept, with over-long values shortened. `optional` is informational (for
 * example what the browser sent): entries are added only while there is room,
 * never replace a required key, and an unusable key is dropped.
 */
export function stripeMetadata(
  required: Record<string, unknown>,
  optional: Record<string, unknown> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(required)) {
    if (value == null || !usableKey(key)) continue;
    out[key] = clampValue(value);
  }
  for (const [key, value] of Object.entries(optional)) {
    if (Object.keys(out).length >= STRIPE_METADATA_MAX_KEYS) break;
    if (value == null || !usableKey(key) || key in out) continue;
    out[key] = clampValue(value);
  }
  return out;
}

/** Stripe product names (price_data.product_data.name) are limited to 250 characters and may not be empty. */
export function stripeProductName(value: unknown, fallback = "ABCAC payment"): string {
  const text = String(value ?? "").trim() || fallback;
  return text.length > 250 ? `${text.slice(0, 249)}…` : text;
}
