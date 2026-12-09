import type { AccessService } from "./access-service.js";
import type { ChangeLog } from "./change-log.js";
import type { ConnectionService } from "./connection-service.js";
import type { TripEvents } from "./events.js";
import type { GeocodingService } from "./geocoding.js";
import type { ItineraryService } from "./itinerary-service.js";
import type { MemberService } from "./member-service.js";
import type { PlaceBackground } from "./place-background.js";
import type { PlaceImageService } from "./place-images.js";
import type { IdeaService, PlaceService } from "./place-service.js";
import type { StopService } from "./stop-service.js";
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
  /** Chosen connections between stops: ferries, car trains, flights, trains, coaches (decision 59). */
  connections: ConnectionService;
  /** The trip's places, with their comments (decision 48). */
  places: PlaceService;
  /** Ideas, which belong to places. */
  ideas: IdeaService;
  /** The change log: list and undo. */
  changes: ChangeLog;
  /** Looking a place name up in the world (find_place). */
  geocoding: GeocodingService;
  /** Emits one event per change and per undo; the SSE route subscribes. */
  events: TripEvents;
  /** Who may see which trip; `runTool` checks every tool's input with it (decision 51). */
  access: AccessService;
  /** Who a trip is shared with: list, share, unshare, leave, and the users to pick from. */
  members: MemberService;
  /** Pictures of places from the cache (decision 56). */
  placeImages: PlaceImageService;
  /**
   * The background lookups of regions and pictures (decision 56). Only the
   * server starts it; until then nothing is looked up.
   */
  background: PlaceBackground;
}
