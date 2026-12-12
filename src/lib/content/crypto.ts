// ABCAC — at-rest encryption for social access tokens. SERVER ONLY.
//
// Facebook Page and LinkedIn organisation tokens are long-lived credentials
// that can post in ABCAC's name, so they are never stored in plaintext. This
// project installs no pgcrypto or pgsodium, so sealing happens in the
// application layer and the database only ever holds ciphertext — which also
// means a database dump, a read-replica or an over-broad admin query leaks
// nothing usable.
//
// AES-256-GCM: authenticated, so a tampered blob fails to open rather than
// decrypting to garbage. A random 12-byte IV per seal, as GCM requires.
//
// The key lives in CONTENT_TOKEN_ENCRYPTION_KEY and is never sent to the
// browser. Generate one with:
//     node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// Rotating it makes existing sealed tokens unopenable — staff must reconnect
// the accounts, which is the intended, visible failure mode.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const ENV_VAR = "CONTENT_TOKEN_ENCRYPTION_KEY";

/** Raised when the key is absent or malformed, so callers can report it cleanly. */
export class TokenKeyError extends Error {}

/**
 * The 32-byte key, accepted as base64 or hex. Read on every call rather than at
 * module load so an unconfigured deployment fails at the point of use with a
 * clear message instead of crashing the whole server bundle on import.
 */
function loadKey(): Buffer {
  const raw = process.env[ENV_VAR];
  if (!raw) {
    throw new TokenKeyError(
      `${ENV_VAR} is not set. Social publishing needs a 32-byte key; generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }

  const trimmed = raw.trim();
  const decoded = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");

  if (decoded.length !== KEY_BYTES) {
    throw new TokenKeyError(
      `${ENV_VAR} must decode to ${KEY_BYTES} bytes (got ${decoded.length}).`,
    );
  }
  return decoded;
}

/** True when a usable key is configured. Lets the UI say "not configured". */
export function tokenEncryptionAvailable(): boolean {
  try {
    loadKey();
    return true;
  } catch {
    return false;
  }
}

/**
 * Seal a token for storage. Returns "v1.<iv>.<tag>.<ciphertext>", all base64url,
 * so the format carries its own version for a future key/cipher migration.
 */
export function sealToken(plaintext: string): string {
  if (!plaintext) throw new TokenKeyError("Refusing to seal an empty token.");
  const key = loadKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/** Open a sealed token. Throws if the key is wrong or the blob was tampered with. */
export function openToken(sealed: string): string {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new TokenKeyError("Sealed token is not in the expected v1 format.");
  }
  const [, ivPart, tagPart, cipherPart] = parts;
  const key = loadKey();
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivPart, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(cipherPart, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * A short, non-secret digest so staff can tell two connections apart in the
 * admin UI without the UI ever receiving a token. Twelve hex characters of
 * SHA-256 — not reversible, and far too short to help a brute-force.
 */
export function tokenFingerprint(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex").slice(0, 12);
}
