import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { zodToJsonSchema } from "zod-to-json-schema";
import { runTool, type Actor, type Services, type ToolDef, type ToolErrorCode } from "@there-and-back/core";
import { actorFor } from "../plugins/auth.js";

export interface ToolRouteOptions {
  /** The tool registry: every entry becomes one route under the prefix. */
  tools: ToolDef[];
  /** Handed to every tool run as `ctx.services`. */
  services: Services;
}

export const STATUS: Record<ToolErrorCode, number> = {
  invalid_input: 400,
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  unavailable: 503,
  internal: 500,
  // Never from a registry tool; only a tool server's tool answers it (decision 53).
  tool_error: 502,
};

export const ACTOR_HEADER = "x-actor";
const ACTOR_MAX = 40;
const DEFAULT_ACTOR = "Someone";

/**
 * Who made the change (decision 8): a person, named by the `X-Actor` header
 * the web app sends. Only a label for the change log, so it is cleaned up
 * rather than refused: control characters out, trimmed, at most 40
 * characters.
 */
export function actorFromHeader(value: string | string[] | undefined): Actor {
  const raw = Array.isArray(value) ? value[0] : value;
  // eslint-disable-next-line no-control-regex
  const label = (raw ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, ACTOR_MAX).trim();
  return { kind: "person", label: label || DEFAULT_ACTOR };
}

/** The `:params` of a route path, in order. */
function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
}

/** OpenAPI groups routes by tag: the first path segment ("/trips/:id" → "trips"). */
function tagOf(path: string): string {
  return path.split("/").find((s) => s !== "" && !s.startsWith(":")) ?? "tools";
}

interface JsonObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: unknown;
}

/** The part of an object schema with only the given keys (or all but them). */
function pick(schema: JsonObjectSchema, keep: (key: string) => boolean): JsonObjectSchema {
  const properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => keep(k)));
  const required = (schema.required ?? []).filter(keep);
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

/**
 * The route's OpenAPI parts from the tool's zod input, converted with
 * `zod-to-json-schema` (the converter the MCP SDK uses, so a client sees the
 * same schema over REST and MCP) and split by where each key travels.
 */
function documentation(tool: ToolDef) {
  const schema = zodToJsonSchema(tool.input, { target: "openApi3", $refStrategy: "none" }) as JsonObjectSchema;
  const inPath = new Set(pathParams(tool.rest.path));
  const rest = pick(schema, (k) => !inPath.has(k));
  const hasBody = tool.rest.method === "POST" || tool.rest.method === "PATCH";
  return {
    operationId: tool.name,
    summary: tool.title,
    description: tool.description,
    tags: [tagOf(tool.rest.path)],
    security: [{ bearerAuth: [] }],
    ...(inPath.size ? { params: pick(schema, (k) => inPath.has(k)) } : {}),
    ...(hasBody ? { body: rest } : Object.keys(rest.properties).length ? { querystring: rest } : {}),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The tool registry over HTTP: one route per tool, from its `rest` binding,
 * and nothing else. The routes know no tool by name; each one gathers the
 * input, runs the tool through core's `runTool` and maps the outcome to a
 * status.
 *
 * - Input is the path params plus the query string (GET, DELETE) or the JSON
 *   body (POST, PATCH; an empty body is an empty object). A path param wins
 *   over a body key of the same name, so the URL decides what is changed.
 * - The tool's zod schema is the one validator. The JSON schemas on each
 *   route are for the OpenAPI document only: a no-op `validatorCompiler`
 *   keeps Fastify from checking or coercing anything itself (its Ajv would
 *   turn "3" into 3, drop unknown keys and miss zod refinements, and so
 *   disagree with what MCP and the assistant get). Query and path values
 *   therefore reach zod as strings; a tool that takes a number there uses
 *   `z.coerce`.
 * - Errors: `{ error: { code, message, details? } }` with 400, 403, 404, 409, 503
 *   or 500. A 500's error is logged with its stack (never the input); the
 *   client gets a generic message.
 */
export async function registerToolRoutes(fastify: FastifyInstance, options: ToolRouteOptions): Promise<void> {
  const { tools, services } = options;

  async function handle(tool: ToolDef, req: FastifyRequest, reply: FastifyReply) {
    const params = req.params as Record<string, string>;
    const hasBody = tool.rest.method === "POST" || tool.rest.method === "PATCH";
    const extra = hasBody ? req.body : req.query;
    if (extra !== undefined && extra !== null && !isPlainObject(extra)) {
      return reply.code(400).send({ error: { code: "invalid_input", message: "The request body must be a JSON object." } });
    }
    const input = { ...(extra ?? {}), ...params };

    const outcome = await runTool(tools, tool.name, input, {
      services,
      // Signed in: the user, under their own name (X-Actor is ignored).
      actor: actorFor(req, "person", () => actorFromHeader(req.headers[ACTOR_HEADER]).label),
      // The real error goes to the log; the client only sees a generic 500.
      onError: (name, err) => req.log.error({ tool: name, err }, "tool failed"),
    });
    if (outcome.ok) return reply.code(200).send(outcome.result);
    return reply.code(STATUS[outcome.error.code]).send({ error: outcome.error });
  }

  for (const tool of tools) {
    fastify.route({
      method: tool.rest.method,
      url: tool.rest.path,
      preHandler: fastify.requireAuth,
      // Documentation only: see the comment above. zod in runTool validates.
      validatorCompiler: () => (value) => ({ value }),
      schema: documentation(tool),
      handler: (req, reply) => handle(tool, req, reply),
    });
  }
}
