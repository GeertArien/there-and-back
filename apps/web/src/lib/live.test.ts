import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { LiveConnection, backoffDelay, isMine, liveHandler, muteLiveNotices, myActorLabel, onLiveConversation, reactTo, toLiveEvent, type LiveEvent } from "./live";
import { queryKeys } from "./queries/keys";
import { authStore } from "./stores/auth";
import { settingsStore } from "./stores/settings";
import { toast } from "./stores/toast";
import type { Actor } from "./types";

const change = (actor: Actor, tripId = "t1"): LiveEvent => ({
  type: "change",
  tripId,
  seq: 5,
  changeId: "c5",
  action: "choose_itinerary",
  summary: 'Chose "Slow North"',
  actor,
});

describe("live events", () => {
  it("reads hello and change messages, and ignores anything else", () => {
    expect(toLiveEvent({ event: "hello", data: '{"tripId":"t1","seq":3}' })).toEqual({ type: "hello", tripId: "t1", seq: 3 });
    expect(
      toLiveEvent({
        event: "change",
        data: '{"tripId":"t1","seq":4,"changeId":"c4","action":"undo","summary":"Undid: x","actor":{"kind":"ai","label":"Assistant"}}',
      }),
    ).toEqual({ type: "change", tripId: "t1", seq: 4, changeId: "c4", action: "undo", summary: "Undid: x", actor: { kind: "ai", label: "Assistant" } });
    expect(toLiveEvent({ event: "refresh", data: '{"tripId":"t1","reason":"place-details"}' })).toEqual({ type: "refresh", tripId: "t1" });
    expect(reactTo({ type: "refresh", tripId: "t1" }, { tripId: "t1", myName: "Ann" })).toEqual({ invalidate: true, notice: null });
    expect(reactTo({ type: "refresh", tripId: "t2" }, { tripId: "t1", myName: "Ann" })).toEqual({ invalidate: false, notice: null });
    expect(toLiveEvent({ event: "message", data: "{}" })).toBeNull();
    expect(toLiveEvent({ event: "change", data: "not json" })).toBeNull();
    expect(toLiveEvent({ event: "hello", data: '{"seq":1}' })).toBeNull();
  });

  it("refetches on every change; tells me only about other people's and the AI's", () => {
    const ctx = { tripId: "t1", myName: "Ann" };
    expect(reactTo(change({ kind: "person", label: "Ann" }), ctx)).toEqual({ invalidate: true, notice: null });
    expect(reactTo(change({ kind: "person", label: "Ben" }), ctx)).toEqual({ invalidate: true, notice: 'Chose "Slow North"' });
    expect(reactTo(change({ kind: "ai", label: "Ann" }), ctx)).toEqual({ invalidate: true, notice: 'Chose "Slow North"' });
    expect(reactTo(change({ kind: "person", label: "Ben" }, "t2"), ctx)).toEqual({ invalidate: false, notice: null });
  });

  it("compares with my name as the server logs it", () => {
    expect(myActorLabel(" Čapek ")).toBe("Capek");
    expect(myActorLabel("")).toBe("Someone");
    const ctx = { tripId: "t1", myName: "Čapek" };
    expect(reactTo(change({ kind: "person", label: "Capek" }), ctx).notice).toBeNull();
  });

  it("refetches quietly on every hello, the first one included: the page's data may predate the stream", () => {
    const hello: LiveEvent = { type: "hello", tripId: "t1", seq: 9 };
    expect(reactTo(hello, { tripId: "t1", myName: "Ann" })).toEqual({ invalidate: true, notice: null });
    expect(reactTo({ ...hello, tripId: "t2" }, { tripId: "t1", myName: "Ann" }).invalidate).toBe(false);
  });

  it("signed in, reads my own stream's hello and access events, and who made a change", () => {
    expect(toLiveEvent({ event: "hello", data: '{"userId":"u1"}' })).toEqual({ type: "user-hello", userId: "u1" });
    expect(toLiveEvent({ event: "access", data: '{"tripId":"t1","change":"granted","summary":"Shared the trip with Bob (bob)"}' })).toEqual({
      type: "access",
      tripId: "t1",
      change: "granted",
      summary: "Shared the trip with Bob (bob)",
    });
    // The trip's own stream sends no summary.
    expect(toLiveEvent({ event: "access", data: '{"tripId":"t1","change":"revoked"}' })).toEqual({
      type: "access",
      tripId: "t1",
      change: "revoked",
      summary: null,
    });
    expect(toLiveEvent({ event: "access", data: '{"tripId":"t1","change":"maybe"}' })).toBeNull();
    const parsed = toLiveEvent({
      event: "change",
      data: '{"tripId":"t1","seq":4,"changeId":"c4","action":"update_brief","summary":"x","actor":{"kind":"person","label":"Ann","userId":"u1"}}',
    });
    expect(parsed).toMatchObject({ actor: { kind: "person", label: "Ann", userId: "u1" } });
  });

  it("signed in, my own change is the one with my user id, not my name: two people may share one", () => {
    const ctx = { tripId: "t1", myName: "", myUserId: "u-ann" };
    expect(reactTo(change({ kind: "person", label: "Ann", userId: "u-ann" }), ctx).notice).toBeNull();
    expect(reactTo(change({ kind: "person", label: "Ann", userId: "u-other-ann" }), ctx).notice).toBe('Chose "Slow North"');
    // The assistant working for me is still worth a notice outside its chat.
    expect(reactTo(change({ kind: "ai", label: "Assistant", userId: "u-ann" }), ctx).notice).toBe('Chose "Slow North"');
    expect(isMine({ kind: "person", label: "Ann" }, ctx)).toBe(false);
    expect(reactTo({ type: "access", tripId: "t1", change: "revoked", summary: null }, ctx)).toEqual({ invalidate: false, notice: null });
  });

  it("backs off 1 s, 2 s, 4 s, 8 s, then 10 s", () => {
    expect([0, 1, 2, 3, 4, 9].map((n) => backoffDelay(n))).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
  });
});

