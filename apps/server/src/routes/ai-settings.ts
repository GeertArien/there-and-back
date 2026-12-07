import type { FastifyInstance, FastifyReply } from "fastify";
import {
  AiSettingsError,
  PROVIDER_KINDS,
  type AiSettingsErrorCode,
  type AiSettingsService,
  type AssistantInput,
  type ProbeInput,
  type ProviderInput,
} from "@there-and-back/core";

/**
 * Settings → AI over HTTP (decision 42): the assistant's providers, which one
 * it uses, a connection test and a model list. Thin: core's
 * AiSettingsService has every rule.
 *
 * These routes are NOT tools in the tool registry, on purpose: an LLM (an
 * MCP client or the in-app assistant) must not be able to change where the
 * owners' data is sent, or read anything about the keys. They exist only
 * here, behind the bearer token, for the web app's settings screen.
 *
 * Keys are write-only: a provider is answered with `hasKey`, never the key.
 * Every response lists its fields in its schema, so Fastify's serializer
 * drops anything else that might slip into an object.
 */
export async function aiSettingsRoutes(fastify: FastifyInstance, options: { service: AiSettingsService }): Promise<void> {
  const { service } = options;
  const security = [{ bearerAuth: [] }];
  const tags = ["ai-settings"];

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
  const providerSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      kind: { type: "string", enum: [...PROVIDER_KINDS] },
      baseUrl: { type: ["string", "null"] },
      hasKey: { type: "boolean", description: "Whether a key is saved. The key itself is never returned." },
      keyProblem: { type: ["string", "null"], description: "Why a saved key cannot be used, in one sentence." },
      warning: { type: ["string", "null"], description: "Said when a key would travel over plain http to a public address." },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
    required: ["id", "name", "kind", "baseUrl", "hasKey", "keyProblem", "warning", "createdAt", "updatedAt"],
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
      override: {
        type: ["object", "null"],
        description: "AI_PROVIDER=scripted on this server (tests): the demo script wins over the choice. Read-only.",
        properties: { provider: { type: "string", enum: ["scripted"] }, message: { type: "string" } },
        required: ["provider", "message"],
      },
      providers: { type: "array", items: providerSchema },
      assistant: {
        type: ["object", "null"],
        description: "The provider and model the assistant uses; null when it is off.",
        properties: {
          providerId: { type: "string" },
          providerName: { type: "string" },
          model: { type: "string" },
          maxTokens: { type: ["integer", "null"] },
        },
        required: ["providerId", "providerName", "model", "maxTokens"],
      },
      status: {
        type: "object",
        properties: { available: { type: "boolean" }, message: { type: "string" } },
        required: ["available", "message"],
      },
      suggestions: {
        type: "object",
        properties: { anthropicModels: { type: "array", items: { type: "string" } } },
        required: ["anthropicModels"],
      },
    },
    required: ["secrets", "override", "providers", "assistant", "status", "suggestions"],
  } as const;
  const providerBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      kind: { type: "string", enum: [...PROVIDER_KINDS] },
      baseUrl: { type: ["string", "null"], maxLength: 2000, description: "Required for openai-compatible; for anthropic only a proxy." },
      apiKey: {
        type: ["string", "null"],
        maxLength: 1000,
        description: "Write-only: stored encrypted, never returned. On update: absent keeps the saved key, null removes it.",
      },
    },
  } as const;
  const probeBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      providerId: { type: "string", description: "A saved provider; the other fields, when given, replace its values for this call only." },
      kind: { type: "string", enum: [...PROVIDER_KINDS] },
      baseUrl: { type: ["string", "null"], maxLength: 2000 },
      apiKey: { type: ["string", "null"], maxLength: 1000, description: "Just typed (not saved); absent uses the saved key." },
      model: { type: ["string", "null"], maxLength: 200 },
    },
  } as const;
  const idParams = { type: "object", properties: { id: { type: "string" } }, required: ["id"] } as const;
  const errors = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };
  const STATUS: Record<AiSettingsErrorCode, number> = { invalid_input: 400, not_found: 404, conflict: 409 };

  /** A refusal in the service's own words and code. */
  async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof AiSettingsError) {
        reply.code(STATUS[err.code]).send({ error: { code: err.code, message: err.message } });
        return undefined;
      }
      throw err;
    }
  }

  // Before validation, so a caller without the token learns nothing about the bodies.
  const base = { preValidation: fastify.requireAuth };
  // Changing (and testing, which uses the saved keys) is for admins in
  // sign-in mode (decision 51); everyone signed in can read the view.
  const change = { ...base, preHandler: fastify.requireAdmin };

  // A body that fails its schema is answered in the app's error shape. The
  // message names the field, never its value (a key in a bad body stays out
  // of the answer and the log).
  fastify.setErrorHandler((err: Error & { validation?: unknown; statusCode?: number }, _req, reply) => {
    // A bad body (schema, or not JSON at all): the message names the field or
    // the problem, never what was sent.
    if (err.validation || err.statusCode === 400) {
      return reply.code(400).send({ error: { code: "invalid_input", message: err.message } });
    }
    throw err;
  });

  fastify.get(
    "/ai-settings",
    {
      ...base,
      schema: {
        operationId: "ai_settings",
        summary: "The AI settings",
        description:
          "The assistant's providers (keys never included, only `hasKey`), which provider and model the assistant uses, whether it can run, and whether this server can save keys.",
        tags,
        security,
        response: { 200: viewSchema, ...errors },
      },
    },
    async () => service.view(),
  );

  fastify.post(
    "/ai-settings/providers",
    {
      ...change,
      schema: {
        operationId: "ai_add_provider",
        summary: "Add an AI provider",
        description:
          "Anthropic (key required; address only for a proxy) or OpenAI-compatible (address required: OpenAI, OpenRouter, a local Ollama or LM Studio; key optional). " +
          "The key is stored encrypted with SECRETS_KEY; without a usable SECRETS_KEY a key is refused (409).",
        tags,
        security,
        body: { ...providerBody, required: ["name", "kind"] },
        response: { 201: providerSchema, ...errors },
      },
    },
    async (req, reply) => {
      const created = await answer(reply, () => service.addProvider(req.body as ProviderInput));
      if (created) reply.code(201);
      return created;
    },
  );

  fastify.patch(
    "/ai-settings/providers/:id",
    {
      ...change,
      schema: {
        operationId: "ai_update_provider",
        summary: "Change an AI provider",
        description: "Its name, address or key. A new key replaces the saved one, null removes it, leaving it out keeps it. The kind cannot change.",
        tags,
        security,
        params: idParams,
        body: providerBody,
        response: { 200: providerSchema, ...errors },
      },
    },
    async (req, reply) => answer(reply, () => service.updateProvider((req.params as { id: string }).id, req.body as ProviderInput)),
  );

  fastify.delete(
    "/ai-settings/providers/:id",
    {
      ...change,
      schema: {
        operationId: "ai_delete_provider",
        summary: "Remove an AI provider",
        description: "Its key is deleted with it. If the assistant used it, the assistant is off until another is chosen.",
        tags,
        security,
        params: idParams,
        response: { 204: { type: "null", description: "Removed." }, ...errors },
      },
    },
    async (req, reply) => {
      const done = await answer(reply, async () => {
        await service.removeProvider((req.params as { id: string }).id);
        return true;
      });
      if (done) return reply.code(204).send();
    },
  );

  fastify.put(
    "/ai-settings/assistant",
    {
      ...change,
      schema: {
        operationId: "ai_set_assistant",
        summary: "Choose the assistant's provider and model",
        description:
          "providerId null turns the assistant off. The model is required for openai-compatible; Anthropic defaults to claude-opus-5-5. " +
          "maxTokens caps a model turn (null: the provider's default). Applies to the next chat message, no restart. Answers the whole settings view.",
        tags,
        security,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["providerId"],
          properties: {
            providerId: { type: ["string", "null"] },
            model: { type: ["string", "null"], maxLength: 200 },
            maxTokens: { type: ["integer", "null"] },
          },
        },
        response: { 200: viewSchema, ...errors },
      },
    },
    async (req, reply) => answer(reply, () => service.setAssistant(req.body as AssistantInput)),
  );

  fastify.post(
    "/ai-settings/test",
    {
      ...change,
      schema: {
        operationId: "ai_test_provider",
        summary: "Test a provider",
        description:
          "One tiny real call with the saved or just-typed settings (a one-word answer from the model; without a model, the OpenAI-compatible model list). " +
          "Sends no trip data. Answers ok, or one plain sentence on what failed; never the key.",
        tags,
        security,
        body: probeBody,
        response: {
          200: { type: "object", properties: { ok: { type: "boolean" }, message: { type: "string" } }, required: ["ok", "message"] },
          ...errors,
        },
      },
    },
    async (req, reply) => answer(reply, () => service.test(req.body as ProbeInput)),
  );

  fastify.post(
    "/ai-settings/models",
    {
      ...change,
      schema: {
        operationId: "ai_list_models",
        summary: "Models to choose from",
        description:
          "For openai-compatible, the endpoint's own list (GET <address>/models); 409 with a sentence when it does not answer, then type the name. " +
          "For anthropic, suggestions (any model name can be typed). Nothing is stored.",
        tags,
        security,
        body: probeBody,
        response: {
          200: {
            type: "object",
            properties: { models: { type: "array", items: { type: "string" } }, source: { type: "string", enum: ["provider", "suggestions"] } },
            required: ["models", "source"],
          },
          ...errors,
        },
      },
    },
    async (req, reply) => answer(reply, () => service.listModels(req.body as ProbeInput)),
  );
}
