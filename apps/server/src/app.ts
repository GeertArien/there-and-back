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
  FLOWS,
  TOOLS,
  TripEvents,
  createAi,
  createGeo,
  createSearch,
  createServices,
  prisma,
  type Ai,
  type AiProvider,
  type Geo,
  type Search,
  type Services,
  type ToolDef,
} from "@there-and-back/core";
import type { PromptDef } from "@there-and-back/mcp";
import { ConversationStore } from "./chat/conversations.js";
import { TripFeed } from "./live/trip-feed.js";
import { chatRoutes } from "./routes/chat.js";
import { eventRoutes } from "./routes/events.js";
import { healthRoutes } from "./routes/health.js";
import { mcpRoutes } from "./routes/mcp.js";
import { registerToolRoutes } from "./routes/tools.js";
import { SseStreams } from "./sse.js";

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
   * The assistant's AI provider; null means the chat answers 503. Default:
   * the production wiring's when `services` is not given, otherwise null.
   */
  ai?: AiProvider | null;
  /** Timings of the live streams, shorter in tests. */
  live?: { pollMs?: number; graceMs?: number; pingMs?: number };
}

declare module "fastify" {
  interface FastifyInstance {
    /** The in-memory state behind the streams, for tests and diagnostics. */
    live: { feed: TripFeed; streams: SseStreams; conversations: ConversationStore };
  }
}

export interface AppServices {
  geo: Geo;
  ai: Ai;
  search: Search;
  /** The one emitter every change goes through; the SSE route subscribes. */
  events: TripEvents;
  services: Services;
}

/**
 * The production wiring: geo, AI and search providers from env (a
 * misconfiguration throws here, at start-up), the shared database client
 * and one event emitter.
 */
export function createAppServices(env: NodeJS.ProcessEnv = process.env): AppServices {
  const geo = createGeo(env, { prisma });
  const ai = createAi(env);
  const search = createSearch(env);
  const events = new TripEvents();
  const services = createServices({
    prisma,
    legs: geo.legs,
    geocoder: geo.geocoder,
    events,
    search: search.provider,
  });
  return { geo, ai, search, events, services };
}

/**
 * Builds the Fastify instance without starting it, so tests can drive it
 * with `app.inject(...)` and the entry point can `listen()`.
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  // Production keeps warnings (such as "the API is open") but drops the
  // per-request lines.
  const app = Fastify({ logger: config.isProduction ? { level: "warn" } : true });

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
    } catch (err) {
      (err as Error & { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  // OpenAPI, so agents and scripts can discover the API at /docs.
  await app.register(fastifySwagger, {
    openapi: {
      info: { title: "There & Back API", version: "0.0.0" },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
        },
      },
    },
  });
  await app.register(fastifySwaggerUi, { routePrefix: "/docs" });

  await app.register(authPlugin, { token: config.authToken });

  // Core's registry and services unless a test injects its own.
  const tools = options.tools ?? TOOLS;
  const wiring = options.services ? null : createAppServices();
  const services = options.services ?? wiring!.services;
  const ai = options.ai !== undefined ? options.ai : (wiring?.ai.provider ?? null);
  const prompts = options.prompts ?? FLOWS;

  // The live streams: open SSE responses, the per-trip change feed and the
  // chat's conversations. All end when the app closes; `preClose` runs before
  // the server stops accepting, so open streams do not hold `close()` up.
  const streams = new SseStreams({ pingMs: options.live?.pingMs });
  const feed = new TripFeed(services, {
    pollMs: options.live?.pollMs,
    graceMs: options.live?.graceMs,
    onError: (err) => app.log.error({ err }, "change feed poll failed"),
  });
  const conversations = new ConversationStore();
  app.decorate("live", { feed, streams, conversations });
  app.addHook("preClose", async () => {
    feed.close();
    conversations.close();
    streams.closeAll();
  });

  await app.register(
    async (api) => {
      await healthRoutes(api);
      await registerToolRoutes(api, { tools, services });
      await mcpRoutes(api, { tools, services, prompts });
      await eventRoutes(api, { feed, streams });
      await chatRoutes(api, { services, ai, conversations, streams });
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