describe("liveHandler: invalidation through the query client", () => {
  beforeEach(() => settingsStore.save({ name: "Ann", token: "" }));
  afterEach(() => vi.restoreAllMocks());

  it("refetches the trip's shown queries and the trip list; leaves other trips alone", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const fetched: string[] = [];
    const watch = (key: readonly unknown[]) => {
      const observer = new QueryObserver(client, {
        queryKey: key,
        queryFn: async () => {
          fetched.push(key.join("/"));
          return 1;
        },
      });
      return observer.subscribe(() => {});
    };
    const stops = [watch(queryKeys.itineraries("t1")), watch(queryKeys.tripDetail("t1")), watch(queryKeys.trips), watch(queryKeys.tripDetail("t2"))];
    const idle = () => vi.waitFor(() => expect(client.isFetching()).toBe(0));
    await idle();
    fetched.length = 0;

    const info = vi.spyOn(toast, "info");
    liveHandler(client, "t1")(change({ kind: "person", label: "Ben" }));
    await idle();
    expect(fetched.sort()).toEqual(["trip/t1/detail", "trip/t1/itineraries", "trips"]);
    expect(info).toHaveBeenCalledWith('Chose "Slow North"');

    fetched.length = 0;
    info.mockClear();
    liveHandler(client, "t1")(change({ kind: "person", label: "Ann" }));
    await idle();
    expect(fetched).toHaveLength(3);
    expect(info).not.toHaveBeenCalled();

    // A hello refetches too, with no notice.
    fetched.length = 0;
    liveHandler(client, "t1")({ type: "hello", tripId: "t1", seq: 3 });
    await idle();
    expect(fetched).toHaveLength(3);
    expect(info).not.toHaveBeenCalled();
    stops.forEach((s) => s());
  });

  it("a change while a page's first fetch is in flight is not lost: that query refetches once its fetch lands", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    // The server's itineraries: what each fetch reads at the moment it starts.
    let chosen = "Slow North";
    const reads: string[] = [];
    let land!: () => void;
    const observer = new QueryObserver(client, {
      queryKey: queryKeys.itineraries("t1"),
      queryFn: async () => {
        const read = chosen;
        reads.push(read);
        // The first fetch has read the server but not landed yet.
        if (reads.length === 1) await new Promise<void>((resolve) => (land = resolve));
        return read;
      },
    });
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(reads).toHaveLength(1));

    chosen = "Grand North";
    liveHandler(client, "t1")(change({ kind: "person", label: "Ben" }));
    land();
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("Grand North"));
    expect(reads).toEqual(["Slow North", "Grand North"]);
    stop();
  });

  it("a change between a page's first load and its stream opening shows after the first hello", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    let chosen = "Slow North";
    const observer = new QueryObserver(client, { queryKey: queryKeys.itineraries("t1"), queryFn: async () => chosen });
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("Slow North"));

    // Changed before the stream listened: no change event, only the hello.
    chosen = "Grand North";
    liveHandler(client, "t1")({ type: "hello", tripId: "t1", seq: 4 });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("Grand North"));
    stop();
  });

  it("keeps a muted notice quiet (the chat already lists it), and still refetches", async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const info = vi.spyOn(toast, "info");
    const unmute = muteLiveNotices((e) => e.type === "change" && e.actor.kind === "ai");
    liveHandler(client, "t1")(change({ kind: "ai", label: "Assistant" }));
    expect(info).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalled();
    unmute();
    liveHandler(client, "t1")(change({ kind: "ai", label: "Assistant" }));
    expect(info).toHaveBeenCalledWith('Chose "Slow North"');
  });

  it("signed in, knows my own changes by the signed-in user, whatever this device's name says", () => {
    const auth = authStore as unknown as { setState(s: object): void };
    auth.setState({ mode: "oidc", user: { id: "u-ann", username: "ann", displayName: "Ann", email: null, isAdmin: false } });
    try {
      const client = new QueryClient();
      const info = vi.spyOn(toast, "info");
      liveHandler(client, "t1")(change({ kind: "person", label: "Ann", userId: "u-ann" }));
      expect(info).not.toHaveBeenCalled();
      // Another Ann, with the same display name as mine and this device's name.
      liveHandler(client, "t1")(change({ kind: "person", label: "Ann", userId: "u-ann-2" }));
      expect(info).toHaveBeenCalledWith('Chose "Slow North"');
    } finally {
      auth.setState({ mode: "single-user", user: null });
    }
  });
});

