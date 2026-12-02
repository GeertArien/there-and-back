import type { PrismaClient } from "../db/client.js";
import type { Geocoder, LegService } from "../geo/types.js";
import type { SearchProvider } from "../search/types.js";
import { createPrismaStore } from "../repositories/store.js";
import { ChangeLog } from "./change-log.js";
import { TripEvents } from "./events.js";
import { ItineraryService } from "./itinerary-service.js";
import { ItineraryViews } from "./itinerary-view.js";
import { PlaceService } from "./places.js";
import { IdeaService, StopService } from "./stop-service.js";
import { TripService } from "./trip-service.js";
import type { Services } from "./types.js";
import { VALIDATORS, type ItineraryValidator } from "./validation.js";

export interface CreateServicesOptions {
  prisma: PrismaClient;
  /** Legs from the routing service (cached); see src/geo. */
  legs: LegService;
  /** null when no geocoder is configured: places then need coordinates. */
  geocoder: Geocoder | null;
  /** Share one emitter with the server's SSE route; a new one by default. */
  events?: TripEvents;
  /** The itinerary validators; `VALIDATORS` by default. */
  validators?: readonly ItineraryValidator[];
  /** Web search for the web_search tool; none (null) by default. */
  search?: SearchProvider | null;
}

/** Wires the repositories, the change log and the services together. */
export function createServices(options: CreateServicesOptions): Services {
  const store = createPrismaStore(options.prisma);
  const events = options.events ?? new TripEvents();
  const changes = new ChangeLog(store, events);
  const places = new PlaceService(options.geocoder);
  const views = new ItineraryViews(store.trips, store.itineraries, options.legs, options.validators ?? VALIDATORS);
  const itineraries = new ItineraryService(store, changes, places, views);
  return {
    trips: new TripService(store, changes, places),
    itineraries,
    stops: new StopService(store, changes, places, itineraries, views),
    ideas: new IdeaService(changes, views),
    changes,
    places,
    events,
    search: options.search ?? null,
  };
}
