// Settings → AI against a real SQLite database: the service rules, keys
// that are write-only and encrypted at rest, and the live snapshot the chat
// reads. Provider calls go to a fake endpoint: no network.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAiSettings, type AiSettings } from "../ai/factory.js";
import type { FetchFn } from "../ai/settings.js";
import { fakeAiEndpoint, type FakeAiEndpointOptions } from "../testing/fake-ai-endpoint.js";
import { createTestDb, type TestDb } from "../testing/test-db.js";
import { AiSettingsError } from "./ai-settings-service.js";

const SECRET = randomBytes(32).toString("base64");
const KEY = "sk-test-WRITE-ONLY-4f9d2c7e1a";
const NEW_KEY = "sk-test-REPLACED-7c1e0b9a33";
const LOCAL = "http://localhost:11434/v1";

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterAll(async () => {
  await db?.cleanup();
});

beforeEach(async () => {
  await db.prisma.aiAssistantSetting.deleteMany();
  await db.prisma.aiProviderConfig.deleteMany();
});

/** Everything a test got back or saw thrown, to search for keys at the end. */
const seen: unknown[] = [];

function settings(options: { secret?: string | undefined; endpoint?: FakeAiEndpointOptions; fetch?: FetchFn; env?: NodeJS.ProcessEnv } = {}) {
  const endpoint = fakeAiEndpoint(options.endpoint);
  const ai: AiSettings = createAiSettings({
    prisma: db.prisma,
    env: { ...(options.env ?? {}), ...("secret" in options ? (options.secret ? { SECRETS_KEY: options.secret } : {}) : { SECRETS_KEY: SECRET }) },
    fetch: options.fetch ?? endpoint.fetch,
  });
  return { ai, s: ai.service, calls: endpoint.calls };
}

async function keep<T>(work: Promise<T>): Promise<T> {
  try {
    const value = await work;
    seen.push(value);
    return value;
  } catch (err) {
    seen.push({ name: (err as Error).name, message: (err as Error).message });
    throw err;
  }
}

async function refused(work: Promise<unknown>): Promise<AiSettingsError> {
  try {
    await keep(work);
  } catch (err) {
    expect(err).toBeInstanceOf(AiSettingsError);
    return err as AiSettingsError;
  }
  throw new Error("expected a refusal");
}