/** A response whose body the test writes to, chunk by chunk. */
function streamResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  };
}

describe("LiveConnection", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("retries quietly with backoff while the endpoint answers 404, and stops when told", async () => {
    const open = vi.fn(async () => new Response('{"error":"Not found"}', { status: 404 }));
    const onEvent = vi.fn();
    const connection = new LiveConnection({ open, onEvent });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(open).toHaveBeenCalledTimes(2); // after 1 s
    await vi.advanceTimersByTimeAsync(2000);
    expect(open).toHaveBeenCalledTimes(3); // after 2 s more
    await vi.advanceTimersByTimeAsync(4000 + 8000 + 10_000);
    expect(open).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(open).toHaveBeenCalledTimes(7); // capped at 10 s
    connection.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(open).toHaveBeenCalledTimes(7);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("wake() retries at once with the backoff reset", async () => {
    const open = vi.fn(async () => new Response(null, { status: 404 }));
    const connection = new LiveConnection({ open, onEvent: () => {} });
    connection.start();
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
    expect(open).toHaveBeenCalledTimes(4); // now waiting 8 s
    connection.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(6); // back to 1 s
    connection.stop();
  });

  it("hands over events as they stream in; after a dropped stream it reconnects and says hello again", async () => {
    const first = streamResponse();
    const second = streamResponse();
    const open = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    const events: LiveEvent[] = [];
    const connection = new LiveConnection({ open, onEvent: (e) => events.push(e) });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);

    first.write('event: hello\ndata: {"tripId":"t1","seq":1}\n\n: ping\n\nevent: change\ndata: {"tripId":"t1","seq":2,');
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual([{ type: "hello", tripId: "t1", seq: 1 }]);
    first.write('"changeId":"c2","action":"add_stop","summary":"Added York","actor":{"kind":"ai","label":"Assistant"}}\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(events[1]).toMatchObject({ type: "change", summary: "Added York" });

    first.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(2);
    second.write('event: hello\ndata: {"tripId":"t1","seq":2}\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(events[2]).toEqual({ type: "hello", tripId: "t1", seq: 2 });
    connection.stop();
  });

  it("gives up on a stream that has gone silent for a minute, and reconnects", async () => {
    const first = streamResponse();
    const open = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValue(new Response(null, { status: 404 }));
    const connection = new LiveConnection({ open, onEvent: () => {} });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    first.write(": ping\n\n");
    await vi.advanceTimersByTimeAsync(59_000);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000 + 1000);
    expect(open).toHaveBeenCalledTimes(2);
    connection.stop();
  });
});

describe("conversation events (decision 58)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("are read, hand on to the chat, and neither refetch nor show a notice", async () => {
    expect(
      toLiveEvent({ event: "conversation", data: '{"tripId":"t1","conversationId":"c1","kind":"message","by":{"kind":"person","label":"Ben"}}' }),
    ).toEqual({ type: "conversation", tripId: "t1", conversationId: "c1", kind: "message", by: { kind: "person", label: "Ben" } });
    // Who did it is optional: an event without it still counts.
    expect(toLiveEvent({ event: "conversation", data: '{"tripId":"t1","conversationId":"c1","kind":"idle"}' })).toEqual({
      type: "conversation",
      tripId: "t1",
      conversationId: "c1",
      kind: "idle",
    });
    expect(toLiveEvent({ event: "conversation", data: '{"tripId":"t1"}' })).toBeNull();
    const event: LiveEvent = { type: "conversation", tripId: "t1", conversationId: "c1", kind: "message" };
    expect(reactTo(event, { tripId: "t1", myName: "Ann" })).toEqual({ invalidate: false, notice: null });

    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const info = vi.spyOn(toast, "info");
    const heard: LiveEvent[] = [];
    const stop = onLiveConversation((e) => heard.push(e));
    liveHandler(client, "t1")(event);
    liveHandler(client, "t2")(event);
    stop();
    liveHandler(client, "t1")(event);
    expect(heard).toEqual([event]);
    expect(invalidate).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });
});

