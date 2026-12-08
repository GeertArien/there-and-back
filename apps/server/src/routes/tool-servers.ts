import type { FastifyInstance, FastifyReply } from "fastify";
import {
  ToolServerSettingsError,
  type ToolServerInput,
  type ToolServerProbe,
  type ToolServerSettingsErrorCode,
  type ToolServerSettingsService,
} from "@there-and-back/core";

/**
 * Settings → Tool servers over HTTP (decision 53): the MCP servers whose
 * tools the assistant may use, and a connection test. Thin: core's
 * ToolServerSettingsService has every rule.
 *
 * NOT tools in the registry, on purpose, like /api/ai-settings: an LLM (an
 * MCP client or the in-app assistant) must not be able to add a server the
 * trip would be sent to, or read anything about its key. The tools those
 * servers offer are the assistant's only and appear in no route.
 *
 * Keys are write-only: a server is answered with `hasKey`, never the key.
 * Every response lists its fields in its schema, so Fastify's serializer
 * drops anything else that might slip into an object.
 */
export async function toolServerRoutes(fastify: FastifyInstance, options: { service: ToolServerSettingsService }): Promise<void> {
  const { service } = options;
  const security = [{ bearerAuth: [] }];
  const tags = ["tool-servers"];

  const errorSchema = {
    type: "object",
    properties: {
      error: {
        type: "object",
        properties: { code: { type: "string" }, message: { type: "string" } },
        required: ["code", "message"],
      },
    },
    required: ["error"],
  } as const;
  const statusSchema = {
    type: "object",
    description: "The last contact with the server since this app started (a chat or a Test).",
    properties: {
      state: { type: "string", enum: ["ok", "unreachable", "unknown"] },
      message: { type: ["string", "null"], description: "Why it is unreachable, in one sentence." },
      tools: { type: "array", items: { type: "string" }, description: "The tools the assistant gets from it." },
      checkedAt: { type: ["string", "null"], format: "date-time" },
    },
    required: ["state", "message", "tools", "checkedAt"],
  } as const;
  const serverSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      url: { type: "string" },
      hasKey: { type: "boolean", description: "Whether a key is saved. The key itself is never returned." },
      keyProblem: { type: ["string", "null"], description: "Why a saved key cannot be used, in one sentence." },
      warning: { type: ["string", "null"], description: "Said when a key would travel over plain http to a public address." },
      enabled: { type: "boolean" },
      status: statusSchema,
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
    required: ["id", "name", "url", "hasKey", "keyProblem", "warning", "enabled", "status", "createdAt", "updatedAt"],
  } as const;
  const viewSchema = {
    type: "object",
    properties: {
      secrets: {
        type: "object",
        description: "Whether this server can save keys (a usable SECRETS_KEY). Never the secret.",
        properties: {
          state: { type: "string", enum: ["ok", "missing", "invalid"] },
          canSaveKeys: { type: "boolean" },
          notice: { type: ["string", "null"] },
        },
        required: ["state", "canSaveKeys", "notice"],
      },
      builtIn: {
        type: ["object", "null"],
        description: "AI_PROVIDER=scripted on this server (tests): the demo's built-in fixture server. Read-only.",
        properties: { name: { type: "string" }, message: { type: "string" } },
        required: ["name", "message"],
      },
      servers: { type: "array", items: serverSchema },
    },
    required: ["secrets", "builtIn", "servers"],
  } as const;
  const serverBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      url: { type: "string", maxLength: 2000, description: "The server's streamable HTTP address, e.g. https://gateway.example/mcp." },
      apiKey: {
        type: ["string", "null"],
        maxLength: 2000,
        description: "Write-only bearer key: stored encrypted, never returned, sent only to this server's address. On update: absent keeps the saved key, null removes it.",
      },
      enabled: { type: "boolean" },
    },
  } as const;
  const probeBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      serverId: { type: "string", description: "A saved server; the other fields, when given, replace its values for this test only." },
      url: { type: "string", maxLength: 2000 },
      apiKey: { type: ["string", "null"], maxLength: 2000, description: "Just typed (not saved); absent uses the saved key." },
    },
  } as const;
  const idParams = { type: "object", properties: { id: { type: "string" } }, required: ["id"] } as const;
  const errors = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };
  const STATUS: Record<ToolServerSettingsErrorCode, number> = { invalid_input: 400, not_found: 404, conflict: 409 };

  /** A refusal in the service's own words and code. */
  async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof ToolServerSettingsError) {
        reply.code(STATUS[err.code]).send({ error: { code: err.code, message: err.message } });
        return undefined;
      }
      throw err;
    }
  }

  // Before validation, so a caller without the token learns nothing about the bodies.
  const base = { preValidation: fastify.requireAuth };
  // Changing and testing (which uses the saved key) are for admins in
  // sign-in mode, as for Settings → AI (decision 51); everyone signed in reads.
  const change = { ...base, preHandler: fastify.requireAdmin };

  // A bad body is answered in the app's error shape, naming the field, never its value.
  fastify.setErrorHandler((err: Error & { validation?: unknown; statusCode?: number }, _req, reply) => {
    if (err.validation || err.statusCode === 400) {
      return reply.code(400).send({ error: { code: "invalid_input", message: err.message } });
    }
    throw err;
  });

  fastify.get(
    "/tool-servers",
    {
      ...base,
      schema: {
        operationId: "tool_servers",
        summary: "The tool servers",
        description:
          "The MCP servers whose tools the assistant may use (keys never included, only `hasKey`), whether each is enabled, its last known state and tools, and whether this server can save keys.",
        tags,
        security,
        response: { 200: viewSchema, ...errors },
      },
    },
    async () => service.view(),
  );

  fastify.post(
    "/tool-servers",
    {
      ...change,
      schema: {
        operationId: "tool_servers_add",
        summary: "Add a tool server",
        description:
          "An MCP server over streamable HTTP, with an optional bearer key (stored encrypted with SECRETS_KEY; without a usable SECRETS_KEY a key is refused, 409). " +
          "The assistant uses it from the next chat message, no restart.",
        tags,
        security,
        body: { ...serverBody, required: ["name", "url"] },
        response: { 201: serverSchema, ...errors },
      },
    },
    async (req, reply) => {
      const created = await answer(reply, () => service.add(req.body as ToolServerInput));
      if (created) reply.code(201);
      return created;
    },
  );

  fastify.patch(
    "/tool-servers/:id",
    {
      ...change,
      schema: {
        operationId: "tool_servers_update",
        summary: "Change a tool server",
        description: "Its name, address, key or whether it is enabled. A new key replaces the saved one, null removes it, leaving it out keeps it.",
        tags,
        security,
        params: idParams,
        body: serverBody,
        response: { 200: serverSchema, ...errors },
      },
    },
    async (req, reply) => answer(reply, () => service.update((req.params as { id: string }).id, req.body as ToolServerInput)),
  );

  fastify.delete(
    "/tool-servers/:id",
    {
      ...change,
      schema: {
        operationId: "tool_servers_delete",
        summary: "Remove a tool server",
        description: "Its key is deleted with it. The assistant no longer gets its tools, from the next message.",
        tags,
        security,
        params: idParams,
        response: { 204: { type: "null", description: "Removed." }, ...errors },
      },
    },
    async (req, reply) => {
      const done = await answer(reply, async () => {
        await service.remove((req.params as { id: string }).id);
        return true;
      });
      if (done) return reply.code(204).send();
    },
  );

  fastify.post(
    "/tool-servers/test",
    {
      ...change,
      schema: {
        operationId: "tool_servers_test",
        summary: "Test a tool server",
        description:
          "Connects with the saved or just-typed settings (initialize, then tools/list) and closes again. Sends no trip data. " +
          "Answers ok with the tools the assistant would get, or one plain sentence on what failed; never the key.",
        tags,
        security,
        body: probeBody,
        response: {
          200: {
            type: "object",
            properties: { ok: { type: "boolean" }, message: { type: "string" }, tools: { type: "array", items: { type: "string" } } },
            required: ["ok", "message", "tools"],
          },
          ...errors,
        },
      },
    },
    async (req, reply) => answer(reply, () => service.test(req.body as ToolServerProbe)),
  );
}
