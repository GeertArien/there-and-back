// Small API shapes for tests, in the server's format.
import type { ConnectionView, ItineraryView, Leg, PlaceDetail, StopView, TripDetail } from "@/lib/types";

/** A road leg: the fields a leg always has, with the connection fields of decision 59 neutral. */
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
    ideas: [{ id: "d1", title: "Roman Baths", note: "", link: null, kind: "see", bookAhead: true, position: 0 }],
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

/** A chosen connection; the overnight DFDS ferry unless `extra` says otherwise. */
export function connection(id: string, extra: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id,
    itineraryId: "i1",
    position: 0,
    mode: "ferry",
    carriesCar: true,
    name: "DFDS IJmuiden – Newcastle",
    fromPlaceId: "p-ijmuiden",
    fromName: "IJmuiden ferry terminal",
    fromLat: 52.4631,
    fromLon: 4.58587,
    toPlaceId: "p-shields",
    toName: "North Shields ferry terminal",
    toLat: 54.99227,
    toLon: -1.45347,
    durationMinutes: 975,
    durationSource: "entered",
    distanceKm: 487.3,
    distanceApproximate: true,
    nightsOnBoard: 1,
    link: "https://www.dfds.com/en-gb",
    note: "",
    departureDate: "2027-06-26",
    arrivalDate: "2027-06-27",
    legIndex: 1,
    ...extra,
  };
}

/** The leg of a connection, as the server builds it. */
export function connectionLeg(c: ConnectionView, index: number, extra: Partial<Leg> = {}): Leg {
  const km = c.distanceKm;
  return {
    index,
    type: "connection",
    fromStopId: null,
    toStopId: null,
    fromConnectionId: c.id,
    toConnectionId: c.id,
    fromPlaceId: c.fromPlaceId,
    toPlaceId: c.toPlaceId,
    fromName: c.fromName,
    toName: c.toName,
    distanceKm: km,
    durationMinutes: c.durationMinutes,
    crossings: [],
    drivingDistanceKm: 0,
    drivingMinutes: 0,
    geometry: null,
    connection: {
      connectionId: c.id,
      mode: c.mode,
      name: c.name,
      carriesCar: c.carriesCar,
      durationSeconds: c.durationMinutes === null ? null : c.durationMinutes * 60,
      durationSource: "entered",
      distanceMeters: km * 1000,
      distanceSource: "great-circle",
      nightsOnBoard: c.nightsOnBoard,
      link: c.link,
    },
    ...extra,
  };
}

/**
 * Antwerp → IJmuiden, the overnight ferry to North Shields, → Newcastle (2)
 * → Edinburgh (2) → Antwerp: the owner's way over, shortened. Dated from
 * 26 June 2027; 4 nights at the stops and 1 on board.
 */
export function ferryItinerary(extra: Partial<ItineraryView> = {}): ItineraryView {
  const ferry = connection("c1");
  const stops = [
    stop("s1", "Newcastle upon Tyne", 2, { lat: 54.97, lon: -1.61, position: 1, arrivalDate: "2027-06-27", departureDate: "2027-06-29" }),
    stop("s2", "Edinburgh", 2, { lat: 55.95, lon: -3.19, position: 2, arrivalDate: "2027-06-29", departureDate: "2027-07-01" }),
  ];
  const day = (legIndexes: number[], roadLegIndexes: number[], fromName: string, toName: string, driving: number, connectionMinutes = 0) => ({
    legIndexes,
    roadLegIndexes,
    fromName,
    toName,
    drivingMinutes: driving,
    measuredMinutes: driving,
    durationMinutes: driving + connectionMinutes,
    crossingMinutes: 0,
    connectionMinutes,
    crossingsKnown: true,
  });
  const base = itinerary();
  return {
    ...base,
    id: "i1",
    name: "By ferry",
    stops,
    connections: [ferry],
    items: [
      { type: "connection", id: "c1", position: 0 },
      { type: "stop", id: "s1", position: 1 },
      { type: "stop", id: "s2", position: 2 },
    ],
    summary: {
      ...base.summary,
      totalNights: 5,
      nightsOnBoard: 1,
      endDate: "2027-07-01",
      legs: [
        roadLeg({ index: 0, fromStopId: null, toStopId: null, toConnectionId: "c1", toPlaceId: "p-ijmuiden", fromName: "Antwerp", toName: "IJmuiden ferry terminal", distanceKm: 186, durationMinutes: 147, crossings: [], drivingDistanceKm: 186, drivingMinutes: 147, geometry: null }),
        connectionLeg(ferry, 1),
        roadLeg({ index: 2, fromStopId: null, fromConnectionId: "c1", fromPlaceId: "p-shields", toStopId: "s1", fromName: "North Shields ferry terminal", toName: "Newcastle upon Tyne", distanceKm: 14, durationMinutes: 18, crossings: [], drivingDistanceKm: 14, drivingMinutes: 18, geometry: null }),
        roadLeg({ index: 3, fromStopId: "s1", toStopId: "s2", fromName: "Newcastle upon Tyne", toName: "Edinburgh", distanceKm: 192, durationMinutes: 152, crossings: [], drivingDistanceKm: 192, drivingMinutes: 152, geometry: null }),
        roadLeg({ index: 4, fromStopId: "s2", toStopId: null, fromName: "Edinburgh", toName: "Antwerp", distanceKm: 1000, durationMinutes: 700, crossings: [{ kind: "train", name: "Le Shuttle", distanceKm: 50, durationMinutes: 35 }], drivingDistanceKm: 950, drivingMinutes: 665, geometry: null }),
      ],
      distanceApproximate: true,
      connectionsCount: 1,
      totalConnectionMinutes: 975,
      totalConnectionDistanceKm: 487.3,
      drivingDays: [
        day([0], [0], "Antwerp", "IJmuiden ferry terminal", 147),
        day([1, 2], [2], "IJmuiden ferry terminal", "Newcastle upon Tyne", 18, 975),
        day([3], [3], "Newcastle upon Tyne", "Edinburgh", 152),
        day([4], [4], "Edinburgh", "Antwerp", 665),
      ],
      longestDrive: day([4], [4], "Edinburgh", "Antwerp", 665),
      totalDistanceKm: 1879.3,
      totalDurationMinutes: 1987,
      totalDrivingDistanceKm: 1342,
      totalDrivingMinutes: 982,
      totalCrossingDistanceKm: 50,
      totalCrossingMinutes: 35,
      crossingsCount: 1,
      longestLeg: { index: 4, durationMinutes: 700, drivingMinutes: 665 },
      bookAhead: [],
    },
    ...extra,
  };
}
