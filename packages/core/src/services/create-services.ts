import type { PrismaClient } from "../db/client.js";
import type { Geocoder, LegService } from "../geo/types.js";
import type { SearchProvider } from "../search/types.js";
import { createPrismaStore } from "../repositories/store.js";
import type { Store } from "../repositories/types.js";
import { AccessService } from "./access-service.js";
import { MemberService } from "./member-service.js";
import { ChangeLog } from "./change-log.js";
import { TripEvents } from "./events.js";
import { GeocodingService } from "./geocoding.js";
import { ItineraryService } from "./itinerary-service.js";
import { ItineraryViews } from "./itinerary-view.js";
import { IdeaService, PlaceService } from "./place-service.js";
import { StopService } from "./stop-service.js";
import { TripService } from "./trip-service.js";
import type { Services } from "./types.js";
import { VALIDATORS, type ItineraryValidator } from "./validation.js";

export interface CreateServicesOptions {
  /** The database; or give `store` to share one with other services (the accounts). */
  prisma?: PrismaClient;
  store?: Store;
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
  const store = options.store ?? createPrismaStore(requirePrisma(options.prisma));
  const events = options.events ?? new TripEvents();
  const changes = new ChangeLog(store, events);
  const geocoding = new GeocodingService(options.geocoder);
  const places = new PlaceService(store, changes, geocoding);
  const views = new ItineraryViews(store.trips, store.itineraries, options.legs, options.validators ?? VALIDATORS);
  const itineraries = new ItineraryService(store, changes, places, views);
  return {
    trips: new TripService(store, changes, geocoding),
    itineraries,
    stops: new StopService(store, changes, places, itineraries, views),
    places,
    ideas: new IdeaService(changes, places),
    changes,
    geocoding,
    events,
    access: new AccessService(store),
    members: new MemberService(store, changes),
    search: options.search ?? null,
  };
}

function requirePrisma(prisma: PrismaClient | undefined): PrismaClient {
  if (!prisma) throw new Error("createServices needs prisma or store.");
  return prisma;
}
