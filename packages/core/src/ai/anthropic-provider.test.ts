// The Anthropic provider against recorded Messages API streams, through the
// real SDK with a fake fetch: no network.
import { describe, expect, it } from "vitest";
import { AnthropicProvider, toAnthropicMessages } from "./anthropic-provider.js";
import type { AgentMessage, AssistantTurnEvent } from "./provider.js";

/** A recorded stream: text, then a tool call whose input arrives in pieces. */
const SSE_TOOL_TURN = [
  ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me " } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "check." } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_trip", input: {} } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"trip' } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'Id": "t1"}' } }],
  ["content_block_stop", { type: "content_block_stop", index: 1 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }],
  ["message_stop", { type: "message_stop" }],
] as const;

function sseResponse(events: readonly (readonly [string, unknown])[]): Response {
  const body = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function drain(iterable: AsyncIterable<AssistantTurnEvent>) {
  const events: AssistantTurnEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

function recordingFetch(events: readonly (readonly [string, unknown])[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetchStub = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return sseResponse(events);
  }) as typeof fetch;
  return { bodies, fetchStub };
}

describe("AnthropicProvider.assistantTurn", () => {
  it("streams text deltas, then the tool call with its parsed input and the stop reason", async () => {
    const { bodies, fetchStub } = recordingFetch(SSE_TOOL_TURN);
    const provider = new AnthropicProvider({ apiKey: "test", fetch: fetchStub, maxRetries: 0 });

    const events = await drain(
      provider.assistantTurn({
        system: "sys",
        messages: [{ role: "user", content: "What is in my trip?" }],
        tools: [{ name: "get_trip", description: "Get a trip", inputSchema: { type: "object", properties: {} } }],
      }),
    );

    expect(events).toHaveLength(3);
    expect(events.slice(0, 2)).toEqual([
      { type: "text", delta: "Let me " },
      { type: "text", delta: "check." },
    ]);
    expect(events[2]).toMatchObject({
      type: "turn-end",
      stopReason: "tool_use",
      message: { role: "assistant", text: "Let me check.", toolCalls: [{ id: "toolu_1", name: "get_trip", args: { tripId: "t1" } }] },
    });
    expect(bodies[0]).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 32000,
      stream: true,
      cache_control: { type: "ephemeral" },
      system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "get_trip", description: "Get a trip", input_schema: { type: "object" } }],
      messages: [{ role: "user", content: "What is in my trip?" }],
    });
  });

  it("sends the fixed prompt as its own cached block and the tail after it, with the configured model and cap", async () => {
    const { bodies, fetchStub } = recordingFetch(SSE_TOOL_TURN);
    const provider = new AnthropicProvider({ apiKey: "test", model: "claude-sonnet-5-5", maxTokens: 4096, fetch: fetchStub, maxRetries: 0 });
    await drain(provider.assistantTurn({ system: "fixed", systemTail: "Today is 2026-12-02.", messages: [{ role: "user", content: "hi" }], tools: [] }));
    expect(bodies[0]).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 4096 });
    expect(bodies[0]!.system).toEqual([
      { type: "text", text: "fixed", cache_control: { type: "ephemeral" } },
      { type: "text", text: "Today is 2026-12-02." },
    ]);
    await drain(provider.assistantTurn({ system: "fixed", messages: [{ role: "user", content: "hi" }], tools: [], maxTokens: 100 }));
    expect(bodies[1]).toMatchObject({ max_tokens: 100 });
  });

  it("maps end_turn to 'end' and max_tokens to 'max_tokens', keeping the content blocks to replay", async () => {
    const endTurn = (stop: string) =>
      [
        SSE_TOOL_TURN[0],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "All good." } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 3 } }],
        ["message_stop", { type: "message_stop" }],
      ] as const;
    const provider = new AnthropicProvider({ apiKey: "test", fetch: recordingFetch(endTurn("end_turn")).fetchStub, maxRetries: 0 });
    const events = await drain(provider.assistantTurn({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] }));
    expect(events.at(-1)).toMatchObject({
      type: "turn-end",
      stopReason: "end",
      message: { text: "All good.", toolCalls: [], providerData: [{ type: "text", text: "All good." }] },
    });
    const cut = new AnthropicProvider({ apiKey: "test", fetch: recordingFetch(endTurn("max_tokens")).fetchStub, maxRetries: 0 });
    const cutEvents = await drain(cut.assistantTurn({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] }));
    expect(cutEvents.at(-1)).toMatchObject({ stopReason: "max_tokens" });
  });

  it("throws on an HTTP error instead of ending the turn", async () => {
    const fetchStub = (async () =>
      new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const provider = new AnthropicProvider({ apiKey: "bad", fetch: fetchStub, maxRetries: 0 });
    await expect(drain(provider.assistantTurn({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] }))).rejects.toThrow(/401/);
  });
});

describe("toAnthropicMessages", () => {
  it("replays an assistant turn's own blocks and groups consecutive tool results into one user message", () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig" };
    const messages: AgentMessage[] = [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        text: "",
        toolCalls: [
          { id: "a", name: "get_trip", args: {} },
          { id: "b", name: "list_changes", args: {} },
        ],
        providerData: [thinking, { type: "tool_use", id: "a", name: "get_trip", input: {} }, { type: "tool_use", id: "b", name: "list_changes", input: {} }],
      },
      { role: "tool", toolCallId: "a", name: "get_trip", content: "{}" },
      { role: "tool", toolCallId: "b", name: "list_changes", content: '{"error":"x"}', isError: true },
      { role: "assistant", text: "Nothing yet.", toolCalls: [] },
      { role: "assistant", text: "", toolCalls: [{ id: "c", name: "get_trip", args: { tripId: "t" } }] },
    ];
    expect(toAnthropicMessages(messages)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: (messages[1] as { providerData: unknown }).providerData },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "a", content: "{}" },
          { type: "tool_result", tool_use_id: "b", content: '{"error":"x"}', is_error: true },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Nothing yet." }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c", name: "get_trip", input: { tripId: "t" } }] },
    ]);
  });
});
