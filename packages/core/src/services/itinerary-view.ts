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
import { imageRef, routeImages, type ImageRef, type PlaceImageRef, type PlaceImageService } from "./place-images.js";
import { ideaView, type IdeaView } from "./place-service.js";
import { validate, type ItineraryValidator, type Leg, type Violation } from "./validation.js";

export type { IdeaView };

/**
 * A stop: its own id, nights and position, and what belongs to its place
 * (shared with every itinerary that uses the place, decision 48).
 */
export interface StopView {
  id: string;
  itineraryId: string;
  placeId: string;
  /** The place's name, coordinates and description. */
  placeName: string;
  lat: number;
  lon: number;
  description: string;
  /**
   * @deprecated The same text as `description`, kept for one release while
   * clients move over; places replaced the per-stop reason (decision 48).
   */
  reason: string;
  /** The place's stars, 0 to 3. */
  stars: number;
  /** @deprecated `stars > 0`, for one release (decision 55). */
  starred: boolean;
  region: string;
  country: string;
  commentsCount: number;
  /** The place's cover picture; null when it has none (yet). */
  image: ImageRef | null;
  imagesPending: boolean;
  nights: number;
  position: number;
  /** `YYYY-MM-DD`; null while the trip has no start date. */
  arrivalDate: string | null;
  departureDate: string | null;
  /** The place's ideas. */
  ideas: IdeaView[];
}

export interface ItinerarySummary {
  totalNights: number;
  /** The day back at the origin; null while the trip has no start date. */
  endDate: string | null;
  legs: Leg[];
  /** The whole route, door to door, crossings included; null while a leg is unknown. */
  totalDistanceKm: number | null;
  totalDurationMinutes: number | null;
  /**
   * The route split into driving and crossings (ferries, shuttle trains):
   * driving + crossings = the totals above. Null while a leg's crossings are
   * unknown.
   */
  totalDrivingDistanceKm: number | null;
  totalDrivingMinutes: number | null;
  totalCrossingDistanceKm: number | null;
  totalCrossingMinutes: number | null;
  crossingsCount: number | null;
  /**
   * The leg with the most driving (decision 47); a leg whose crossings are
   * unknown counts with its whole duration, and its drivingMinutes is null.
   */
  longestLeg: { index: number; durationMinutes: number; drivingMinutes: number | null } | null;
  bookAhead: Array<{ stopId: string; placeId: string; placeName: string; ideaId: string; title: string; link: string | null }>;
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
  /** One picture per place in route order, each place once (derived, decision 55). */
  images: PlaceImageRef[];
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

// Distances are shown to a tenth of a km. They are added up in whole tenths
// (integers), so totals carry no float noise and the parts of a leg add up
// to exactly its total: each figure is rounded once, and driving is what is
// left after the rounded crossings are taken from the rounded total.
const tenths = (meters: number) => Math.round(meters / 100);
const fromTenths = (t: number) => t / 10;
const minutes = (seconds: number) => Math.round(seconds / 60);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The figures of one leg as the view shows them. */
function legFigures(r: RouteResult | null): Pick<
  Leg,
  "distanceKm" | "durationMinutes" | "crossings" | "drivingDistanceKm" | "drivingMinutes"
> {
  if (!r) return { distanceKm: null, durationMinutes: null, crossings: null, drivingDistanceKm: null, drivingMinutes: null };
  const totalTenths = tenths(r.distanceMeters);
  const totalMinutes = minutes(r.durationSeconds);
  if (r.crossings === null) {
    return {
      distanceKm: fromTenths(totalTenths),
      durationMinutes: totalMinutes,
      crossings: null,
      drivingDistanceKm: null,
      drivingMinutes: null,
    };
  }
  const parts = r.crossings.map((c) => ({ kind: c.kind, name: c.name ?? null, t: tenths(c.distanceMeters), m: minutes(c.durationSeconds) }));
  return {
    distanceKm: fromTenths(totalTenths),
    durationMinutes: totalMinutes,
    crossings: parts.map((p) => ({ kind: p.kind, name: p.name, distanceKm: fromTenths(p.t), durationMinutes: p.m })),
    // Never below zero, should rounding make a leg that is all ferry come
    // out a tenth or a minute over its total.
    drivingDistanceKm: fromTenths(Math.max(0, totalTenths - sum(parts.map((p) => p.t)))),
    drivingMinutes: Math.max(0, totalMinutes - sum(parts.map((p) => p.m))),
  };
}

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
    private readonly images: PlaceImageService,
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
    const pictures = await this.images.forPlaces(stops.map((s) => s.place));

