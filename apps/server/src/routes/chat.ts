import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ASSISTANT_ACTOR,
  FLOWS,
  ToolError,
  type AssistantAi,
  type AssistantTools,
  type ConversationRunEvent,
  type ConversationService,
  type FlowName,
  type IssueRepo,
} from "@there-and-back/core";
import { actorFor } from "../plugins/auth.js";
import type { SseStreams } from "../sse.js";
import { personOf } from "./conversations.js";
import { STATUS } from "./tools.js";

export interface ChatRouteOptions {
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
  /** The stored conversations (decision 58); null: the chat answers 503. */
  conversations: ConversationService | null;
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
    // Checked against the trip in core; a bad shape is dropped there, not refused.
    context: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine((b) => (b.message === undefined) !== (b.flow === undefined), {
    message: "Send either a message or a flow, not both.",
  })
  .refine((b) => b.request === undefined || takesRequest(b.flow), {
    message: "Send request only with a flow that takes one (mix_options).",
  });

/** The SSE event for one run event. */
function toSse(event: ConversationRunEvent): [string, unknown] {
  switch (event.type) {
    case "conversation":
      return ["conversation", { conversationId: event.conversationId, created: event.created }];
    case "compaction":
      return ["compaction", { ok: event.ok, message: event.message }];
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
    case "error":
      return ["error", { message: event.message }];
  }
}

const errorBody = (code: string, message: string, details?: unknown) => ({
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

/**
 * The in-app assistant over HTTP. Thin: core's ConversationService stores
 * the conversation and runs the assistant; this turns its events into SSE.
 *
 * - `GET /assistant`: whether the chat can run, and the flows it can start.
 * - `POST /trips/:tripId/chat`: one run in a stored conversation, answered as server-sent events.
 */
export async function chatRoutes(fastify: FastifyInstance, options: ChatRouteOptions): Promise<void> {
  const { ai, tools, conversations, streams } = options;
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
          "Whether the assistant has an AI provider (chosen in Settings → AI, or the scripted demo) and of which kind, the flows the chat can start, " +
          "and whether conversations can be compacted (which needs the provider).",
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
              compaction: { type: "boolean", description: "POST /conversations/:id/compact can run (decision 58)." },
            },
            required: ["available", "provider", "flows", "compaction"],
          },
        },
      },
    },
    async () => {
      const current = ai.current();
      return { available: current !== null, provider: current?.kind ?? null, flows, compaction: current !== null && conversations !== null };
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
          "Runs the assistant on one message, or starts a flow, in a stored conversation about this trip (decision 58). Send exactly one of `message` and `flow` (with `mix_options`, optionally a `request` text); " +
          "pass a `conversationId` to carry on in it (one that is unknown or of another trip starts a new conversation, titled after the message), " +
          "and `context` for where the person is: `{view, itineraryId?, placeId?, stopId?, legIndex?}` (ids not of this trip are dropped). " +
          "Answers with a text/event-stream: `conversation` {conversationId, created}, `compaction` {ok, message} when a long conversation was (or could not be) summarised first, " +
          "then `text` {delta}, `tool-call` {id, name}, `tool-result` {id, name, ok, error?}, `change` {changeId, summary}, and finally `done` {reason}, or `error` {message} when the AI provider fails. " +
          "Errors before the stream: 400 invalid body, 404 unknown trip, 409 a run is already going in this conversation (or it is full), 503 no AI provider. " +
          "The person's message is stored as soon as the run starts; the answer as it goes. When the client leaves, the run stops and the answer is kept as interrupted.",
        tags: ["assistant"],
        security,
        params: { type: "object", properties: { tripId: { type: "string" } }, required: ["tripId"] },
        body: {
          type: "object",
          properties: {
            conversationId: { type: "string", description: "A conversation of this trip." },
            message: { type: "string", maxLength: MAX_MESSAGE_LENGTH, description: "What the person said." },
            flow: { type: "string", enum: [...CHAT_FLOWS], description: "A flow to start instead of a message." },
            request: {
              type: "string",
              maxLength: MAX_MESSAGE_LENGTH,
              description: "Optional, with mix_options only: what to mix, in the person's words. Without it the assistant asks.",
            },
            context: {
              type: "object",
              description: "Where the person is: {view, itineraryId?, placeId?, stopId?, legIndex?}; view is e.g. brief, itineraries, itinerary, leg, places, place, stop.",
            },
          },
        },
      },
    },
    async (req, reply) => {
      // Read once per run: a settings change mid-run applies to the next message.
      const provider = ai.current()?.provider;
      if (!provider || !conversations) {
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

      const person = personOf(req);
      // The assistant acts with the signed-in person's access (decision 51):
      // it sees and changes their trips only, under its own label.
      const assistant = actorFor(req, "ai", () => ASSISTANT_ACTOR.label);
      // Who asks, for a feature request's last line: the signed-in person, else the name this device sends.
      const featureRequests = options.featureRequestsRepo ? { repo: options.featureRequestsRepo, requester: person.label } : null;
      const abort = new AbortController();
      // This run's tool servers: tools listed once at its start, connections
      // closed when it ends, whatever happens.
      const remote = tools?.session();
      const closeRemote = () => remote?.close().catch((err: unknown) => req.log.warn({ err }, "closing the tool servers failed"));
      let run;
      try {
        run = await conversations.send({
          tripId,
          ...(body.conversationId ? { conversationId: body.conversationId } : {}),
          ...(body.flow ? { flow: { name: body.flow, ...(body.request ? { request: body.request } : {}) } } : { message: body.message! }),
          ...(body.context ? { context: body.context } : {}),
          person,
          assistant,
          provider,
          ...(remote ? { remote } : {}),
          featureRequests,
          today: today(),
          signal: abort.signal,
          onError: (what, err) => req.log.error({ err }, what),
        });
      } catch (err) {
        await closeRemote();
        if (err instanceof ToolError) return reply.code(STATUS[err.code]).send(errorBody(err.code, err.message, err.details));
        throw err;
      }

      const stream = streams.start(reply);
      // The client left (or the server is closing): stop the model. What
      // finished is stored; the answer is kept as interrupted.
      stream.onClose(() => abort.abort());
      try {
        for await (const event of run.events) {
          const [name, data] = toSse(event);
          stream.send(name, data);
        }
      } finally {
        await closeRemote();
        stream.end();
      }
    },
  );
}
