import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import { loadConfig, type ServerConfig } from "./config.js";
import { authPlugin } from "./plugins/auth.js";
import {
  AccountService,
  FLOWS,
  TOOLS,
  TripEvents,
  createPrismaStore,
  createAiSettings,
  createConversations,
  createGeo,
  createImages,
  createServices,
  createToolServerSettings,
  fixedAssistantAi,
  prisma,
  type AiProvider,
  type AiSettings,
  type ConversationService,
  type FetchFn,
  type FetchLike,
  type Geo,
  type Images,
  type PrismaClient,
  type Services,
  type ToolDef,
  type ToolServerSettings,
} from "@there-and-back/core";
import type { PromptDef } from "@there-and-back/mcp";
import { TripFeed } from "./live/trip-feed.js";
import { OidcClient } from "./auth/oidc.js";
import { aiSettingsRoutes } from "./routes/ai-settings.js";
import { authRoutes } from "./routes/auth.js";
import { chatRoutes } from "./routes/chat.js";
import { conversationRoutes } from "./routes/conversations.js";
import { eventRoutes } from "./routes/events.js";
import { healthRoutes } from "./routes/health.js";
import { mcpRoutes } from "./routes/mcp.js";
import { registerToolRoutes } from "./routes/tools.js";
import { toolServerRoutes } from "./routes/tool-servers.js";
import { SseStreams } from "./sse.js";
import { shortVersion, versionFromEnv } from "./version.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface BuildAppOptions {
  config?: ServerConfig;
  /**
   * The tool registry, served as REST routes under /api and as MCP tools at
   * /api/mcp. Default: core's `TOOLS`.
   */
  tools?: ToolDef[];
  /** Handed to every tool run as `ctx.services`. Default: `createAppServices()`. */
  services?: Services;
  /** The flows, served as MCP prompts at /api/mcp. Default: core's `FLOWS`. */
  prompts?: PromptDef[];
  /**
   * A fixed AI provider for the assistant (tests); null means the chat
   * answers 503. Ignored when `aiSettings` is given.
   */
  ai?: AiProvider | null;
  /**
   * Settings → AI and the live snapshot the chat reads (decision 42); also
   * serves /api/ai-settings. Default: the production wiring's when
   * `services` is not given; otherwise none, and `ai` decides.
   */
  aiSettings?: AiSettings;
  /**
   * Settings → Tool servers and the live snapshot of them the chat reads
   * (decision 53); also serves /api/tool-servers. Default: the production
   * wiring's when `services` is not given; otherwise none, and the
   * assistant has only the registry's tools.
   */
  toolServers?: ToolServerSettings;
  /** Where log lines go instead of stdout (tests read them). */
  logStream?: { write(line: string): void };
  /** Timings of the live streams, shorter in tests. */
  live?: { pollMs?: number; graceMs?: number; pingMs?: number };
  /**
   * Users, sessions and tokens for sign-in mode (`config.oidc`). Default:
   * the production wiring's; required with `services` in sign-in mode.
   */
  accounts?: AccountService;
  /**
   * The assistant's stored conversations (decision 58), on the same store
   * as `services`. Default: the production wiring's when `services` is not
   * given; otherwise none, and the chat and conversation routes answer 503.
   */
  conversations?: ConversationService;
}

declare module "fastify" {
  interface FastifyInstance {
    /** The in-memory state behind the streams, for tests and diagnostics. */
    live: { feed: TripFeed; streams: SseStreams; conversations: ConversationService | null };
  }
}

export interface AppServices {
  geo: Geo;
  /** Pictures of places (decision 56): the provider, from env. */
  images: Images;
  /** Settings → AI and the assistant's live provider, from the database. */
  ai: AiSettings;
  /** Settings → Tool servers and the assistant's live tool servers, from the database. */
  toolServers: ToolServerSettings;
  /** The one emitter every change goes through; the SSE route subscribes. */
  events: TripEvents;
  services: Services;
  /** Users, sessions and personal tokens (sign-in mode). */
  accounts: AccountService;
  /** The assistant's stored conversations (decision 58). */
  conversations: ConversationService;
}

/**
 * The production wiring: geo providers from env (a misconfiguration throws
 * here, at start-up), the AI settings and the tool servers from the database
 * (first read by `ai.start()` and `toolServers.start()`), the shared
 * database client and one event emitter.
 */
export function createAppServices(
  env: NodeJS.ProcessEnv = process.env,
  deps: { prisma?: PrismaClient; aiFetch?: FetchFn; toolFetch?: FetchFn; imagesFetch?: FetchLike } = {},
): AppServices {
  const db = deps.prisma ?? prisma;
  const geo = createGeo(env, { prisma: db });
  const version = versionFromEnv(env);
  const images = createImages(env, {
    geocoderId: geo.geocoder?.id ?? null,
    appVersion: version.tag ?? shortVersion(version),
    ...(deps.imagesFetch ? { fetch: deps.imagesFetch } : {}),
  });
  const ai = createAiSettings({ prisma: db, env, ...(deps.aiFetch ? { fetch: deps.aiFetch } : {}) });
  // Until the app's logger exists, what the tool servers say goes to stderr.
  const toolServers = createToolServerSettings({
    prisma: db,
    env,
    ...(deps.toolFetch ? { fetch: deps.toolFetch } : {}),
    log: (line) => console.warn(`warning: ${line}`),
  });
  const events = new TripEvents();
  // One store, so the accounts' transactions queue with the services' own.
  const store = createPrismaStore(db);
  const services = createServices({
    store,
    legs: geo.legs,
    geocoder: geo.geocoder,
    images: images.provider,
    events,
    // The background lookups (regions, pictures) say why one failed; they
    // run after the start, so this goes to stderr like the tool servers'.
    log: (line) => console.warn(`warning: ${line}`),
  });
  return {
    geo,
    images,
    ai,
    toolServers,
    events,
    services,
    accounts: new AccountService(store),
    conversations: createConversations(store, services),
  };
}

