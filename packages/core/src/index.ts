export { prisma, type PrismaClient } from "./db/client.js";
export * from "./geo/types.js";
export * from "./tools/types.js";
export type { Services } from "./services/types.js";

// Core domain: services, the tool registry and the flows.
export { createServices, type CreateServicesOptions } from "./services/create-services.js";
export * from "./services/events.js";
export * from "./services/validation.js";
export type { ItineraryView, ItinerarySummary, StopView, IdeaView, ViewOptions } from "./services/itinerary-view.js";
export type { TripView, TripDetail, TripListItem, ItineraryCompact, BriefInput } from "./services/trip-service.js";
export type { ChangeActivity, ChangeMarkView, ChangeView, UndoOutcome } from "./services/change-log.js";
export { TOOLS } from "./tools/index.js";
export { FLOWS, type Flow } from "./flows/index.js";
export * from "./geo/index.js";

// The assistant (stage 2): AI providers, web search, the agent loop.
export * from "./ai/index.js";
export * from "./search/index.js";
export * from "./assistant/index.js";
export { SEARCH_NOTICE } from "./tools/search-tools.js";
export { placeNotFoundMessage } from "./services/places.js";
