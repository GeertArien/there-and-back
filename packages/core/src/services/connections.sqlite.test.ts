// Chosen connections (decision 58) through the tools, on a real database with
// the fake leg service, whose figures the tests can work out: the shared
// order with the stops, the legs around a connection, dates and nights, the
// per-day driving rule, the summary, validators, undo, copy and places.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LatLon } from "../geo/types.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runTool, type ToolErrorCode } from "../tools/types.js";

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

// Tool results are plain JSON for the adapters; the tests read them loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(name: string, input: unknown): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  if (!outcome.ok) throw new Error(`${name} failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result;
}

async function fail(name: string, input: unknown, code: ToolErrorCode): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  expect(outcome.ok, `${name} should fail with ${code}`).toBe(false);
  if (outcome.ok) return null;
  expect(outcome.error.code).toBe(code);
  return outcome.error;
}

const GHENT = { name: "Ghent", lat: 51.05434, lon: 3.71742 };
const DUNKIRK = { placeName: "Dunkirk ferry terminal", lat: 51.02851, lon: 2.18542 };
const DOVER = { placeName: "Dover ferry terminal", lat: 51.12598, lon: 1.31257 };
const CANTERBURY = { placeName: "Canterbury", lat: 51.28003, lon: 1.08025 };
const LONDON = { placeName: "London", lat: 51.50735, lon: -0.12776 };
const OXFORD = { placeName: "Oxford", lat: 51.75202, lon: -1.25773 };
const HOLYHEAD = { placeName: "Holyhead ferry terminal", lat: 53.30937, lon: -4.63252 };
const DUBLIN_PORT = { placeName: "Dublin Port", lat: 53.34607, lon: -6.19501 };
const DUBLIN = { placeName: "Dublin", lat: 53.34981, lon: -6.26031 };

const at = (p: { lat: number; lon: number }): LatLon => ({ lat: p.lat, lon: p.lon });
const minutes = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  Math.round(t.legs.route(at(a), at(b), "driving")!.durationSeconds / 60);

async function trip(brief: Record<string, unknown> = {}): Promise<string> {
  const { trip } = await call("create_trip", { title: "Connections", ...brief });
  return trip.id;
}