describe("providers", () => {
  it("saves a key encrypted, answers only hasKey, and never returns the key", async () => {
    const { s } = settings();
    const p = await keep(s.addProvider({ name: "Anthropic", kind: "anthropic", apiKey: ` ${KEY} ` }));
    expect(p).toMatchObject({ name: "Anthropic", kind: "anthropic", baseUrl: null, hasKey: true, keyProblem: null });
    expect(Object.keys(p)).not.toContain("apiKey");

    const row = await db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.apiKey).toMatch(/^enc1:/);
    expect(row.apiKey).not.toContain(KEY);

    const view = await keep(s.view());
    expect(view.providers).toHaveLength(1);
    expect(view.secrets).toEqual({ state: "ok", canSaveKeys: true, notice: null });
  });

  it("checks names, kinds, addresses and keys", async () => {
    const { s } = settings();
    await s.addProvider({ name: "Local", kind: "openai-compatible", baseUrl: `${LOCAL}/` });
    expect((await refused(s.addProvider({ name: "local", kind: "openai-compatible", baseUrl: LOCAL }))).code).toBe("conflict");
    expect((await refused(s.addProvider({ name: "A", kind: "gemini" }))).message).toMatch(/anthropic, openai-compatible/);
    expect((await refused(s.addProvider({ name: "A", kind: "anthropic" }))).message).toMatch(/needs its API key/);
    expect((await refused(s.addProvider({ name: "B", kind: "openai-compatible" }))).message).toMatch(/needs its address/);
    expect((await refused(s.addProvider({ name: "B", kind: "openai-compatible", baseUrl: "ftp://x" }))).message).toMatch(/http/);
    expect((await refused(s.addProvider({ name: "B", kind: "openai-compatible", baseUrl: "javascript:alert(1)" }))).code).toBe("invalid_input");
    const badKey = await refused(s.addProvider({ name: "B", kind: "anthropic", apiKey: `${KEY} two` }));
    expect(badKey.message).not.toContain(KEY);
    const local = (await s.view()).providers[0]!;
    expect(local.baseUrl).toBe(LOCAL);
    expect((await refused(s.updateProvider(local.id, { kind: "anthropic" }))).message).toMatch(/kind cannot change/);
    expect((await refused(s.updateProvider("nope", { name: "x" }))).code).toBe("not_found");
  });

  it("keeps the saved key when none is sent, replaces it when one is, and removes it on request", async () => {
    const { s } = settings();
    const p = await s.addProvider({ name: "OpenRouter", kind: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", apiKey: KEY });
    const before = (await db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: p.id } })).apiKey;

    await keep(s.updateProvider(p.id, { name: "OpenRouter (home)" }));
    expect((await db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: p.id } })).apiKey).toBe(before);

    const replaced = await keep(s.updateProvider(p.id, { apiKey: NEW_KEY }));
    expect(replaced.hasKey).toBe(true);
    const after = (await db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: p.id } })).apiKey!;
    expect(after).not.toBe(before);
    expect(after).not.toContain(NEW_KEY);

    const cleared = await keep(s.updateProvider(p.id, { apiKey: null }));
    expect(cleared.hasKey).toBe(false);
    expect((await db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: p.id } })).apiKey).toBeNull();

    const anthropic = await s.addProvider({ name: "Anthropic", kind: "anthropic", apiKey: KEY });
    expect((await refused(s.updateProvider(anthropic.id, { apiKey: null }))).message).toMatch(/needs its API key/);
  });
});

describe("without a usable SECRETS_KEY", () => {
  it("refuses any key, in one sentence, and still saves a provider without one", async () => {
    for (const secret of [undefined, "not-32-bytes"]) {
      await db.prisma.aiProviderConfig.deleteMany();
      const { s } = settings({ secret });
      const err = await refused(s.addProvider({ name: "OpenAI", kind: "openai-compatible", baseUrl: "https://api.openai.com/v1", apiKey: KEY }));
      expect(err.code).toBe("conflict");
      expect(err.message).toMatch(/SECRETS_KEY/);
      expect(await db.prisma.aiProviderConfig.count()).toBe(0);

      const local = await keep(s.addProvider({ name: "Ollama", kind: "openai-compatible", baseUrl: LOCAL }));
      expect(local.hasKey).toBe(false);
      const view = await s.view();
      expect(view.secrets.canSaveKeys).toBe(false);
      expect(view.secrets.notice).toMatch(/Keys cannot be saved/);
      expect(JSON.stringify(view)).not.toContain(secret ?? "\u0000");
    }
  });

  it("a key saved under another secret is reported, not used, and can be typed again", async () => {
    const first = settings();
    const p = await first.s.addProvider({ name: "Anthropic", kind: "anthropic", apiKey: KEY });
    await first.s.setAssistant({ providerId: p.id, model: null });
    expect(first.ai.assistant.current()?.model).toBe("claude-opus-5-5");

    const other = settings({ secret: randomBytes(32).toString("base64") });
    const lines = await other.ai.start();
    expect(lines.warnings.join(" ")).toMatch(/1 saved provider key was encrypted with another SECRETS_KEY/);
    expect(other.ai.assistant.current()).toBeNull();
    expect(lines.info).toMatch(/another SECRETS_KEY/);
    const view = await keep(other.s.view());
    expect(view.providers[0]!.keyProblem).toMatch(/another SECRETS_KEY/);
    expect(view.status.available).toBe(false);
    expect((await refused(other.s.test({ providerId: p.id }))).message).toMatch(/another SECRETS_KEY/);

    await keep(other.s.updateProvider(p.id, { apiKey: NEW_KEY }));
    expect((await other.s.view()).providers[0]!.keyProblem).toBeNull();
    expect(other.ai.assistant.current()?.providerName).toBe("Anthropic");

    const missing = settings({ secret: undefined });
    const report = await missing.ai.start();
    expect(report.warnings[0]).toMatch(/^SECRETS_KEY is not set/);
    expect(report.warnings.join(" ")).toMatch(/1 saved provider key cannot be used until SECRETS_KEY is set/);
  });
});

