import type { FastifyInstance } from "fastify";
import { ToolError } from "@there-and-back/core";
import type { FeedEvent, TripFeed } from "../live/trip-feed.js";
import type { SseStream, SseStreams } from "../sse.js";

export interface EventRouteOptions {
  feed: TripFeed;
  streams: SseStreams;
}

/**
 * `GET /events?tripId=…`: live changes to one trip as server-sent events.
 * First `hello` with the trip's highest change seq, then one `change` per
 * change or undo (see `TripFeed` for where they come from). The stream
 * stays open until the client leaves or the server stops.
 */
export async function eventRoutes(fastify: FastifyInstance, options: EventRouteOptions): Promise<void> {
  const { feed, streams } = options;

  fastify.get(
    "/events",
    {
      preHandler: fastify.requireAuth,
      // Documentation only; the handler checks the query itself.
      validatorCompiler: () => (value) => ({ value }),
      schema: {
        operationId: "trip_events",
        summary: "Live changes to a trip (server-sent events)",
        description:
          "A text/event-stream that stays open. First `event: hello` with `data: {tripId, seq}` (the trip's highest change seq, 0 with none), " +
          "then `event: change` with `data: {tripId, seq, changeId, action, summary, actor: {kind, label}}` for every change and undo " +
          '(`action` is the tool name, `"undo"`, or `"external"` for changes made by another process, noticed within a few seconds). ' +
          "A `: ping` comment every 25 s keeps proxies from closing it. 404 before the stream for an unknown trip.",
        tags: ["live"],
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: { tripId: { type: "string", description: "The trip to follow." } },
          required: ["tripId"],
        },
      },
    },
    async (req, reply) => {
      const tripId = (req.query as { tripId?: unknown }).tripId;
      if (typeof tripId !== "string" || tripId.trim() === "") {
        return reply.code(400).send({ error: { code: "invalid_input", message: "The tripId query parameter is required." } });
      }

      // Changes that arrive between subscribing and opening the stream wait here.
      let stream: SseStream | null = null;
      const early: FeedEvent[] = [];
      const listener = (event: FeedEvent) => (stream ? stream.send("change", event) : early.push(event));

      let subscription: Awaited<ReturnType<TripFeed["subscribe"]>>;
      try {
        subscription = await feed.subscribe(tripId, listener);
      } catch (err) {
        if (err instanceof ToolError && err.code === "not_found") {
          return reply.code(404).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }

      stream = streams.start(reply);
      stream.onClose(subscription.unsubscribe);
      stream.send("hello", { tripId, seq: subscription.seq });
      for (const event of early.splice(0)) stream.send("change", event);
    },
  );
}
