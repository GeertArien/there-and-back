// The agent loop with a scripted provider and the real services on a test
// database: what it yields, in which order, and where it stops.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentMessage, AssistantTurnRequest, ToolResultMessage } from "../ai/provider.js";
import { ScriptedProvider, type Script } from "../ai/scripted-provider.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runAssistant, type AssistantEvent, type AssistantOptions } from "./agent.js";
import { toolSpecs } from "./tool-specs.js";

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

const user = (content: string): AgentMessage[] => [{ role: "user", content }];

async function run(
  script: Script,
  history: AgentMessage[] = user("hi"),
  options: Partial<AssistantOptions> = {},
  signal?: AbortSignal,
) {
  const provider = new ScriptedProvider(script);
  const events: AssistantEvent[] = [];
  for await (const event of runAssistant(
    { provider, services: t.services, ...options },
    { system: "fixed", systemTail: "Today is 2026-12-02.", history, ...(signal ? { signal } : {}) },
  )) {
    events.push(event);
  }
  return { events, requests: provider.requests };
}

/** The tool results the model has seen since the last user message. */
function results(request: AssistantTurnRequest): ToolResultMessage[] {
  return request.messages.filter((m): m is ToolResultMessage => m.role === "tool");
}

const text = (events: AssistantEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
const types = (events: AssistantEvent[]) => events.filter((e) => e.type !== "text").map((e) => e.type);

describe("runAssistant", () => {
  it("streams a text-only answer and ends", async () => {
    const { events, requests } = await run(() => ({ text: "Hello there, how can I help?" }));
    expect(text(events)).toBe("Hello there, how can I help?");
    expect(events.filter((e) => e.type === "text").length).toBeGreaterThan(1);
    expect(types(events)).toEqual(["message", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ system: "fixed", systemTail: "Today is 2026-12-02.", messages: user("hi") });
    expect(requests[0]!.tools.map((s) => s.name)).toEqual(TOOLS.map((tool) => tool.name));
  });

  it("runs a tool call, feeds the result back and ends with the final text", async () => {
    const script: Script = (req) =>
      results(req).length === 0
        ? { text: "Let me look.", toolCalls: [{ name: "list_trips", args: {} }] }
        : { text: `You have ${JSON.parse(results(req)[0]!.content).trips.length} trips.` };
    const { events, requests } = await run(script);
    expect(types(events)).toEqual(["message", "tool-call", "tool-result", "message", "message", "done"]);
    const call = events.find((e) => e.type === "tool-call");
    expect(call).toMatchObject({ name: "list_trips", args: {} });
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({ id: (call as { id: string }).id, ok: true });
    expect(text(events)).toMatch(/^Let me look\.You have \d+ trips\.$/);
    expect(requests).toHaveLength(2);
    const second = requests[1]!.messages;
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(JSON.parse((second[2] as ToolResultMessage).content)).toHaveProperty("trips");
  });

  it("reports a change with its summary after a mutating tool, made as the Assistant", async () => {
    const script: Script = (req) =>
      results(req).length === 0 ? { toolCalls: [{ name: "create_trip", args: { title: "Scotland 2027" } }] } : { text: "Created." };
    const { events } = await run(script);
    expect(types(events)).toEqual(["message", "tool-call", "tool-result", "change", "message", "message", "done"]);
    const change = events.find((e) => e.type === "change") as Extract<AssistantEvent, { type: "change" }>;
    const callId = (events.find((e) => e.type === "tool-call") as { id: string }).id;
    expect(change.toolCallId).toBe(callId);
    expect(change.summary).toMatch(/Scotland 2027/);
    const stored = await t.services.changes.get(change.changeId);
    expect(stored).toMatchObject({ summary: change.summary, actor: { kind: "ai", label: "Assistant" } });
  });

  it("does not report a change for a tool that only reads", async () => {
    const script: Script = (req) => (results(req).length === 0 ? { toolCalls: [{ name: "list_trips", args: {} }] } : { text: "ok" });
    const { events } = await run(script);
    expect(events.some((e) => e.type === "change")).toBe(false);
  });

  it("reports invalid input back to the model and carries on", async () => {
    const script: Script = (req) =>
      results(req).length === 0 ? { toolCalls: [{ name: "update_brief", args: { tripId: 42, totalNights: "lots" } }] } : { text: "Sorry, let me fix that." };
    const { events, requests } = await run(script);
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    const fed = results(requests[1]!)[0]!;
    expect(fed.isError).toBe(true);
    expect(JSON.parse(fed.content)).toMatchObject({ error: { code: "invalid_input", details: expect.any(Array) } });
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
    expect(text(events)).toBe("Sorry, let me fix that.");
  });

  it("reports an unknown tool back to the model", async () => {
    const script: Script = (req) => (results(req).length === 0 ? { toolCalls: [{ name: "teleport", args: {} }] } : { text: "I cannot do that." });
    const { events, requests } = await run(script);
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({ ok: false, error: { code: "not_found", message: "Unknown tool: teleport." } });
    expect(requests).toHaveLength(2);
  });

  it("stops at the step limit", async () => {
    const { events, requests } = await run(() => ({ toolCalls: [{ name: "list_trips", args: {} }] }), user("loop"), { maxSteps: 3 });
    expect(requests).toHaveLength(3);
    expect(events.filter((e) => e.type === "tool-call")).toHaveLength(3);
    expect(events.at(-1)).toEqual({ type: "done", reason: "step-limit" });
  });

  it("never runs the tool calls of a turn cut off at max_tokens, or of a refused turn", async () => {
    const before = (await t.services.trips.list()).length;
    for (const stopReason of ["max_tokens", "refusal"] as const) {
      const { events, requests } = await run(() => ({
        text: "Creating",
        toolCalls: [{ name: "create_trip", args: { title: "Half" } }],
        stopReason,
      }));
      expect(requests).toHaveLength(1);
      expect(types(events)).toEqual(["message", "done"]);
      expect(events.at(-1)).toEqual({ type: "done", reason: stopReason });
    }
    expect(await t.services.trips.list()).toHaveLength(before);
  });

  it("stops when the run is aborted, between tool calls and before the next turn", async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider(() => ({
      toolCalls: [
        { name: "list_trips", args: {} },
        { name: "create_trip", args: { title: "Never" } },
      ],
    }));
    const events: AssistantEvent[] = [];
    for await (const event of runAssistant({ provider, services: t.services }, { system: "s", history: user("go"), signal: controller.signal })) {
      events.push(event);
      if (event.type === "tool-result") controller.abort();
    }
    expect(events.filter((e) => e.type === "tool-call")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "done", reason: "aborted" });
    expect(provider.requests).toHaveLength(1);
    expect((await t.services.trips.list()).some((trip) => trip.title === "Never")).toBe(false);

    const already = AbortSignal.abort();
    const { events: none, requests } = await run(() => ({ text: "x" }), user("go"), {}, already);
    expect(none).toEqual([{ type: "done", reason: "aborted" }]);
    expect(requests).toHaveLength(0);
  });

  it("truncates long tool results with a clear marker", async () => {
    const script: Script = (req) => (results(req).length === 0 ? { toolCalls: [{ name: "list_trips", args: {} }] } : { text: "ok" });
    const { requests } = await run(script, user("hi"), { maxToolResultChars: 40 });
    const fed = JSON.parse(results(requests[1]!)[0]!.content);
    expect(fed).toMatchObject({ truncated: true, note: expect.stringMatching(/only the first 40 are shown/) });
    expect(fed.partial).toHaveLength(40);
  });

  it("lets a provider error propagate", async () => {
    const failing = run(() => {
      throw new Error("AI provider error 529: overloaded");
    });
    await expect(failing).rejects.toThrow(/529/);
  });

  it("offers only the tools it is given", async () => {
    const tools = TOOLS.filter((tool) => !tool.mutates);
    const { requests, events } = await run(
      (req) => (results(req).length === 0 ? { toolCalls: [{ name: "create_trip", args: { title: "No" } }] } : { text: "ok" }),
      user("hi"),
      { tools },
    );
    expect(requests[0]!.tools.map((s) => s.name)).not.toContain("create_trip");
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("toolSpecs", () => {
  it("gives every tool a JSON Schema object from its zod input", () => {
    const specs = toolSpecs(TOOLS);
    for (const spec of specs) {
      expect(spec.inputSchema.type).toBe("object");
      expect(spec.inputSchema).not.toHaveProperty("$schema");
      expect(spec.description.length).toBeGreaterThan(20);
    }
    const create = specs.find((s) => s.name === "create_itinerary")!.inputSchema as {
      properties: Record<string, { type?: string }>;
      required: string[];
    };
    expect(create.properties.stops!.type).toBe("array");
    expect(create.required).toEqual(expect.arrayContaining(["tripId", "name", "theme", "stops"]));
    const search = specs.find((s) => s.name === "web_search")!.inputSchema as { properties: Record<string, unknown> };
    expect(Object.keys(search.properties)).toEqual(["query", "limit"]);
  });
});
