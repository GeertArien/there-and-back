// The in-app assistant: the agent loop over the tool registry, and its prompt.
export {
  ASSISTANT_ACTOR,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_TOOL_RESULT_CHARS,
  runAssistant,
  type AssistantEvent,
  type AssistantOptions,
  type AssistantRun,
  type DoneReason,
} from "./agent.js";
export {
  ASSISTANT_SYSTEM_PROMPT,
  TRIP_ID_LABEL,
  assistantPrompt,
  assistantPromptTail,
  flowMessage,
  type FlowName,
  type PromptTailInput,
} from "./prompt.js";
export { toolSpecs } from "./tool-specs.js";
