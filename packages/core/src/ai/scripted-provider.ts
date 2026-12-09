import type { AiProvider, AssistantTurnEvent, AssistantTurnRequest } from "./provider.js";

// A provider without a model, for tests and for browser tests in CI: a script
// function decides each turn from the request (the conversation so far). It
// streams like a real provider, so the agent loop and the UI see the same
// events as they would with a model.

/** One turn as a script describes it. No tool calls ends the turn as "end". */
export interface ScriptedTurn {
  text?: string;
  toolCalls?: { name: string; args: unknown }[];
  /** Pretend the turn was cut off or refused (tests of the loop). Default: from toolCalls. */
  stopReason?: "end" | "tool_use" | "max_tokens" | "refusal";
}

export type Script = (request: AssistantTurnRequest) => ScriptedTurn;

export interface ScriptedProviderOptions {
  /**
   * The summary compaction asks for (decision 58); `scriptedSummary` by
   * default. Throw to make compaction fail.
   */
  summary?: (request: AssistantTurnRequest) => string;
}

/**
 * A summary that depends only on what it was asked to summarise, so tests
 * can predict it: how long the transcript was, what the people said, and
 * the ids in it.
 */
export function scriptedSummary(request: AssistantTurnRequest): string {
  const transcript = request.messages.map((m) => (m.role === "user" ? m.content : "")).join("\n");
  const said = [...transcript.matchAll(/^Person[^:\n]*: (.*)$/gm)].map((m) => m[1]!.slice(0, 80));
  const ids = [...new Set(transcript.match(/\bc[a-z0-9]{20,30}\b/g) ?? [])].slice(0, 20);
  return [
    `Summary of ${transcript.length} characters of conversation.`,
    `The people said: ${said.length ? said.map((s) => `"${s}"`).join("; ") : "nothing yet"}.`,
    `Ids mentioned: ${ids.length ? ids.join(", ") : "none"}.`,
  ].join("\n");
}

export class ScriptedProvider implements AiProvider {
  readonly id = "scripted";
  /** Every request, for tests that check what the loop sent. */
  readonly requests: AssistantTurnRequest[] = [];
  private turn = 0;

  constructor(
    private readonly script: Script,
    private readonly options: ScriptedProviderOptions = {},
  ) {}

  async *assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent> {
    // A copy: the loop keeps appending to its own array.
    this.requests.push({ ...request, messages: [...request.messages] });
    request.signal?.throwIfAborted();
    const planned: ScriptedTurn =
      request.purpose === "summary" ? { text: (this.options.summary ?? scriptedSummary)(request) } : this.script(request);
    const turn = ++this.turn;
    const text = planned.text ?? "";
    // Word by word, so a client sees streaming text.
    for (const piece of text.match(/\S+\s*|\s+/g) ?? []) yield { type: "text", delta: piece };
    const toolCalls = (planned.toolCalls ?? []).map((call, i) => ({
      id: `scripted_${turn}_${i + 1}`,
      name: call.name,
      args: call.args,
    }));
    yield {
      type: "turn-end",
      message: { role: "assistant", text, toolCalls },
      stopReason: planned.stopReason ?? (toolCalls.length ? "tool_use" : "end"),
    };
  }
}
