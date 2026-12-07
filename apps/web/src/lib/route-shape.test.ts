import { describe, expect, it } from "vitest";
import { legShape, routeShape } from "./route-shape";
import { itinerary } from "./testing/fixtures";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };

describe("routeShape", () => {
  it("draws origin → stops → origin: geometry where there is one, straight dashed lines where not", () => {
    const shape = routeShape(itinerary(), antwerp);
    expect(shape.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["origin:Antwerp", "stop:Canterbury", "stop:Bath"]);
    expect(shape.lines).toHaveLength(3);
    expect(shape.lines[0]).toEqual({ points: [[38.5, -120.2], [40.7, -120.95]], straight: false });
    expect(shape.lines[1]).toEqual({ points: [[51.28, 1.08], [51.38, -2.36]], straight: true });
    expect(shape.lines[2]).toEqual({ points: [[51.38, -2.36], [51.22, 4.4]], straight: true });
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
      summary: { ...itinerary().summary, legs: [{ index: 0, fromStopId: "s1", toStopId: "s2", fromName: "Canterbury", toName: "Bath", distanceKm: null, durationMinutes: null, crossings: null, drivingDistanceKm: null, drivingMinutes: null, geometry: null }] },
    });
    const shape = routeShape(noOrigin, null);
    expect(shape.markers.map((m) => m.kind)).toEqual(["stop", "stop"]);
    expect(shape.lines).toEqual([{ points: [[51.28, 1.08], [51.38, -2.36]], straight: true }]);
    expect(routeShape(itinerary({ stops: [], summary: { ...itinerary().summary, legs: [] } }), null).bounds).toBeNull();
  });
});

describe("legShape", () => {
  it("draws one leg: its two ends and its line, the origin only where the leg starts or ends there", () => {
    const first = legShape(itinerary(), antwerp, 0)!;
    expect(first.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["origin:Antwerp", "stop:Canterbury"]);
    expect(first.lines).toEqual([{ points: [[38.5, -120.2], [40.7, -120.95]], straight: false }]);
    const middle = legShape(itinerary(), antwerp, 1)!;
    expect(middle.markers.map((m) => `${m.kind}:${m.name}`)).toEqual(["stop:Canterbury", "stop:Bath"]);
    expect(middle.lines).toEqual([{ points: [[51.28, 1.08], [51.38, -2.36]], straight: true }]);
    expect(legShape(itinerary(), antwerp, 9)).toBeNull();
  });
});
