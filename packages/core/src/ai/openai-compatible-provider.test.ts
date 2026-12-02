// The OpenAI-compatible provider against fake chat-completions streams.
import { describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleProvider, toChatMessages } from "./openai-compatible-provider.js";

/** A chat-completions SSE stream, split at awkward places like a real network read. */
function sseStream(chunks: unknown[], splitEvery = 17): Response {
  const text = chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");
  const encoder = new TextEncoder();
  const pieces = text.match(new RegExp(`[\\s\\S]{1,${splitEvery}}`, "g")) ?? [];
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

async function drain(iterable: AsyncIterable<unknown>) {
  const out: unknown[] = [];
  for await (const e of iterable) out.push(e);
  return out;
}

const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
});

function setup(options: { apiKey?: string; maxTokens?: number } = {}) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const provider = new OpenAiCompatibleProvider({ baseUrl: "http://localhost:11434/v1/", model: "llama3.2", fetch: fetchMock, ...options });
  const body = (i = 0) => JSON.parse(String(fetchMock.mock.calls[i]![1]!.body));
  return { fetchMock, provider, body };
}

describe("OpenAiCompatibleProvider.assistantTurn", () => {
  it("streams text and assembles tool calls whose arguments are split across chunks", async () => {
    const { fetchMock, provider, body } = setup();
    fetchMock.mockResolvedValueOnce(
      sseStream([
        delta({ role: "assistant", content: "Let me " }),
        delta({ content: "look." }),
        delta({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "get_trip", arguments: "" } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '{"tri' } }] }),
        delta({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "list_trips", arguments: "{}" } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'pId":"t1"}' } }] }),
        delta({}, "tool_calls"),
        "[DONE]",
      ]),
    );
    const events = await drain(
      provider.assistantTurn({
        system: "sys",
        messages: [{ role: "user", content: "Trip?" }],
        tools: [{ name: "get_trip", description: "Get a trip", inputSchema: { type: "object", properties: {} } }],
      }),
    );
    expect(events).toEqual([
      { type: "text", delta: "Let me " },
      { type: "text", delta: "look." },
      {
        type: "turn-end",
        stopReason: "tool_use",
        message: {
          role: "assistant",
          text: "Let me look.",
          toolCalls: [
            { id: "call_a", name: "get_trip", args: { tripId: "t1" } },
            { id: "call_b", name: "list_trips", args: {} },
          ],
        },
      },
    ]);
    expect(fetchMock.mock.calls[0]![0]).toBe("http://localhost:11434/v1/chat/completions");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "error" });
    expect(body()).toMatchObject({
      model: "llama3.2",
      stream: true,
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "Trip?" },
      ],
      tools: [{ type: "function", function: { name: "get_trip", description: "Get a trip", parameters: { type: "object" } } }],
    });
  });

  it("maps finish reasons, and passes unparseable arguments on as text for the loop to reject", async () => {
    const { fetchMock, provider } = setup();
    fetchMock.mockResolvedValueOnce(
      sseStream([delta({ tool_calls: [{ index: 0, id: "c", function: { name: "get_trip", arguments: "{not json" } }] }), delta({}, "length"), "[DONE]"]),
    );
    const events = await drain(provider.assistantTurn({ system: "s", messages: [{ role: "user", content: "x" }], tools: [] }));
    expect(events.at(-1)).toMatchObject({ stopReason: "max_tokens", message: { toolCalls: [{ id: "c", name: "get_trip", args: "{not json" }] } });

    fetchMock.mockResolvedValueOnce(sseStream([delta({ content: "No." }), delta({}, "content_filter"), "[DONE]"]));
    const refused = await drain(provider.assistantTurn({ system: "s", messages: [], tools: [] }));
    expect(refused.at(-1)).toMatchObject({ stopReason: "refusal" });
  });

  it("ends a plain answer with 'end' and leaves out tools when there are none", async () => {
    const { fetchMock, provider, body } = setup();
    fetchMock.mockResolvedValueOnce(sseStream([delta({ content: "Hi." }), delta({}, "stop"), "[DONE]"]));
    const events = await drain(provider.assistantTurn({ system: "s", messages: [{ role: "user", content: "x" }], tools: [] }));
    expect(events.at(-1)).toMatchObject({ stopReason: "end", message: { text: "Hi.", toolCalls: [] } });
    expect(body()).not.toHaveProperty("tools");
  });

  it("keeps tool calls apart when the server leaves out `index`", async () => {
    const { fetchMock, provider } = setup();
    fetchMock.mockResolvedValueOnce(
      sseStream([
        delta({ tool_calls: [{ id: "a", type: "function", function: { name: "get_trip", arguments: '{"tripId":' } }] }),
        delta({ tool_calls: [{ function: { arguments: '"t1"}' } }] }),
        delta({ tool_calls: [{ id: "b", type: "function", function: { name: "list_trips", arguments: "{}" } }] }),
        delta({}, "tool_calls"),
        "[DONE]",
      ]),
    );
    const events = await drain(provider.assistantTurn({ system: "s", messages: [], tools: [] }));
    expect(events.at(-1)).toMatchObject({
      stopReason: "tool_use",
      message: {
        toolCalls: [
          { id: "a", name: "get_trip", args: { tripId: "t1" } },
          { id: "b", name: "list_trips", args: {} },
        ],
      },
    });
  });

  it("throws on an error object inside the stream instead of ending as a finished answer", async () => {
    const { fetchMock, provider } = setup();
    fetchMock.mockResolvedValueOnce(sseStream([delta({ content: "Hello" }), { error: { message: "upstream timed out" } }, "[DONE]"]));
    await expect(drain(provider.assistantTurn({ system: "s", messages: [], tools: [] }))).rejects.toThrow("AI provider error: upstream timed out");
  });

  it("throws on an HTTP error", async () => {
    const { fetchMock, provider } = setup();
    fetchMock.mockResolvedValueOnce(new Response("model not found", { status: 404 }));
    await expect(drain(provider.assistantTurn({ system: "s", messages: [], tools: [] }))).rejects.toThrow(/404: model not found/);
  });

  it("sends the key as a bearer token and max_tokens only when configured or asked", async () => {
    const plain = setup();
    plain.fetchMock.mockResolvedValue(sseStream([delta({ content: "a" }), delta({}, "stop"), "[DONE]"]));
    await drain(plain.provider.assistantTurn({ system: "s", messages: [], tools: [] }));
    expect(plain.body()).not.toHaveProperty("max_tokens");
    expect(plain.fetchMock.mock.calls[0]![1]!.headers).not.toHaveProperty("Authorization");

    const keyed = setup({ apiKey: "sk-test", maxTokens: 2048 });
    keyed.fetchMock.mockImplementation(async () => sseStream([delta({ content: "a" }), delta({}, "stop"), "[DONE]"]));
    await drain(keyed.provider.assistantTurn({ system: "s", messages: [], tools: [] }));
    expect(keyed.body()).toMatchObject({ max_tokens: 2048 });
    expect(keyed.fetchMock.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: "Bearer sk-test" });
    await drain(keyed.provider.assistantTurn({ system: "s", messages: [], tools: [], maxTokens: 100 }));
    expect(keyed.body(1)).toMatchObject({ max_tokens: 100 });
  });

  it("maps the conversation to chat messages, with the tail after the fixed prompt", () => {
    expect(
      toChatMessages(
        "sys",
        [
          { role: "user", content: "hi" },
          { role: "assistant", text: "", toolCalls: [{ id: "a", name: "get_trip", args: { tripId: "t1" } }] },
          { role: "tool", toolCallId: "a", name: "get_trip", content: "{}" },
          { role: "assistant", text: "Done.", toolCalls: [] },
        ],
        "Today is 2026-12-02.",
      ),
    ).toEqual([
      { role: "system", content: "sys\n\nToday is 2026-12-02." },
      { role: "user", content: "hi" },
      { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "get_trip", arguments: '{"tripId":"t1"}' } }] },
      { role: "tool", tool_call_id: "a", content: "{}" },
      { role: "assistant", content: "Done." },
    ]);
  });
});
