// /api/events against a really listening app: SSE responses never end, so
// app.inject cannot read them.
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { TripEvents, createServices, type Services } from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, eventually, listen, sleep } from "../test-sse.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json", "x-actor": "Anna" };

let t: TestServices;
/** A second services instance on the same database, with its own emitter: another process, as the server sees it. */
let other: Services;
const apps: FastifyInstance[] = [];
const clients: SseClient[] = [];

beforeAll(async () => {
  t = await createTestServices();
  other = createServices({ prisma: t.db.prisma, legs: t.legs, geocoder: null, events: new TripEvents() });
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await Promise.all(apps.splice(0).map(closeApp));
});

async function start(live: { pollMs?: number; graceMs?: number; pingMs?: number } = { pollMs: 200, graceMs: 50 }) {
  const app = await buildApp({ config: { ...loadConfig({}), authToken: TOKEN, isProduction: true }, services: t.services, live });
  apps.push(app);
  return { app, base: await listen(app) };
}

async function open(url: string, headers: Record<string, string> = auth) {
  const client = await SseClient.open(url, { headers });
  clients.push(client);
  return client;
}

async function newTrip(title = "Live") {
  return (await t.services.trips.create({ kind: "person", label: "Test" }, { title })).trip.id;
}

describe("GET /api/events", () => {
  it("says hello with the trip's highest change seq, with the SSE headers", async () => {
    const { base } = await start();
    const tripId = await newTrip();
    const [newest] = await t.services.changes.list(tripId, 1);

    const client = await open(`${base}/api/events?tripId=${tripId}`);
    expect(client.response.status).toBe(200);
    expect(client.response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(client.response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(client.response.headers.get("x-accel-buffering")).toBe("no");
    expect(await client.next()).toEqual({ event: "hello", data: { tripId, seq: newest!.seq } });
  });

  it("sends a change event for a REST mutation within a second, and an undo event", async () => {
    const { base } = await start();
    const tripId = await newTrip();
    const client = await open(`${base}/api/events?tripId=${tripId}`);
    await client.until("hello");

    const res = await fetch(`${base}/api/trips/${tripId}`, { method: "PATCH", headers: json, body: JSON.stringify({ brief: "By the sea." }) });
    expect(res.status).toBe(200);
    const { changeId } = (await res.json()) as { changeId: string };
    const change = await client.next(1000);
    expect(change).toEqual({
      event: "change",
      data: { tripId, seq: expect.any(Number), changeId, action: "update_brief", summary: expect.any(String), actor: { kind: "person", label: "Anna" } },
    });

    const undo = await fetch(`${base}/api/trips/${tripId}/undo`, { method: "POST", headers: auth });
    expect(undo.status).toBe(200);
    const undone = await client.next(1000);
    expect(undone.data).toMatchObject({ tripId, changeId, action: "undo", seq: change.data.seq, summary: `Undid: ${change.data.summary}` });
  });

  it("only sends changes of its own trip", async () => {
    const { base } = await start();
    const mine = await newTrip("Mine");
    const theirs = await newTrip("Theirs");
    const client = await open(`${base}/api/events?tripId=${mine}`);
    await client.until("hello");
    await t.services.trips.updateBrief({ kind: "person", label: "Test" }, theirs, { brief: "Not mine." });
    await t.services.trips.updateBrief({ kind: "person", label: "Test" }, mine, { brief: "Mine." });
    expect((await client.next()).data).toMatchObject({ tripId: mine, summary: expect.any(String), action: "update_brief" });
  });

  it("sends a refresh event when a place's region or pictures land in the background (not a change)", async () => {
    const { base } = await start();
    const mine = await newTrip("Mine");
    const theirs = await newTrip("Theirs");
    const client = await open(`${base}/api/events?tripId=${mine}`);
    await client.until("hello");
    t.events.emitRefresh({ tripId: theirs, reason: "place-details" });
    t.events.emitRefresh({ tripId: mine, reason: "place-details" });
    expect(await client.next(1000)).toEqual({ event: "refresh", data: { tripId: mine, reason: "place-details" } });
  });

  it("does not send an in-process change twice (the poller sees it as covered)", async () => {
    const { base } = await start({ pollMs: 100, graceMs: 50 });
    const tripId = await newTrip();
    const client = await open(`${base}/api/events?tripId=${tripId}`);
    await client.until("hello");
    await t.services.trips.updateBrief({ kind: "person", label: "Test" }, tripId, { brief: "Once." });
    await t.services.changes.undo(tripId, { kind: "person", label: "Test" });
    // Several polls later, still exactly the two in-process events.
    await sleep(600);
    expect(client.events.filter((e) => e.event === "change").map((e) => e.data.action)).toEqual(["update_brief", "undo"]);
  });

  it("notices a change made by another process through the poller, as external, within about 3 s", async () => {
    const { base } = await start({}); // the real 2 s poll
    const tripId = await newTrip();
    const client = await open(`${base}/api/events?tripId=${tripId}`);
    const hello = await client.until("hello");

    const started = Date.now();
    const { changeId } = await other.trips.updateBrief({ kind: "ai", label: "MCP client (stdio)" }, tripId, { brief: "From elsewhere." });
    const change = await client.next(3500);
    expect(Date.now() - started).toBeLessThan(3500);
    expect(change.event).toBe("change");
    expect(change.data).toEqual({
      tripId,
      seq: hello.data.seq + 1,
      changeId,
      action: "external",
      summary: expect.stringMatching(/./),
      actor: { kind: "ai", label: "MCP client (stdio)" },
    });

    // An undo in the other process moves undoneAt, not seq: also noticed.
    await other.changes.undo(tripId, { kind: "ai", label: "MCP client (stdio)" });
    const undo = await client.next(3500);
    expect(undo.data).toMatchObject({ tripId, changeId, action: "external", summary: `Undid: ${change.data.summary}` });
    // And nothing more.
    await sleep(2300);
    expect(client.events.filter((e) => e.event === "change")).toHaveLength(2);
  }, 15_000);

  it("sends a ping comment to keep proxies from closing the stream", async () => {
    const { base } = await start({ pollMs: 200, pingMs: 50 });
    const tripId = await newTrip();
    const client = await open(`${base}/api/events?tripId=${tripId}`);
    await client.until("hello");
    await eventually(() => client.comments.includes("ping"), 1000);
  });

  it("refuses a request without the token (401) and an unknown trip (404) before streaming", async () => {
    const { base } = await start();
    const tripId = await newTrip();
    const noToken = await fetch(`${base}/api/events?tripId=${tripId}`);
    expect(noToken.status).toBe(401);

    const unknown = await fetch(`${base}/api/events?tripId=nope`, { headers: auth });
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });

    const missing = await fetch(`${base}/api/events`, { headers: auth });
    expect(missing.status).toBe(400);
  });

  it("releases its listener and the trip's poller when the client leaves", async () => {
    const { app, base } = await start();
    const a = await newTrip("A");
    const b = await newTrip("B");
    const one = await open(`${base}/api/events?tripId=${a}`);
    const two = await open(`${base}/api/events?tripId=${a}`);
    const three = await open(`${base}/api/events?tripId=${b}`);
    await Promise.all([one.until("hello"), two.until("hello"), three.until("hello")]);
    expect(app.live.feed.watchedTrips).toBe(2);
    expect(app.live.feed.listenerCount).toBe(3);
    expect(app.live.streams.size).toBe(3);

    one.close();
    await eventually(() => app.live.feed.listenerCount === 2);
    expect(app.live.feed.watchedTrips).toBe(2);

    two.close();
    three.close();
    await eventually(() => app.live.feed.watchedTrips === 0);
    expect(app.live.feed.listenerCount).toBe(0);
    expect(app.live.streams.size).toBe(0);
  });

  it("lets the app close promptly with a stream open, ending the stream", async () => {
    const { app, base } = await start();
    const tripId = await newTrip();
    const client = await open(`${base}/api/events?tripId=${tripId}`);
    await client.until("hello");

    const started = Date.now();
    await app.close();
    expect(Date.now() - started).toBeLessThan(1000);
    await client.all(1000);
    expect(app.live.feed.watchedTrips).toBe(0);
  });
});
