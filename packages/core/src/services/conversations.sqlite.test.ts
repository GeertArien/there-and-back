// Stored conversations (decision 58) on a real SQLite database with a
// scripted provider: what is stored, how the model's history is rebuilt from
// it (also by a fresh service, as after a restart), the limits, the context
// note, the subject line, compaction and idea kinds.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentMessage, AiProvider, AssistantTurnRequest, ToolResultMessage } from "../ai/provider.js";
import { ScriptedProvider, scriptedSummary, type Script } from "../ai/scripted-provider.js";
import { ASSISTANT_ACTOR } from "../assistant/agent.js";
import { COMPACT_AT_CHARS, summaryForModel } from "../assistant/compaction.js";
import { CONVERSATION_PROMPT, SUBJECT_LABEL } from "../assistant/conversation-prompt.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runTool, ToolError, type Actor } from "../tools/types.js";
import { CONTEXT_CLOSE, CONTEXT_OPEN, resolveContext } from "./conversation-context.js";
import {
  ANSWER_MARKERS,
  CONVERSATION_LIMITS,
  createConversations,
  PROVIDER_FAILED,
  rebuildHistory,
  titleFrom,
  type ConversationRunEvent,
  type SendInput,
} from "./conversation-service.js";
import type { ConversationEvent } from "./events.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let t: TestServices;
const ann: Actor = { kind: "person", label: "Ann" };
const conversationEvents: ConversationEvent[] = [];