    let cursor = trip.startDate;
    const stopViews: StopView[] = stops.map((s) => {
      const arrival = cursor;
      const departure = arrival ? addDays(arrival, s.nights) : null;
      cursor = departure;
      const set = pictures.get(s.placeId);
      return {
        id: s.id,
        itineraryId: s.itineraryId,
        placeId: s.placeId,
        placeName: s.place.name,
        lat: s.place.lat,
        lon: s.place.lon,
        description: s.place.description,
        reason: s.place.description,
        stars: s.place.stars,
        starred: s.place.stars > 0,
        region: s.place.region,
        country: s.place.country,
        commentsCount: s.place.commentsCount,
        image: set?.images[0] ? imageRef(set.images[0]) : null,
        imagesPending: set?.pending ?? false,
        nights: s.nights,
        position: s.position,
        arrivalDate: arrival ? formatPlainDate(arrival) : null,
        departureDate: departure ? formatPlainDate(departure) : null,
        ideas: s.place.ideas.map(ideaView),
      };
    });

    const totalNights = stops.reduce((sum, s) => sum + s.nights, 0);
    const known = legs.every((l) => l.durationMinutes !== null && l.distanceKm !== null);
    const split = known && legs.every((l) => l.crossings !== null);
    const crossings = legs.flatMap((l) => l.crossings ?? []);
    // Judged by driving; a leg with unknown crossings by its whole duration.
    const driving = (l: Leg) => l.drivingMinutes ?? l.durationMinutes;
    const routed = legs.filter((l): l is Leg & { durationMinutes: number } => l.durationMinutes !== null);
    const longest = routed.reduce<Leg & { durationMinutes: number } | null>(
      (best, l) => (best === null || driving(l)! > driving(best)! ? l : best),
      null,
    );
    const km = (values: Array<number | null>) => fromTenths(sum(values.map((v) => Math.round((v ?? 0) * 10))));

    const summary: ItinerarySummary = {
      totalNights,
      endDate: trip.startDate ? formatPlainDate(addDays(trip.startDate, totalNights)) : null,
      legs,
      totalDistanceKm: known ? km(legs.map((l) => l.distanceKm)) : null,
      totalDurationMinutes: known ? sum(legs.map((l) => l.durationMinutes ?? 0)) : null,
      totalDrivingDistanceKm: split ? km(legs.map((l) => l.drivingDistanceKm)) : null,
      totalDrivingMinutes: split ? sum(legs.map((l) => l.drivingMinutes ?? 0)) : null,
      totalCrossingDistanceKm: split ? km(crossings.map((c) => c.distanceKm)) : null,
      totalCrossingMinutes: split ? sum(crossings.map((c) => c.durationMinutes)) : null,
      crossingsCount: split ? crossings.length : null,
      longestLeg: longest
        ? { index: longest.index, durationMinutes: longest.durationMinutes, drivingMinutes: longest.drivingMinutes }
        : null,
      // A place that is in the route twice lists its ideas once, at its
      // first stop.
      bookAhead: stops
        .filter((s, i) => stops.findIndex((o) => o.placeId === s.placeId) === i)
        .flatMap((s) =>
          s.place.ideas
            .filter((i) => i.bookAhead)
            .map((i) => ({ stopId: s.id, placeId: s.placeId, placeName: s.place.name, ideaId: i.id, title: i.title, link: i.link })),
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
      images: routeImages(stopViews, new Map(stopViews.map((s) => [s.placeId, s.image]))),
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
      lat: s.place.lat,
      lon: s.place.lon,
      stopId: s.id,
      name: s.place.name,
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
        ...legFigures(r),
        geometry: r && options.includeGeometry ? r.geometry : null,
      });
    }
    return { legs, routingAvailable };
  }
}
