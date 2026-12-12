import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import {
  openToken,
  sealToken,
  tokenEncryptionAvailable,
  tokenFingerprint,
  TokenKeyError,
} from "@/lib/content/crypto";

const ENV = "CONTENT_TOKEN_ENCRYPTION_KEY";
const KEY_B64 = randomBytes(32).toString("base64");
const OTHER_KEY_B64 = randomBytes(32).toString("base64");
const TOKEN = "EAAG_fake_page_access_token_value_for_tests";

let saved: string | undefined;

beforeEach(() => {
  saved = process.env[ENV];
  process.env[ENV] = KEY_B64;
});

afterEach(() => {
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
});

describe("social token sealing", () => {
  it("round-trips a token", () => {
    expect(openToken(sealToken(TOKEN))).toBe(TOKEN);
  });

  it("produces the documented v1 envelope", () => {
    const sealed = sealToken(TOKEN);
    const parts = sealed.split(".");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    // base64url only — safe to put in a column, a URL or a log line.
    for (const part of parts.slice(1)) expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("never stores the plaintext", () => {
    const sealed = sealToken(TOKEN);
    expect(sealed).not.toContain(TOKEN);
    expect(sealed).not.toContain("EAAG_fake");
  });

  it("uses a fresh IV, so the same token seals differently each time", () => {
    const a = sealToken(TOKEN);
    const b = sealToken(TOKEN);
    expect(a).not.toBe(b);
    expect(openToken(a)).toBe(openToken(b));
  });

  it("accepts a hex key as well as base64", () => {
    process.env[ENV] = randomBytes(32).toString("hex");
    expect(openToken(sealToken(TOKEN))).toBe(TOKEN);
  });

  it("refuses to open a tampered blob (GCM auth tag)", () => {
    const [v, iv, tag, ct] = sealToken(TOKEN).split(".");
    // Flip a bit in the decoded bytes, not in the base64 text: the final
    // base64url character can carry bits that decode to nothing, so editing it
    // may leave the ciphertext unchanged and prove nothing.
    const bytes = Buffer.from(ct, "base64url");
    bytes[0] ^= 0x01;
    expect(() =>
      openToken([v, iv, tag, bytes.toString("base64url")].join(".")),
    ).toThrow();
  });

  it("refuses to open a blob with a tampered auth tag", () => {
    const [v, iv, tag, ct] = sealToken(TOKEN).split(".");
    const tagBytes = Buffer.from(tag, "base64url");
    tagBytes[0] ^= 0x01;
    expect(() =>
      openToken([v, iv, tagBytes.toString("base64url"), ct].join(".")),
    ).toThrow();
  });

  it("refuses to open a blob with a tampered IV", () => {
    const [v, iv, tag, ct] = sealToken(TOKEN).split(".");
    const ivBytes = Buffer.from(iv, "base64url");
    ivBytes[0] ^= 0x01;
    expect(() =>
      openToken([v, ivBytes.toString("base64url"), tag, ct].join(".")),
    ).toThrow();
  });

  it("refuses to open under a different key", () => {
    const sealed = sealToken(TOKEN);
    process.env[ENV] = OTHER_KEY_B64;
    expect(() => openToken(sealed)).toThrow();
  });

  it("rejects an unknown envelope version", () => {
    expect(() => openToken("v2.a.b.c")).toThrow(TokenKeyError);
    expect(() => openToken("not-sealed")).toThrow(TokenKeyError);
  });
});

describe("key configuration", () => {
  it("reports availability without throwing", () => {
    expect(tokenEncryptionAvailable()).toBe(true);
    delete process.env[ENV];
    expect(tokenEncryptionAvailable()).toBe(false);
  });

  it("explains itself when the key is missing", () => {
    delete process.env[ENV];
    expect(() => sealToken(TOKEN)).toThrow(TokenKeyError);
    expect(() => sealToken(TOKEN)).toThrow(/CONTENT_TOKEN_ENCRYPTION_KEY is not set/);
  });

  it("rejects a key of the wrong length", () => {
    process.env[ENV] = randomBytes(16).toString("base64");
    expect(() => sealToken(TOKEN)).toThrow(/must decode to 32 bytes/);
  });

  it("refuses to seal an empty token", () => {
    expect(() => sealToken("")).toThrow(TokenKeyError);
  });
});

describe("token fingerprint", () => {
  it("is stable, short and not the token", () => {
    const fp = tokenFingerprint(TOKEN);
    expect(fp).toHaveLength(12);
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(tokenFingerprint(TOKEN)).toBe(fp);
    expect(fp).not.toContain(TOKEN.slice(0, 8));
  });

  it("distinguishes two tokens", () => {
    expect(tokenFingerprint("token-a")).not.toBe(tokenFingerprint("token-b"));
  });

  it("does not need the encryption key", () => {
    delete process.env[ENV];
    expect(() => tokenFingerprint(TOKEN)).not.toThrow();
  });
});