describe("the assistant's choice and the live snapshot", () => {
  it("is off until chosen, then follows every change without a new instance", async () => {
    const { ai, s } = settings({ endpoint: { reply: "Hello from the fake" } });
    await ai.start();
    expect(ai.assistant.current()).toBeNull();
    expect((await s.view()).status).toEqual({ available: false, message: "The assistant is off. No AI provider is chosen for the assistant." });

    const local = await s.addProvider({ name: "Ollama", kind: "openai-compatible", baseUrl: LOCAL });
    expect((await refused(s.setAssistant({ providerId: local.id, model: " " }))).message).toMatch(/model name/);
    expect((await refused(s.setAssistant({ providerId: local.id, model: "a b" }))).code).toBe("invalid_input");
    expect((await refused(s.setAssistant({ providerId: local.id, model: "m", maxTokens: 0 }))).code).toBe("invalid_input");
    expect((await refused(s.setAssistant({ providerId: "nope", model: "m" }))).code).toBe("invalid_input");

    const view = await s.setAssistant({ providerId: local.id, model: "qwen3:14b", maxTokens: 4096 });
    expect(view.assistant).toMatchObject({ providerId: local.id, providerName: "Ollama", model: "qwen3:14b", maxTokens: 4096 });
    expect(view.status).toEqual({ available: true, message: "The assistant uses Ollama / qwen3:14b." });
    const choice = ai.assistant.current()!;
    expect(choice).toMatchObject({ kind: "openai-compatible", providerName: "Ollama", model: "qwen3:14b" });

    // The snapshot's provider really talks to the endpoint.
    let text = "";
    for await (const e of choice.provider.assistantTurn({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] })) {
      if (e.type === "text") text += e.delta;
    }
    expect(text).toBe("Hello from the fake");

    await s.updateProvider(local.id, { name: "Ollama at home" });
    expect(ai.assistant.current()?.providerName).toBe("Ollama at home");

    await s.setAssistant({ providerId: null });
    expect(ai.assistant.current()).toBeNull();
  });

  it("deleting the provider in use turns the assistant off instead of breaking", async () => {
    const { ai, s } = settings();
    const p = await s.addProvider({ name: "Anthropic", kind: "anthropic", apiKey: KEY });
    await s.setAssistant({ providerId: p.id });
    expect(ai.assistant.current()?.model).toBe("claude-opus-5-5");

    await s.removeProvider(p.id);
    expect(ai.assistant.current()).toBeNull();
    expect(await db.prisma.aiAssistantSetting.count()).toBe(0);
    const view = await s.view();
    expect(view.assistant).toBeNull();
    expect(view.status.available).toBe(false);
    expect((await refused(s.removeProvider(p.id))).code).toBe("not_found");
  });

  it("AI_PROVIDER=scripted wins over the stored choice and says so", async () => {
    const { ai, s } = settings({ env: { AI_PROVIDER: "scripted" } });
    const p = await s.addProvider({ name: "Ollama", kind: "openai-compatible", baseUrl: LOCAL });
    await s.setAssistant({ providerId: p.id, model: "m" });
    expect(ai.assistant.current()).toMatchObject({ kind: "scripted", model: null });
    const view = await s.view();
    expect(view.override?.message).toMatch(/AI_PROVIDER=scripted/);
    expect(view.status).toEqual({ available: true, message: "The assistant runs the built-in demo script." });
    expect((await ai.start()).info).toMatch(/^ai: scripted/);
  });
});

