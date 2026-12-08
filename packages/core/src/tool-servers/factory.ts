import type { PrismaClient } from "../db/client.js";
import { readAiEnv, type FetchFn } from "../ai/settings.js";
import { PrismaToolServerRepository } from "../repositories/tool-server-repository.js";
import { secretsBox, toolServerKeyPlace, type SecretsBox } from "../secrets/box.js";
import { keysReport } from "../secrets/report.js";
import { ToolServerSettingsService } from "../services/tool-server-settings-service.js";
import type { ToolServerTarget } from "./client.js";
import { fixtureToolServer } from "./fixture-server.js";
import { AssistantTools } from "./live.js";
import type { ToolServerLimits } from "./rules.js";

// The assistant's tool servers, wired from the database (decision 53). The
// environment only gives SECRETS_KEY, which saved keys are encrypted with,
// and AI_PROVIDER=scripted, which adds the built-in fixture server the demo
// script searches with.

export interface ToolServerSettings {
  /** Settings → Tool servers: list, add, change, remove, test. */
  service: ToolServerSettingsService;
  /** The live snapshot the chat reads on every request. */
  live: AssistantTools;
  box: SecretsBox;
  /** Reads the stored servers for the first time; returns the start-up lines (names, hosts and counts, never a key). */
  start(): Promise<{ warnings: string[]; info: string }>;
}

export interface CreateToolServerSettingsOptions {
  prisma: PrismaClient;
  env: NodeJS.ProcessEnv;
  /** Every HTTP request to a tool server; redirects are refused whatever it does. Tests pass a fake. */
  fetch?: FetchFn;
  limits?: ToolServerLimits;
  /** Where log lines go until the server sets its logger. */
  log?: (line: string) => void;
}

/** The scripted demo's search: the fixture server, in this process, over the SDK's in-memory transport. */
export const DEMO_TOOL_SERVER: ToolServerTarget = {
  id: "built-in-demo-search",
  name: "Demo search (built in)",
  inProcess: () => fixtureToolServer(),
};

export function createToolServerSettings(options: CreateToolServerSettingsOptions): ToolServerSettings {
  const box = secretsBox(options.env.SECRETS_KEY);
  const repo = new PrismaToolServerRepository(options.prisma);
  const builtIn = readAiEnv(options.env).scripted ? [DEMO_TOOL_SERVER] : [];
  // The snapshot asks the service what to load; the service reloads the snapshot after every change.
  const live: AssistantTools = new AssistantTools(() => service.loadTargets(), {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
  const service: ToolServerSettingsService = new ToolServerSettingsService(repo, box, live, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    builtIn,
  });
  return {
    service,
    live,
    box,
    async start() {
      await live.reload();
      const warnings = await keysReport(box, {
        noun: "tool server key",
        where: "Settings → Tool servers",
        list: () => repo.list(),
        storedKey: (id) => repo.storedKey(id),
        place: toolServerKeyPlace,
      });
      return { warnings, info: live.describe() };
    },
  };
}
