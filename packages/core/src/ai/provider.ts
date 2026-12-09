// The AI provider behind the in-app assistant. The rest of core only knows
// this interface and the provider-neutral conversation below, so a vendor SDK
// is imported in exactly one file per provider. Ported from clock-compass
// (packages/core/src/ai/provider.ts), keeping only the assistant turn.

/** A tool call the model asked for. `args` is unvalidated model output. */
export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface UserMessage {
  role: "user";
  content: string;
  /**
   * A note the app adds to this message (decision 58): where the person
   * was when they sent it, built from fresh data and clearly delimited.
   * Providers send it before `content`; it is kept apart so the person's
   * own words stay exactly as typed.
   */
  context?: string;
}

export interface AssistantMessage {
  role: "assistant";
  text: string;
  toolCalls: ToolCall[];
  /**
   * The provider's own record of this turn (e.g. Anthropic content blocks,
   * thinking included), replayed verbatim to the same provider so tool-use
   * turns stay valid. Opaque to everything else; never send it to a browser.
   */
  providerData?: unknown;
}

export interface ToolResultMessage {
  role: "tool";
  toolCallId: string;
  name: string;
  /** JSON text the model reads. */
  content: string;
  isError?: boolean;
}

export type AgentMessage = UserMessage | AssistantMessage | ToolResultMessage;

/** A tool as the model sees it: name, description and a JSON Schema for its input. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AssistantTurnRequest {
  /** The fixed system prompt: the same for every answer, so it can be cached. */
  system: string;
  /**
   * What changes between answers (the date, the current trip), sent after
   * `system`. Providers that cache by block keep `system` cached.
   */
  systemTail?: string;
  messages: AgentMessage[];
  tools: ToolSpec[];
  /** Overrides the provider's own default for this turn. */
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * What the turn is for. "summary": compaction asks for a summary of a
   * conversation, without tools (decision 58). Real providers treat it like
   * any turn; the scripted provider answers it with a fixed summary.
   */
  purpose?: "assistant" | "summary";
}

/** Why a turn ended, normalised across providers. */
export type TurnStopReason = "end" | "tool_use" | "max_tokens" | "refusal" | "other";

/**
 * A turn streams `text` deltas, then ends with exactly one `turn-end` carrying
 * the complete assistant message (text + tool calls) and why it stopped.
 */
export type AssistantTurnEvent =
  | { type: "text"; delta: string }
  | { type: "turn-end"; message: AssistantMessage; stopReason: TurnStopReason };

export interface AiProvider {
  /** Short name for logs, e.g. "anthropic". */
  readonly id: string;
  /** One model turn, streamed, with tool calling. The agent loop drives the turns. */
  assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent>;
}

/** A failed provider call, with the HTTP status when the provider answered one. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}
