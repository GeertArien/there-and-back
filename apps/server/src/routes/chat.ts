import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ASSISTANT_ACTOR,
  FLOWS,
  ToolError,
  assistantPrompt,
  flowMessage,
  runAssistant,
  type AssistantAi,
  type AssistantEvent,
  type AssistantTools,
  type FlowName,
  type IssueRepo,
  type Services,
} from "@there-and-back/core";
import { TurnRecorder, type ConversationStore } from "../chat/conversations.js";
import { actorFor } from "../plugins/auth.js";
import type { SseStreams } from "../sse.js";
import { ACTOR_HEADER, actorFromHeader } from "./tools.js";

export interface ChatRouteOptions {
  services: Services;
  /**
   * The live snapshot of Settings → AI, read on every request, so a provider
   * chosen there applies to the next message without a restart. No current
   * provider: the assistant is unavailable.
   */
  ai: AssistantAi;
  /**
   * The live snapshot of Settings → Tool servers (decision 53): each run
   * opens a session on it for the servers' tools and closes it at the end.
   * None: the assistant has only the registry's tools.
   */
  tools?: AssistantTools;
  conversations: ConversationStore;
  streams: SseStreams;
  /**
   * FEATURE_REQUESTS_REPO (decision 54). Set, the assistant may file a
   * feature request there when a tool server offers a tool that creates
   * issues; core adds the prompt's section and guards the call.
   */
  featureRequestsRepo?: IssueRepo | null;
  /** Today's date for the prompt, YYYY-MM-DD; the server's date by default. */
  today?: () => string;
}

const CHAT_FLOWS = ["brief_interview", "generate_options", "mix_options"] as const satisfies readonly FlowName[];
export const MAX_MESSAGE_LENGTH = 8000;

/** Whether a flow takes the optional `request` text (mix_options does). */
const takesRequest = (flow: string | undefined) =>
  FLOWS.find((f) => f.name === flow)?.arguments.some((a) => a.name === "request") ?? false;

const ChatBody = z
  .object({
    conversationId: z.string().min(1).max(100).optional(),
    message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).optional(),
    flow: z.enum(CHAT_FLOWS).optional(),
    request: z.string().trim().max(MAX_MESSAGE_LENGTH).optional(),
  })
  .strict()
  .refine((b) => (b.message === undefined) !== (b.flow === undefined), {
    message: "Send either a message or a flow, not both.",
  })
  .refine((b) => b.request === undefined || takesRequest(b.flow), {
    message: "Send request only with a flow that takes one (mix_options).",
  });

/** What a person sees when the provider fails; the real error goes to the log. */
const PROVIDER_FAILED = "The assistant could not answer: the AI provider failed. Please try again in a moment.";

/** The SSE event for one assistant event; null for those the browser does not need. */
function toSse(event: AssistantEvent): [string, unknown] | null {
  switch (event.type) {
    case "text":
      return ["text", { delta: event.delta }];
    case "tool-call":
      // No arguments: they can be long, and the chat only shows the name.
      return ["tool-call", { id: event.id, name: event.name }];
    case "tool-result":
      return ["tool-result", { id: event.id, name: event.name, ok: event.ok, ...(event.error ? { error: event.error } : {}) }];
    case "change":
      return ["change", { changeId: event.changeId, summary: event.summary }];
    case "done":
      return ["done", { reason: event.reason }];
    case "message":
      return null;
  }
}

