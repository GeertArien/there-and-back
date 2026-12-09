import type { PrismaClient } from "../db/client.js";
import type { Geocoder, LegService } from "../geo/types.js";
import type { ImageCacheRepository } from "../images/cache.js";
import type { PlaceImageProvider } from "../images/types.js";
import { createPrismaStore } from "../repositories/store.js";
import type { Store } from "../repositories/types.js";
import { AccessService } from "./access-service.js";
import { BackgroundQueue } from "./background.js";
import { MemberService } from "./member-service.js";
import { ChangeLog } from "./change-log.js";
import { ConnectionService } from "./connection-service.js";
import { TripEvents } from "./events.js";
import { GeocodingService } from "./geocoding.js";
import { ItineraryService } from "./itinerary-service.js";
import { ItineraryViews } from "./itinerary-view.js";
import { PlaceBackground } from "./place-background.js";
import { PlaceImageService, type PlaceImageOptions } from "./place-images.js";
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
  /** Pictures of places (decision 56); null or left out: no pictures. */
  images?: PlaceImageProvider | null;
  /** Cache lifetimes and a clock for the pictures (tests). */
  imageOptions?: Omit<PlaceImageOptions, "log">;
  /** Where the background lookups report failures; the server logs them. */
  log?: (line: string) => void;
  /** Share one emitter with the server's SSE route; a new one by default. */
  events?: TripEvents;
  /** The itinerary validators; `VALIDATORS` by default. */
  validators?: readonly ItineraryValidator[];
}

/** Wires the repositories, the change log and the services together. */
export function createServices(options: CreateServicesOptions): Services {
  const store = options.store ?? createPrismaStore(requirePrisma(options.prisma));
  const events = options.events ?? new TripEvents();
  const log = options.log;
  const changes = new ChangeLog(store, events);
  const geocoding = new GeocodingService(options.geocoder);
  const queue = new BackgroundQueue((key, err) => log?.(`places: background job ${key} failed: ${(err as Error)?.message ?? err}`));
  // The cache's writes go through the store's transaction queue, like every
  // write: one beside an open SQLite transaction can deadlock with it until
  // both time out. Reads need no queue.
  const imageCache: ImageCacheRepository = {
    findMany: (keys) => store.imageCache.findMany(keys),
    put: (entry) => store.transaction((repos) => repos.imageCache.put(entry)),
    delete: (key) => store.transaction((repos) => repos.imageCache.delete(key)),
  };
  const placeImages = new PlaceImageService(options.images ?? null, imageCache, queue, events, {
    ...options.imageOptions,
    ...(log ? { log } : {}),
  });
  const places = new PlaceService(store, changes, geocoding, placeImages);
  const views = new ItineraryViews(store.trips, store.itineraries, options.legs, options.validators ?? VALIDATORS, placeImages);
  const itineraries = new ItineraryService(store, changes, places, views, placeImages);
  return {
    trips: new TripService(store, changes, geocoding, placeImages),
    itineraries,
    stops: new StopService(store, changes, places, itineraries, views),
    connections: new ConnectionService(store, changes, places, views),
    places,
    ideas: new IdeaService(changes, places),
    changes,
    geocoding,
    events,
    access: new AccessService(store),
    members: new MemberService(store, changes),
    placeImages,
    background: new PlaceBackground(store, options.geocoder, placeImages, events, queue, log ? { log } : {}),
  };
}

function requirePrisma(prisma: PrismaClient | undefined): PrismaClient {
  if (!prisma) throw new Error("createServices needs prisma or store.");
  return prisma;
}
