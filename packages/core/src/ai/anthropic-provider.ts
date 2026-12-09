import Anthropic from "@anthropic-ai/sdk";
import type {
  AgentMessage,
  AiProvider,
  AssistantMessage,
  AssistantTurnEvent,
  AssistantTurnRequest,
  ToolCall,
  TurnStopReason,
} from "./provider.js";

// The Anthropic provider, on the official SDK. Ported from clock-compass's
// anthropic-provider.ts (the assistant turn only).

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
/** Streaming, so a large cap costs nothing until used; tool calls that create several itineraries are long. */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 32_000;

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  /** Only for a proxy or gateway in front of the API. */
  baseUrl?: string;
  maxTokens?: number;
  /** Tests pass recorded server-sent events. */
  fetch?: typeof fetch;
  maxRetries?: number;
}

export class AnthropicProvider implements AiProvider {
  readonly id = "anthropic";
  readonly model: string;
  private readonly client: Anthropic;
  private readonly maxTokens: number;

  constructor(options: AnthropicProviderOptions) {
    this.client = new Anthropic({
      apiKey: options.apiKey,
      ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    });
    this.model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.maxTokens = options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
  }

  /**
   * One streamed turn with tool calling. Text deltas are yielded as they
   * arrive; tool calls and the stop reason come from the final message. The
   * final content blocks (thinking included) are kept as providerData and
   * replayed unchanged on the next turn, which keeps tool-use turns valid on
   * models that think.
   */
  async *assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent> {
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: request.maxTokens ?? this.maxTokens,
        // Cache the prompt prefix (tools, system prompt, the conversation so
        // far): every tool round-trip resends all of it.
        cache_control: { type: "ephemeral" },
        // The fixed prompt is its own block with its own breakpoint, so it
        // stays cached when the tail (date, trip) changes between answers.
        system: [
          { type: "text", text: request.system, cache_control: { type: "ephemeral" } },
          ...(request.systemTail ? [{ type: "text" as const, text: request.systemTail }] : []),
        ],
        // A summary for compaction has no tools; leave the field out rather than send an empty list.
        ...(request.tools.length
          ? {
              tools: request.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
              })),
            }
          : {}),
        messages: toAnthropicMessages(request.messages),
      },
      { signal: request.signal },
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield { type: "text", delta: event.delta.text };
      }
    }
    const final = await stream.finalMessage();
    const text = final.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    const toolCalls: ToolCall[] = final.content.flatMap((block) =>
      block.type === "tool_use" ? [{ id: block.id, name: block.name, args: block.input }] : [],
    );
    const message: AssistantMessage = { role: "assistant", text, toolCalls, providerData: final.content };
    yield { type: "turn-end", message, stopReason: stopReasonOf(final.stop_reason) };
  }
}

function stopReasonOf(reason: string | null): TurnStopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

/**
 * The neutral conversation as Anthropic messages. Consecutive tool results
 * become ONE user message of tool_result blocks (as the API expects for
 * parallel calls); an assistant turn replays its own content blocks when it
 * has them.
 */
export function toAnthropicMessages(messages: AgentMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      // The app's context note is a block of its own, before the person's words.
      out.push({
        role: "user",
        content: message.context
          ? [
              { type: "text", text: message.context },
              { type: "text", text: message.content },
            ]
          : message.content,
      });
    } else if (message.role === "assistant") {
      const content = Array.isArray(message.providerData)
        ? (message.providerData as Anthropic.ContentBlockParam[])
        : [
            ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
            ...message.toolCalls.map((call) => ({
              type: "tool_use" as const,
              id: call.id,
              name: call.name,
              input: call.args,
            })),
          ];
      out.push({ role: "assistant", content });
    } else {
      const block: Anthropic.ToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      };
      const last = out[out.length - 1];
      if (
        last &&
        last.role === "user" &&
        Array.isArray(last.content) &&
        last.content.every((b) => b.type === "tool_result")
      ) {
        last.content.push(block);
      } else {
        out.push({ role: "user", content: [block] });
      }
    }
  }
  return out;
}
