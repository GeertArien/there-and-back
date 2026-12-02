// The `get_itinerary` shape: an itinerary with its stops, derived dates,
// legs, summary and violations. Nothing here is stored; it is all worked out
// on every read from the stops and the routing service, so it cannot drift.
import { GeoUnavailableError, type LatLon, type LegService, type RouteProfile, type RouteResult } from "../geo/types.js";
import type {
  CreatedBy,
  ItineraryRecord,
  ItineraryRepository,
  TransportMode,
  TripRecord,
  TripRepository,
} from "../repositories/types.js";
import { ToolError } from "../tools/types.js";
import { addDays, formatPlainDate } from "./dates.js";
import { validate, type ItineraryValidator, type Leg, type Violation } from "./validation.js";

export interface IdeaView {
  id: string;
  title: string;
  note: string;
  link: string | null;
  bookAhead: boolean;
  position: number;
}

export interface StopView {
  id: string;
  itineraryId: string;
  placeName: string;
  lat: number;
  lon: number;
  nights: number;
  position: number;
  reason: string;
  /** `YYYY-MM-DD`; null while the trip has no start date. */
  arrivalDate: string | null;
  departureDate: string | null;
  ideas: IdeaView[];
}

export interface ItinerarySummary {
  totalNights: number;
  /** The day back at the origin; null while the trip has no start date. */
  endDate: string | null;
  legs: Leg[];
  totalDistanceKm: number | null;
  totalDurationMinutes: number | null;
  longestLeg: { index: number; durationMinutes: number } | null;
  bookAhead: Array<{ stopId: string; placeName: string; ideaId: string; title: string; link: string | null }>;
}

export interface ItineraryView {
  id: string;
  tripId: string;
  name: string;
  theme: string;
  chosen: boolean;
  copiedFromId: string | null;
  createdBy: CreatedBy;
  position: number;
  createdAt: string;
  stops: StopView[];
  summary: ItinerarySummary;
  violations: Violation[];
}

export interface ViewOptions {
  /** Leg geometry is long; it stays null unless asked for. */
  includeGeometry?: boolean;
}

export function routeProfile(mode: TransportMode): RouteProfile {
  return mode === "bicycle" ? "cycling" : "driving";
}

const km = (meters: number) => Math.round(meters / 100) / 10;
const minutes = (seconds: number) => Math.round(seconds / 60);

interface RoutePoint extends LatLon {
  stopId: string | null;
  name: string;
}

/** Builds itinerary views: legs from the LegService, then the validators. */
export class ItineraryViews {
  constructor(
    private readonly trips: TripRepository,
    private readonly itineraries: ItineraryRepository,
    private readonly legService: LegService,
    private readonly validators: readonly ItineraryValidator[],
  ) {}

  async get(itineraryId: string, options: ViewOptions = {}): Promise<ItineraryView> {
    const itinerary = await this.itineraries.findById(itineraryId);
    if (!itinerary) {
      throw new ToolError("not_found", `No itinerary with id "${itineraryId}". Use get_trip to see a trip's itineraries.`);
    }
    const trip = await this.trips.findById(itinerary.tripId);
    if (!trip) throw new ToolError("not_found", `No trip with id "${itinerary.tripId}".`);
    return this.build(trip, itinerary, options);
  }

