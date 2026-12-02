import { normaliseBaseUrl, type FetchLike } from "../geo/http.js";
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "./anthropic-provider.js";
import { DEFAULT_OPENAI_BASE_URL, OpenAiCompatibleProvider } from "./openai-compatible-provider.js";
import type { AiProvider } from "./provider.js";
import { ScriptedProvider } from "./scripted-provider.js";
import { ukDemoScript } from "./uk-demo-script.js";

// Builds the assistant's AI provider from env (decision 9). Misconfiguration
// fails at start-up naming the variable to fix; no provider is not an error:
// the app runs, only the assistant is unavailable.

export interface Ai {
  provider: AiProvider | null;
  /** One line for the start-up log: provider, model and host, never the key. */
  describe(): string;
}

const AI_PROVIDERS = ["anthropic", "openai-compatible", "scripted", "none"] as const;
type AiProviderName = (typeof AI_PROVIDERS)[number];

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

export function createAi(env: NodeJS.ProcessEnv, deps: { fetch?: FetchLike } = {}): Ai {
  const raw = read(env, "AI_PROVIDER")?.toLowerCase();
  if (raw !== undefined && !(AI_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`AI_PROVIDER="${env.AI_PROVIDER}" is not a known provider; use one of: ${AI_PROVIDERS.join(", ")}.`);
  }
  const name: AiProviderName = (raw as AiProviderName | undefined) ?? "none";
  const apiKey = read(env, "AI_API_KEY");
  const model = read(env, "AI_MODEL");
  const baseUrlRaw = read(env, "AI_BASE_URL");

  const maxTokensRaw = read(env, "AI_MAX_TOKENS");
  const maxTokens = maxTokensRaw === undefined ? undefined : Number(maxTokensRaw);
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    throw new Error(`AI_MAX_TOKENS must be a whole number of at least 1, got "${maxTokensRaw}".`);
  }

  switch (name) {
    case "anthropic": {
      if (!apiKey) throw new Error("AI_PROVIDER=anthropic needs AI_API_KEY (an Anthropic API key).");
      const baseUrl = baseUrlRaw ? normaliseBaseUrl(baseUrlRaw, "AI_BASE_URL") : undefined;
      const provider = new AnthropicProvider({
        apiKey,
        model: model ?? DEFAULT_ANTHROPIC_MODEL,
        ...(baseUrl ? { baseUrl } : {}),
        ...(maxTokens ? { maxTokens } : {}),
      });
      const where = baseUrl ? ` at ${new URL(baseUrl).host}` : "";
      return { provider, describe: () => `ai: anthropic (model ${provider.model}${where})` };
    }
    case "openai-compatible": {
      if (!model) throw new Error("AI_PROVIDER=openai-compatible needs AI_MODEL (the model name as the endpoint knows it).");
      const baseUrl = normaliseBaseUrl(baseUrlRaw ?? DEFAULT_OPENAI_BASE_URL, "AI_BASE_URL");
      // Local runtimes (Ollama, LM Studio) need no key; OpenAI itself does.
      if (!apiKey && !baseUrlRaw) {
        throw new Error(
          "AI_PROVIDER=openai-compatible with the default AI_BASE_URL (OpenAI) needs AI_API_KEY; for a local runtime set AI_BASE_URL.",
        );
      }
      const provider = new OpenAiCompatibleProvider({
        baseUrl,
        model,
        ...(apiKey ? { apiKey } : {}),
        ...(maxTokens ? { maxTokens } : {}),
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
      return { provider, describe: () => `ai: openai-compatible (model ${model} at ${new URL(baseUrl).host})` };
    }
    case "scripted":
      return {
        provider: new ScriptedProvider(ukDemoScript),
        describe: () => "ai: scripted (the built-in UK demo script, for tests; no model)",
      };
    case "none":
      return { provider: null, describe: () => "ai: none (set AI_PROVIDER and AI_API_KEY to enable the assistant)" };
  }
}