async function itinerary(tripId: string, stops: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Promise<Json> {
  return (await call("create_itinerary", { tripId, name: "A", theme: "", stops, ...extra })).itinerary;
}

const ferry = (extra: Record<string, unknown> = {}) => ({
  from: { ...DUNKIRK },
  to: { ...DOVER },
  mode: "ferry",
  name: "DFDS Dunkirk – Dover",
  durationMinutes: 120,
  ...extra,
});

/** "stop:Canterbury" / "connection:DFDS …" in route order. */
const order = (it: Json) =>
  it.items.map((i: Json) =>
    i.type === "stop"
      ? `stop:${it.stops.find((s: Json) => s.id === i.id).placeName}`
      : `connection:${it.connections.find((c: Json) => c.id === i.id).name}`,
  );

/** Positions over stops and connections together: 0..n-1, each once. */
function expectDense(it: Json) {
  const positions = [...it.stops.map((s: Json) => s.position), ...it.connections.map((c: Json) => c.position)].sort((a, b) => a - b);
  expect(positions).toEqual(positions.map((_: number, i: number) => i));
  expect(it.items.map((i: Json) => i.position)).toEqual(positions);
}

const legLine = (l: Json) => `${l.type}:${l.fromName}>${l.toName}`;

describe("one sequence of stops and connections", () => {
  it("adds next to a stop, moves both kinds among each other, and keeps the positions dense", async () => {
    const tripId = await trip({ origin: GHENT });
    let it = await itinerary(tripId, [
      { ...CANTERBURY, nights: 1 },
      { ...LONDON, nights: 1 },
      { ...OXFORD, nights: 1 },
    ]);
    const [canterbury, london, oxford] = it.stops.map((s: Json) => s.id);

    const added = await call("add_connection", { itineraryId: it.id, ...ferry(), beforeStopId: canterbury });
    it = added.itinerary;
    expect(added.connectionId).toBe(it.connections[0].id);
    expect(order(it)).toEqual(["connection:DFDS Dunkirk – Dover", "stop:Canterbury", "stop:London", "stop:Oxford"]);
    expectDense(it);

    // A stop moves past the connection; positions count both kinds.
    it = (await call("move_stop", { stopId: oxford, position: 0 })).itinerary;
    expect(order(it)).toEqual(["stop:Oxford", "connection:DFDS Dunkirk – Dover", "stop:Canterbury", "stop:London"]);
    expectDense(it);

    it = (await call("move_connection", { connectionId: added.connectionId, afterStopId: london })).itinerary;
    expect(order(it)).toEqual(["stop:Oxford", "stop:Canterbury", "stop:London", "connection:DFDS Dunkirk – Dover"]);
    expect(it.connections[0].id).toBe(added.connectionId);
    expectDense(it);

    // A new stop goes after the last stop by default: before the way home.
    it = (await call("add_stop", { itineraryId: it.id, placeName: "Bath", lat: 51.38106, lon: -2.35901, nights: 1 })).itinerary;
    expect(order(it).at(-1)).toBe("connection:DFDS Dunkirk – Dover");
    expect(order(it).at(-2)).toBe("stop:Bath");
    expectDense(it);

    it = (await call("remove_stop", { stopId: canterbury })).itinerary;
    expectDense(it);
    it = (await call("move_connection", { connectionId: added.connectionId, position: 0 })).itinerary;
    expect(order(it)[0]).toBe("connection:DFDS Dunkirk – Dover");
    expectDense(it);

    // A stop moving to another itinerary leaves both orders dense.
    const other = await itinerary(tripId, [{ ...CANTERBURY, nights: 2 }], { connections: [{ ...ferry(), beforeStopIndex: 0 }] });
    const moved = await call("move_stop", { stopId: london, toItineraryId: other.id, position: 2 });
    expect(order(moved.itinerary)).toEqual(["connection:DFDS Dunkirk – Dover", "stop:Canterbury", "stop:London"]);
    expectDense(moved.itinerary);
    expectDense(moved.fromItinerary);

    it = (await call("remove_connection", { connectionId: added.connectionId })).itinerary;
    expect(it.connections).toEqual([]);
    expectDense(it);
  });

  it("refuses two placements at once, a stop of another itinerary, and an out-of-range position", async () => {
    const tripId = await trip();
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }]);
    const other = await itinerary(tripId, [{ ...LONDON, nights: 1 }]);
    await fail("add_connection", { itineraryId: it.id, ...ferry(), position: 0, afterStopId: it.stops[0].id }, "invalid_input");
    const e = await fail("add_connection", { itineraryId: it.id, ...ferry(), afterStopId: other.stops[0].id }, "invalid_input");
    expect(e.message).toContain("is not in");
    await fail("add_connection", { itineraryId: it.id, ...ferry(), position: 5 }, "invalid_input");
    await fail("move_connection", { connectionId: "nope", position: 0 }, "not_found");
  });
});

