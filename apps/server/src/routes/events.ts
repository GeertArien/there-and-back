import type { FastifyInstance } from "fastify";
import { ToolError, type Actor, type Services, type TripEvent } from "@there-and-back/core";
import type { FeedItem, TripFeed } from "../live/trip-feed.js";
import { actorFor } from "../plugins/auth.js";
import type { SseStream, SseStreams } from "../sse.js";

export interface EventRouteOptions {
  feed: TripFeed;
  streams: SseStreams;
  /** For the access checks and the per-user stream (decision 51). */
  services: Services;
}

/**
 * `GET /events?tripId=…`: live changes to one trip as server-sent events.
 * First `hello` with the trip's highest change seq, then one `change` per
 * change or undo (see `TripFeed` for where they come from). The stream
 * stays open until the client leaves or the server stops.
 *
 * In sign-in mode the caller must be a member of the trip (404 otherwise,
 * as for a trip that does not exist). Someone who loses access while the
 * stream is open (unshared, or they left) gets one `access` event with
 * `change: "revoked"` and the stream ends; nothing of the trip after that
 * reaches them.
 *
 * `GET /events` without a tripId, sign-in mode only: the caller's own
 * stream, `hello` and then an `access` event whenever a trip is shared with
 * them or they lose access to one, so a trips list can follow.
 */
export async function eventRoutes(fastify: FastifyInstance, options: EventRouteOptions): Promise<void> {
  const { feed, streams, services } = options;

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
          "then `event: change` with `data: {tripId, seq, changeId, action, summary, actor: {kind, label, userId?}}` for every change and undo " +
          '(`action` is the tool name, `"undo"`, or `"external"` for changes made by another process, noticed within a few seconds). ' +
          "`event: refresh` with `data: {tripId, reason: \"place-details\"}` when a place's region or pictures arrived from a background lookup: not a change (nothing to show or undo), refetch quietly. " +
          "`event: conversation` with `data: {tripId, conversationId, kind, by: {kind, label, userId?}}` when one of the trip's conversations with the assistant changed " +
          "(`kind`: created, message, renamed, deleted, busy, idle): not a change to the trip either (no notice), refetch the conversation or the list. " +
          'With sign-in, losing access to the trip ends the stream after `event: access` with `data: {tripId, change: "revoked"}`; ' +
          "without a tripId, the stream sends `access` events `{tripId, change, summary}` for the caller's own trips. " +
          "A `: ping` comment every 25 s keeps proxies from closing it. 404 before the stream for an unknown trip.",
        tags: ["live"],
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: { tripId: { type: "string", description: "The trip to follow; leave out for your own access changes (sign-in mode)." } },
        },
      },
    },
    async (req, reply) => {
      const actor: Actor = actorFor(req, "person", () => "Someone");
      const tripId = (req.query as { tripId?: unknown }).tripId;
      if (tripId === undefined && actor.userId) return userStream(actor.userId, reply);
      if (typeof tripId !== "string" || tripId.trim() === "") {
        return reply.code(400).send({ error: { code: "invalid_input", message: "The tripId query parameter is required." } });
      }

      // Changes that arrive between subscribing and opening the stream wait here.
      let stream: SseStream | null = null;
      const early: FeedItem[] = [];
      const send = (s: SseStream, event: FeedItem) => {
        if (!("type" in event)) s.send("change", event);
        else if (event.type === "refresh") s.send("refresh", { tripId: event.tripId, reason: event.reason });
        else s.send("conversation", { tripId: event.tripId, conversationId: event.conversationId, kind: event.kind, by: event.by });
      };
      let revoked = false;
      // One event at a time, in order: an external change needs a lookup first.
      let queue = Promise.resolve();
      const revoke = () => {
        if (revoked) return;
        revoked = true;
        stream?.send("access", { tripId, change: "revoked" });
        stream?.end();
      };
      const deliver = async (event: FeedItem) => {
        if (revoked) return;
        if (actor.userId && !("type" in event)) {
          if (event.access?.userId === actor.userId && event.access.change === "revoked") return revoke();
          // A change from another process may have been an unsharing too.
          if (event.action === "external" && !(await services.access.canSee(actor, tripId))) return revoke();
        }
        if (stream) send(stream, event);
        else early.push(event);
      };
      const listener = (event: FeedItem) => {
        queue = queue.then(() => deliver(event)).catch(() => undefined);
      };

      let subscription: Awaited<ReturnType<TripFeed["subscribe"]>>;
      try {
        await services.access.requireTrip(actor, tripId);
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
      for (const event of early.splice(0)) send(stream, event);
      if (revoked) stream.end();
    },
  );

  /** Sign-in mode, no tripId: tell this user when they gain or lose a trip. */
  function userStream(userId: string, reply: Parameters<SseStreams["start"]>[0]) {
    const stream = streams.start(reply);
    const unsubscribe = services.events.subscribe((e: TripEvent) => {
      if (e.access?.userId === userId) stream.send("access", { tripId: e.tripId, change: e.access.change, summary: e.summary });
    });
    stream.onClose(unsubscribe);
    stream.send("hello", { userId });
  }
}
