// The AI providers behind the assistant. Most callers only need createAiSettings.
export { createAiSettings, type AiSettings, type CreateAiSettingsOptions } from "./factory.js";
export {
  ANTHROPIC_MODEL_SUGGESTIONS,
  AssistantAi,
  KeySafeProvider,
  PROVIDER_KINDS,
  REMOVED_AI_ENV,
  buildProvider,
  checkAddress,
  fixedAssistantAi,
  noRedirectFetch,
  readAiEnv,
  redact,
  type AiEnv,
  type AssistantChoice,
  type AssistantState,
  type FetchFn,
  type ProviderKind,
  type ProviderSpec,
} from "./settings.js";
export { AiProviderError } from "./provider.js";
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
export {
  ScriptedProvider,
  scriptedSummary,
  type Script,
  type ScriptedProviderOptions,
  type ScriptedTurn,
} from "./scripted-provider.js";
export { UK_DEMO_ITINERARIES, ukDemoScript, type DemoItinerary } from "./uk-demo-script.js";