beforeAll(async () => {
  t = await createTestServices();
  t.events.subscribeConversation((e) => conversationEvents.push(e));
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

async function call(name: string, input: unknown): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx(ann));
  if (!outcome.ok) throw new Error(`${name} failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result;
}

/** A trip with an itinerary Bath (2 nights) → York (3 nights). */
async function newTrip(title = "UK") {
  const tripId: string = (await call("create_trip", { title, origin: { name: "Ghent" } })).trip.id;
  const { itinerary } = await call("create_itinerary", {
    tripId,
    name: "North",
    theme: "Up north",
    stops: [
      { placeName: "Bath", nights: 2 },
      { placeName: "York", nights: 3 },
    ],
  });
  const [bath, york] = itinerary.stops as Json[];
  return { tripId, itineraryId: itinerary.id as string, bath, york };
}

function sendInput(provider: AiProvider, input: Partial<SendInput> & { tripId: string }): SendInput {
  return { person: ann, assistant: ASSISTANT_ACTOR, provider, today: "2026-12-09", message: "Hello", ...input };
}

/** Sends and reads the run to the end. */
async function send(provider: AiProvider, input: Partial<SendInput> & { tripId: string }, service = t.conversations) {
  const run = await service.send(sendInput(provider, input));
  const events: ConversationRunEvent[] = [];
  for await (const event of run.events) events.push(event);
  return { ...run, events, id: run.conversation.id };
}

const text = (events: ConversationRunEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
const results = (request: AssistantTurnRequest) => request.messages.filter((m): m is ToolResultMessage => m.role === "tool");

async function rejects(promise: Promise<unknown>, code: string, reason?: string): Promise<ToolError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ToolError);
  expect((err as ToolError).code).toBe(code);
  if (reason) expect((err as ToolError).details).toMatchObject({ reason });
  return err as ToolError;
}

async function rows(conversationId: string) {
  return t.db.prisma.conversationMessage.findMany({ where: { conversationId }, orderBy: { seq: "asc" } });
}

describe("conversations: list, create, rename, delete", () => {
  it("keeps conversations per trip, newest first, filtered by subject, outside the change log", async () => {
    const { tripId, itineraryId, bath } = await newTrip();
    const other = await newTrip("Elsewhere");
    const changesBefore = await t.db.prisma.change.count({ where: { tripId } });
    conversationEvents.length = 0;

    const general = await t.conversations.create(ann, tripId);
    const aboutBath = await t.conversations.create(ann, tripId, { subjectType: "place", subjectId: bath.placeId, title: "  Eating in   Bath " });
    const aboutNorth = await t.conversations.create(ann, tripId, { subjectType: "itinerary", subjectId: itineraryId });

    expect(general).toMatchObject({ title: "New conversation", subject: { type: "trip", id: null, name: "UK", exists: true }, messageCount: 0, busy: false });
    expect(general.createdBy).toEqual(ann);
    expect(aboutBath).toMatchObject({ title: "Eating in Bath", subject: { type: "place", id: bath.placeId, name: "Bath", exists: true } });
    expect(aboutNorth.subject).toEqual({ type: "itinerary", id: itineraryId, name: "North", exists: true });

    // Another trip's place or itinerary is not a subject here.
    await rejects(t.conversations.create(ann, tripId, { subjectType: "place", subjectId: other.bath.placeId }), "not_found");
    await rejects(t.conversations.create(ann, tripId, { subjectType: "itinerary", subjectId: other.itineraryId }), "not_found");
    await rejects(t.conversations.create(ann, tripId, { subjectType: "place" }), "invalid_input");
    await rejects(t.conversations.create(ann, tripId, { subjectType: "galaxy", subjectId: "x" }), "invalid_input");
    await rejects(t.conversations.create(ann, tripId, { title: "x".repeat(CONVERSATION_LIMITS.titleChars + 1) }), "invalid_input");

    const all = await t.conversations.list(ann, tripId);
    expect(all.map((c) => c.id).sort()).toEqual([general.id, aboutBath.id, aboutNorth.id].sort());
    expect((await t.conversations.list(ann, tripId, { subjectType: "place", subjectId: bath.placeId })).map((c) => c.id)).toEqual([aboutBath.id]);
    expect((await t.conversations.list(ann, tripId, { subjectType: "itinerary", subjectId: itineraryId })).map((c) => c.id)).toEqual([aboutNorth.id]);
    expect((await t.conversations.list(ann, tripId, { subjectType: "trip" })).map((c) => c.id)).toEqual([general.id]);
    expect(await t.conversations.list(ann, other.tripId)).toEqual([]);

    const renamed = await t.conversations.rename(ann, general.id, "Overall plan");
    expect(renamed.title).toBe("Overall plan");
    expect((await t.conversations.get(ann, general.id)).title).toBe("Overall plan");

    await t.conversations.delete(ann, aboutNorth.id);
    await rejects(t.conversations.get(ann, aboutNorth.id), "not_found");
    await rejects(t.conversations.rename(ann, aboutNorth.id, "x"), "not_found");

    // Deleting the subject keeps the conversation, with the last known name.
    await call("delete_itinerary", { itineraryId });
    await call("delete_place", { placeId: bath.placeId });
    const orphan = await t.conversations.get(ann, aboutBath.id);
    expect(orphan.subject).toEqual({ type: "place", id: bath.placeId, name: "Bath", exists: false });

    // Not trip data: no change was logged for any of it.
    expect(await t.db.prisma.change.count({ where: { tripId, action: { contains: "conversation" } } })).toBe(0);
    const changesNow = await t.db.prisma.change.count({ where: { tripId } });
    expect(changesNow - changesBefore).toBe(2); // the two deletes above, nothing else

    expect(conversationEvents.map((e) => [e.kind, e.by.label])).toEqual([
      ["created", "Ann"],
      ["created", "Ann"],
      ["created", "Ann"],
      ["renamed", "Ann"],
      ["deleted", "Ann"],
    ]);
    expect(conversationEvents.every((e) => e.tripId === tripId)).toBe(true);
  });

  it("goes with its trip when the trip is deleted", async () => {
    const { tripId } = await newTrip("Short-lived");
    const provider = new ScriptedProvider(() => ({ text: "Sure." }));
    const { id } = await send(provider, { tripId, message: "Plan something" });
    expect(await t.db.prisma.conversationMessage.count({ where: { conversationId: id } })).toBe(2);
    await t.db.prisma.trip.delete({ where: { id: tripId } });
    expect(await t.db.prisma.conversation.count({ where: { id } })).toBe(0);
    expect(await t.db.prisma.conversationMessage.count({ where: { conversationId: id } })).toBe(0);
  });
});

describe("conversations: sending and the stored history", () => {
  it("titles a new conversation from the message, without asking the model", () => {
    expect(titleFrom("  Where   should we eat in Bath?  ")).toBe("Where should we eat in Bath?");
    const long = titleFrom("We would like to see the Roman Baths and also find a good place for lunch nearby, ideally cheap");
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long).toMatch(/^We would like to see the Roman Baths and also find a good.*…$/);
  });

  it("stores each turn, tool calls included, so a fresh service rebuilds exactly what the model saw", async () => {
    const { tripId, bath } = await newTrip();
    const script: Script = (req) => {
      const last = req.messages.at(-1)!;
      if (last.role === "user" && !last.content.startsWith("Add")) return { text: "You are welcome." };
      if (last.role === "user") {
        return {
          text: "Let me add that.",
          toolCalls: [{ name: "add_idea", args: { placeId: bath.placeId, title: "Sally Lunn's", kind: "eat", link: "https://example.com/sally" } }],
        };
      }
      return { text: `Added (${results(req).length} result).` };
    };
    const provider = new ScriptedProvider(script);
    const first = await send(provider, { tripId, message: "Add Sally Lunn's as a place to eat in Bath" });
    expect(first.created).toBe(true);
    expect(first.events[0]).toEqual({ type: "conversation", conversationId: first.id, created: true });
    expect(first.events.map((e) => e.type).filter((x) => x !== "text")).toEqual(["conversation", "tool-call", "tool-result", "change", "done"]);
    expect(first.conversation.title).toBe("Add Sally Lunn's as a place to eat in Bath");

    // What the model saw at the end of the run: its last request plus its final answer.
    const lastRequest = provider.requests.at(-1)!;
    const finalAnswer = { role: "assistant", text: "Added (1 result).", toolCalls: [] };
    const seen = [...lastRequest.messages, finalAnswer];

    // A fresh service on the same database, as after a restart.
    const restarted = createConversations(t.store, t.services);
    expect(await restarted.modelHistory(first.id)).toEqual(seen);

    const stored = await rows(first.id);
    expect(stored.map((r) => [r.seq, r.role, r.status, r.authorKind, r.authorLabel])).toEqual([
      [1, "user", "done", "person", "Ann"],
      [2, "assistant", "done", "ai", "Assistant"],
    ]);

    // The thread as shown: the person's words, then the answer with its tool and its change.
    const page = await restarted.messages(ann, first.id);
    expect(page.hasMore).toBe(false);
    expect(page.conversation.messageCount).toBe(2);
    const [question, answer] = page.messages;
    expect(question).toMatchObject({ role: "user", text: "Add Sally Lunn's as a place to eat in Bath", author: ann, context: null, flow: null });
    expect(answer).toMatchObject({ role: "assistant", status: "done", text: "Let me add that.Added (1 result).", doneReason: "end", error: null });
    expect(answer!.parts.map((p) => p.type)).toEqual(["text", "tool", "change", "text"]);
    const change = answer!.parts.find((p) => p.type === "change")!;
    expect(change).toMatchObject({ undone: false });

    // The idea really has its kind; undoing it shows in the thread.
    expect((await t.services.places.get(bath.placeId)).ideas.map((i) => [i.title, i.kind, i.link])).toEqual([
      ["Sally Lunn's", "eat", "https://example.com/sally"],
    ]);
    await t.services.changes.undo(tripId, ann);
    const after = await restarted.messages(ann, first.id);
    expect(after.messages[1]!.parts.find((p) => p.type === "change")).toMatchObject({ undone: true });

    // Carrying on through the restarted service: the model gets the stored history and the new message.
    const second = await send(provider, { tripId, conversationId: first.id, message: "Thanks" }, restarted);
    expect(second.created).toBe(false);
    const thanks = provider.requests.at(-1)!.messages;
    expect(thanks).toEqual([...seen, { role: "user", content: "Thanks" }]);
    expect(await restarted.modelHistory(first.id)).toEqual([...thanks, { role: "assistant", text: "You are welcome.", toolCalls: [] }]);
  });

  it("keeps the stored history valid when a run is stopped between two tool calls", async () => {
    const { tripId } = await newTrip();
    const script: Script = (req) =>
      req.messages.at(-1)!.role === "user"
        ? { text: "Two looks.", toolCalls: [{ name: "list_trips", args: {} }, { name: "list_trips", args: {} }] }
        : { text: "Done." };
    const provider = new ScriptedProvider(script);
    const stop = new AbortController();
    const run = await t.conversations.send(sendInput(provider, { tripId, message: "Look twice", signal: stop.signal }));
    const events: ConversationRunEvent[] = [];
    for await (const event of run.events) {
      events.push(event);
      if (event.type === "tool-result") stop.abort();
    }
    expect(events.filter((e) => e.type === "tool-call")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "done", reason: "aborted" });
    expect(t.conversations.isBusy(run.conversation.id)).toBe(false);

    const [, answer] = (await t.conversations.messages(ann, run.conversation.id)).messages;
    expect(answer).toMatchObject({ status: "interrupted", doneReason: "aborted", text: "Two looks." });

    // Every tool call has a result: the one that ran, and "not run" for the other; then the marker.
    const history = await createConversations(t.store, t.services).modelHistory(run.conversation.id);
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool", "assistant"]);
    const calls = (history[1] as Json).toolCalls.map((c: Json) => c.id);
    expect(history.slice(2, 4).map((m) => (m as ToolResultMessage).toolCallId)).toEqual(calls);
    expect((history[2] as ToolResultMessage).isError).toBeUndefined();
    expect(history[3]).toMatchObject({ isError: true, content: expect.stringContaining("not_run") });
    expect(history[4]).toEqual({ role: "assistant", text: ANSWER_MARKERS.interrupted, toolCalls: [] });

    // And the next message carries on from it.
    const next = await send(provider, { tripId, conversationId: run.conversation.id, message: "Go on" });
    expect(text(next.events)).toBe("Two looks.Done.");
    expect(provider.requests.at(-2)!.messages.slice(0, 5)).toEqual(history);
  });

  it("stores an answer left running by a crash as interrupted, and a failed one with the plain error", async () => {
    const { tripId } = await newTrip();
    const failing: AiProvider = {
      id: "failing",
      // eslint-disable-next-line require-yield
      async *assistantTurn() {
        throw new Error("upstream 500 with key sk-should-not-be-stored");
      },
    };
    const logged: string[] = [];
    const failed = await send(failing, { tripId, message: "Hello?", onError: (what) => logged.push(what) });
    expect(failed.events.at(-1)).toEqual({ type: "error", message: PROVIDER_FAILED });
    expect(logged).toEqual(["assistant run failed"]);
    const stored = await rows(failed.id);
    expect(stored[1]).toMatchObject({ status: "failed", error: PROVIDER_FAILED, model: "[]" });
    expect(JSON.stringify(stored)).not.toContain("sk-should-not-be-stored");
    expect(await t.conversations.modelHistory(failed.id)).toEqual([
      { role: "user", content: "Hello?" },
      { role: "assistant", text: ANSWER_MARKERS.failed, toolCalls: [] },
    ]);

    // A row still "running" with no run behind it (the server stopped mid-answer).
    await t.store.transaction(async (repos) => {
      await repos.conversations.createMessage(failed.id, 3, { role: "user", author: { kind: "person", label: "Ann", userId: null }, text: "Again", model: [{ role: "user", content: "Again" }] });
      await repos.conversations.createMessage(failed.id, 4, { role: "assistant", status: "running", author: { kind: "ai", label: "Assistant", userId: null }, text: "Half an ans" });
    });
    const restarted = createConversations(t.store, t.services);
    const page = await restarted.messages(ann, failed.id);
    expect(page.messages.at(-1)).toMatchObject({ status: "interrupted", text: "Half an ans" });
    expect((await restarted.modelHistory(failed.id)).slice(2)).toEqual([
      { role: "user", content: "Again" },
      { role: "assistant", text: ANSWER_MARKERS.interrupted, toolCalls: [] },
    ]);
  });

  it("never sends two person's messages in a row", () => {
    const at = new Date();
    const row = (seq: number, role: "user" | "assistant", model: AgentMessage[]) => ({
      id: `m${seq}`, conversationId: "c", seq, role, status: "done" as const, author: { kind: "person" as const, label: "Ann", userId: null },
      text: "", flow: null, context: null, model, parts: [], doneReason: null, error: null, chars: 0, createdAt: at, updatedAt: at,
    });
    expect(
      rebuildHistory(null, [row(1, "user", [{ role: "user", content: "a" }]), row(2, "user", [{ role: "user", content: "b" }])]),
    ).toEqual([
      { role: "user", content: "a" },
      { role: "assistant", text: ANSWER_MARKERS.none, toolCalls: [] },
      { role: "user", content: "b" },
    ]);
  });

  it("refuses a second send while a run is going (409), and starts new for an unknown or foreign id", async () => {
    const { tripId } = await newTrip();
    const other = await newTrip("Other");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: AiProvider = {
      id: "slow",
      async *assistantTurn() {
        await gate;
        yield { type: "text", delta: "Finally." };
        yield { type: "turn-end", message: { role: "assistant", text: "Finally.", toolCalls: [] }, stopReason: "end" };
      },
    };
    const run = await t.conversations.send(sendInput(slow, { tripId, message: "Slow one" }));
    const id = run.conversation.id;
    const reading = (async () => {
      const events: ConversationRunEvent[] = [];
      for await (const event of run.events) events.push(event);
      return events;
    })();
    // The lock is taken in send() itself, before any event is read.
    expect(t.conversations.isBusy(id)).toBe(true);
    expect((await t.conversations.get(ann, id)).busy).toBe(true);
    await rejects(t.conversations.send(sendInput(slow, { tripId, conversationId: id, message: "Me too" })), "conflict", "busy");
    await rejects(t.conversations.delete(ann, id), "conflict", "busy");
    await rejects(t.conversations.compact(ann, id, new ScriptedProvider(() => ({}))), "conflict", "busy");
    release();
    const events = await reading;
    expect(text(events)).toBe("Finally.");
    expect(t.conversations.isBusy(id)).toBe(false);

    const provider = new ScriptedProvider(() => ({ text: "Hi." }));
    const unknown = await send(provider, { tripId, conversationId: "no-such-conversation", message: "Hi" });
    expect(unknown.created).toBe(true);
    const foreign = await send(provider, { tripId: other.tripId, conversationId: id, message: "Sneaky" });
    expect(foreign.created).toBe(true);
    expect(foreign.id).not.toBe(id);
    expect((await rows(id)).length).toBe(2);
  });

  it("is saved and free again by the time the end is streamed, so the next message can follow at once", async () => {
    const { tripId } = await newTrip();
    const provider = new ScriptedProvider(() => ({ text: "Quick." }));
    for (const ending of ["done", "error"] as const) {
      const failing: AiProvider = {
        id: "failing",
        // eslint-disable-next-line require-yield
        async *assistantTurn() {
          throw new Error("down");
        },
      };
      const run = await t.conversations.send(sendInput(ending === "done" ? provider : failing, { tripId, message: "Hi" }));
      for await (const event of run.events) {
        if (event.type !== ending) continue;
        // The reader has not asked for more yet: the run must already be over.
        expect(t.conversations.isBusy(run.conversation.id)).toBe(false);
        const stored = await rows(run.conversation.id);
        expect(stored.at(-1)!.status).toBe(ending === "done" ? "done" : "failed");
        const next = await t.conversations.send(sendInput(provider, { tripId, conversationId: run.conversation.id, message: "Next" }));
        for await (const e of next.events) void e;
      }
    }
  });

  it("emits busy, message and idle on the conversation channel, and no change events for chat", async () => {
    const { tripId } = await newTrip();
    conversationEvents.length = 0;
    const emittedBefore = t.emitted.length;
    const provider = new ScriptedProvider(() => ({ text: "Hello." }));
    const { id } = await send(provider, { tripId, message: "Hi" });
    expect(conversationEvents.map((e) => [e.kind, e.by.kind])).toEqual([
      ["created", "person"],
      ["busy", "person"],
      ["message", "person"],
      ["message", "ai"],
      ["idle", "person"],
    ]);
    expect(conversationEvents.every((e) => e.conversationId === id)).toBe(true);
    expect(t.emitted.length).toBe(emittedBefore);
  });
});

describe("conversations: limits", () => {
  it("refuses a message that is too long or empty", async () => {
    const { tripId } = await newTrip();
    const provider = new ScriptedProvider(() => ({ text: "ok" }));
    await rejects(t.conversations.send(sendInput(provider, { tripId, message: "x".repeat(CONVERSATION_LIMITS.messageChars + 1) })), "invalid_input");
    await rejects(t.conversations.send(sendInput(provider, { tripId, message: "   " })), "invalid_input");
    await rejects(t.conversations.send(sendInput(provider, { tripId, message: "a", flow: { name: "plan_trip" } as Json })), "invalid_input");
    const fine = await send(provider, { tripId, message: "x".repeat(CONVERSATION_LIMITS.messageChars) });
    expect(fine.created).toBe(true);
  });

  it("refuses more than the conversations a trip can have", async () => {
    const { tripId } = await newTrip();
    await t.db.prisma.conversation.createMany({
      data: Array.from({ length: CONVERSATION_LIMITS.perTrip }, (_, i) => ({
        tripId,
        title: `Old ${i}`,
        createdByKind: "person",
        createdByLabel: "Ann",
      })),
    });
    const err = await rejects(t.conversations.create(ann, tripId), "conflict", "too_many");
    expect(err.message).toMatch(/Delete one/);
    await rejects(t.conversations.send(sendInput(new ScriptedProvider(() => ({ text: "x" })), { tripId })), "conflict", "too_many");
  });

  it("refuses to carry on in a full conversation", async () => {
    const { tripId } = await newTrip();
    const made = await t.conversations.create(ann, tripId);
    await t.db.prisma.conversationMessage.createMany({
      data: Array.from({ length: CONVERSATION_LIMITS.messagesPerConversation - 1 }, (_, i) => ({
        conversationId: made.id,
        seq: i + 1,
        role: i % 2 ? "assistant" : "user",
        authorKind: i % 2 ? "ai" : "person",
        authorLabel: i % 2 ? "Assistant" : "Ann",
        text: "hi",
        model: JSON.stringify(i % 2 ? [{ role: "assistant", text: "hi", toolCalls: [] }] : [{ role: "user", content: "hi" }]),
        updatedAt: new Date(),
      })),
    });
    const err = await rejects(t.conversations.send(sendInput(new ScriptedProvider(() => ({ text: "x" })), { tripId, conversationId: made.id })), "conflict", "full");
    expect(err.message).toMatch(/Start a new conversation/);
  });

  it("pages a long thread, oldest first within a page", async () => {
    const { tripId } = await newTrip();
    const provider = new ScriptedProvider((req) => ({ text: `Answer ${req.messages.length}` }));
    let id: string | undefined;
    for (let i = 1; i <= 3; i++) id = (await send(provider, { tripId, message: `Q${i}`, ...(id ? { conversationId: id } : {}) })).id;
    const last = await t.conversations.messages(ann, id!, { limit: 4 });
    expect(last.hasMore).toBe(true);
    expect(last.messages.map((m) => m.seq)).toEqual([3, 4, 5, 6]);
    const before = await t.conversations.messages(ann, id!, { limit: 4, before: 3 });
    expect(before.hasMore).toBe(false);
    expect(before.messages.map((m) => m.text)).toEqual(["Q1", "Answer 1"]);
  });
});

describe("conversations: context and subject", () => {
  it("describes what the person is looking at, dropping ids from other trips", async () => {
    const { tripId, itineraryId, bath, york } = await newTrip();
    const other = await newTrip("Other");

    const place = await resolveContext(t.store, tripId, { view: "place", placeId: bath.placeId, extra: "ignored" });
    expect(place!.context).toEqual({ view: "place", placeId: bath.placeId });
    expect(place!.note).toBe(`${CONTEXT_OPEN}\nThe person is looking at the place "Bath" (place id ${bath.placeId}): no stars, in England, United Kingdom, 0 ideas.\n${CONTEXT_CLOSE}`);

    const foreign = await resolveContext(t.store, tripId, { view: "place", placeId: other.bath.placeId });
    expect(foreign).toEqual({ context: { view: "place" }, note: `${CONTEXT_OPEN}\nThe person is looking at a place page.\n${CONTEXT_CLOSE}` });

    const stop = await resolveContext(t.store, tripId, { view: "stop", stopId: york.id });
    expect(stop!.context).toEqual({ view: "stop", itineraryId, placeId: york.placeId, stopId: york.id });
    expect(stop!.note).toContain(`the stop at "York" (stop id ${york.id}, place id ${york.placeId}): stop 2 of 2, 3 nights, in the itinerary "North"`);

    // A stop of another itinerary than the one named is not trusted.
    const mixed = await resolveContext(t.store, tripId, { view: "stop", itineraryId: other.itineraryId, stopId: other.york.id });
    expect(mixed!.context).toEqual({ view: "stop" });

    const leg = await resolveContext(t.store, tripId, { view: "leg", itineraryId, legIndex: 2 });
    expect(leg!.note).toContain(`leg 3 of 3 (legIndex 2), from "York" to "Ghent" (the origin)`);
    expect((await resolveContext(t.store, tripId, { view: "leg", itineraryId, legIndex: 9 }))!.context).toEqual({ view: "leg", itineraryId });

    expect(await resolveContext(t.store, tripId, { view: "Not a view!" })).toBeNull();
    expect(await resolveContext(t.store, tripId, "place")).toBeNull();
    expect(await resolveContext(t.store, tripId, { view: "place", placeId: "<script>" })).toEqual({
      context: { view: "place" },
      note: `${CONTEXT_OPEN}\nThe person is looking at a place page.\n${CONTEXT_CLOSE}`,
    });
  });

  it("stores the context with the message and sends it with that turn only; the system prompt stays the same", async () => {
    const { tripId, bath, york } = await newTrip();
    const provider = new ScriptedProvider(() => ({ text: "Noted." }));
    const first = await send(provider, { tripId, message: "What to eat here?", context: { view: "place", placeId: bath.placeId } });
    await send(provider, { tripId, conversationId: first.id, message: "And here?", context: { view: "place", placeId: york.placeId } });
    const [a, b] = provider.requests;
    expect(a!.messages.at(-1)).toMatchObject({ role: "user", content: "What to eat here?", context: expect.stringContaining(`place id ${bath.placeId}`) });
    expect(b!.messages[0]).toEqual(a!.messages[0]);
    expect(b!.messages.at(-1)).toMatchObject({ content: "And here?", context: expect.stringContaining(`place id ${york.placeId}`) });
    expect(b!.system).toBe(a!.system);
    expect(a!.system).toContain(CONVERSATION_PROMPT);
    expect(a!.system).not.toContain(bath.placeId);
    expect(a!.systemTail).not.toContain(SUBJECT_LABEL);

    const page = await t.conversations.messages(ann, first.id);
    expect(page.messages.map((m) => m.context)).toEqual([{ view: "place", placeId: bath.placeId }, null, { view: "place", placeId: york.placeId }, null]);
  });

  it("names the conversation's place in the prompt's tail, also once it is deleted", async () => {
    const { tripId, bath } = await newTrip();
    const made = await t.conversations.create(ann, tripId, { subjectType: "place", subjectId: bath.placeId });
    const provider = new ScriptedProvider(() => ({ text: "Sure." }));
    await send(provider, { tripId, conversationId: made.id, message: "Where to eat?" });
    const line = `${SUBJECT_LABEL} the place "Bath" (place id ${bath.placeId}). Keep the work in this conversation about it unless asked otherwise.`;
    expect(provider.requests[0]!.systemTail).toContain(line);
    expect(provider.requests[0]!.systemTail).not.toContain("deleted");

    await call("update_place", { placeId: bath.placeId, name: "Bath Spa" });
    await send(provider, { tripId, conversationId: made.id, message: "Still there?" });
    expect(provider.requests[1]!.systemTail).toContain(`the place "Bath Spa"`);

    await call("delete_itinerary", { itineraryId: (await t.services.itineraries.list(tripId, "compact"))[0]!.id });
    await call("delete_place", { placeId: bath.placeId });
    await send(provider, { tripId, conversationId: made.id, message: "And now?" });
    expect(provider.requests[2]!.systemTail).toContain(`the place "Bath Spa" (place id ${bath.placeId})`);
    expect(provider.requests[2]!.systemTail).toContain("It has been deleted");
  });
});

describe("conversations: compaction", () => {
  it("compacts by hand: the model then reads the summary and what came after", async () => {
    const { tripId } = await newTrip();
    const provider = new ScriptedProvider(() => ({ text: "Fine." }));
    const first = await send(provider, { tripId, message: "We like trains" });
    await send(provider, { tripId, conversationId: first.id, message: "And cheap food" });
    conversationEvents.length = 0;

    const { compacted, summary } = await t.conversations.compact(ann, first.id, provider);
    expect(compacted).toBe(true);
    const request = provider.requests.at(-1)!;
    expect(request.purpose).toBe("summary");
    expect(request.tools).toEqual([]);
    expect(summary).toMatchObject({ role: "summary", doneReason: "manual", author: ann, text: scriptedSummary(request) });
    expect(summary!.text).toContain(`"We like trains"; "And cheap food"`);
    expect(conversationEvents.map((e) => e.kind)).toEqual(["busy", "message", "idle"]);

    const history = await createConversations(t.store, t.services).modelHistory(first.id);
    expect(history).toEqual(summaryForModel(summary!.text));
    // Nothing new since: nothing to do.
    expect((await t.conversations.compact(ann, first.id, provider)).compacted).toBe(false);

    await send(provider, { tripId, conversationId: first.id, message: "Now what?" });
    expect(provider.requests.at(-1)!.messages).toEqual([...summaryForModel(summary!.text), { role: "user", content: "Now what?" }]);

    // The thread still shows everything; the summary does not count as a message.
    const page = await t.conversations.messages(ann, first.id);
    expect(page.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "summary", "user", "assistant"]);
    expect(page.conversation.messageCount).toBe(6);

    // A second compaction builds on the first summary.
    const again = await t.conversations.compact(ann, first.id, provider);
    expect(again.summary!.text).toContain("Now what?");
    expect(provider.requests.at(-1)!.messages[0]!.role === "user" && (provider.requests.at(-1)!.messages[0] as Json).content).toContain("Summary of");
  });

  it("compacts on its own before a message once the history is long", async () => {
    const { tripId } = await newTrip();
    const made = await t.conversations.create(ann, tripId);
    const big = "word ".repeat(Math.ceil(COMPACT_AT_CHARS / 5));
    await t.store.transaction(async (repos) => {
      await repos.conversations.createMessage(made.id, 1, { role: "user", author: { kind: "person", label: "Ann", userId: null }, text: "Tell me everything", model: [{ role: "user", content: "Tell me everything" }] });
      await repos.conversations.createMessage(made.id, 2, { role: "assistant", author: { kind: "ai", label: "Assistant", userId: null }, text: big, model: [{ role: "assistant", text: big, toolCalls: [] }] });
    });
    const provider = new ScriptedProvider(() => ({ text: "Short now." }));
    const run = await send(provider, { tripId, conversationId: made.id, message: "Next" });
    expect(run.events.map((e) => e.type).slice(0, 2)).toEqual(["conversation", "compaction"]);
    expect(run.events[1]).toMatchObject({ type: "compaction", ok: true });
    const stored = await rows(made.id);
    expect(stored.map((r) => [r.seq, r.role, r.doneReason])).toEqual([
      [1, "user", null],
      [2, "assistant", null],
      [3, "summary", "automatic"],
      [4, "user", null],
      [5, "assistant", "end"],
    ]);
    const summary = stored[2]!.text;
    expect(provider.requests.at(-1)!.messages).toEqual([...summaryForModel(summary), { role: "user", content: "Next" }]);
  });

  it("carries on uncompacted when the provider fails, losing nothing", async () => {
    const { tripId } = await newTrip();
    const broken = new ScriptedProvider(() => ({ text: "Still here." }), {
      summary: () => {
        throw new Error("summary failed");
      },
    });
    const first = await send(broken, { tripId, message: "Hello" });
    const before = await t.conversations.modelHistory(first.id);
    const logged: string[] = [];
    await rejects(t.conversations.compact(ann, first.id, broken, { onError: (what) => logged.push(what) }), "unavailable");
    expect(logged).toEqual(["compaction failed"]);
    expect(t.conversations.isBusy(first.id)).toBe(false);
    expect(await t.conversations.modelHistory(first.id)).toEqual(before);
    expect((await rows(first.id)).map((r) => r.role)).toEqual(["user", "assistant"]);

    // Automatic compaction failing: a notice, then the run goes on in full.
    const big = "word ".repeat(Math.ceil(COMPACT_AT_CHARS / 5));
    await t.store.transaction(async (repos) => {
      await repos.conversations.createMessage(first.id, 3, { role: "user", author: { kind: "person", label: "Ann", userId: null }, text: "More", model: [{ role: "user", content: "More" }] });
      await repos.conversations.createMessage(first.id, 4, { role: "assistant", author: { kind: "ai", label: "Assistant", userId: null }, text: big, model: [{ role: "assistant", text: big, toolCalls: [] }] });
    });
    const full = await t.conversations.modelHistory(first.id);
    const run = await send(broken, { tripId, conversationId: first.id, message: "Go on", onError: (what) => logged.push(what) });
    expect(run.events[1]).toMatchObject({ type: "compaction", ok: false });
    expect(text(run.events)).toBe("Still here.");
    expect(broken.requests.at(-1)!.messages).toEqual([...full, { role: "user", content: "Go on" }]);
    expect((await rows(first.id)).some((r) => r.role === "summary")).toBe(false);
  });
});

describe("idea kinds", () => {
  it("takes a kind on add and update, other by default, and refuses an unknown one", async () => {
    const { bath } = await newTrip();
    const plain = await call("add_idea", { placeId: bath.placeId, title: "Wander" });
    expect(plain.place.ideas[0]).toMatchObject({ title: "Wander", kind: "other" });
    const bus = await call("add_idea", { placeId: bath.placeId, title: "Bus 1 to the station", kind: "transport" });
    expect(bus.place.ideas[1]).toMatchObject({ kind: "transport" });
    const updated = await call("update_idea", { ideaId: plain.ideaId, kind: "see" });
    expect(updated.place.ideas[0]).toMatchObject({ kind: "see" });
    const outcome = await runTool(TOOLS, "add_idea", { placeId: bath.placeId, title: "X", kind: "shopping" }, t.ctx(ann));
    expect(outcome.ok).toBe(false);
  });

  it("undoes a change logged before kinds existed, reading the idea as other", async () => {
    const { tripId, bath } = await newTrip();
    const { ideaId } = await call("add_idea", { placeId: bath.placeId, title: "Abbey", kind: "see" });
    const removed = await call("remove_idea", { ideaId });
    // Make the stored snapshot look like one from before kinds.
    const change = await t.db.prisma.change.findUniqueOrThrow({ where: { id: removed.changeId } });
    const before: Json = typeof change.before === "string" ? JSON.parse(change.before) : structuredClone(change.before);
    for (const place of Object.values(before.places) as Json[]) for (const idea of place.ideas) delete idea.kind;
    expect(JSON.stringify(before)).not.toContain('"kind"');
    await t.db.prisma.change.update({ where: { id: change.id }, data: { before: typeof change.before === "string" ? JSON.stringify(before) : before } });

    await t.services.changes.undo(tripId, ann);
    expect((await t.services.places.get(bath.placeId)).ideas.map((i) => [i.title, i.kind])).toEqual([["Abbey", "other"]]);
  });
});
