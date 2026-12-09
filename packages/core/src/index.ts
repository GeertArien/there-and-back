export { prisma, type PrismaClient } from "./db/client.js";
export * from "./geo/types.js";
export * from "./tools/types.js";
export type { Services } from "./services/types.js";

// Core domain: services, the tool registry and the flows.
export { createServices, type CreateServicesOptions } from "./services/create-services.js";
export * from "./services/events.js";
export * from "./services/validation.js";
export type {
  BookAheadItem,
  ConnectionView,
  ItineraryItem,
  ItineraryView,
  ItinerarySummary,
  StopView,
  IdeaView,
  ViewOptions,
} from "./services/itinerary-view.js";
export type { ConnectionEndInput, ConnectionInput, ItemPlacement } from "./services/connection-service.js";
export { CONNECTION_MODES, type ConnectionMode } from "./repositories/types.js";
export type {
  TripView,
  TripDetail,
  TripListItem,
  ItineraryCompact,
  BriefInput,
  MemberCompact,
  TripAccess,
} from "./services/trip-service.js";
export { createPrismaStore } from "./repositories/store.js";
export type { Store, TripRole, UserRecord } from "./repositories/types.js";

// Users, sharing and sign-in (decision 51). The account service is not in
// `Services`: no tool signs anyone in or makes a token.
export { AccessService, REF_KEYS, collectRefs, refNotFound } from "./services/access-service.js";
export { SHARING_ACTIONS } from "./services/change-log.js";
export type { MembersResult, SharingResult, UserListItem } from "./services/member-service.js";
export {
  AccountError,
  AccountService,
  SESSION_TTL_MS,
  TOKEN_PREFIX,
  userView,
  type AccessTokenView,
  type AccountErrorCode,
  type SignInClaims,
  type SignInOptions,
  type SignInResult,
  type UserView,
} from "./services/account-service.js";
export type { ChangeActivity, ChangeMarkView, ChangeView, UndoOutcome } from "./services/change-log.js";
export type {
  CommentView,
  PlaceCompact,
  PlaceDetail,
  PlaceMutationResult,
  PlaceSummary,
  PlaceUseView,
  PlaceStopUse,
  PlacePortUse,
} from "./services/place-service.js";
export type { ItineraryMutationResult } from "./services/itinerary-service.js";
// Pictures and regions of places (decision 56).
export * from "./images/index.js";
export { BackgroundQueue } from "./services/background.js";
export { PlaceBackground } from "./services/place-background.js";
export { PlaceImageService, type ImageRef, type PlaceImageRef, type PlaceImageSet } from "./services/place-images.js";
export type { PlaceUpdateInput } from "./services/place-service.js";
export { TOOLS } from "./tools/index.js";
export { FLOWS, type Flow } from "./flows/index.js";
export * from "./geo/index.js";

// The assistant (stage 2): AI providers, the agent loop, and tools from MCP
// servers (decision 53).
export * from "./ai/index.js";
export * from "./assistant/index.js";
export * from "./tool-servers/index.js";

// Settings → AI: stored providers with encrypted keys. Not in the tool
// registry and not in `Services`, so no tool (MCP or the assistant) reaches it.
export {
  AiSettingsError,
  AiSettingsService,
  type AiSettingsErrorCode,
  type AiSettingsView,
  type AssistantInput,
  type ProbeInput,
  type ProbeResult,
  type ProviderInput,
  type ProviderView,
} from "./services/ai-settings-service.js";
export {
  PrismaAiSettingsRepository,
  type AiSettingsRepository,
  type StoredAssistant,
  type StoredProvider,
} from "./repositories/ai-settings-repository.js";
export {
  SecretsUnavailableError,
  UNREADABLE_KEY,
  parseSecretsKey,
  providerKeyPlace,
  secretsBox,
  toolServerKeyPlace,
  secretsNotice,
  type Opened,
  type SecretsBox,
  type SecretsKeyState,
  type Unreadable,
} from "./secrets/box.js";
export { keysReport, providerKeys, secretsReport, type KeySource } from "./secrets/report.js";

// Settings → Tool servers (decision 53): like Settings → AI, not in the tool
// registry and not in `Services`.
export {
  BUILT_IN_NOTE,
  ToolServerSettingsError,
  ToolServerSettingsService,
  toolServerSecretsNotice,
  type ToolServerInput,
  type ToolServerProbe,
  type ToolServerSettingsErrorCode,
  type ToolServerTestResult,
  type ToolServerView,
  type ToolServersView,
} from "./services/tool-server-settings-service.js";
export {
  PrismaToolServerRepository,
  type StoredToolServer,
  type ToolServerRepository,
} from "./repositories/tool-server-repository.js";
export { placeNotFoundMessage } from "./services/geocoding.js";

// The assistant's stored conversations (decision 58): REST routes only, not
// in the tool registry and not in `Services`, so no tool reaches them.
export {
  ANSWER_MARKERS,
  CONVERSATION_LIMITS,
  ConversationService,
  PROVIDER_FAILED,
  createConversations,
  rebuildHistory,
  titleFrom,
  type ChatRun,
  type ConversationRunEvent,
  type ConversationServiceDeps,
  type ConversationView,
  type MessagePart,
  type MessagePartView,
  type MessageView,
  type MessagesPage,
  type SendInput,
  type SubjectView,
} from "./services/conversation-service.js";
export { CONTEXT_VIEWS, parseContext, resolveContext, type ChatContext, type ResolvedContext } from "./services/conversation-context.js";
export type {
  ConversationRecord,
  ConversationRepository,
  ConversationSubjectType,
  MessageRecord,
  MessageRole,
  MessageStatus,
} from "./repositories/conversation-repository.js";
export { IDEA_KINDS, ideaKind, type IdeaKind } from "./services/idea-kinds.js";
