import type { SearchProvider } from "../search/types.js";
import type { ChangeLog } from "./change-log.js";
import type { TripEvents } from "./events.js";
import type { ItineraryService } from "./itinerary-service.js";
import type { PlaceService } from "./places.js";
import type { IdeaService, StopService } from "./stop-service.js";
import type { TripService } from "./trip-service.js";

/**
 * The services a tool can call, handed to every tool run as `ctx.services`.
 * Built by `createServices`. Every mutating method takes the actor first and
 * runs through the change log, so it can be undone and clients hear of it.
 */
export interface Services {
  trips: TripService;
  itineraries: ItineraryService;
  stops: StopService;
  ideas: IdeaService;
  /** The change log: list and undo. */
  changes: ChangeLog;
  places: PlaceService;
  /** Emits one event per change and per undo; the SSE route subscribes. */
  events: TripEvents;
  /** Web search for the web_search tool; null when none is configured. */
  search: SearchProvider | null;
}