  async build(trip: TripRecord, itinerary: ItineraryRecord, options: ViewOptions = {}): Promise<ItineraryView> {
    const stops = itinerary.stops;
    const { legs, routingAvailable } = await this.legs(trip, itinerary, options);

    let cursor = trip.startDate;
    const stopViews: StopView[] = stops.map((s) => {
      const arrival = cursor;
      const departure = arrival ? addDays(arrival, s.nights) : null;
      cursor = departure;
      return {
        id: s.id,
        itineraryId: s.itineraryId,
        placeName: s.placeName,
        lat: s.lat,
        lon: s.lon,
        nights: s.nights,
        position: s.position,
        reason: s.reason,
        arrivalDate: arrival ? formatPlainDate(arrival) : null,
        departureDate: departure ? formatPlainDate(departure) : null,
        ideas: s.ideas.map((i) => ({
          id: i.id,
          title: i.title,
          note: i.note,
          link: i.link,
          bookAhead: i.bookAhead,
          position: i.position,
        })),
      };
    });

    const totalNights = stops.reduce((sum, s) => sum + s.nights, 0);
    const known = legs.every((l) => l.durationMinutes !== null && l.distanceKm !== null);
    const routed = legs.filter((l): l is Leg & { durationMinutes: number } => l.durationMinutes !== null);
    const longest = routed.reduce<Leg & { durationMinutes: number } | null>(
      (best, l) => (best === null || l.durationMinutes > best.durationMinutes ? l : best),
      null,
    );

    const summary: ItinerarySummary = {
      totalNights,
      endDate: trip.startDate ? formatPlainDate(addDays(trip.startDate, totalNights)) : null,
      legs,
      totalDistanceKm: known ? Math.round(legs.reduce((sum, l) => sum + (l.distanceKm ?? 0), 0) * 10) / 10 : null,
      totalDurationMinutes: known ? legs.reduce((sum, l) => sum + (l.durationMinutes ?? 0), 0) : null,
      longestLeg: longest ? { index: longest.index, durationMinutes: longest.durationMinutes } : null,
      bookAhead: stops.flatMap((s) =>
        s.ideas
          .filter((i) => i.bookAhead)
          .map((i) => ({ stopId: s.id, placeName: s.placeName, ideaId: i.id, title: i.title, link: i.link })),
      ),
    };

    const violations = validate(this.validators, { trip, itinerary, stops, legs, routingAvailable });

    return {
      id: itinerary.id,
      tripId: itinerary.tripId,
      name: itinerary.name,
      theme: itinerary.theme,
      chosen: itinerary.chosen,
      copiedFromId: itinerary.copiedFromId,
      createdBy: itinerary.createdBy,
      position: itinerary.position,
      createdAt: itinerary.createdAt.toISOString(),
      stops: stopViews,
      summary,
      violations,
    };
  }

  /**
   * origin → stop 1 → … → stop N → origin when the trip's origin has
   * coordinates, otherwise only the legs between stops. When the routing
   * service is unavailable the legs are still listed, with null figures, so
   * reads and mutations keep working.
   */
  private async legs(
    trip: TripRecord,
    itinerary: ItineraryRecord,
    options: ViewOptions,
  ): Promise<{ legs: Leg[]; routingAvailable: boolean }> {
    if (itinerary.stops.length === 0) return { legs: [], routingAvailable: true };

    const points: RoutePoint[] = itinerary.stops.map((s) => ({
      lat: s.lat,
      lon: s.lon,
      stopId: s.id,
      name: s.placeName,
    }));
    if (trip.originLat !== null && trip.originLon !== null) {
      const origin: RoutePoint = {
        lat: trip.originLat,
        lon: trip.originLon,
        stopId: null,
        name: trip.originName ?? "the origin",
      };
      points.unshift(origin);
      points.push(origin);
    }
    if (points.length < 2) return { legs: [], routingAvailable: true };

    let results: (RouteResult | null)[] = [];
    let routingAvailable = true;
    try {
      results = await this.legService.legs(
        points.map(({ lat, lon }) => ({ lat, lon })),
        routeProfile(trip.transportMode),
      );
    } catch (err) {
      if (!(err instanceof GeoUnavailableError)) throw err;
      routingAvailable = false;
    }

    const legs: Leg[] = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const from = points[i]!;
      const to = points[i + 1]!;
      const r = results[i] ?? null;
      legs.push({
        index: i,
        fromStopId: from.stopId,
        toStopId: to.stopId,
        fromName: from.name,
        toName: to.name,
        distanceKm: r ? km(r.distanceMeters) : null,
        durationMinutes: r ? minutes(r.durationSeconds) : null,
        geometry: r && options.includeGeometry ? r.geometry : null,
      });
    }
    return { legs, routingAvailable };
  }
}
