// The conversation routes (decision 58) in single-user mode, against a really
// listening app with the real services on a test database and scripted
// providers: no network. Sign-in mode and membership are in auth.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { ScriptedProvider, type AiProvider, type AssistantTurnEvent, type AssistantTurnRequest } from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, listen, sleep, type SseEvent } from "../test-sse.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const as = (name: string) => ({ ...auth, "content-type": "application/json", "x-actor": name });
const anna = as("Anna");
const ben = as("Ben");

let t: TestServices;
const apps: FastifyInstance[] = [];
const clients: SseClient[] = [];

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await Promise.all(apps.splice(0).map(closeApp));
});

const echo = () =>
  new ScriptedProvider((req) => {
    const last = req.messages.at(-1)!;
    return { text: last.role === "user" ? `Echo: ${last.content}` : "ok" };
  });

async function start(ai: AiProvider | null = echo(), withConversations = true) {
  const app = await buildApp({
    config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
    services: t.services,
    ...(withConversations ? { conversations: t.conversations } : {}),
    ai,
    live: { pollMs: 200, graceMs: 50 },
  });
  apps.push(app);
  return { app, base: await listen(app) };
}

async function newTrip(title = "Talk") {
  const tripId = (await t.services.trips.create({ kind: "person", label: "Test" }, { title })).trip.id;
  const { place } = await t.services.places.create({ kind: "person", label: "Test" }, { tripId, name: "Bath" });
  return { tripId, placeId: place.id };
}

async function chat(base: string, tripId: string, body: unknown, headers = anna) {
  const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers, body: JSON.stringify(body) });
  clients.push(client);
  expect(client.response.status).toBe(200);
  const events = await client.all();
  return { events, conversationId: events[0]!.data.conversationId as string };
}

async function open(url: string) {
  const client = await SseClient.open(url, { headers: auth });
  clients.push(client);
  return client;
}

