import { describe, expect, it } from "vitest";
import { AiProviderError } from "./provider.js";
import { KeySafeProvider, checkAddress, readAiEnv, redact } from "./settings.js";
import type { AiProvider } from "./provider.js";

describe("readAiEnv", () => {
  it("reads nothing by default", () => {
    expect(readAiEnv({})).toEqual({ scripted: false, warning: null });
    expect(readAiEnv({ AI_PROVIDER: " " })).toEqual({ scripted: false, warning: null });
  });

  it("keeps AI_PROVIDER=scripted, the demo for tests, without a warning", () => {
    expect(readAiEnv({ AI_PROVIDER: "scripted" })).toEqual({ scripted: true, warning: null });
    expect(readAiEnv({ AI_PROVIDER: "Scripted" }).scripted).toBe(true);
  });

  it("warns once, by name only, when a removed variable is set", () => {
    const env = { AI_PROVIDER: "anthropic", AI_API_KEY: "sk-ant-secret", AI_MODEL: "claude-opus-5-5" };
    const { scripted, warning } = readAiEnv(env);
    expect(scripted).toBe(false);
    expect(warning).toContain("AI_PROVIDER, AI_API_KEY, AI_MODEL are set but no longer read");
    expect(warning).toContain("Settings → AI");
    expect(warning).not.toContain("sk-ant-secret");
    expect(readAiEnv({ AI_PROVIDER: "scripted", AI_MAX_TOKENS: "100" }).warning).toMatch(/^AI_MAX_TOKENS is set but no longer read/);
  });
});

describe("checkAddress", () => {
  it("takes http(s) and drops trailing slashes", () => {
    expect(checkAddress("https://openrouter.ai/api/v1/", true)).toEqual({ ok: true, address: "https://openrouter.ai/api/v1", warning: null });
    expect(checkAddress("http://localhost:11434/v1", false)).toMatchObject({ ok: true, warning: null });
  });

  it("refuses other schemes, credentials, queries and junk", () => {
    expect(checkAddress("ftp://x", false)).toMatchObject({ ok: false });
    expect(checkAddress("file:///etc/passwd", false)).toMatchObject({ ok: false });
    expect(checkAddress("https://user:pw@x.com/v1", false)).toMatchObject({ ok: false });
    expect(checkAddress("https://x.com/v1?key=1", false)).toMatchObject({ ok: false });
    expect(checkAddress("not a url", false)).toMatchObject({ ok: false });
  });

  it("warns when a key would go over plain http to a public host", () => {
    expect(checkAddress("http://example.com/v1", true)).toMatchObject({ ok: true, warning: expect.stringMatching(/unencrypted/) });
    expect(checkAddress("http://192.168.1.5:1234/v1", true)).toMatchObject({ ok: true, warning: null });
  });
});

describe("keys never leave in an error", () => {
  it("redact takes the key out wherever it is", () => {
    expect(redact("bad key sk-123 (sk-123)", "sk-123")).toBe("bad key [key] ([key])");
  });

  it("KeySafeProvider rethrows a redacted error without a cause", async () => {
    const failing: AiProvider = {
      id: "x",
      // eslint-disable-next-line require-yield
      async *assistantTurn() {
        const err = new Error("Incorrect API key provided: sk-live-123", { cause: { headers: { authorization: "Bearer sk-live-123" } } });
        (err as Error & { status: number }).status = 401;
        throw err;
      },
    };
    const safe = new KeySafeProvider(failing, "sk-live-123");
    let thrown: unknown;
    try {
      for await (const _ of safe.assistantTurn({ system: "", messages: [], tools: [] })) void _;
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AiProviderError);
    expect((thrown as AiProviderError).status).toBe(401);
    expect((thrown as Error).cause).toBeUndefined();
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain("sk-live-123");
  });
});
