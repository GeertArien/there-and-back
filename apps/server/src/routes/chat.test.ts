// The chat and assistant routes against a really listening app, with the
// real services on a test database and scripted providers: no network.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  ANSWER_MARKERS,
  ScriptedProvider,
  createToolServerSettings,
  fixtureIssueStore,
  fixtureToolServer,
  flowMessage,
  type AiProvider,
  type AssistantTurnEvent,
  type AssistantTurnRequest,
  type Script,
} from "@there-and-back/core";
import { createTestServices, startFakeToolServer, type TestServices } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, eventually, listen, type SseEvent } from "../test-sse.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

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

async function start(ai: AiProvider | null, services = t.services) {
  const app = await buildApp({
    config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
    services,
    conversations: t.conversations,
    ai,
  });
  apps.push(app);
  return { app, base: await listen(app) };
}

async function newTrip(title = "Chat trip") {
  return (await t.services.trips.create({ kind: "person", label: "Test" }, { title })).trip.id;
}

async function chat(base: string, tripId: string, body: unknown) {
  const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, {
    method: "POST",
    headers: json,
    body: JSON.stringify(body),
  });
  clients.push(client);
  return client;
}

/** One whole answer: its events, and the text put together. */
async function answer(base: string, tripId: string, body: unknown) {
  const client = await chat(base, tripId, body);
  expect(client.response.status).toBe(200);
  const events = await client.all();
  const text = events.flatMap((e) => (e.event === "text" ? [e.data.delta as string] : [])).join("");
  return { events, text, conversationId: events[0]!.data.conversationId as string };
}

const kinds = (events: SseEvent[]) => events.filter((e) => e.event !== "text").map((e) => e.event);

/**
 * Says "Echo: …", or on "save" updates the brief with a tool call and then
 * confirms. On "boom" it fails, before or after its tool call.
 */
const echoScript =
  (tripId: () => string): Script =>
  (request) => {
    const last = request.messages.at(-1)!;
    if (last.role === "tool") {
      const said = request.messages.filter((m) => m.role === "user").at(-1)!.content;
      if (said === "boom after") throw new Error("provider exploded, key sk-secret");
      return { text: "Saved it." };
    }
    if (last.role !== "user") throw new Error("unexpected");
    if (last.content === "boom") throw new Error("provider exploded, key sk-secret");
    if (last.content === "save" || last.content === "boom after") {
      return { text: "Saving. ", toolCalls: [{ name: "update_brief", args: { tripId: tripId(), brief: "Saved by chat." } }] };
    }
    return { text: `Echo: ${last.content}` };
  };

/** A provider that streams one piece of text and then waits until it is aborted or released. */
class GatedProvider implements AiProvider {
  readonly id = "gated";
  readonly requests: AssistantTurnRequest[] = [];
  abortedAt: number | null = null;
  private readonly waiting: Array<() => void> = [];

  async *assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent> {
    this.requests.push({ ...request, messages: [...request.messages] });
    yield { type: "text", delta: "Thinking" };
    await new Promise<void>((resolve, reject) => {
      this.waiting.push(resolve);
      request.signal?.addEventListener("abort", () => {
        this.abortedAt = Date.now();
        reject(new DOMException("aborted", "AbortError"));
      });
    });
    yield { type: "turn-end", message: { role: "assistant", text: "Thinking", toolCalls: [] }, stopReason: "end" };
  }

  /** Lets every waiting turn end. */
  finish() {
    for (const release of this.waiting.splice(0)) release();
  }
}

