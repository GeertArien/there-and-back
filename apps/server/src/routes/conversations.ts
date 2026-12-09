import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ToolError, type Actor, type AssistantAi, type ConversationService } from "@there-and-back/core";
import { actorFor } from "../plugins/auth.js";
import { ACTOR_HEADER, STATUS, actorFromHeader } from "./tools.js";

export interface ConversationRouteOptions {
  /** Null when the app was built without them (some tests): every route answers 503. */
  conversations: ConversationService | null;
  /** The live AI snapshot: compaction asks the provider for a summary. */
  ai: AssistantAi;
}

const errorBody = (code: string, message: string, details?: unknown) => ({
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

/** The person asking: the signed-in user, or the name this device sends (decision 8). */
export function personOf(req: FastifyRequest): Actor {
  return actorFor(req, "person", () => actorFromHeader(req.headers[ACTOR_HEADER]).label);
}

/** A refusal from core in its own words, with the tools' status codes; anything else is a 500. */
export async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ToolError) return reply.code(STATUS[err.code]).send(errorBody(err.code, err.message, err.details));
    throw err;
  }
}

const CreateBody = z
  .object({
    title: z.string().max(500).optional(),
    subjectType: z.enum(["trip", "itinerary", "place"]).optional(),
    subjectId: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();
const RenameBody = z.object({ title: z.string().max(500) }).strict();
const ListQuery = z.object({
  subjectType: z.string().max(20).optional(),
  subjectId: z.string().max(100).optional(),
});
const PageQuery = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const SHAPES = {
  conversation:
    "A conversation is `{id, tripId, title, subject: {type: trip|itinerary|place, id|null, name, exists}, createdBy: {kind, label, userId?}, createdAt, lastMessageAt, messageCount, busy}`.",
  message:
    "A message is `{id, seq, role: user|assistant|summary, status: done|running|interrupted|failed, author: {kind, label, userId?}, text, flow: {name, title}|null, " +
    "context: {view, itineraryId?, placeId?, stopId?, legIndex?}|null, parts: [{type: text, text} | {type: tool, id, name, ok} | {type: change, changeId, summary, undone}], " +
    "doneReason, error, createdAt}`. A `summary` marks where compaction starts to apply: the assistant reads it instead of every message before it, which are still shown.",
};

/**
 * The assistant's stored conversations (decision 58), shared by the trip's
 * members. Routes, not tools: no LLM can list, read or delete them. Every
 * route checks the trip with the central access rule (`not_found` for
 * someone who is not a member, as for an id that does not exist).
 */
export async function conversationRoutes(fastify: FastifyInstance, options: ConversationRouteOptions): Promise<void> {
  const { ai } = options;
  const security = [{ bearerAuth: [] }];
  const tags = ["assistant"];
  const tripParams = { type: "object", properties: { tripId: { type: "string" } }, required: ["tripId"] } as const;
  const idParams = { type: "object", properties: { conversationId: { type: "string" } }, required: ["conversationId"] } as const;
  // Documentation only; zod checks the input (as for the tool routes).
  const loose = { validatorCompiler: () => (value: unknown) => ({ value }) };

  function service(reply: FastifyReply): ConversationService | null {
    if (options.conversations) return options.conversations;
    void reply.code(503).send(errorBody("unavailable", "Conversations are not available on this server."));
    return null;
  }

  function parse<T>(schema: z.ZodType<T>, value: unknown, reply: FastifyReply): T | null {
    const parsed = schema.safeParse(value ?? {});
    if (parsed.success) return parsed.data;
    void reply.code(400).send(errorBody("invalid_input", parsed.error.issues[0]?.message ?? "Invalid input.", parsed.error.issues));
    return null;
  }

  fastify.get(
    "/trips/:tripId/conversations",
    {
      preHandler: fastify.requireAuth,
      ...loose,
      schema: {
        operationId: "list_conversations",
        summary: "The trip's conversations with the assistant",
        description: `Newest activity first, as \`{conversations: [...]}\`. ${SHAPES.conversation} Optionally only those about one subject: \`?subjectType=place&subjectId=…\` (or \`subjectType=trip\`).`,
        tags,
        security,
        params: tripParams,
        querystring: { type: "object", properties: { subjectType: { type: "string" }, subjectId: { type: "string" } } },
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      const query = parse(ListQuery, req.query, reply);
      if (!conversations || !query) return reply;
      const { tripId } = req.params as { tripId: string };
      return answer(reply, async () => ({ conversations: await conversations.list(personOf(req), tripId, query) }));
    },
  );

  fastify.post(
    "/trips/:tripId/conversations",
    {
      preHandler: fastify.requireAuth,
      ...loose,
      schema: {
        operationId: "create_conversation",
        summary: "Start a conversation",
        description: `Starts an empty conversation, optionally about an itinerary or a place of this trip (its subject, a label and the assistant's focus). Answers 201 with the conversation. ${SHAPES.conversation}`,
        tags,
        security,
        params: tripParams,
        body: {
          type: "object",
          properties: {
            title: { type: "string", description: 'At most 120 characters; "New conversation" by default.' },
            subjectType: { type: "string", enum: ["trip", "itinerary", "place"] },
            subjectId: { type: ["string", "null"], description: "The itinerary or place, with subjectType." },
          },
        },
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      const body = parse(CreateBody, req.body, reply);
      if (!conversations || !body) return reply;
      const { tripId } = req.params as { tripId: string };
      return answer(reply, async () => reply.code(201).send(await conversations.create(personOf(req), tripId, body)));
    },
  );

  fastify.patch(
    "/conversations/:conversationId",
    {
      preHandler: fastify.requireAuth,
      ...loose,
      schema: {
        operationId: "rename_conversation",
        summary: "Rename a conversation",
        description: `Any member of the trip may. Answers the conversation. ${SHAPES.conversation}`,
        tags,
        security,
        params: idParams,
        body: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      const body = parse(RenameBody, req.body, reply);
      if (!conversations || !body) return reply;
      const { conversationId } = req.params as { conversationId: string };
      return answer(reply, () => conversations.rename(personOf(req), conversationId, body.title));
    },
  );

  fastify.delete(
    "/conversations/:conversationId",
    {
      preHandler: fastify.requireAuth,
      schema: {
        operationId: "delete_conversation",
        summary: "Delete a conversation",
        description:
          "Any member of the trip may; it cannot be undone (chat is not in the change log). The changes the assistant made stay. 409 while it is answering. Answers 204.",
        tags,
        security,
        params: idParams,
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      if (!conversations) return reply;
      const { conversationId } = req.params as { conversationId: string };
      return answer(reply, async () => {
        await conversations.delete(personOf(req), conversationId);
        return reply.code(204).send();
      });
    },
  );

  fastify.get(
    "/conversations/:conversationId/messages",
    {
      preHandler: fastify.requireAuth,
      ...loose,
      schema: {
        operationId: "conversation_messages",
        summary: "A conversation's messages",
        description:
          `Everything needed to show the thread again, oldest first: \`{conversation, messages, hasMore}\`. ${SHAPES.conversation} ${SHAPES.message} ` +
          "The newest 100 by default (`limit`, at most 500); with `hasMore`, ask again with `before` = the first message's seq.",
        tags,
        security,
        params: idParams,
        querystring: { type: "object", properties: { before: { type: "integer" }, limit: { type: "integer" } } },
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      const query = parse(PageQuery, req.query, reply);
      if (!conversations || !query) return reply;
      const { conversationId } = req.params as { conversationId: string };
      return answer(reply, () => conversations.messages(personOf(req), conversationId, query));
    },
  );

  fastify.post(
    "/conversations/:conversationId/compact",
    {
      preHandler: fastify.requireAuth,
      schema: {
        operationId: "compact_conversation",
        summary: "Compact a conversation",
        description:
          "The AI provider summarises the conversation so far; from then on the assistant reads the summary instead of those messages, which stay and are still shown. " +
          "Answers `{compacted, summary}` (`compacted: false`, `summary: null` when there was nothing new to summarise; `summary` is a message with role `summary`). " +
          "409 while it is answering, 503 without an AI provider or when the provider fails (nothing is lost then).",
        tags,
        security,
        params: idParams,
      },
    },
    async (req, reply) => {
      const conversations = service(reply);
      if (!conversations) return reply;
      const provider = ai.current()?.provider;
      if (!provider) {
        return reply.code(503).send(errorBody("unavailable", "The assistant is unavailable: no AI provider is set up. Add one in Settings → AI."));
      }
      const { conversationId } = req.params as { conversationId: string };
      return answer(reply, () =>
        conversations.compact(personOf(req), conversationId, provider, { onError: (what, err) => req.log.error({ err }, what) }),
      );
    },
  );
}
