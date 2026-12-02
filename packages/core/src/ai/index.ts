// The AI providers behind the assistant. Most callers only need createAi.
export { createAi, type Ai } from "./factory.js";
export type {
  AgentMessage,
  AiProvider,
  AssistantMessage,
  AssistantTurnEvent,
  AssistantTurnRequest,
  ToolCall,
  ToolResultMessage,
  ToolSpec,
  TurnStopReason,
  UserMessage,
} from "./provider.js";
export {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  DEFAULT_ANTHROPIC_MODEL,
  toAnthropicMessages,
  type AnthropicProviderOptions,
} from "./anthropic-provider.js";
export {
  DEFAULT_OPENAI_BASE_URL,
  OpenAiCompatibleProvider,
  toChatMessages,
  type OpenAiCompatibleOptions,
} from "./openai-compatible-provider.js";
export { ScriptedProvider, type Script, type ScriptedTurn } from "./scripted-provider.js";
export { UK_DEMO_ITINERARIES, ukDemoScript, type DemoItinerary } from "./uk-demo-script.js";
