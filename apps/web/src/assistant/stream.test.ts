import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json } from "@/lib/testing/fake-fetch";
import { contextFromPath, streamChat, toChatEvent, type ChatEvent } from "./stream";
import { splitAnywhere, sse, sseResponse } from "./testing";

beforeEach(() => settingsStore.save({ name: "Ann", token: "tok" }));
afterEach(() => vi.unstubAllGlobals());

const RUN =
  sse("conversation", { conversationId: "c1" }) +
  ": ping\n\n" +
  sse("text", { delta: "Hello " }) +
  sse("text", { delta: "über — “there”\n\n- one" }) +
  sse("tool-call", { id: "t1", name: "get_trip" }) +
  sse("tool-result", { id: "t1", name: "get_trip", ok: false, error: { code: "not_found", message: "No." } }) +
  sse("future-event", { anything: true }) +
  sse("change", { changeId: "ch1", summary: "Updated the brief" }) +
  sse("done", { reason: "end" });

const EXPECTED: ChatEvent[] = [
  { type: "conversation", conversationId: "c1" },
  { type: "text", delta: "Hello " },
  { type: "text", delta: "über — “there”\n\n- one" },
  { type: "tool-call", id: "t1", name: "get_trip" },
  { type: "tool-result", id: "t1", name: "get_trip", ok: false },
  { type: "change", changeId: "ch1", summary: "Updated the brief" },
  { type: "done", reason: "end" },
];

async function collect(response: () => Response, signal?: AbortSignal) {
  const { sent } = fakeFetch(response);
  const events: ChatEvent[] = [];
  const outcome = await streamChat("t 1", { message: "hi", conversationId: "c0" }, (e) => events.push(e), signal);
  return { events, outcome, sent };
}

describe("streamChat", () => {
  it("posts the message with the auth headers and reads every event in order, however the bytes are split", async () => {
    const { events, outcome, sent } = await collect(() => sseResponse(splitAnywhere(RUN)));
    expect(outcome).toBe("finished");
    expect(events).toEqual(EXPECTED);
    expect(sent[0]).toMatchObject({
      method: "POST",
      url: "/api/trips/t%201/chat",
      body: { message: "hi", conversationId: "c0" },
      headers: { authorization: "Bearer tok", "x-actor": "Ann", "content-type": "application/json" },
    });
  });

  it("splits multi-byte characters across chunks without breaking them", async () => {
    const bytes = new TextEncoder().encode(RUN);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const b of bytes) controller.enqueue(new Uint8Array([b]));
        controller.close();
      },
    });
    const { events } = await collect(() => new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    expect(events).toEqual(EXPECTED);
  });

  it("throws the server's refusal before the stream: 409 and 503 as ApiErrors", async () => {
    fakeFetch(() => json(409, { error: { code: "conflict", message: "Still answering." } }));
    await expect(streamChat("t1", { message: "hi" }, () => {})).rejects.toMatchObject({ status: 409, code: "conflict", message: "Still answering." });
    fakeFetch(() => json(503, { error: { code: "unavailable", message: "No AI." } }));
    await expect(streamChat("t1", { message: "hi" }, () => {})).rejects.toMatchObject({ status: 503, code: "unavailable" });
  });

  it("reports a stream that ends or breaks before done as dropped, keeping what came", async () => {
    const part = sse("conversation", { conversationId: "c1" }) + sse("text", { delta: "Half" });
    for (const end of ["close", "break"] as const) {
      const { events, outcome } = await collect(() => sseResponse([part], end));
      expect(outcome).toBe("dropped");
      expect(events).toEqual([{ type: "conversation", conversationId: "c1" }, { type: "text", delta: "Half" }]);
    }
  });

  it("an error event finishes the stream", async () => {
    const { events, outcome } = await collect(() => sseResponse([sse("text", { delta: "So" }), sse("error", { message: "The AI provider failed." })]));
    expect(outcome).toBe("finished");
    expect(events.at(-1)).toEqual({ type: "error", message: "The AI provider failed." });
  });

  it("stops reading when aborted, and rejects with the abort", async () => {
    const abort = new AbortController();
    const events: ChatEvent[] = [];
    fakeFetch(() => sseResponse([sse("text", { delta: "Thinking" })], "hang"));
    const run = streamChat("t1", { message: "hi" }, (e) => {
      events.push(e);
      abort.abort();
    }, abort.signal);
    await expect(run).rejects.toThrow();
    expect(abort.signal.aborted).toBe(true);
    expect(events).toHaveLength(1);
  });
});

describe("toChatEvent", () => {
  it("ignores unknown and malformed events, and reads an unknown done reason as other", () => {
    expect(toChatEvent({ event: "message", data: "{}" })).toBeNull();
    expect(toChatEvent({ event: "text", data: "not json" })).toBeNull();
    expect(toChatEvent({ event: "tool-call", data: '{"id":"x"}' })).toBeNull();
    expect(toChatEvent({ event: "done", data: '{"reason":"new-reason"}' })).toEqual({ type: "done", reason: "other" });
    expect(toChatEvent({ event: "error", data: "{}" })).toEqual({ type: "error", message: "The assistant could not answer." });
  });
});

describe("the chat's context and compaction (decision 58)", () => {
  it("reads a compaction notice", () => {
    expect(toChatEvent({ event: "compaction", data: '{"ok":true,"message":"Summarised."}' })).toEqual({ type: "compaction", ok: true, message: "Summarised." });
    expect(toChatEvent({ event: "compaction", data: '{"ok":false,"message":"Could not."}' })).toEqual({ type: "compaction", ok: false, message: "Could not." });
    expect(toChatEvent({ event: "compaction", data: "{}" })).toBeNull();
  });

  it("tells the assistant which page is open, from the address", () => {
    expect(contextFromPath("/trips/t1/route/places/p1", "t1")).toEqual({ view: "place", placeId: "p1" });
    expect(contextFromPath("/trips/t1/route/stops/s1", "t1")).toEqual({ view: "stop", stopId: "s1" });
    expect(contextFromPath("/trips/t1/route/itineraries/i1", "t1")).toEqual({ view: "itinerary", itineraryId: "i1" });
    expect(contextFromPath("/trips/t1/route/itineraries/i1/legs/2", "t1")).toEqual({ view: "leg", itineraryId: "i1", legIndex: 2 });
    expect(contextFromPath("/trips/t1/route/itineraries/i1/legs/x", "t1")).toEqual({ view: "itinerary", itineraryId: "i1" });
    expect(contextFromPath("/trips/t1/route/places", "t1")).toEqual({ view: "places" });
    expect(contextFromPath("/trips/t1/route/brief", "t1")).toEqual({ view: "brief" });
    expect(contextFromPath("/trips/t1/route/sharing", "t1")).toEqual({ view: "sharing" });
    expect(contextFromPath("/trips/t1/route", "t1")).toBeNull();
    expect(contextFromPath("/trips/t2/route/places/p1", "t1")).toBeNull();
    expect(contextFromPath("/settings", "t1")).toBeNull();
  });
});

