import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SecretsUnavailableError, parseSecretsKey, providerKeyPlace, secretsBox } from "./box.js";

const SECRET = randomBytes(32).toString("base64");
const OTHER = randomBytes(32).toString("base64");
const KEY = "sk-ant-api03-very-secret-test-key";
const place = providerKeyPlace("p1");

describe("parseSecretsKey", () => {
  it("takes 32 bytes of base64 (with or without padding, url-safe too) and nothing else", () => {
    expect(parseSecretsKey(SECRET).state).toBe("ok");
    expect(parseSecretsKey(` ${SECRET}\n`).state).toBe("ok");
    expect(parseSecretsKey(randomBytes(32).toString("base64url")).state).toBe("ok");
    expect(parseSecretsKey(undefined).state).toBe("missing");
    expect(parseSecretsKey("  ").state).toBe("missing");
    expect(parseSecretsKey(randomBytes(16).toString("base64")).state).toBe("invalid");
    expect(parseSecretsKey("correct horse battery staple").state).toBe("invalid");
  });
});

describe("secretsBox", () => {
  it("round-trips a key, with a marker and without the key in the stored form", () => {
    const box = secretsBox(SECRET);
    const stored = box.seal(KEY, place);
    expect(stored).toMatch(/^enc1:[0-9a-f]{8}:[\w-]+:[\w-]+$/);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain(SECRET);
    expect(box.open(stored, place)).toEqual({ ok: true, value: KEY });
    // A fresh nonce every time.
    expect(box.seal(KEY, place)).not.toBe(stored);
  });

  it("does not open a value moved to another row", () => {
    const box = secretsBox(SECRET);
    expect(box.open(box.seal(KEY, place), providerKeyPlace("p2"))).toEqual({ ok: false, why: "damaged" });
  });

  it("tells another secret apart from damage and from no secret", () => {
    const stored = secretsBox(SECRET).seal(KEY, place);
    expect(secretsBox(OTHER).open(stored, place)).toEqual({ ok: false, why: "other-secret" });
    expect(secretsBox(undefined).open(stored, place)).toEqual({ ok: false, why: "no-secret" });
    expect(secretsBox("short").open(stored, place)).toEqual({ ok: false, why: "no-secret" });
    expect(secretsBox(SECRET).open(`${stored.slice(0, -4)}AAAA`, place)).toEqual({ ok: false, why: "damaged" });
    expect(secretsBox(SECRET).open(KEY, place)).toEqual({ ok: false, why: "damaged" });
  });

  it("refuses to seal without a valid secret, and the error carries neither key nor secret", () => {
    for (const raw of [undefined, "", "not-base64-32-bytes"]) {
      const box = secretsBox(raw);
      expect(box.state).not.toBe("ok");
      let thrown: unknown;
      try {
        box.seal(KEY, place);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(SecretsUnavailableError);
      expect(String((thrown as Error).message)).not.toContain(KEY);
      expect(String((thrown as Error).message)).toMatch(/SECRETS_KEY/);
    }
  });
});
