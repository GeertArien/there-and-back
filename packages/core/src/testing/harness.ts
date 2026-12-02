import type { Geocoder, LegService } from "../geo/types.js";
import type { SearchProvider } from "../search/types.js";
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
 * (e.g. recorded fixture routes) and `search` to give web_search a provider.
 */
export async function createTestServices(
  options: {
    geocoder?: Geocoder | null;
    legs?: LegService;
    search?: SearchProvider | null;
    validators?: readonly ItineraryValidator[];
  } = {},
): Promise<TestServices> {
  const db = await createTestDb();
  const legs = new FakeLegService();
  const geocoder = new FakeGeocoder();
  const events = new TripEvents();
  const emitted: TripEvent[] = [];
  events.subscribe((e) => emitted.push(e));
  const services = createServices({
    prisma: db.prisma,
    legs: options.legs ?? legs,
    geocoder: options.geocoder === undefined ? geocoder : options.geocoder,
    events,
    search: options.search ?? null,
    ...(options.validators ? { validators: options.validators } : {}),
  });
  return {
    db,
    services,
    legs,
    geocoder,
    events,
    emitted,
    ctx: (actor = { kind: "person", label: "Test" }) => ({ services, actor }),
    cleanup: () => db.cleanup(),
  };
}
