// The `get_itinerary` shape: an itinerary with its stops and chosen
// connections, derived dates, legs, summary and violations. Nothing here is
// stored; it is all worked out on every read from the stops, the connections
// and the routing service, so it cannot drift.
import { greatCircleMeters } from "../geo/math.js";
import { GeoUnavailableError, type LatLon, type LegService, type RouteProfile, type RouteResult } from "../geo/types.js";
import type {
  ConnectionMode,
  ConnectionRecord,
  CreatedBy,
  ItemRef,
  ItineraryRecord,
  ItineraryRepository,
  TransportMode,
  TripRecord,
  TripRepository,
} from "../repositories/types.js";
import { ToolError } from "../tools/types.js";
import { carriesCar } from "./connection-service.js";
import { addDays, formatPlainDate } from "./dates.js";
import { imageRef, routeImages, type ImageRef, type PlaceImageRef, type PlaceImageService } from "./place-images.js";
import { ideaView, type IdeaView } from "./place-service.js";
import { sequenceOf } from "./sequence.js";
import { drivingDays, validate, type DrivingDay, type ItineraryValidator, type Leg, type Violation } from "./validation.js";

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
  /** @deprecated `stars > 0`, for one release (decision 56). */
  starred: boolean;
  region: string;
  country: string;
  commentsCount: number;
  /** The place's cover picture; null when it has none (yet). */
  image: ImageRef | null;
  imagesPending: boolean;
  nights: number;
  /** In the itinerary's one sequence of stops and connections (decision 59). */
  position: number;
  /** `YYYY-MM-DD`; null while the trip has no start date. */
  arrivalDate: string | null;
  departureDate: string | null;
  /** The place's ideas. */
  ideas: IdeaView[];
}

/**
 * A chosen connection (decision 59): a ferry, car train, flight, train or
 * coach between two places of the trip, at a position in the itinerary's
 * sequence. Its duration is entered from a timetable, not computed.
 */
export interface ConnectionView {
  id: string;
  itineraryId: string;
  /** In the itinerary's one sequence of stops and connections. */
  position: number;
  mode: ConnectionMode;
  /** A ferry or car train takes the car along; a flight, train or coach does not. */
  carriesCar: boolean;
  /** Operator and route, e.g. "DFDS IJmuiden – Newcastle". */
  name: string;
  /** The departure point: a place of the trip (a terminal, station or airport). */
  fromPlaceId: string;
  fromName: string;
  fromLat: number;
  fromLon: number;
  /** The arrival point. */
  toPlaceId: string;
  toName: string;
  toLat: number;
  toLon: number;
  /** From the operator's timetable; null = not known yet. */
  durationMinutes: number | null;
  durationSource: "entered";
  /** The great-circle distance between its two ends, to a tenth of a km: approximate. */
  distanceKm: number;
  distanceApproximate: true;
  nightsOnBoard: number;
  link: string | null;
  note: string;
  /** `YYYY-MM-DD`; arrival = departure + nightsOnBoard; null while the trip has no start date. */
  departureDate: string | null;
  arrivalDate: string | null;
  /** The index of its leg in summary.legs. */
  legIndex: number;
}

/** One item of the sequence, in route order: what clients render one after the other. */
export interface ItineraryItem {
  type: "stop" | "connection";
  id: string;
  position: number;
}

export interface ItinerarySummary {
  /** Nights at the stops plus nights on board (decision 59). */
  totalNights: number;
  /** Nights on board overnight connections; included in totalNights. */
  nightsOnBoard: number;
  /** The day back at the origin; null while the trip has no start date. */
  endDate: string | null;
  legs: Leg[];
  /**
   * The whole route, door to door, crossings and chosen connections included;
   * null while a leg is unknown (or a connection's duration is not known
   * yet). With connections, the distance includes their approximate
   * great-circle distances (distanceApproximate).
   */
  totalDistanceKm: number | null;
  totalDurationMinutes: number | null;
  /** True when totalDistanceKm includes a chosen connection's approximate distance. */
  distanceApproximate: boolean;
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
   * Chosen connections (decision 59), apart from the driving and from the
   * crossings the routing service found. Minutes are as entered; null while
   * one is not known yet. The distance is approximate (great-circle).
   */
  connectionsCount: number;
  totalConnectionMinutes: number | null;
  totalConnectionDistanceKm: number;
  /**
   * The road legs grouped into travel days: legs not separated by a night
   * (at a stop or on board) are one day's driving (decision 59).
   */
  drivingDays: DrivingDay[];
  /** The day with the most driving; the driving limit applies to it. */
  longestDrive: DrivingDay | null;
  /**
   * @deprecated The longest day as the old shape, for one release: index is
   * the day's first road leg, the minutes the day's. Without chosen
   * connections every day is one leg, so this is the leg with the most
   * driving, as before (decision 47); a leg whose crossings are unknown
   * counts with its whole duration, and its drivingMinutes is null.
   */
  longestLeg: { index: number; durationMinutes: number; drivingMinutes: number | null } | null;
  /** Ideas to book at the stops' places and the chosen connections, in route order. */
  bookAhead: BookAheadItem[];
}

