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
  REQUESTER_LABEL,
  TRIP_ID_LABEL,
  assistantPrompt,
  assistantPromptTail,
  featureRequestPrompt,
  featureRequestRepoIn,
  flowMessage,
  type FeatureRequestsSetup,
  type FlowName,
  type PromptTailInput,
} from "./prompt.js";
export { toolSpecs } from "./tool-specs.js";
export {
  COMPACT_AT_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TRANSCRIPT_CHARS,
  SUMMARY_PROMPT,
  historyChars,
  summaryForModel,
  transcriptOf,
  writeSummary,
  type TranscriptEntry,
} from "./compaction.js";
export { CONVERSATION_PROMPT, SUBJECT_LABEL, subjectLine, type PromptSubject } from "./conversation-prompt.js";
