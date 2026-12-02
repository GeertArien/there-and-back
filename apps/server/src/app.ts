import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import { loadConfig, type ServerConfig } from "./config.js";
import { authPlugin } from "./plugins/auth.js";
import type { Services, ToolDef } from "@there-and-back/core";
import type { PromptDef } from "@there-and-back/mcp";
import { healthRoutes } from "./routes/health.js";
import { mcpRoutes } from "./routes/mcp.js";
import { registerToolRoutes } from "./routes/tools.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface BuildAppOptions {
  config?: ServerConfig;
  /**
   * The tool registry. Given, it is served as REST routes under /api and as
   * MCP tools at /api/mcp; it needs `services`.
   */
  tools?: ToolDef[];
  /** Handed to every tool run as `ctx.services`. */
  services?: Services;
  /** The flows, served as MCP prompts at /api/mcp. */
  prompts?: PromptDef[];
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

  // TODO(lead): default to core's registry when nothing is injected
  // (`TOOLS`, core's default services, `FLOWS`). Until then the app starts
  // with only health, and tests inject their own tools.
  const { tools, services, prompts } = options;
  if (tools && !services) throw new Error("buildApp: tools need services.");

  await app.register(
    async (api) => {
      await healthRoutes(api);
      if (tools && services) {
        await registerToolRoutes(api, { tools, services });
        await mcpRoutes(api, { tools, services, prompts: prompts ?? [] });
      }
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