export type BookAheadItem =
  | { type: "idea"; stopId: string; placeId: string; placeName: string; ideaId: string; title: string; link: string | null }
  | {
      type: "connection";
      connectionId: string;
      mode: ConnectionMode;
      /** The connection's name. */
      title: string;
      fromName: string;
      toName: string;
      link: string | null;
      departureDate: string | null;
    };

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
  /** The stops in route order; their positions are shared with the connections. */
  stops: StopView[];
  /** Chosen connections in route order (decision 59). */
  connections: ConnectionView[];
  /** Stops and connections in route order, by type and id. */
  items: ItineraryItem[];
  /** One picture per place in route order, each place once (derived, decision 56). */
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
  /** Set when the point is an end of a chosen connection. */
  connectionId: string | null;
  /** null = the origin. */
  placeId: string | null;
  name: string;
}

type Segment = { type: "road"; from: RoutePoint; to: RoutePoint } | { type: "connection"; from: RoutePoint; to: RoutePoint; connection: ConnectionRecord };

/** Both ends at one spot: the same place, or the same coordinates (the origin has no place). */
const samePoint = (a: RoutePoint, b: RoutePoint) =>
  (a.placeId !== null && a.placeId === b.placeId) || (a.lat === b.lat && a.lon === b.lon);

/** A chosen connection's leg: entered duration, great-circle distance, no driving. */
function connectionFigures(c: ConnectionRecord, from: LatLon, to: LatLon): Pick<
  Leg,
  "distanceKm" | "durationMinutes" | "crossings" | "drivingDistanceKm" | "drivingMinutes" | "connection"
