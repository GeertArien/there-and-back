import type { PrismaClient } from "../db/client.js";
import { PrismaAiSettingsRepository } from "../repositories/ai-settings-repository.js";
import { secretsBox, type SecretsBox } from "../secrets/box.js";
import { secretsReport } from "../secrets/report.js";
import { AiSettingsService } from "../services/ai-settings-service.js";
import { ScriptedProvider } from "./scripted-provider.js";
import { AssistantAi, readAiEnv, type AssistantState, type FetchFn } from "./settings.js";
import { ukDemoScript } from "./uk-demo-script.js";

// The assistant's AI, wired from the database (decision 42; decision 9's env
// variables are no longer read). The only environment it still reads:
// SECRETS_KEY, the secret saved keys are encrypted with, and
// AI_PROVIDER=scripted, the demo script for tests, which wins over the
// stored settings.

export interface AiSettings {
  /** Settings → AI: providers, keys, the assistant's choice, test and model list. */
  service: AiSettingsService;
  /** The live snapshot the chat reads on every request. */
  assistant: AssistantAi;
  box: SecretsBox;
  /**
   * Reads the stored settings for the first time and returns the start-up
   * log lines: warnings first (an old AI_* variable that is set, the secret,
   * saved keys that cannot be used), then the one line on what the assistant
   * uses. Names and counts only, never a key or the secret.
   */
  start(): Promise<{ warnings: string[]; info: string }>;
}

export interface CreateAiSettingsOptions {
  prisma: PrismaClient;
  env: NodeJS.ProcessEnv;
  /** Provider calls and model lists; a fetch that refuses redirects by default. Tests pass a fake. */
  fetch?: FetchFn;
}

export function createAiSettings(options: CreateAiSettingsOptions): AiSettings {
  const aiEnv = readAiEnv(options.env);
  const box = secretsBox(options.env.SECRETS_KEY);
  const repo = new PrismaAiSettingsRepository(options.prisma);
  // The service builds the snapshot's providers and reloads it after every
  // change; the snapshot asks the service what to load (only once both exist).
  const assistant: AssistantAi = new AssistantAi(
    (): Promise<AssistantState> => service.loadAssistant(),
    aiEnv.scripted ? new ScriptedProvider(ukDemoScript) : null,
  );
  const service: AiSettingsService = new AiSettingsService(repo, box, assistant, options.fetch ? { fetch: options.fetch } : {});
  return {
    service,
    assistant,
    box,
    async start() {
      await assistant.reload();
      const warnings = [...(aiEnv.warning ? [aiEnv.warning] : []), ...(await secretsReport(box, repo))];
      return { warnings, info: assistant.describe() };
    },
  };
}
