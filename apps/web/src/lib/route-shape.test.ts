import { describe, expect, it } from "vitest";
import { crossingState, legShape, placesShape, pointShape, routeShape } from "./route-shape";
import { itinerary, roadLeg } from "./testing/fixtures";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };

describe("routeShape", () => {
  it("draws origin → stops → origin: geometry where there is one, straight dashed lines where not", () => {
    const shape = routeShape(itinerary(), antwerp);
    expect(shape.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["origin:Antwerp", "stop:Canterbury", "stop:Bath"]);
    expect(shape.lines).toHaveLength(3);
    expect(shape.lines[0]).toEqual({ points: [[38.5, -120.2], [40.7, -120.95]], straight: false, legIndex: 0, crossing: "no" });
    expect(shape.lines[1]).toEqual({ points: [[51.28, 1.08], [51.38, -2.36]], straight: true, legIndex: 1, crossing: "no" });
    expect(shape.lines[2]).toEqual({ points: [[51.38, -2.36], [51.22, 4.4]], straight: true, legIndex: 2, crossing: "no" });
  });

  it("numbers the stops in route order and keys every marker, the origin apart", () => {
    const shape = routeShape(itinerary(), antwerp);
    expect(shape.markers.map((m) => [m.key, m.number])).toEqual([
      ["origin", null],
      ["s1", 1],
      ["s2", 2],
    ]);
  });

  it("marks a leg that includes a crossing, and one whose crossings are unknown", () => {
    const base = itinerary();
    const legs = base.summary.legs.map((l, i) =>
      i === 0 ? { ...l, crossings: [{ kind: "train" as const, name: "Le Shuttle", distanceKm: 58.5, durationMinutes: 35 }] } : i === 1 ? { ...l, crossings: null } : l,
    );
    const shape = routeShape({ ...base, summary: { ...base.summary, legs } }, antwerp);
    expect(shape.lines.map((l) => l.crossing)).toEqual(["yes", "unknown", "no"]);
    expect(crossingState({ crossings: [] })).toBe("no");
  });

  it("fits everything drawn", () => {
    const shape = routeShape(itinerary(), antwerp);
    expect(shape.bounds).toEqual([
      [38.5, -120.95],
      [51.38, 4.4],
    ]);
  });

  it("without an origin: only the stops, and no bounds when there is nothing", () => {
    const noOrigin = itinerary({
      summary: { ...itinerary().summary, legs: [roadLeg({ index: 0, fromStopId: "s1", toStopId: "s2", fromName: "Canterbury", toName: "Bath", distanceKm: null, durationMinutes: null, crossings: null, drivingDistanceKm: null, drivingMinutes: null, geometry: null })] },
    });
    const shape = routeShape(noOrigin, null);
    expect(shape.markers.map((m) => m.kind)).toEqual(["stop", "stop"]);
    expect(shape.lines).toEqual([{ points: [[51.28, 1.08], [51.38, -2.36]], straight: true, legIndex: 0, crossing: "unknown" }]);
    expect(routeShape(itinerary({ stops: [], summary: { ...itinerary().summary, legs: [] } }), null).bounds).toBeNull();
  });
});

describe("legShape", () => {
  it("draws one leg: its two ends and its line, the origin only where the leg starts or ends there", () => {
    const first = legShape(itinerary(), antwerp, 0)!;
    expect(first.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["origin:Antwerp", "stop:Canterbury"]);
    expect(first.lines).toEqual([{ points: [[38.5, -120.2], [40.7, -120.95]], straight: false, legIndex: 0, crossing: "no" }]);
    const middle = legShape(itinerary(), antwerp, 1)!;
    expect(middle.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["stop:Canterbury", "stop:Bath"]);
    expect(middle.lines).toEqual([{ points: [[51.28, 1.08], [51.38, -2.36]], straight: true, legIndex: 1, crossing: "no" }]);
    expect(legShape(itinerary(), antwerp, 9)).toBeNull();
  });

  it("keeps the stops' numbers from the whole route", () => {
    const home = legShape(itinerary(), antwerp, 2)!;
    expect(home.markers.map((m) => [m.name, m.number])).toEqual([
      ["Antwerp", null],
      ["Bath", 2],
    ]);
  });
});

describe("places and points", () => {
  it("draws the trip's places as dots that lead to their pages, fitted to all of them", () => {
    const shape = placesShape(
      [
        { id: "p1", name: "Rye", lat: 50.95, lon: 0.73 },
        { id: "p2", name: "Oxford", lat: 51.75, lon: -1.26 },
      ],
      (id) => `/places/${id}`,
    );
    expect(shape.markers.map((m) => [m.kind, m.key, m.href, m.number])).toEqual([
      ["place", "p1", "/places/p1", null],
      ["place", "p2", "/places/p2", null],
    ]);
    expect(shape.bounds).toEqual([
      [50.95, -1.26],
      [51.75, 0.73],
    ]);
    expect(placesShape([], (id) => id).bounds).toBeNull();
  });

  it("draws one point", () => {
    expect(pointShape("p1", "Bath", 51.38, -2.36)).toEqual({
      markers: [{ kind: "place", key: "p1", name: "Bath", at: [51.38, -2.36], number: null }],
      lines: [],
      bounds: [
        [51.38, -2.36],
        [51.38, -2.36],
      ],
    });
  });
});