describe("test and model list", () => {
  it("makes one tiny call with the saved settings and answers ok", async () => {
    const { s, calls } = settings({ endpoint: { key: KEY, models: ["llama3.2", "qwen3:14b"] } });
    const p = await s.addProvider({ name: "Gateway", kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: KEY });

    // Not chosen yet, no model typed: the model list is the call.
    expect(await keep(s.test({ providerId: p.id }))).toEqual({ ok: true, message: "The provider answered and lists 2 models." });
    expect(calls.at(-1)).toMatchObject({ url: "https://gw.example/v1/models", authorization: `Bearer ${KEY}` });

    expect(await keep(s.test({ providerId: p.id, model: "llama3.2" }))).toEqual({ ok: true, message: "The provider answered with llama3.2." });
    const call = calls.at(-1)!;
    expect(call.url).toBe("https://gw.example/v1/chat/completions");
    expect(JSON.stringify(call.body)).not.toContain("trip");

    expect(await keep(s.listModels({ providerId: p.id }))).toEqual({ models: ["llama3.2", "qwen3:14b"], source: "provider" });
  });

  it("tests what is being typed before it is saved, and reports a wrong key in one sentence", async () => {
    const { s } = settings({ endpoint: { key: KEY } });
    expect(await keep(s.test({ kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: KEY, model: "m" }))).toMatchObject({ ok: true });
    const wrong = await keep(s.test({ kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: NEW_KEY, model: "m" }));
    expect(wrong).toEqual({ ok: false, message: "The provider refused the key (HTTP 401)." });
    const p = await s.addProvider({ name: "Gateway", kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: KEY });
    // A new key typed in the edit sheet is tested instead of the saved one.
    expect(await keep(s.test({ providerId: p.id, apiKey: NEW_KEY, model: "m" }))).toMatchObject({ ok: false });
    expect(await keep(s.test({ providerId: p.id, model: "m" }))).toMatchObject({ ok: true });
    expect(await keep(s.listModels({ kind: "anthropic", apiKey: KEY }))).toEqual({
      models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
      source: "suggestions",
    });
  });

  it("never repeats a key that a provider quotes back, nor one in a network error", async () => {
    const quoting = settings({ endpoint: { status: 500, errorBody: `{"error":{"message":"upstream rejected ${KEY}"}}` } });
    const result = await keep(quoting.s.test({ kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: KEY, model: "m" }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^The provider answered with an error \(HTTP 500\)/);
    expect(result.message).toContain("[key]");

    const down = settings({
      fetch: async (url) => {
        throw new TypeError("fetch failed", { cause: new Error(`connect ECONNREFUSED for ${url} with ${KEY}`) });
      },
    });
    const unreachable = await keep(down.s.test({ kind: "openai-compatible", baseUrl: "http://localhost:9/v1", apiKey: KEY, model: "m" }));
    expect(unreachable.message).toMatch(/^Could not reach localhost:9/);
    const models = await refused(down.s.listModels({ kind: "openai-compatible", baseUrl: "http://localhost:9/v1", apiKey: KEY }));
    expect(models.message).toMatch(/^Could not reach/);

    // And the chat's own client, built from the snapshot.
    await quoting.s.addProvider({ name: "Gateway", kind: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: KEY });
    const p = (await quoting.s.view()).providers[0]!;
    await quoting.s.setAssistant({ providerId: p.id, model: "m" });
    let thrown: unknown;
    try {
      for await (const _ of quoting.ai.assistant.current()!.provider.assistantTurn({ system: "", messages: [], tools: [] })) void _;
    } catch (err) {
      thrown = err;
    }
    expect(String((thrown as Error).message)).not.toContain(KEY);
    expect((thrown as Error).cause).toBeUndefined();
  });
});

afterAll(() => {
  // The write-only rule over everything any test above got back or saw thrown.
  const all = JSON.stringify(seen);
  expect(seen.length).toBeGreaterThan(10);
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(NEW_KEY);
  expect(all).not.toContain(SECRET);
});