/**
 * Builds the Fastify instance without starting it, so tests can drive it
 * with `app.inject(...)` and the entry point can `listen()`.
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  // Production keeps warnings (such as "the API is open") but drops the
  // per-request lines.
  const level = config.isProduction ? "warn" : "info";
  const app = Fastify({ logger: options.logStream ? { level, stream: options.logStream } : config.isProduction ? { level } : true });

  // Accept an empty body on application/json requests. Clients send that
  // header on bodyless POSTs (e.g. "choose this itinerary"), which Fastify
  // would otherwise reject with FST_ERR_CTP_EMPTY_JSON_BODY.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "" || body == null) {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch {
      // Not JSON.parse's own message: it quotes the start of the body, which
      // may hold a key typed into Settings → AI, and errors are logged.
      const err = new Error("The request body is not valid JSON.") as Error & { statusCode?: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // OpenAPI, so agents and scripts can discover the API at /docs.
  await app.register(fastifySwagger, {
    openapi: {
      info: { title: "There & Back API", version: "0.0.0" },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
          cookieAuth: { type: "apiKey", in: "cookie", name: "tab_session" },
        },
      },
    },
  });
  await app.register(fastifySwaggerUi, { routePrefix: "/docs" });

  // Core's registry and services unless a test injects its own.
  const tools = options.tools ?? TOOLS;
  const wiring = options.services ? null : createAppServices();
  const services = options.services ?? wiring!.services;
  const accounts = options.accounts ?? wiring?.accounts;
  if (config.oidc && !accounts) throw new Error("Sign-in mode needs the accounts (BuildAppOptions.accounts).");

  // Sign-in mode (decision 51) or single-user mode (the shared token).
  const oidc = config.oidc
    ? {
        accounts: accounts!,
        client: new OidcClient(config.oidc, { warn: (msg) => app.log.warn(msg) }),
        appUrl: config.oidc.appUrl,
        adminGroup: config.oidc.adminGroup,
      }
    : null;
  await app.register(authPlugin, {
    token: config.authToken,
    oidc: oidc ? { accounts: oidc.accounts, secureCookies: oidc.appUrl.startsWith("https:") } : null,
  });
  if (oidc) {
    // Sessions nobody came back to; resolving one deletes it too.
    const sweep = setInterval(() => void oidc.accounts.deleteExpiredSessions().catch(() => undefined), 60 * 60 * 1000);
    sweep.unref();
    app.addHook("onClose", async () => clearInterval(sweep));
  }
  const aiSettings = options.aiSettings ?? wiring?.ai;
  // What the chat runs on, read per request: the live snapshot, or a fixed provider in tests.
  const assistant = aiSettings?.assistant ?? fixedAssistantAi(options.ai ?? null);
  // The tool servers the chat reads per request (decision 53). Their lines
  // (a server down, a tool left out) go to the app's log from now on.
  const toolServers = options.toolServers ?? wiring?.toolServers;
  toolServers?.live.setLog((line) => app.log.warn(line));
  const prompts = options.prompts ?? FLOWS;

  // The live streams: open SSE responses and the per-trip change feed. Both
  // end when the app closes; `preClose` runs before the server stops
  // accepting, so open streams do not hold `close()` up. Closing a chat's
  // stream stops its run, and the answer so far is stored as interrupted.
  const streams = new SseStreams({ pingMs: options.live?.pingMs });
  const feed = new TripFeed(services, {
    pollMs: options.live?.pollMs,
    graceMs: options.live?.graceMs,
    onError: (err) => app.log.error({ err }, "change feed poll failed"),
  });
  const conversations = options.conversations ?? wiring?.conversations ?? null;
  app.decorate("live", { feed, streams, conversations });
  app.addHook("preClose", async () => {
    // The background lookups (decision 56) stop taking work; one running finishes on its own.
    // Optional chaining: tests hand in partial services without it.
    services.background?.stop();
    feed.close();
    streams.closeAll();
  });

  await app.register(
    async (api) => {
      await healthRoutes(api);
      await authRoutes(api, { oidc });
      await registerToolRoutes(api, { tools, services });
      await mcpRoutes(api, { tools, services, prompts });
      await eventRoutes(api, { feed, streams, services });
      await chatRoutes(api, {
        ai: assistant,
        ...(toolServers ? { tools: toolServers.live } : {}),
        conversations,
        streams,
        featureRequestsRepo: config.featureRequestsRepo,
      });
      await conversationRoutes(api, { conversations, ai: assistant });
      // In scopes of their own: their error handlers answer bad bodies in the app's shape.
      if (aiSettings) await api.register(async (scope) => aiSettingsRoutes(scope, { service: aiSettings.service }));
      if (toolServers) await api.register(async (scope) => toolServerRoutes(scope, { service: toolServers.service }));
    },
    { prefix: "/api" },
  );

  // Serve the built web app from the same container, once there is one.
  // Unknown paths outside /api get index.html so client-side routes work on
  // reload.
  const webDist = config.webDistPath
    ? resolve(config.webDistPath)
    : join(__dirname, "..", "..", "web", "dist");
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api")) {
        reply.code(404).send({ error: "Not found" });
        return;
      }
      reply.sendFile("index.html");
    });
  }

  return app;
}
