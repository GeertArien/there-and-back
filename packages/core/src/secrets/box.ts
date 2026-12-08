/**
 * Secrets at rest: the AI provider keys saved in Settings → AI are encrypted
 * with a secret that lives outside the database, in the `SECRETS_KEY`
 * environment variable (32 random bytes in base64). Ported from
 * clock-compass (packages/core/src/secrets/box.ts), without its ChatGPT
 * sign-in and without "stored before encryption" (this app never stored a
 * key in clear text).
 *
 * A stored value is `enc1:<key id>:<nonce>:<ciphertext and tag>`, each part
 * base64url:
 * - AES-256-GCM from Node's `crypto`, a fresh 12-byte nonce for every write;
 * - the key id (8 hex characters, an HMAC of a fixed label) names the secret
 *   without revealing it, so "written with another secret" is told apart
 *   from "damaged";
 * - bound to its place (table, field and row) as associated data, so a value
 *   copied into another row does not open.
 *
 * Without a valid secret nothing that would store a key is accepted (`seal`
 * throws); providers without a key keep working. A wrong or changed secret
 * changes nothing: the stored value stays as it is and reads as "encrypted
 * with another secret".
 *
 * Nothing here logs, and no error carries a value or the secret.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/** Whether the server has a usable secret. */
export type SecretsKeyState = "ok" | "missing" | "invalid";

/** Why a stored value cannot be used as a key. */
export type Unreadable =
  /** Encrypted with another SECRETS_KEY (a changed or wrong secret). */
  | "other-secret"
  /** Has no marker this version knows, or does not open with this secret. */
  | "damaged"
  /** Encrypted, but this server has no valid SECRETS_KEY to open it. */
  | "no-secret";

export type Opened = { ok: true; value: string } | { ok: false; why: Unreadable };

const MARKER = "enc1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Thrown by `seal` when the server has no valid secret: the write is refused. */
export class SecretsUnavailableError extends Error {
  constructor(readonly state: Exclude<SecretsKeyState, "ok">) {
    super(
      state === "missing"
        ? "Keys cannot be saved: this server has no SECRETS_KEY. Set it (see the README) and restart. Providers without a key can still be saved."
        : "Keys cannot be saved: this server's SECRETS_KEY is not 32 bytes in base64, so it is not used. Correct it (see the README) and restart. Providers without a key can still be saved.",
    );
    this.name = "SecretsUnavailableError";
  }
}

export interface SecretsBox {
  readonly state: SecretsKeyState;
  /** The stored form of `value` at `place`; throws SecretsUnavailableError without a valid secret. */
  seal(value: string, place: string): string;
  /** The value back from its stored form at `place`. */
  open(stored: string, place: string): Opened;
}

/** Where a provider's key is stored (part of what it is bound to). */
export const providerKeyPlace = (providerId: string): string => `AiProviderConfig.apiKey/${providerId}`;
/** Where a tool server's bearer key is stored (decision 53). */
export const toolServerKeyPlace = (serverId: string): string => `McpServerConfig.apiKey/${serverId}`;

const b64u = (buf: Buffer) => buf.toString("base64url");
const label = (key: Buffer, what: string) => createHmac("sha256", key).update(`there-and-back/${what}`).digest();

/** The secret's 32 bytes, or why there are none. Never logs or returns the text. */
export function parseSecretsKey(raw: string | undefined): { state: "ok"; bytes: Buffer } | { state: "missing" | "invalid" } {
  const text = raw?.trim() ?? "";
  if (!text) return { state: "missing" };
  // 32 bytes are 43 base64 characters and one "=" (or 43 without it, url-safe).
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) return { state: "invalid" };
  const bytes = Buffer.from(text, "base64");
  return bytes.length === 32 ? { state: "ok", bytes } : { state: "invalid" };
}

/** The box for a server's `SECRETS_KEY` (raw, as the environment has it). */
export function secretsBox(raw: string | undefined): SecretsBox {
  const parsed = parseSecretsKey(raw);
  // The encryption key is derived from the secret rather than the secret
  // itself, so the key id (derived with another label) reveals nothing.
  const key = parsed.state === "ok" ? label(parsed.bytes, "secrets/encryption/v1") : null;
  const keyId = parsed.state === "ok" ? label(parsed.bytes, "secrets/key-id/v1").toString("hex").slice(0, 8) : null;

  return {
    state: parsed.state,

    seal(value, place) {
      if (!key || !keyId) throw new SecretsUnavailableError(parsed.state as "missing" | "invalid");
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(place, "utf8"));
      const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
      return `${MARKER}:${keyId}:${b64u(nonce)}:${b64u(sealed)}`;
    },

    open(stored, place) {
      if (!stored.startsWith(`${MARKER}:`)) return { ok: false, why: "damaged" };
      if (!key || !keyId) return { ok: false, why: "no-secret" };
      const parts = stored.split(":");
      if (parts.length !== 4) return { ok: false, why: "damaged" };
      const [, id, nonceText, sealedText] = parts as [string, string, string, string];
      if (id !== keyId) return { ok: false, why: "other-secret" };
      try {
        const nonce = Buffer.from(nonceText, "base64url");
        const sealed = Buffer.from(sealedText, "base64url");
        if (nonce.length !== NONCE_BYTES || sealed.length < TAG_BYTES) return { ok: false, why: "damaged" };
        const decipher = createDecipheriv("aes-256-gcm", key, nonce);
        decipher.setAAD(Buffer.from(place, "utf8"));
        decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
        const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
        return { ok: true, value: plain.toString("utf8") };
      } catch {
        return { ok: false, why: "damaged" };
      }
    },
  };
}

/** What Settings → AI and the test say about a stored key that cannot be used. */
export const UNREADABLE_KEY: Record<Unreadable, string> = {
  "other-secret": "The saved key was encrypted with another SECRETS_KEY and cannot be used: type it again.",
  damaged: "The saved key cannot be read: type it again.",
  "no-secret": "The saved key cannot be used until the server has a valid SECRETS_KEY.",
};

/** What Settings → AI says about the server's secret; null when it is usable. */
export function secretsNotice(state: SecretsKeyState): string | null {
  if (state === "missing") {
    return "Keys cannot be saved: this server has no SECRETS_KEY. Providers without a key (a local Ollama or LM Studio) still work.";
  }
  if (state === "invalid") {
    return "Keys cannot be saved: this server's SECRETS_KEY is not 32 bytes in base64. Providers without a key (a local Ollama or LM Studio) still work.";
  }
  return null;
}
