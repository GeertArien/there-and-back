import { describe, expect, it } from "vitest";
import { AnthropicProvider } from "./anthropic-provider.js";
import { createAi } from "./factory.js";
import { OpenAiCompatibleProvider } from "./openai-compatible-provider.js";
import { ScriptedProvider } from "./scripted-provider.js";

describe("createAi", () => {
  it("has no provider by default", () => {
    const ai = createAi({});
    expect(ai.provider).toBeNull();
    expect(ai.describe()).toMatch(/none/);
    expect(createAi({ AI_PROVIDER: " " }).provider).toBeNull();
  });

  it("builds the Anthropic provider with the default model, and never prints the key", () => {
    const ai = createAi({ AI_PROVIDER: "anthropic", AI_API_KEY: "sk-ant-secret" });
    expect(ai.provider).toBeInstanceOf(AnthropicProvider);
    expect((ai.provider as AnthropicProvider).model).toBe("claude-opus-5-5");
    expect(ai.describe()).toContain("claude-opus-5-5");
    expect(ai.describe()).not.toContain("secret");
    const custom = createAi({ AI_PROVIDER: "Anthropic", AI_API_KEY: "k", AI_MODEL: "claude-sonnet-5-5", AI_MAX_TOKENS: "8000" });
    expect((custom.provider as AnthropicProvider).model).toBe("claude-sonnet-5-5");
  });

  it("builds the OpenAI-compatible provider, which needs a model and, for OpenAI itself, a key", () => {
    const ai = createAi({ AI_PROVIDER: "openai-compatible", AI_API_KEY: "sk-secret", AI_MODEL: "gpt-5" });
    const provider = ai.provider as OpenAiCompatibleProvider;
    expect(provider).toBeInstanceOf(OpenAiCompatibleProvider);
    expect(provider.baseUrl).toBe("https://api.openai.com/v1");
    expect(ai.describe()).toBe("ai: openai-compatible (model gpt-5 at api.openai.com)");
    expect(ai.describe()).not.toContain("secret");

    const local = createAi({ AI_PROVIDER: "openai-compatible", AI_MODEL: "llama3.2", AI_BASE_URL: "http://localhost:11434/v1/" });
    expect((local.provider as OpenAiCompatibleProvider).baseUrl).toBe("http://localhost:11434/v1");

    expect(() => createAi({ AI_PROVIDER: "openai-compatible", AI_API_KEY: "k" })).toThrow(/AI_MODEL/);
    expect(() => createAi({ AI_PROVIDER: "openai-compatible", AI_MODEL: "gpt-5" })).toThrow(/AI_API_KEY/);
    expect(() => createAi({ AI_PROVIDER: "openai-compatible", AI_MODEL: "m", AI_BASE_URL: "ftp://x" })).toThrow(/AI_BASE_URL/);
  });

  it("builds the scripted provider for tests", () => {
    expect(createAi({ AI_PROVIDER: "scripted" }).provider).toBeInstanceOf(ScriptedProvider);
  });

  it("fails fast on an unknown provider, a missing key or a bad token cap, naming the variable", () => {
    expect(() => createAi({ AI_PROVIDER: "gemini" })).toThrow(/AI_PROVIDER="gemini".*anthropic, openai-compatible, scripted, none/);
    expect(() => createAi({ AI_PROVIDER: "anthropic" })).toThrow(/AI_API_KEY/);
    expect(() => createAi({ AI_PROVIDER: "anthropic", AI_API_KEY: "k", AI_MAX_TOKENS: "lots" })).toThrow(/AI_MAX_TOKENS/);
  });
});