describe("legs around a connection", () => {
  it("first, in the middle, last, and two in a row, with stable indexes in route order", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }, { ...HOLYHEAD, placeName: "Anglesey", lat: 53.26, lon: -4.3, nights: 1 }, { ...DUBLIN, nights: 1 }], {
      connections: [
        { ...ferry(), beforeStopIndex: 0 },
        { from: { ...HOLYHEAD }, to: { ...DUBLIN_PORT }, mode: "ferry", name: "Irish Ferries", durationMinutes: 195, beforeStopIndex: 2 },
        // Home: two in a row, Dublin → Holyhead and then Dover → Dunkirk.
        { from: { ...DUBLIN_PORT }, to: { ...HOLYHEAD }, mode: "ferry", name: "Stena", durationMinutes: 200 },
        { from: { ...DOVER }, to: { ...DUNKIRK }, mode: "ferry", name: "DFDS home", durationMinutes: 120 },
      ],
    });
    expect(order(it)).toEqual([
      "connection:DFDS Dunkirk – Dover",
      "stop:Canterbury",
      "stop:Anglesey",
      "connection:Irish Ferries",
      "stop:Dublin",
      "connection:Stena",
      "connection:DFDS home",
    ]);
    expect(it.summary.legs.map(legLine)).toEqual([
      "road:Ghent>Dunkirk ferry terminal",
      "connection:Dunkirk ferry terminal>Dover ferry terminal",
      "road:Dover ferry terminal>Canterbury",
      "road:Canterbury>Anglesey",
      "road:Anglesey>Holyhead ferry terminal",
      "connection:Holyhead ferry terminal>Dublin Port",
      "road:Dublin Port>Dublin",
      "road:Dublin>Dublin Port",
      "connection:Dublin Port>Holyhead ferry terminal",
      "road:Holyhead ferry terminal>Dover ferry terminal",
      "connection:Dover ferry terminal>Dunkirk ferry terminal",
      "road:Dunkirk ferry terminal>Ghent",
    ]);
    expect(it.summary.legs.map((l: Json) => l.index)).toEqual([...Array(12).keys()]);
    const [first] = it.connections;
    const leg = it.summary.legs[1];
    expect(leg).toMatchObject({
      type: "connection",
      fromStopId: null,
      toStopId: null,
      fromConnectionId: first.id,
      toConnectionId: first.id,
      fromPlaceId: first.fromPlaceId,
      toPlaceId: first.toPlaceId,
      durationMinutes: 120,
      crossings: [],
      drivingMinutes: 0,
      drivingDistanceKm: 0,
      geometry: null,
      connection: {
        connectionId: first.id,
        mode: "ferry",
        name: "DFDS Dunkirk – Dover",
        carriesCar: true,
        durationSeconds: 7200,
        durationSource: "entered",
        distanceSource: "great-circle",
        nightsOnBoard: 0,
        link: null,
      },
    });
    expect(first.legIndex).toBe(1);
    expect(it.summary.legs[0]).toMatchObject({ type: "road", fromStopId: null, toStopId: null, toConnectionId: first.id, fromPlaceId: null, connection: null });
    expect(it.summary.legs[2]).toMatchObject({ fromConnectionId: first.id, toStopId: it.stops[0].id });
    // The road legs are routed as always.
    expect(it.summary.legs[0].durationMinutes).toBe(minutes(GHENT, DUNKIRK));
    expect(it.summary.legs[9].durationMinutes).toBe(minutes(HOLYHEAD, DOVER));
  });

  it("leaves out a road leg from a stop to the same place as the terminal, and from the origin to itself", async () => {
    const tripId = await trip({ origin: { name: "Dunkirk", lat: DUNKIRK.lat, lon: DUNKIRK.lon } });
    const it = await itinerary(tripId, [{ ...DOVER, placeName: "Dover", nights: 1 }, { ...CANTERBURY, nights: 1 }], {
      connections: [{ ...ferry(), beforeStopIndex: 0 }],
    });
    // The stop "Dover" is found as the terminal's place (same coordinates).
    expect(it.stops[0].placeId).toBe(it.connections[0].toPlaceId);
    expect(it.summary.legs.map(legLine)).toEqual([
      "connection:Dunkirk ferry terminal>Dover",
      "road:Dover>Canterbury",
      "road:Canterbury>Dunkirk",
    ]);
    // The connection's leg ends at the stop itself.
    expect(it.summary.legs[0]).toMatchObject({ fromStopId: null, toStopId: it.stops[0].id, toConnectionId: it.connections[0].id });
  });

  it("a night at a stop at the terminal still ends the travel day", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [{ ...DOVER, placeName: "Dover", nights: 1 }, { ...CANTERBURY, nights: 1 }], {
      connections: [{ ...ferry(), beforeStopIndex: 0 }],
    });
    expect(it.summary.legs.map(legLine)).toEqual([
      "road:Ghent>Dunkirk ferry terminal",
      "connection:Dunkirk ferry terminal>Dover",
      "road:Dover>Canterbury",
      "road:Canterbury>Ghent",
    ]);
    expect(it.summary.drivingDays.map((d: Json) => d.legIndexes)).toEqual([[0, 1], [2], [3]]);
  });

  it("without an origin, a connection first has no road leg before it", async () => {
    const tripId = await trip();
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }], { connections: [{ ...ferry(), beforeStopIndex: 0 }] });
    expect(it.summary.legs.map(legLine)).toEqual(["connection:Dunkirk ferry terminal>Dover ferry terminal", "road:Dover ferry terminal>Canterbury"]);
  });

  it("a road leg to a terminal that cannot be routed is leg_unroutable; the connection itself never is", async () => {
    const tripId = await trip({ origin: GHENT });
    t.legs.setUnroutable(at(GHENT), at({ lat: 51.0, lon: 2.0 }));
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }], {
      connections: [{ ...ferry({ from: { placeName: "Nowhere quay", lat: 51.0, lon: 2.0 } }), beforeStopIndex: 0 }],
    });
    const unroutable = it.violations.filter((v: Json) => v.code === "leg_unroutable");
    expect(unroutable.map((v: Json) => v.legIndex)).toEqual([0]);
    expect(unroutable[0].message).toContain("from Ghent to Nowhere quay");
  });
});