> {
  const distanceMeters = Math.round(greatCircleMeters(from, to));
  return {
    distanceKm: fromTenths(tenths(distanceMeters)),
    durationMinutes: c.durationMinutes,
    crossings: [],
    drivingDistanceKm: 0,
    drivingMinutes: 0,
    connection: {
      connectionId: c.id,
      mode: c.mode,
      name: c.name,
      carriesCar: carriesCar(c.mode),
      durationSeconds: c.durationMinutes === null ? null : c.durationMinutes * 60,
      durationSource: "entered",
      distanceMeters,
      distanceSource: "great-circle",
      nightsOnBoard: c.nightsOnBoard,
      link: c.link,
    },
  };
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
    const sequence = sequenceOf(itinerary);
    const { legs, routingAvailable } = await this.legs(trip, itinerary, sequence, options);
    const pictures = await this.images.forPlaces(stops.map((s) => s.place));

    // Dates follow the sequence: a stop's nights, then a connection's nights
    // on board, one after the other from the start date.
    const dates = new Map<string, { arrival: Date | null; departure: Date | null }>();
    let cursor = trip.startDate;
    for (const item of sequence) {
      if (item.type === "stop") {
        const s = stops.find((x) => x.id === item.id)!;
        const arrival = cursor;
        const departure = arrival ? addDays(arrival, s.nights) : null;
        dates.set(s.id, { arrival, departure });
        cursor = departure;
      } else {
        const c = itinerary.connections.find((x) => x.id === item.id)!;
        const departure = cursor;
        const arrival = departure ? addDays(departure, c.nightsOnBoard) : null;
        dates.set(c.id, { arrival, departure });
        cursor = arrival;
      }
    }
    const day = (d: Date | null | undefined) => (d ? formatPlainDate(d) : null);

    const stopViews: StopView[] = stops.map((s) => {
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
        arrivalDate: day(dates.get(s.id)?.arrival),
        departureDate: day(dates.get(s.id)?.departure),
        ideas: s.place.ideas.map(ideaView),
      };
    });

    const connectionViews: ConnectionView[] = itinerary.connections.map((c) => {
      const leg = legs.find((l) => l.connection?.connectionId === c.id);
      return {
        id: c.id,
        itineraryId: c.itineraryId,
        position: c.position,
        mode: c.mode,
        carriesCar: carriesCar(c.mode),
        name: c.name,
        fromPlaceId: c.fromPlaceId,
        fromName: c.fromPlace.name,
        fromLat: c.fromPlace.lat,
        fromLon: c.fromPlace.lon,
        toPlaceId: c.toPlaceId,
        toName: c.toPlace.name,
        toLat: c.toPlace.lat,
        toLon: c.toPlace.lon,
        durationMinutes: c.durationMinutes,
        durationSource: "entered",
        distanceKm: leg!.distanceKm!,
        distanceApproximate: true,
        nightsOnBoard: c.nightsOnBoard,
        link: c.link,
        note: c.note,
        departureDate: day(dates.get(c.id)?.departure),
        arrivalDate: day(dates.get(c.id)?.arrival),
        legIndex: leg!.index,
      };
    });

    const nightsOnBoard = itinerary.connections.reduce((total, c) => total + c.nightsOnBoard, 0);
    const totalNights = stops.reduce((total, s) => total + s.nights, 0) + nightsOnBoard;
    const roadLegs = legs.filter((l) => l.type === "road");
    const connectionLegs = legs.filter((l) => l.type === "connection");
    const distancesKnown = legs.every((l) => l.distanceKm !== null);
    const durationsKnown = legs.every((l) => l.durationMinutes !== null);
    // The driving split is about road legs only; a connection is never driving.
    const split = roadLegs.every((l) => l.durationMinutes !== null && l.distanceKm !== null && l.crossings !== null);
    const crossings = roadLegs.flatMap((l) => l.crossings ?? []);
    const days = drivingDays(legs);
    // Judged by driving; a leg with unknown crossings by its whole duration.
    const longest = days.reduce<DrivingDay | null>((best, d) => (best === null || d.measuredMinutes > best.measuredMinutes ? d : best), null);
    const km = (values: Array<number | null>) => fromTenths(sum(values.map((v) => Math.round((v ?? 0) * 10))));

    const summary: ItinerarySummary = {
      totalNights,
      nightsOnBoard,
      endDate: trip.startDate ? formatPlainDate(addDays(trip.startDate, totalNights)) : null,
      legs,
      totalDistanceKm: distancesKnown ? km(legs.map((l) => l.distanceKm)) : null,
      totalDurationMinutes: durationsKnown ? sum(legs.map((l) => l.durationMinutes ?? 0)) : null,
      distanceApproximate: connectionLegs.length > 0,
      totalDrivingDistanceKm: split ? km(roadLegs.map((l) => l.drivingDistanceKm)) : null,
      totalDrivingMinutes: split ? sum(roadLegs.map((l) => l.drivingMinutes ?? 0)) : null,
      totalCrossingDistanceKm: split ? km(crossings.map((c) => c.distanceKm)) : null,
      totalCrossingMinutes: split ? sum(crossings.map((c) => c.durationMinutes)) : null,
      crossingsCount: split ? crossings.length : null,
      connectionsCount: itinerary.connections.length,
      totalConnectionMinutes: itinerary.connections.every((c) => c.durationMinutes !== null)
        ? sum(itinerary.connections.map((c) => c.durationMinutes ?? 0))
        : null,
      totalConnectionDistanceKm: km(connectionViews.map((c) => c.distanceKm)),
      drivingDays: days,
      longestDrive: longest,
      longestLeg: longest
        ? {
            index: longest.roadLegIndexes[0]!,
            durationMinutes: longest.durationMinutes,
            drivingMinutes: longest.drivingMinutes,
          }
        : null,
      bookAhead: bookAhead(itinerary, sequence, connectionViews),
    };

    const violations = validate(this.validators, {
      trip,
      itinerary,
      stops,
      connections: itinerary.connections,
      legs,
      routingAvailable,
    });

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
      connections: connectionViews,
      items: sequence.map((item, position) => ({ ...item, position })),
      images: routeImages(stopViews, new Map(stopViews.map((s) => [s.placeId, s.image]))),
      summary,
      violations,
    };
  }

  /**
   * The route: origin → the items in order → origin when the trip's origin
   * has coordinates, otherwise from the first item to the last. A stop is a
   * point; a chosen connection is a road leg to its departure point, its own
   * leg, and a road leg on from its arrival point. A road leg that would go
   * from a point to the same place (a stop at the terminal itself) is left
   * out, but only next to a connection, so itineraries without connections
   * keep exactly their legs. Leg indexes count every leg in route order.
   * When the routing service is unavailable the legs are still listed, with
   * null road figures, so reads and mutations keep working.
   */
  private async legs(
    trip: TripRecord,
    itinerary: ItineraryRecord,
    sequence: ItemRef[],
    options: ViewOptions,
  ): Promise<{ legs: Leg[]; routingAvailable: boolean }> {
    if (sequence.length === 0) return { legs: [], routingAvailable: true };

    const origin: RoutePoint | null =
      trip.originLat !== null && trip.originLon !== null
        ? { lat: trip.originLat, lon: trip.originLon, stopId: null, connectionId: null, placeId: null, name: trip.originName ?? "the origin" }
        : null;
    const segments: Segment[] = [];
    const road = (from: RoutePoint, to: RoutePoint) => {
      const nextToConnection = from.connectionId !== null || to.connectionId !== null;
      if (nextToConnection && samePoint(from, to)) {
        // No leg of nothing; the connection's leg then starts or ends at the
        // stop itself, so the night there still ends a travel day.
        if (to.connectionId !== null && from.stopId !== null) to.stopId = from.stopId;
        if (from.connectionId !== null && to.stopId !== null) from.stopId = to.stopId;
        return;
      }
      segments.push({ type: "road", from, to });
    };
    let cursor = origin;
    for (const item of sequence) {
      if (item.type === "stop") {
        const s = itinerary.stops.find((x) => x.id === item.id)!;
        const point: RoutePoint = { lat: s.place.lat, lon: s.place.lon, stopId: s.id, connectionId: null, placeId: s.placeId, name: s.place.name };
        if (cursor) road(cursor, point);
        cursor = point;
      } else {
        const c = itinerary.connections.find((x) => x.id === item.id)!;
        const end = (p: typeof c.fromPlace): RoutePoint => ({ lat: p.lat, lon: p.lon, stopId: null, connectionId: c.id, placeId: p.id, name: p.name });
        const from = end(c.fromPlace);
        const to = end(c.toPlace);
        if (cursor) road(cursor, from);
        segments.push({ type: "connection", from, to, connection: c });
        cursor = to;
      }
    }
    if (origin && cursor && cursor !== origin) road(cursor, origin);

    // Road legs that follow each other are asked for in one call, as the
    // whole route always was before connections.
    const chains: Array<{ points: RoutePoint[]; segments: number[] }> = [];
    segments.forEach((seg, i) => {
      if (seg.type !== "road") return;
      const last = chains.at(-1);
      if (last && last.segments.at(-1) === i - 1 && last.points.at(-1) === seg.from) {
        last.points.push(seg.to);
        last.segments.push(i);
      } else {
        chains.push({ points: [seg.from, seg.to], segments: [i] });
      }
    });
    const results = new Map<number, RouteResult | null>();
    let routingAvailable = true;
    for (const chain of chains) {
      try {
        const answers = await this.legService.legs(
          chain.points.map(({ lat, lon }) => ({ lat, lon })),
          routeProfile(trip.transportMode),
        );
        chain.segments.forEach((segment, k) => results.set(segment, answers[k] ?? null));
      } catch (err) {
        if (!(err instanceof GeoUnavailableError)) throw err;
        routingAvailable = false;
        results.clear();
        break;
      }
    }

    const legs: Leg[] = segments.map((seg, index) => {
      const ends = {
        index,
        type: seg.type,
        fromStopId: seg.from.stopId,
        toStopId: seg.to.stopId,
        fromConnectionId: seg.from.connectionId,
        toConnectionId: seg.to.connectionId,
        fromPlaceId: seg.from.placeId,
        toPlaceId: seg.to.placeId,
        fromName: seg.from.name,
        toName: seg.to.name,
      };
      if (seg.type === "connection") {
        return { ...ends, ...connectionFigures(seg.connection, seg.from, seg.to), geometry: null };
      }
      const r = results.get(index) ?? null;
      return { ...ends, ...legFigures(r), geometry: r && options.includeGeometry ? r.geometry : null, connection: null };
    });
    return { legs, routingAvailable };
  }
}

/**
 * Things to book before the trip, in route order: the book-ahead ideas of
 * the stops' places (a place in the route twice lists its ideas once, at its
 * first stop) and every chosen connection (decision 59).
 */
function bookAhead(itinerary: ItineraryRecord, sequence: ItemRef[], connections: ConnectionView[]): BookAheadItem[] {
  const seen = new Set<string>();
  const out: BookAheadItem[] = [];
  for (const item of sequence) {
    if (item.type === "connection") {
      const c = connections.find((x) => x.id === item.id)!;
      out.push({
        type: "connection",
        connectionId: c.id,
        mode: c.mode,
        title: c.name,
        fromName: c.fromName,
        toName: c.toName,
        link: c.link,
        departureDate: c.departureDate,
      });
      continue;
    }
    const s = itinerary.stops.find((x) => x.id === item.id)!;
    if (seen.has(s.placeId)) continue;
    seen.add(s.placeId);
    for (const i of s.place.ideas.filter((idea) => idea.bookAhead)) {
      out.push({ type: "idea", stopId: s.id, placeId: s.placeId, placeName: s.place.name, ideaId: i.id, title: i.title, link: i.link });
    }
  }
  return out;
}
