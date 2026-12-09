// Small API shapes for tests, in the server's format.
import type { ItineraryView, Leg, PlaceDetail, StopView, TripDetail } from "@/lib/types";

/** A road leg: the fields a leg always has, with the connection fields of decision 58 neutral. */
export function roadLeg(
  leg: Pick<Leg, "index" | "fromStopId" | "toStopId" | "fromName" | "toName" | "distanceKm" | "durationMinutes" | "crossings" | "drivingDistanceKm" | "drivingMinutes" | "geometry"> &
    Partial<Leg>,
): Leg {
  return {
    type: "road",
    fromConnectionId: null,
    toConnectionId: null,
    fromPlaceId: leg.fromStopId ? `p-${leg.fromStopId}` : null,
    toPlaceId: leg.toStopId ? `p-${leg.toStopId}` : null,
    connection: null,
    ...leg,
  };
}

/** Bath, used by two itineraries, with one idea and one comment; `extra` replaces parts. */
export function place(extra: Partial<PlaceDetail> = {}): PlaceDetail {
  return {
    id: "p-bath",
    tripId: "t1",
    name: "Bath",
    lat: 51.38,
    lon: -2.36,
    description: "Roman baths and Georgian crescents.",
    stars: 0,
    starred: false,
    region: "England",
    country: "United Kingdom",
    image: null,
    imagesPending: false,
    ideasCount: 1,
    commentsCount: 1,
    usedIn: [
      { as: "stop", itineraryId: "i1", itineraryName: "Slow South", stopId: "s2", nights: 3 },
      { as: "stop", itineraryId: "i2", itineraryName: "West Country", stopId: "s9", nights: 2 },
    ],
    usedAsPort: false,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    ideas: [{ id: "d1", title: "Roman Baths", note: "", link: null, bookAhead: true, position: 0 }],
    comments: [
      {
        id: "c1",
        author: { kind: "person", label: "Anna" },
        text: "Lovely in the rain.",
        createdAt: "2026-11-02T09:00:00.000Z",
        updatedAt: "2026-11-02T09:00:00.000Z",
      },
    ],
    images: [],
    hiddenImages: [],
    coverImageUrl: null,
    ...extra,
  };
}

export function trip(extra: Partial<TripDetail> = {}): TripDetail {
  return {
    id: "t1",
    title: "UK summer",
    brief: "Slow, green, a few old towns.",
    role: null,
    members: [],
    startDate: "2027-07-03",
    origin: { name: "Antwerp", lat: 51.22, lon: 4.4 },
    transportMode: "car",
    totalNights: 5,
    maxDriveHoursPerLeg: 4,
    paceRules: "At least 2 nights per stop.",
    interests: ["coast walks", "castles"],
    constraints: ["no ferries at night"],
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    itineraries: [],
    places: [],
    cover: [],
    ...extra,
  };
}

export function stop(id: string, placeName: string, nights: number, extra: Partial<StopView> = {}): StopView {
  return {
    id,
    itineraryId: "i1",
    placeName,
    lat: 51.28,
    lon: 1.08,
    nights,
    position: 0,
    placeId: `p-${id}`,
    description: "",
    reason: "",
    stars: 0,
    starred: false,
    region: "",
    country: "",
    image: null,
    imagesPending: false,
    commentsCount: 0,
    arrivalDate: null,
    departureDate: null,
    ideas: [],
    ...extra,
  };
}

/** Antwerp → Canterbury (2) → Bath (3) → Antwerp, dated from 3 July 2027. */
export function itinerary(extra: Partial<ItineraryView> = {}): ItineraryView {
  const stops = [
    stop("s1", "Canterbury", 2, { lat: 51.28, lon: 1.08, arrivalDate: "2027-07-03", departureDate: "2027-07-05" }),
    stop("s2", "Bath", 3, { lat: 51.38, lon: -2.36, position: 1, arrivalDate: "2027-07-05", departureDate: "2027-07-08" }),
  ];
  return {
    id: "i1",
    tripId: "t1",
    name: "Slow South",
    theme: "Cathedral towns and hot springs.",
    chosen: false,
    copiedFromId: null,
    createdBy: "ai",
    position: 0,
    createdAt: "2026-11-01T10:00:00.000Z",
    stops,
    connections: [],
    items: stops.map((s) => ({ type: "stop" as const, id: s.id, position: s.position })),
    images: [],
    summary: {
      totalNights: 5,
      endDate: "2027-07-08",
      legs: [
        roadLeg({ index: 0, fromStopId: null, toStopId: "s1", fromName: "Antwerp", toName: "Canterbury", distanceKm: 250.4, durationMinutes: 200, crossings: [], drivingDistanceKm: 250.4, drivingMinutes: 200, geometry: "_p~iF~ps|U_ulLnnqC" }),
        roadLeg({ index: 1, fromStopId: "s1", toStopId: "s2", fromName: "Canterbury", toName: "Bath", distanceKm: 300, durationMinutes: 250, crossings: [], drivingDistanceKm: 300, drivingMinutes: 250, geometry: null }),
        roadLeg({ index: 2, fromStopId: "s2", toStopId: null, fromName: "Bath", toName: "Antwerp", distanceKm: 540, durationMinutes: 420, crossings: [], drivingDistanceKm: 540, drivingMinutes: 420, geometry: null }),
      ],
      nightsOnBoard: 0,
      distanceApproximate: false,
      connectionsCount: 0,
      totalConnectionMinutes: 0,
      totalConnectionDistanceKm: 0,
      drivingDays: [
        { legIndexes: [0], roadLegIndexes: [0], fromName: "Antwerp", toName: "Canterbury", drivingMinutes: 200, measuredMinutes: 200, durationMinutes: 200, crossingMinutes: 0, connectionMinutes: 0, crossingsKnown: true },
        { legIndexes: [1], roadLegIndexes: [1], fromName: "Canterbury", toName: "Bath", drivingMinutes: 250, measuredMinutes: 250, durationMinutes: 250, crossingMinutes: 0, connectionMinutes: 0, crossingsKnown: true },
        { legIndexes: [2], roadLegIndexes: [2], fromName: "Bath", toName: "Antwerp", drivingMinutes: 420, measuredMinutes: 420, durationMinutes: 420, crossingMinutes: 0, connectionMinutes: 0, crossingsKnown: true },
      ],
      longestDrive: { legIndexes: [2], roadLegIndexes: [2], fromName: "Bath", toName: "Antwerp", drivingMinutes: 420, measuredMinutes: 420, durationMinutes: 420, crossingMinutes: 0, connectionMinutes: 0, crossingsKnown: true },
      totalDistanceKm: 1090.4,
      totalDurationMinutes: 870,
      totalDrivingDistanceKm: 1090.4,
      totalDrivingMinutes: 870,
      totalCrossingDistanceKm: 0,
      totalCrossingMinutes: 0,
      crossingsCount: 0,
      longestLeg: { index: 2, durationMinutes: 420, drivingMinutes: 420 },
      bookAhead: [],
    },
    violations: [],
    ...extra,
  };
}