describe("dates and nights", () => {
  it("counts nights on board in the dates, the night total and the end date", async () => {
    const tripId = await trip({ origin: GHENT, startDate: "2027-07-01", totalNights: 4 });
    let it = await itinerary(tripId, [{ ...CANTERBURY, nights: 2 }, { ...LONDON, nights: 1 }], {
      connections: [{ ...ferry({ nightsOnBoard: 1, durationMinutes: 600 }), beforeStopIndex: 0 }],
    });
    expect(it.connections[0]).toMatchObject({ departureDate: "2027-07-01", arrivalDate: "2027-07-02", nightsOnBoard: 1 });
    expect(it.stops.map((s: Json) => [s.arrivalDate, s.departureDate])).toEqual([
      ["2027-07-02", "2027-07-04"],
      ["2027-07-04", "2027-07-05"],
    ]);
    expect(it.summary).toMatchObject({ totalNights: 4, nightsOnBoard: 1, endDate: "2027-07-05" });
    expect(it.violations.filter((v: Json) => v.code === "nights_total_mismatch")).toEqual([]);

    // One night too many: the message names the nights on board.
    it = (await call("update_stop", { stopId: it.stops[1].id, nights: 2 })).itinerary;
    const [mismatch] = it.violations.filter((v: Json) => v.code === "nights_total_mismatch");
    expect(mismatch.details).toEqual({ expected: 4, actual: 5, nightsAtStops: 4, nightsOnBoard: 1 });
    expect(mismatch.message).toBe(
      "The stops (4 nights) and the nights on board (1) add up to 5 nights but the trip has 4; remove 1 night from stops or remove a stop.",
    );
    // A daytime crossing has one date.
    it = (await call("update_connection", { connectionId: it.connections[0].id, nightsOnBoard: 0 })).itinerary;
    expect(it.connections[0]).toMatchObject({ departureDate: "2027-07-01", arrivalDate: "2027-07-01" });
    expect(it.stops[0].arrivalDate).toBe("2027-07-01");
    const compact = (await call("get_trip", { tripId })).itineraries[0];
    expect(compact.totalNights).toBe(4);
    expect(compact.connections).toEqual([
      { connectionId: it.connections[0].id, position: 0, mode: "ferry", name: "DFDS Dunkirk – Dover", fromName: "Dunkirk ferry terminal", toName: "Dover ferry terminal", nightsOnBoard: 0 },
    ]);
  });
});