describe("conversation routes", () => {
  it("create, list (with a subject filter), rename, read and delete; 404 for unknown ids", async () => {
    const { app } = await start();
    const { tripId, placeId } = await newTrip();
    const create = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: `/api/trips/${tripId}/conversations`, headers: anna, payload });

    const general = await create({});
    expect(general.statusCode).toBe(201);
    expect(general.json()).toMatchObject({
      tripId,
      title: "New conversation",
      subject: { type: "trip", id: null, name: "Talk", exists: true },
      createdBy: { kind: "person", label: "Anna" },
      messageCount: 0,
      busy: false,
    });
    const aboutBath = await create({ subjectType: "place", subjectId: placeId, title: "Food in Bath" });
    expect(aboutBath.statusCode).toBe(201);
    expect(aboutBath.json().subject).toEqual({ type: "place", id: placeId, name: "Bath", exists: true });
    expect((await create({ subjectType: "place", subjectId: "nope" })).statusCode).toBe(404);
    expect((await create({ subjectType: "moon" })).statusCode).toBe(400);
    expect((await create({ colour: "red" })).statusCode).toBe(400);

    const list = await app.inject({ method: "GET", url: `/api/trips/${tripId}/conversations`, headers: auth });
    expect(list.statusCode).toBe(200);
    expect(list.json().conversations.map((c: { title: string }) => c.title).sort()).toEqual(["Food in Bath", "New conversation"]);
    const filtered = await app.inject({ method: "GET", url: `/api/trips/${tripId}/conversations?subjectType=place&subjectId=${placeId}`, headers: auth });
    expect(filtered.json().conversations.map((c: { id: string }) => c.id)).toEqual([aboutBath.json().id]);
    expect((await app.inject({ method: "GET", url: `/api/trips/nope/conversations`, headers: auth })).statusCode).toBe(404);

    const id = general.json().id as string;
    const renamed = await app.inject({ method: "PATCH", url: `/api/conversations/${id}`, headers: ben, payload: { title: "Plans" } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().title).toBe("Plans");
    expect((await app.inject({ method: "PATCH", url: `/api/conversations/${id}`, headers: ben, payload: { title: "x".repeat(121) } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: `/api/conversations/nope`, headers: ben, payload: { title: "x" } })).statusCode).toBe(404);

    const page = await app.inject({ method: "GET", url: `/api/conversations/${id}/messages`, headers: auth });
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ conversation: { id, title: "Plans" }, messages: [], hasMore: false });
    expect((await app.inject({ method: "GET", url: `/api/conversations/${id}/messages?limit=0`, headers: auth })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/conversations/nope/messages`, headers: auth })).statusCode).toBe(404);

    expect((await app.inject({ method: "DELETE", url: `/api/conversations/${id}`, headers: ben })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/api/conversations/${id}`, headers: ben })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/conversations/${id}/messages`, headers: auth })).statusCode).toBe(404);

    // Without the token: 401 everywhere.
    expect((await app.inject({ method: "GET", url: `/api/trips/${tripId}/conversations` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/api/conversations/${aboutBath.json().id}/messages` })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/api/conversations/${aboutBath.json().id}/compact` })).statusCode).toBe(401);
  });

  it("answers 503 when the server has no conversations", async () => {
    const { app } = await start(echo(), false);
    const { tripId } = await newTrip();
    expect((await app.inject({ method: "GET", url: `/api/trips/${tripId}/conversations`, headers: auth })).statusCode).toBe(503);
    expect((await app.inject({ method: "POST", url: `/api/trips/${tripId}/conversations`, headers: anna, payload: {} })).statusCode).toBe(503);
  });

  it("keeps two people's messages in one conversation, each with its author, and pages them", async () => {
    const { app, base } = await start();
    const { tripId, placeId } = await newTrip();
    const first = await chat(base, tripId, { message: "Where should we eat?", context: { view: "place", placeId } }, anna);
    expect(first.events[0]!.data).toEqual({ conversationId: first.conversationId, created: true });
    const second = await chat(base, tripId, { conversationId: first.conversationId, message: "Somewhere cheap" }, ben);
    expect(second.events[0]!.data).toEqual({ conversationId: first.conversationId, created: false });

    const page = (await app.inject({ method: "GET", url: `/api/conversations/${first.conversationId}/messages`, headers: auth })).json();
    expect(page.conversation).toMatchObject({ title: "Where should we eat?", messageCount: 4, createdBy: { label: "Anna" } });
    expect(page.messages.map((m: { role: string; author: { label: string }; text: string }) => [m.role, m.author.label, m.text])).toEqual([
      ["user", "Anna", "Where should we eat?"],
      ["assistant", "Assistant", "Echo: Where should we eat?"],
      ["user", "Ben", "Somewhere cheap"],
      ["assistant", "Assistant", "Echo: Somewhere cheap"],
    ]);
    expect(page.messages[0].context).toEqual({ view: "place", placeId });

    const older = (await app.inject({ method: "GET", url: `/api/conversations/${first.conversationId}/messages?limit=2`, headers: auth })).json();
    expect(older.hasMore).toBe(true);
    expect(older.messages.map((m: { seq: number }) => m.seq)).toEqual([3, 4]);
    const rest = (await app.inject({ method: "GET", url: `/api/conversations/${first.conversationId}/messages?limit=2&before=3`, headers: auth })).json();
    expect(rest).toMatchObject({ hasMore: false });
    expect(rest.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2]);
  });

  it("compacts on request; 503 without a provider or when it fails, and nothing is lost", async () => {
    const { app, base } = await start();
    const { tripId } = await newTrip();
    const { conversationId } = await chat(base, tripId, { message: "We like trains" });
    const compact = () => app.inject({ method: "POST", url: `/api/conversations/${conversationId}/compact`, headers: anna });

    const done = await compact();
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ compacted: true, summary: { role: "summary", doneReason: "manual", author: { label: "Anna" } } });
    expect(done.json().summary.text).toContain('"We like trains"');
    expect((await compact()).json()).toEqual({ compacted: false, summary: null });
    expect((await app.inject({ method: "POST", url: `/api/conversations/nope/compact`, headers: anna })).statusCode).toBe(404);

    const { app: noAi } = await start(null);
    expect((await noAi.inject({ method: "POST", url: `/api/conversations/${conversationId}/compact`, headers: anna })).statusCode).toBe(503);

    const broken = new ScriptedProvider(() => ({ text: "fine" }), {
      summary: () => {
        throw new Error("down");
      },
    });
    const { app: failing, base: failingBase } = await start(broken);
    await chat(failingBase, tripId, { conversationId, message: "And cheap food" });
    const before = await t.conversations.modelHistory(conversationId);
    const refused = await failing.inject({ method: "POST", url: `/api/conversations/${conversationId}/compact`, headers: anna });
    expect(refused.statusCode).toBe(503);
    expect(refused.json().error.message).toMatch(/Nothing was lost/);
    expect(await t.conversations.modelHistory(conversationId)).toEqual(before);
  });

  it("refuses to delete or compact while the assistant is answering (409)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: AiProvider = {
      id: "slow",
      async *assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent> {
        if (request.purpose !== "summary") await gate;
        yield { type: "text", delta: "Done." };
        yield { type: "turn-end", message: { role: "assistant", text: "Done.", toolCalls: [] }, stopReason: "end" };
      },
    };
    const { app, base } = await start(slow);
    const { tripId } = await newTrip();
    const stream = await SseClient.open(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: anna, body: JSON.stringify({ message: "Slow" }) });
    clients.push(stream);
    const { data } = await stream.until("conversation");
    const id = data.conversationId as string;

    expect((await app.inject({ method: "GET", url: `/api/conversations/${id}/messages`, headers: auth })).json().conversation.busy).toBe(true);
    const del = await app.inject({ method: "DELETE", url: `/api/conversations/${id}`, headers: anna });
    expect(del.statusCode).toBe(409);
    expect(del.json().error.details).toEqual({ reason: "busy" });
    expect((await app.inject({ method: "POST", url: `/api/conversations/${id}/compact`, headers: anna })).statusCode).toBe(409);
    const again = await fetch(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: ben, body: JSON.stringify({ conversationId: id, message: "Me too" }) });
    expect(again.status).toBe(409);

    release();
    expect((await stream.all()).map((e) => e.event)).toContain("done");
    expect((await app.inject({ method: "DELETE", url: `/api/conversations/${id}`, headers: anna })).statusCode).toBe(204);
  });

  it("tells the trip's live stream about conversations, without change notices", async () => {
    const { app, base } = await start();
    const { tripId } = await newTrip();
    const live = await open(`${base}/api/events?tripId=${tripId}`);
    await live.until("hello");

    const { conversationId } = await chat(base, tripId, { message: "Hi there" }, anna);
    await app.inject({ method: "PATCH", url: `/api/conversations/${conversationId}`, headers: ben, payload: { title: "Hello" } });
    await app.inject({ method: "DELETE", url: `/api/conversations/${conversationId}`, headers: ben });
    const seen: SseEvent[] = [];
    for (;;) {
      const e = await live.next(2000);
      seen.push(e);
      if (e.event === "conversation" && e.data.kind === "deleted") break;
    }
    // A poll interval, to catch a change notice that would come late.
    await sleep(400);

    const conversation = seen.filter((e) => e.event === "conversation");
    expect(conversation.map((e) => [e.data.kind, e.data.by.label])).toEqual([
      ["created", "Anna"],
      ["busy", "Anna"],
      ["message", "Anna"],
      ["message", "Assistant"],
      ["idle", "Anna"],
      ["renamed", "Ben"],
      ["deleted", "Ben"],
    ]);
    expect(conversation.every((e) => e.data.tripId === tripId && e.data.conversationId === conversationId)).toBe(true);
    expect(live.events.filter((e) => e.event === "change" || e.event === "refresh")).toEqual([]);
  });
});