const errorBody = (code: string, message: string, details?: unknown) => ({
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

/**
 * The in-app assistant over HTTP. Thin: core's `runAssistant` does the work;
 * this keeps the conversation in memory and turns its events into SSE.
 *
 * - `GET /assistant`: whether the chat can run, and the flows it can start.
 * - `POST /trips/:tripId/chat`: one run, answered as server-sent events.
 * - `DELETE /chat/:conversationId`: forgets a conversation.
 */
export async function chatRoutes(fastify: FastifyInstance, options: ChatRouteOptions): Promise<void> {
  const { services, ai, tools, conversations, streams } = options;
  const today = options.today ?? (() => new Date().toISOString().slice(0, 10));
  const security = [{ bearerAuth: [] }];
  const flows = FLOWS.filter((f) => (CHAT_FLOWS as readonly string[]).includes(f.name)).map((f) => ({
    name: f.name,
    title: f.title,
    description: f.description,
  }));

  fastify.get(
    "/assistant",
    {
      preHandler: fastify.requireAuth,
      schema: {
        operationId: "assistant_status",
        summary: "Whether the assistant is available",
        description:
          "Whether the assistant has an AI provider (chosen in Settings → AI, or the scripted demo) and of which kind, and the flows the chat can start.",
        tags: ["assistant"],
        security,
        response: {
          200: {
            type: "object",
            properties: {
              available: { type: "boolean" },
              provider: { type: ["string", "null"], description: 'e.g. "anthropic"; null without a provider.' },
              flows: {
                type: "array",
                items: {
                  type: "object",
                  properties: { name: { type: "string" }, title: { type: "string" }, description: { type: "string" } },
                  required: ["name", "title", "description"],
                },
              },
            },
            required: ["available", "provider", "flows"],
          },
        },
      },
    },
    async () => {
      const current = ai.current();
      return { available: current !== null, provider: current?.kind ?? null, flows };
    },
  );

  fastify.post(
    "/trips/:tripId/chat",
    {
      preHandler: fastify.requireAuth,
      bodyLimit: 64 * 1024,
      // Documentation only; zod checks the body (as for the tool routes).
      validatorCompiler: () => (value) => ({ value }),
      schema: {
        operationId: "chat",
        summary: "Ask the assistant (server-sent events)",
        description:
          "Runs the assistant on one message, or starts a flow, in a conversation about this trip. Send exactly one of `message` and `flow` (with `mix_options`, optionally a `request` text); " +
          "pass the `conversationId` from an earlier answer to carry on (an unknown one starts a new conversation). " +
          "Answers with a text/event-stream: `conversation` {conversationId}, then `text` {delta}, `tool-call` {id, name}, " +
          "`tool-result` {id, name, ok, error?}, `change` {changeId, summary}, and finally `done` {reason}, or `error` {message} when the AI provider fails. " +
          "Errors before the stream: 400 invalid body, 404 unknown trip, 409 a run is already going in this conversation, 503 no AI provider. " +
          "Conversations are kept in memory only (at most 50, two idle hours).",
        tags: ["assistant"],
        security,
        params: { type: "object", properties: { tripId: { type: "string" } }, required: ["tripId"] },
        body: {
          type: "object",
          properties: {
            conversationId: { type: "string", description: "From the `conversation` event of an earlier answer." },
            message: { type: "string", maxLength: MAX_MESSAGE_LENGTH, description: "What the person said." },
            flow: { type: "string", enum: [...CHAT_FLOWS], description: "A flow to start instead of a message." },
            request: {
              type: "string",
              maxLength: MAX_MESSAGE_LENGTH,
              description: "Optional, with mix_options only: what to mix, in the person's words. Without it the assistant asks.",
            },
          },
        },
      },
    },
    async (req, reply) => {
      // Read once per run: a settings change mid-run applies to the next message.
      const provider = ai.current()?.provider;
      if (!provider) {
        return reply
          .code(503)
          .send(errorBody("unavailable", "The assistant is unavailable: no AI provider is set up. Add one in Settings → AI."));
      }
      const parsed = ChatBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return reply.code(400).send(errorBody("invalid_input", issue?.message ?? "Invalid body.", parsed.error.issues));
      }
      const body = parsed.data;
      const { tripId } = req.params as { tripId: string };

      // The assistant acts with the signed-in person's access (decision 51):
      // it sees and changes their trips only, under its own label.
      const actor = actorFor(req, "ai", () => ASSISTANT_ACTOR.label);
      let trip: { id: string; title: string };
      try {
        await services.access.requireTrip(actor, tripId);
        trip = await services.trips.get(tripId, actor);
      } catch (err) {
        if (err instanceof ToolError && err.code === "not_found") return reply.code(404).send(errorBody(err.code, err.message));
        throw err;
      }

      const userId = actor.userId ?? null;
      const conversation = conversations.find(body.conversationId, trip.id, userId) ?? conversations.create(trip.id, userId);
      if (conversation.run) {
        return reply
          .code(409)
          .send(errorBody("conflict", "The assistant is still answering in this conversation. Wait for it, or stop it first."));
      }
      const abort = new AbortController();
      conversation.run = abort;
      conversation.lastUsed = Date.now();

      const content = body.flow
        ? flowMessage(body.flow, trip.id, body.request ? { request: body.request } : {})
        : body.message!;
      const turn = new TurnRecorder(conversation.history, { role: "user", content });
      const { system, tail } = assistantPrompt({ today: today(), trip: { id: trip.id, title: trip.title } });
      // Who asks, for a feature request's last line: the signed-in person, else the name this device sends.
      const featureRequests = options.featureRequestsRepo
        ? { repo: options.featureRequestsRepo, requester: req.user?.displayName ?? actorFromHeader(req.headers[ACTOR_HEADER]).label }
        : null;

      // This run's tool servers: tools listed once at its start, connections
      // closed when it ends, whatever happens.
      const remote = tools?.session();
      const stream = streams.start(reply);
      // The client left (or the server is closing): stop the model.
      stream.onClose(() => abort.abort());
      stream.send("conversation", { conversationId: conversation.id });

      try {
        for await (const event of runAssistant(
          { provider, services, actor, featureRequests, ...(remote ? { remote } : {}) },
          { system, systemTail: tail, history: [...conversation.history], signal: abort.signal },
        )) {
          if (event.type === "message") turn.add(event.message);
          const out = toSse(event);
          if (out) stream.send(out[0], out[1]);
        }
      } catch (err) {
        // An abort surfaces as an error from the provider; nobody is listening then.
        if (!abort.signal.aborted) {
          req.log.error({ err }, "assistant run failed");
          stream.send("error", { message: PROVIDER_FAILED });
        }
      } finally {
        turn.finish();
        await remote?.close().catch((err: unknown) => req.log.warn({ err }, "closing the tool servers failed"));
        conversation.run = null;
        conversation.lastUsed = Date.now();
        stream.end();
      }
    },
  );

  fastify.delete(
    "/chat/:conversationId",
    {
      preHandler: fastify.requireAuth,
      schema: {
        operationId: "delete_conversation",
        summary: "Forget a conversation",
        description: "Drops a conversation from memory, stopping its run if one is going. The trip's changes stay.",
        tags: ["assistant"],
        security,
        params: { type: "object", properties: { conversationId: { type: "string" } }, required: ["conversationId"] },
        response: {
          204: { type: "null", description: "Forgotten." },
          404: {
            type: "object",
            description: "No such conversation.",
            properties: {
              error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] },
            },
            required: ["error"],
          },
        },
      },
    },
    async (req, reply) => {
      const { conversationId } = req.params as { conversationId: string };
      // Someone else's conversation reads as not there.
      const userId = req.user?.id ?? null;
      if (conversations.get(conversationId)?.userId !== userId || !conversations.delete(conversationId)) {
        return reply.code(404).send(errorBody("not_found", "No such conversation; it may have ended already."));
      }
      return reply.code(204).send();
    },
  );
}