describe("the driving limit is per travel day", () => {
  it("adds up the drives either side of a daytime connection, and keeps them apart around a night on board", async () => {
    const before = minutes(GHENT, DUNKIRK);
    const after = minutes(DOVER, CANTERBURY);
    const allowed = Math.max(before, after) + 1;
    const tripId = await trip({ origin: GHENT, maxDriveHoursPerLeg: allowed / 60 });
    let it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }], { connections: [{ ...ferry(), beforeStopIndex: 0 }] });

    // Daytime: Ghent → Dunkirk, the ferry, Dover → Canterbury is one day.
    const [day] = it.summary.drivingDays;
    expect(day).toEqual({
      legIndexes: [0, 1, 2],
      roadLegIndexes: [0, 2],
      fromName: "Ghent",
      toName: "Canterbury",
      drivingMinutes: before + after,
      measuredMinutes: before + after,
      durationMinutes: before + after,
      crossingMinutes: 0,
      connectionMinutes: 120,
      crossingsKnown: true,
    });
    // The drive home from Canterbury (leg 3) is a day of its own; leave it aside.
    const tooLong = it.violations.filter((v: Json) => v.code === "leg_too_long" && v.legIndex < 3);
    expect(tooLong).toHaveLength(1);
    expect(tooLong[0]).toMatchObject({
      severity: "error",
      legIndex: 0,
      stopId: it.stops[0].id,
      details: { legIndexes: [0, 1, 2], actualMinutes: before + after, allowedMinutes: allowed, connectionMinutes: 120, crossingsKnown: true },
    });
    expect(tooLong[0].message).toBe(
      `The drive from Ghent to Canterbury is one day without a night in between (legs 1, 2, 3, with DFDS Dunkirk – Dover between them) and takes ${hm(before + after)} of driving, over the ${hm(allowed)} limit; add a stop in between, or choose an overnight connection.`,
    );
    if (before + after > minutes(CANTERBURY, GHENT)) {
      expect(it.summary.longestDrive.legIndexes).toEqual([0, 1, 2]);
      expect(it.summary.longestLeg).toEqual({ index: 0, durationMinutes: before + after, drivingMinutes: before + after });
    }

    // Overnight: two days, each under the limit.
    it = (await call("update_connection", { connectionId: it.connections[0].id, nightsOnBoard: 1 })).itinerary;
    expect(it.summary.drivingDays.map((d: Json) => d.legIndexes)).toEqual([[0], [2], [3]]);
    expect(it.violations.filter((v: Json) => v.code === "leg_too_long" && v.legIndex < 3)).toEqual([]);
  });
});

