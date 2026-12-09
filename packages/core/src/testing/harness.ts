import type { Geocoder, LegService } from "../geo/types.js";
import type { PlaceImageProvider } from "../images/types.js";
import type { PlaceImageOptions } from "../services/place-images.js";
import { createPrismaStore } from "../repositories/store.js";
import type { Store } from "../repositories/types.js";
import { createConversations, type ConversationService } from "../services/conversation-service.js";
import { createServices } from "../services/create-services.js";
import { TripEvents, type TripEvent } from "../services/events.js";
import type { Services } from "../services/types.js";
import type { ItineraryValidator } from "../services/validation.js";
import type { Actor, ToolContext } from "../tools/types.js";
import { FakeGeocoder } from "./fake-geocoder.js";
import { FakeLegService } from "./fake-legs.js";
import { createTestDb, type TestDb } from "./test-db.js";

export interface TestServices {
  db: TestDb;
  services: Services;
  /** The store behind the services. */
  store: Store;
  /** The assistant's stored conversations (decision 58), on the same store. */
  conversations: ConversationService;
  /** The fake leg service; the services do not use it when `options.legs` is given. */
  legs: FakeLegService;
  geocoder: FakeGeocoder;
  events: TripEvents;
  /** Every event emitted so far. */
  emitted: TripEvent[];
  /** A tool context for this actor (default: person "Test"). */
  ctx(actor?: Actor): ToolContext;
  cleanup(): Promise<void>;
}

/**
 * The real services on a fresh test database, with the fake geo services.
 * Pass `geocoder: null` to run without a geocoder, `legs` to use other legs
 * (e.g. recorded fixture routes).
 */
export async function createTestServices(
  options: {
    geocoder?: Geocoder | null;
    legs?: LegService;
    validators?: readonly ItineraryValidator[];
    /** Pictures of places (e.g. FixtureImages); none by default. */
    images?: PlaceImageProvider | null;
    imageOptions?: Omit<PlaceImageOptions, "log">;
    /** Where the background lookups report failures. */
    log?: (line: string) => void;
  } = {},
): Promise<TestServices> {
  const db = await createTestDb();
  const legs = new FakeLegService();
  const geocoder = new FakeGeocoder();
  const events = new TripEvents();
  const emitted: TripEvent[] = [];
  events.subscribe((e) => emitted.push(e));
  // One store, shared with the conversations, so their writes queue with the services' own.
  const store = createPrismaStore(db.prisma);
  const services = createServices({
    store,
    legs: options.legs ?? legs,
    geocoder: options.geocoder === undefined ? geocoder : options.geocoder,
    events,
    ...(options.validators ? { validators: options.validators } : {}),
    ...(options.images ? { images: options.images } : {}),
    ...(options.imageOptions ? { imageOptions: options.imageOptions } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
  return {
    db,
    services,
    store,
    conversations: createConversations(store, services),
    legs,
    geocoder,
    events,
    emitted,
    ctx: (actor = { kind: "person", label: "Test" }) => ({ services, actor }),
    cleanup: async () => {
      services.background.stop();
      await db.cleanup();
    },
  };
}