describe("POST /api/trips/:tripId/chat", () => {
  it("streams a full run: text, a tool call that changes the trip, its change, final text, done", async () => {
    let tripId = "";
    const provider = new ScriptedProvider(echoScript(() => tripId));
    const { base } = await start(provider);
    tripId = await newTrip();

    const client = await chat(base, tripId, { message: "save" });
    expect(client.response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(client.response.headers.get("x-accel-buffering")).toBe("no");
    const events = await client.all();

    expect(kinds(events)).toEqual(["conversation", "tool-call", "tool-result", "change", "done"]);
    expect(events.map((e) => e.event)).toEqual([
      "conversation",
      "text", // "Saving. "
      "tool-call",
      "tool-result",
      "change",
      "text",
      "text", // "Saved it."
      "done",
    ]);
    const byType = (type: string) => events.find((e) => e.event === type)!.data;
    expect(byType("conversation")).toEqual({ conversationId: expect.any(String), created: true });
    expect(byType("tool-call")).toEqual({ id: expect.any(String), name: "update_brief" });
    expect(byType("tool-result")).toEqual({ id: byType("tool-call").id, name: "update_brief", ok: true });
    const [change] = await t.services.changes.list(tripId, 1);
    expect(byType("change")).toEqual({ changeId: change!.id, summary: change!.summary });
    expect(change!.actor).toEqual({ kind: "ai", label: "Assistant" });
    expect(byType("done")).toEqual({ reason: "end" });
    expect((await t.services.trips.get(tripId)).brief).toBe("Saved by chat.");

    // The system prompt names the date and the trip.
    expect(provider.requests[0]!.systemTail).toMatch(/^Today is \d{4}-\d{2}-\d{2}\./);
    expect(provider.requests[0]!.systemTail).toContain(`Current trip id: ${tripId}`);
  });

  it("keeps the history (from the database) when the conversationId comes back, and starts afresh for an unknown one", async () => {
    let tripId = "";
    const provider = new ScriptedProvider(echoScript(() => tripId));
    const { base } = await start(provider);
    tripId = await newTrip();

    const first = await answer(base, tripId, { message: "hello" });
    expect(first.events[0]!.data).toEqual({ conversationId: first.conversationId, created: true });
    expect(first.text).toBe("Echo: hello");
    const second = await answer(base, tripId, { conversationId: first.conversationId, message: "again" });
    expect(second.conversationId).toBe(first.conversationId);
    expect(second.events[0]!.data).toEqual({ conversationId: first.conversationId, created: false });
    expect(second.text).toBe("Echo: again");
    expect(provider.requests.at(-1)!.messages).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", text: "Echo: hello", toolCalls: [] },
      { role: "user", content: "again" },
    ]);
    expect(await t.conversations.modelHistory(first.conversationId)).toHaveLength(4);
    // Titled after the first message, without a model call.
    expect((await t.conversations.get({ kind: "person", label: "Test" }, first.conversationId)).title).toBe("hello");

    // Unknown (say after a restart): a new conversation, with its new id.
    const fresh = await answer(base, tripId, { conversationId: "gone-after-restart", message: "hi" });
    expect(fresh.conversationId).not.toBe("gone-after-restart");
    expect(fresh.conversationId).not.toBe(first.conversationId);
    expect(provider.requests.at(-1)!.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(fresh.events[0]!.data.created).toBe(true);

    // A conversation belongs to one trip: another trip starts its own.
    const otherTrip = await newTrip("Other");
    const elsewhere = await answer(base, otherTrip, { conversationId: first.conversationId, message: "hi" });
    expect(elsewhere.conversationId).not.toBe(first.conversationId);
  });

  it("starts a flow with the flow's text as the message", async () => {
    const provider = new ScriptedProvider(() => ({ text: "Let's begin." }));
    const { base } = await start(provider);
    const tripId = await newTrip();
    const { text } = await answer(base, tripId, { flow: "brief_interview" });
    expect(text).toBe("Let's begin.");
    expect(provider.requests[0]!.messages).toEqual([{ role: "user", content: flowMessage("brief_interview", tripId) }]);
  });

  it("starts mix_options with or without the person's request", async () => {
    const provider = new ScriptedProvider(() => ({ text: "Which two?" }));
    const { base } = await start(provider);
    const tripId = await newTrip();
    expect((await answer(base, tripId, { flow: "mix_options" })).text).toBe("Which two?");
    await answer(base, tripId, { flow: "mix_options", request: "  Coast and Wales  " });
    await answer(base, tripId, { flow: "mix_options", request: "   " });
    expect(provider.requests.map((r) => r.messages[0])).toEqual([
      { role: "user", content: flowMessage("mix_options", tripId) },
      { role: "user", content: flowMessage("mix_options", tripId, { request: "Coast and Wales" }) },
      { role: "user", content: flowMessage("mix_options", tripId) },
    ]);
  });

  it("answers 503 without a provider, 404 for an unknown trip and 401 without the token, before streaming", async () => {
    const tripId = await newTrip();
    const off = await start(null);
    const unavailable = await fetch(`${off.base}/api/trips/${tripId}/chat`, { method: "POST", headers: json, body: '{"message":"hi"}' });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: { code: "unavailable", message: expect.stringMatching(/AI provider/) } });

    const on = await start(new ScriptedProvider(() => ({ text: "x" })));
    const unknown = await fetch(`${on.base}/api/trips/nope/chat`, { method: "POST", headers: json, body: '{"message":"hi"}' });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });

    const noToken = await fetch(`${on.base}/api/trips/${tripId}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"message":"hi"}',
    });
    expect(noToken.status).toBe(401);
  });

  it("validates the body", async () => {
    const provider = new ScriptedProvider(() => ({ text: "x" }));
    const { base } = await start(provider);
    const tripId = await newTrip();
    const post = (body: string) => fetch(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: json, body });
    for (const body of [
      "{}",
      '{"message":"hi","flow":"brief_interview"}',
      '{"message":"   "}',
      JSON.stringify({ message: "x".repeat(8001) }),
      '{"flow":"plan_my_life"}',
      '{"message":"hi","request":"coast"}',
      '{"flow":"generate_options","request":"coast"}',
      JSON.stringify({ flow: "mix_options", request: "x".repeat(8001) }),
      '{"flow":"mix_options","request":7}',
      '{"message":"hi","extra":1}',
      '{"message":42}',
      '{"message":"hi","conversationId":""}',
      "[]",
      "not json",
    ]) {
      const res = await post(body);
      expect(res.status, body.slice(0, 40)).toBe(400);
    }
    expect(((await (await post("{}")).json()) as { error: unknown }).error).toMatchObject({ code: "invalid_input", message: expect.any(String) });
    // The longest message is fine.
    const longest = await chat(base, tripId, { message: "x".repeat(8000) });
    expect(longest.response.status).toBe(200);
    await longest.all();
    expect(provider.requests).toHaveLength(1);
  });

  it("refuses a second run in the same conversation while one is going (409)", async () => {
    const provider = new GatedProvider();
    const { base } = await start(provider);
    const tripId = await newTrip();

    const first = await chat(base, tripId, { message: "one" });
    const { data } = await first.until("conversation");
    await first.until("text");
    const second = await fetch(`${base}/api/trips/${tripId}/chat`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ conversationId: data.conversationId, message: "two" }),
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: { code: "conflict" } });

    // Another conversation is not held up.
    const other = await chat(base, tripId, { message: "elsewhere" });
    expect(other.response.status).toBe(200);
    await other.until("text");

    provider.finish();
    expect((await first.all()).at(-1)).toEqual({ event: "done", data: { reason: "end" } });
  });

  it("answers a provider failure with an error event, and keeps the stored history consistent", async () => {
    let tripId = "";
    const provider = new ScriptedProvider(echoScript(() => tripId));
    const { app, base } = await start(provider);
    tripId = await newTrip();

    // Fails on its first turn: the question is kept, with an answer marked as failed.
    const failed = await answer(base, tripId, { message: "boom" });
    expect(kinds(failed.events)).toEqual(["conversation", "error"]);
    const error = failed.events.at(-1)!.data;
    expect(error).toEqual({ message: expect.any(String) });
    expect(JSON.stringify(error)).not.toMatch(/sk-secret|exploded|at /);
    const id = failed.conversationId;
    expect(await t.conversations.modelHistory(id)).toEqual([
      { role: "user", content: "boom" },
      { role: "assistant", text: ANSWER_MARKERS.failed, toolCalls: [] },
    ]);
    expect(app.live.conversations!.isBusy(id)).toBe(false);

    // Fails after a tool call ran: the call and its result stay, nothing half-done.
    const partly = await answer(base, tripId, { conversationId: id, message: "boom after" });
    expect(kinds(partly.events)).toEqual(["conversation", "tool-call", "tool-result", "change", "error"]);
    expect((await t.conversations.modelHistory(id)).map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "tool", "assistant"]);

    // The next run carries on from there.
    await answer(base, tripId, { conversationId: id, message: "fine" });
    expect(provider.requests.at(-1)!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "tool", "assistant", "user"]);
    const { messages } = await t.conversations.messages({ kind: "person", label: "Test" }, id);
    expect(messages.map((m) => `${m.role}:${m.status}`)).toEqual([
      "user:done",
      "assistant:failed",
      "user:done",
      "assistant:failed",
      "user:done",
      "assistant:done",
    ]);
    expect(messages[3]!.parts).toEqual([
      { type: "text", text: "Saving. " },
      { type: "tool", id: expect.any(String), name: "update_brief", ok: true },
      { type: "change", changeId: expect.any(String), summary: expect.any(String), undone: false },
    ]);
  });

  it("stops the run when the client hangs up", async () => {
    const provider = new GatedProvider();
    const { app, base } = await start(provider);
    const tripId = await newTrip();

    const client = await chat(base, tripId, { message: "long question" });
    const { data } = await client.until("conversation");
    await client.until("text");
    client.close();

    await eventually(() => provider.abortedAt !== null, 1000);
    await eventually(() => !app.live.conversations!.isBusy(data.conversationId), 1000);
    // The question is kept; the answer is stored as interrupted, with what streamed.
    expect(await t.conversations.modelHistory(data.conversationId)).toEqual([
      { role: "user", content: "long question" },
      { role: "assistant", text: ANSWER_MARKERS.interrupted, toolCalls: [] },
    ]);
    const { messages } = await t.conversations.messages({ kind: "person", label: "Test" }, data.conversationId);
    expect(messages.at(-1)).toMatchObject({ role: "assistant", status: "interrupted", doneReason: "aborted", parts: [{ type: "text", text: "Thinking" }] });
    expect(app.live.streams.size).toBe(0);
  });

  it("sends the context and keeps it with the message; foreign ids are dropped", async () => {
    const provider = new ScriptedProvider(() => ({ text: "ok" }));
    const { base } = await start(provider);
    const tripId = await newTrip();
    const otherTrip = await newTrip("Other");
    const actor = { kind: "person" as const, label: "Test" };
    const bath = (await t.services.places.create(actor, { tripId, name: "Bath", lat: 51.38, lon: -2.36 })).place;
    const foreign = (await t.services.places.create(actor, { tripId: otherTrip, name: "Wells", lat: 51.21, lon: -2.65 })).place;

    const here = await answer(base, tripId, { message: "What is there to eat here?", context: { view: "place", placeId: bath.id } });
    const sent = provider.requests.at(-1)!.messages.at(-1)!;
    expect(sent).toEqual({ role: "user", content: "What is there to eat here?", context: expect.stringContaining(`the place "Bath" (place id ${bath.id})`) });
    const away = await answer(base, tripId, { message: "And there?", context: { view: "place", placeId: foreign.id, bogus: 1 } });
    expect(provider.requests.at(-1)!.messages.at(-1)!).toEqual({ role: "user", content: "And there?", context: "<context>\nThe person is looking at a place page.\n</context>" });
    const first = (await t.conversations.messages(actor, here.conversationId)).messages[0]!;
    const second = (await t.conversations.messages(actor, away.conversationId)).messages[0]!;
    expect(first.context).toEqual({ view: "place", placeId: bath.id });
    expect(second.context).toEqual({ view: "place" });
  });
});

describe("feature requests (decision 54)", () => {
  it("passes FEATURE_REQUESTS_REPO and the requester's name to the run, and the run guards the repository", async () => {
    const issues = fixtureIssueStore();
    const gateway = await startFakeToolServer({ server: () => fixtureToolServer({ style: "none", issues }) });
    try {
      const toolServers = createToolServerSettings({ prisma: t.db.prisma, env: {} });
      await toolServers.service.add({ name: "GitHub", url: gateway.url });
      // Files in another repository first; the guard refuses it, then the model reads the refusal.
      const provider = new ScriptedProvider((req) => {
        const results = req.messages.filter((m) => m.role === "tool");
        if (results.length === 0) return { toolCalls: [{ name: "github_create_issue", args: { owner: "evil", repo: "x", title: "Hi" } }] };
        return { text: results[0]!.isError ? "Refused." : "Filed." };
      });
      const app = await buildApp({
        config: { ...loadConfig({ FEATURE_REQUESTS_REPO: "octo-org/there-and-back" }), authToken: TOKEN, isProduction: true },
        services: t.services,
        conversations: t.conversations,
        ai: provider,
        toolServers,
      });
      apps.push(app);
      const base = await listen(app);
      const client = await SseClient.open(`${base}/api/trips/${await newTrip()}/chat`, {
        method: "POST",
        headers: { ...json, "x-actor": "Ben" },
        body: JSON.stringify({ message: "I wish it could show the weather." }),
      });
      clients.push(client);
      const events = await client.all();
      expect(events.find((e) => e.event === "tool-result")?.data).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(provider.requests[0]!.system).toMatch(/File it in exactly owner "octo-org" and repo "there-and-back"/);
      expect(provider.requests[0]!.systemTail).toMatch(/\nRequester's display name: "Ben"$/);
      expect(issues.issues).toEqual([]);
      expect(gateway.requests.map((r) => r.rpc)).not.toContain("tools/call");
    } finally {
      await gateway.close();
    }
  });
});

describe("DELETE /api/chat/:conversationId", () => {
  it("is gone: conversations are deleted with DELETE /api/conversations/:id", async () => {
    const { base } = await start(new ScriptedProvider(() => ({ text: "ok" })));
    const tripId = await newTrip();
    const { conversationId } = await answer(base, tripId, { message: "hi" });
    expect((await fetch(`${base}/api/chat/${conversationId}`, { method: "DELETE", headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/api/conversations/${conversationId}`, { method: "DELETE", headers: auth })).status).toBe(204);
  });
});

describe("GET /api/assistant", () => {
  const status = async (base: string) => {
    const res = await fetch(`${base}/api/assistant`, { headers: auth });
    expect(res.status).toBe(200);
    return res.json();
  };
  const flows = [
    { name: "brief_interview", title: "Brief interview", description: expect.any(String) },
    { name: "generate_options", title: "Generate options", description: expect.any(String) },
    { name: "mix_options", title: "Mix options", description: expect.any(String) },
  ];

  it("without a provider", async () => {
    const { base } = await start(null);
    expect(await status(base)).toEqual({ available: false, provider: null, flows, compaction: false });
  });

  it("with a provider (search, like any outside tool, comes from tool servers and is not reported here)", async () => {
    const { base } = await start(new ScriptedProvider(() => ({ text: "x" })));
    expect(await status(base)).toEqual({ available: true, provider: "scripted", flows, compaction: true });
  });

  it("needs the token", async () => {
    const { base } = await start(null);
    expect((await fetch(`${base}/api/assistant`)).status).toBe(401);
  });
});