/** Minutes as the violations write them: "1 h 05", "45 min". */
function hm(m: number): string {
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${String(r).padStart(2, "0")}`;
}

describe("summary", () => {
  it("keeps driving apart from connections and found crossings, and lists connections to book in route order", async () => {
    const tripId = await trip({ origin: GHENT, startDate: "2027-07-01" });
    const created = await call("create_itinerary", {
      tripId,
      name: "A",
      theme: "",
      stops: [{ ...CANTERBURY, nights: 1, ideas: [{ title: "Cathedral tour", bookAhead: true }] }],
      connections: [
        { ...ferry({ link: "https://www.dfds.com/en/passenger-ferries/routes/dunkirk-dover", nightsOnBoard: 0 }), beforeStopIndex: 0 },
        { from: { ...DOVER }, to: { ...DUNKIRK }, mode: "ferry", name: "DFDS home", durationMinutes: null },
      ],
    });
    const it = created.itinerary;
    const s = it.summary;
    const roads = s.legs.filter((l: Json) => l.type === "road");
    const conns = s.legs.filter((l: Json) => l.type === "connection");
    expect(s.connectionsCount).toBe(2);
    expect(s.totalConnectionMinutes).toBeNull();
    expect(s.totalDurationMinutes).toBeNull();
    expect(s.totalDrivingMinutes).toBe(roads.reduce((a: number, l: Json) => a + l.drivingMinutes, 0));
    expect(s.totalDrivingDistanceKm).toBeCloseTo(roads.reduce((a: number, l: Json) => a + l.drivingDistanceKm, 0), 5);
    expect(s.crossingsCount).toBe(0);
    expect(s.totalCrossingMinutes).toBe(0);
    expect(s.distanceApproximate).toBe(true);
    expect(s.totalConnectionDistanceKm).toBeCloseTo(conns.reduce((a: number, l: Json) => a + l.distanceKm, 0), 5);
    expect(s.totalDistanceKm).toBeCloseTo(s.totalDrivingDistanceKm + s.totalConnectionDistanceKm, 5);
    // Great-circle Dunkirk → Dover, about 65 km.
    expect(it.connections[0].distanceKm).toBeGreaterThan(60);
    expect(it.connections[0].distanceKm).toBeLessThan(70);
    expect(s.bookAhead.map((b: Json) => [b.type, b.title, b.link])).toEqual([
      ["connection", "DFDS Dunkirk – Dover", "https://www.dfds.com/en/passenger-ferries/routes/dunkirk-dover"],
      ["idea", "Cathedral tour", null],
      ["connection", "DFDS home", null],
    ]);
    expect(s.bookAhead[0]).toMatchObject({ connectionId: it.connections[0].id, mode: "ferry", fromName: "Dunkirk ferry terminal", toName: "Dover ferry terminal", departureDate: "2027-07-01" });
    // The missing duration is a warning that asks for the timetable.
    const missing = it.violations.filter((v: Json) => v.code === "connection_duration_missing");
    expect(missing).toEqual([
      expect.objectContaining({ severity: "warning", connectionId: it.connections[1].id }),
    ]);
    expect(missing[0].message).toContain("published timetable");

    const fixed = (await call("update_connection", { connectionId: it.connections[1].id, durationMinutes: 120 })).itinerary;
    expect(fixed.summary.totalConnectionMinutes).toBe(240);
    expect(fixed.summary.totalDurationMinutes).toBe(fixed.summary.totalDrivingMinutes + 240);
    expect(fixed.violations.filter((v: Json) => v.code === "connection_duration_missing")).toEqual([]);
  });
});

describe("input checks", () => {
  it("refuses a connection from a place to the same place, and bad figures", async () => {
    const tripId = await trip();
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }]);
    const same = await fail("add_connection", { itineraryId: it.id, ...ferry({ to: { ...DUNKIRK } }) }, "invalid_input");
    expect(same.message).toContain("two different places");
    // Nothing was kept from the refused change.
    expect((await call("list_places", { tripId })).places.map((p: Json) => p.name)).toEqual(["Canterbury"]);
    await fail("add_connection", { itineraryId: it.id, ...ferry({ nightsOnBoard: -1 }) }, "invalid_input");
    await fail("add_connection", { itineraryId: it.id, ...ferry({ mode: "rocket" }) }, "invalid_input");
    await fail("add_connection", { itineraryId: it.id, ...ferry({ from: { placeId: "x", placeName: "y" } }) }, "invalid_input");
    await fail("add_connection", { itineraryId: it.id, ...ferry({ link: "ftp://example.com" }) }, "invalid_input");
    const added = await call("add_connection", { itineraryId: it.id, ...ferry() });
    await fail("update_connection", { connectionId: added.connectionId }, "invalid_input");
    await fail("update_connection", { connectionId: added.connectionId, to: { placeId: added.itinerary.connections[0].fromPlaceId } }, "invalid_input");
  });
});

describe("flights and trains", () => {
  const EDINBURGH = { placeName: "Edinburgh", lat: 55.95325, lon: -3.18827 };
  const EDI = { placeName: "Edinburgh Airport", lat: 55.95, lon: -3.3725 };
  const KEF = { placeName: "Keflavík Airport", lat: 63.985, lon: -22.6056 };
  const REYKJAVIK = { placeName: "Reykjavík", lat: 64.1466, lon: -21.9426 };

  it("a flight between two places no road joins makes the itinerary valid, with no driving on board", async () => {
    t.legs.setUnroutable(at(EDINBURGH), at(REYKJAVIK));
    const tripId = await trip({ totalNights: 5, maxDriveHoursPerLeg: 4 });
    let it = await itinerary(tripId, [{ ...EDINBURGH, nights: 2 }, { ...REYKJAVIK, nights: 3 }]);
    expect(it.violations.map((v: Json) => v.code)).toContain("leg_unroutable");

    const added = await call("add_connection", {
      itineraryId: it.id,
      from: EDI,
      to: KEF,
      mode: "flight",
      name: "Icelandair Edinburgh – Keflavík",
      durationMinutes: 140,
      link: "https://www.icelandair.com/",
      afterStopId: it.stops[0].id,
    });
    it = added.itinerary;
    expect(it.violations.filter((v: Json) => v.severity === "error")).toEqual([]);
    expect(it.summary.legs.map(legLine)).toEqual([
      "road:Edinburgh>Edinburgh Airport",
      "connection:Edinburgh Airport>Keflavík Airport",
      "road:Keflavík Airport>Reykjavík",
    ]);
    expect(it.connections[0]).toMatchObject({ mode: "flight", carriesCar: false, durationSource: "entered", distanceApproximate: true });
    expect(it.summary.legs[1].connection.carriesCar).toBe(false);
    // The drives to the airport and on from it still count as driving.
    expect(it.summary.totalDrivingMinutes).toBe(minutes(EDINBURGH, EDI) + minutes(KEF, REYKJAVIK));
  });

  it("a daytime train: the drives to and from the stations are one day, the train is not driving", async () => {
    const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };
    const YORK_STATION = { placeName: "York station", lat: 53.958, lon: -1.0931 };
    const WAVERLEY = { placeName: "Edinburgh Waverley", lat: 55.952, lon: -3.1891 };
    const tripId = await trip({ maxDriveHoursPerLeg: 3 });
    const it = await itinerary(tripId, [{ ...YORK, nights: 2 }, { ...EDINBURGH, nights: 2 }], {
      connections: [{ from: YORK_STATION, to: WAVERLEY, mode: "train", name: "LNER York – Edinburgh", durationMinutes: 151, beforeStopIndex: 1 }],
    });
    expect(it.summary.legs.map(legLine)).toEqual([
      "road:York>York station",
      "connection:York station>Edinburgh Waverley",
      "road:Edinburgh Waverley>Edinburgh",
    ]);
    const drive = minutes(YORK, YORK_STATION) + minutes(WAVERLEY, EDINBURGH);
    expect(it.summary.drivingDays).toEqual([
      expect.objectContaining({ legIndexes: [0, 1, 2], roadLegIndexes: [0, 2], drivingMinutes: drive, connectionMinutes: 151 }),
    ]);
    expect(it.summary.totalDrivingMinutes).toBe(drive);
    expect(it.summary.totalConnectionMinutes).toBe(151);
    expect(it.summary.totalDurationMinutes).toBe(drive + 151);
    expect(it.connections[0].carriesCar).toBe(false);
    expect(it.violations.filter((v: Json) => v.code === "leg_too_long")).toEqual([]);
  });
});

describe("undo, copy and places", () => {
  it("undoes add, update, move and remove, putting the connection back with its id", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }, { ...LONDON, nights: 1 }]);
    const added = await call("add_connection", { itineraryId: it.id, ...ferry(), beforeStopId: it.stops[0].id });
    const id = added.connectionId;
    await call("update_connection", { connectionId: id, name: "Renamed", nightsOnBoard: 1, to: { ...DOVER, placeName: "Dover Eastern Docks", lat: 51.127, lon: 1.33 } });
    await call("move_connection", { connectionId: id, afterStopId: it.stops[1].id });
    await call("remove_connection", { connectionId: id });
    const get = () => call("get_itinerary", { itineraryId: it.id });

    expect((await get()).connections).toEqual([]);
    await call("undo_last_change", { tripId }); // remove
    let back = await get();
    expect(back.connections.map((c: Json) => [c.id, c.name, c.position])).toEqual([[id, "Renamed", 2]]);
    await call("undo_last_change", { tripId }); // move
    back = await get();
    expect(order(back)).toEqual(["connection:Renamed", "stop:Canterbury", "stop:London"]);
    await call("undo_last_change", { tripId }); // update
    back = await get();
    expect(back.connections[0]).toMatchObject({ id, name: "DFDS Dunkirk – Dover", nightsOnBoard: 0, toName: "Dover ferry terminal" });
    // The place the update created went away with it.
    expect((await call("list_places", { tripId })).places.map((p: Json) => p.name)).not.toContain("Dover Eastern Docks");
    await call("undo_last_change", { tripId }); // add
    back = await get();
    expect(back.connections).toEqual([]);
    expectDense(back);
    // The terminals the add created are gone too.
    expect((await call("list_places", { tripId })).places.map((p: Json) => p.name).sort()).toEqual(["Canterbury", "London"]);
  });

  it("undoes a change logged before connections existed (no connections in its snapshot)", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }]);
    const { changeId } = await call("update_stop", { stopId: it.stops[0].id, nights: 3 });
    // Write the snapshots as the code before connections did.
    const row = await t.db.prisma.change.findUniqueOrThrow({ where: { id: changeId } });
    const strip = (snap: Json) => {
      for (const s of Object.values(snap.itineraries) as Json[]) if (s) delete s.connections;
      return snap;
    };
    await t.db.prisma.change.update({ where: { id: changeId }, data: { before: strip(row.before), after: strip(row.after) } });
    await call("undo_last_change", { tripId });
    const back = await call("get_itinerary", { itineraryId: it.id });
    expect(back.stops[0].nights).toBe(1);
    expect(back.connections).toEqual([]);
  });

  it("copies connections with new ids in the same order, and undoing the copy keeps the original", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }, { ...LONDON, nights: 1 }], {
      connections: [
        { ...ferry({ nightsOnBoard: 1, link: "https://www.dfds.com/", note: "Cabin" }), beforeStopIndex: 0 },
        { from: { ...DOVER }, to: { ...DUNKIRK }, mode: "ferry", name: "DFDS home", durationMinutes: 120 },
      ],
    });
    const { itinerary: copy } = await call("copy_itinerary", { itineraryId: it.id, name: "Copy" });
    expect(order(copy)).toEqual(order(it));
    expect(copy.connections.map((c: Json) => c.id)).not.toContain(it.connections[0].id);
    const strip = (c: Json) => ({ ...c, id: undefined, itineraryId: undefined });
    expect(copy.connections.map(strip)).toEqual(it.connections.map(strip));
    expect(copy.summary.legs.map(legLine)).toEqual(it.summary.legs.map(legLine));
    await call("undo_last_change", { tripId });
    expect((await call("get_itinerary", { itineraryId: it.id })).connections).toHaveLength(2);
    expect((await call("list_itineraries", { tripId })).itineraries).toHaveLength(1);
  });

  it("a terminal is a place: used as a port, it cannot be deleted; deleting the itinerary and undoing brings the connection back", async () => {
    const tripId = await trip();
    const it = await itinerary(tripId, [{ ...CANTERBURY, nights: 1 }], { connections: [{ ...ferry(), beforeStopIndex: 0 }] });
    const c = it.connections[0];
    const places = (await call("list_places", { tripId })).places;
    const dunkirk = places.find((p: Json) => p.id === c.fromPlaceId);
    expect(dunkirk.usedAsPort).toBe(true);
    expect(dunkirk.usedIn).toEqual([
      { as: "port", itineraryId: it.id, itineraryName: "A", connectionId: c.id, connectionName: "DFDS Dunkirk – Dover", end: "from" },
    ]);
    expect(places.find((p: Json) => p.name === "Canterbury").usedAsPort).toBe(false);
    const refused = await fail("delete_place", { placeId: c.fromPlaceId }, "conflict");
    expect(refused.message).toBe(
      `Dunkirk ferry terminal is still used in "A"; remove it from that itinerary first (it is a connection's departure or arrival point: remove_connection, or update_connection to use another place).`,
    );
    expect((await call("get_trip", { tripId })).places.find((p: Json) => p.id === c.toPlaceId).usedInCount).toBe(1);

    await call("delete_itinerary", { itineraryId: it.id });
    await call("delete_place", { placeId: c.fromPlaceId });
    await call("undo_last_change", { tripId });
    await call("undo_last_change", { tripId });
    const back = await call("get_itinerary", { itineraryId: it.id });
    expect(back.connections.map((x: Json) => [x.id, x.fromPlaceId])).toEqual([[c.id, c.fromPlaceId]]);
  });
});
