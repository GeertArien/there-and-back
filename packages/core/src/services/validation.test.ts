// The per-leg limit applies to driving only (decision 47). Unit tests on the
// validator itself, with legs as the view builds them.
import { describe, expect, it } from "vitest";
import type { TripRecord } from "../repositories/types.js";
import { hoursAndMinutes, legTooLong, type Leg, type LegCrossing, type ValidationContext } from "./validation.js";

function leg(durationMinutes: number, crossings: LegCrossing[] | null, overrides: Partial<Leg> = {}): Leg {
  const crossingMinutes = (crossings ?? []).reduce((s, c) => s + c.durationMinutes, 0);
  return {
    index: 0,
    type: "road",
    fromStopId: null,
    toStopId: "s1",
    fromConnectionId: null,
    toConnectionId: null,
    fromPlaceId: null,
    toPlaceId: "p1",
    fromName: "Antwerp",
    toName: "Canterbury",
    distanceKm: 300,
    durationMinutes,
    crossings,
    drivingDistanceKm: crossings === null ? null : 250,
    drivingMinutes: crossings === null ? null : durationMinutes - crossingMinutes,
    geometry: null,
    connection: null,
    ...overrides,
  };
}
const ferry = (durationMinutes: number): LegCrossing => ({ kind: "ferry", name: "Dublin - Holyhead", distanceKm: 109.9, durationMinutes });
const tunnel: LegCrossing = { kind: "train", name: "Le Shuttle", distanceKm: 58.5, durationMinutes: 35 };

const check = (legs: Leg[], maxDriveHoursPerLeg: number | null = 4.5) =>
  legTooLong({ trip: { maxDriveHoursPerLeg } as TripRecord, legs } as ValidationContext);

describe("leg_too_long", () => {
  it("is not raised for a leg over the limit only because of a ferry", () => {
    // 6 h 20 door to door, of which 3 h 15 is the ferry: 3 h 05 of driving.
    expect(check([leg(380, [ferry(195)])])).toEqual([]);
  });

  it("is raised when the driving alone is over the limit, and names the crossing", () => {
    const [v] = check([leg(400, [ferry(90)])]);
    expect(v).toMatchObject({
      code: "leg_too_long",
      severity: "error",
      legIndex: 0,
      stopId: "s1",
      details: { actualMinutes: 310, allowedMinutes: 270, drivingMinutes: 310, crossingMinutes: 90, durationMinutes: 400, crossingsKnown: true },
    });
    expect(v!.message).toBe(
      "The leg from Antwerp to Canterbury takes 5 h 10 of driving (plus 1 h 30 by ferry), over the 4 h 30 limit; add a stop in between or replace one of the stops.",
    );
  });

  it("says 'by shuttle train' for the tunnel, and both when a leg has both", () => {
    expect(check([leg(400, [tunnel])])[0]!.message).toContain("(plus 35 min by shuttle train)");
    expect(check([leg(400, [tunnel, ferry(60)])])[0]!.message).toContain("(plus 1 h 35 by ferry and shuttle train)");
  });

  it("speaks of driving only when the leg has no crossings", () => {
    const [v] = check([leg(300, [])]);
    expect(v!.message).toBe(
      "The leg from Antwerp to Canterbury takes 5 h of driving, over the 4 h 30 limit; add a stop in between or replace one of the stops.",
    );
    expect(check([leg(270, [])])).toEqual([]);
  });

  it("falls back to the whole duration when the crossings are unknown, and says so", () => {
    const [v] = check([leg(300, null)]);
    expect(v).toMatchObject({
      details: { actualMinutes: 300, drivingMinutes: null, crossingMinutes: null, durationMinutes: 300, crossingsKnown: false },
    });
    expect((v!.details as { note: string }).note).toMatch(/crossings are unknown/);
    expect(v!.message).toMatch(/takes 5 h in total, over the 4 h 30 driving limit \(whether a ferry or shuttle train is part of it is unknown\); add a stop/);
    expect(check([leg(260, null)])).toEqual([]);
  });

  it("ignores legs without a route and trips without a limit", () => {
    expect(check([leg(0, null, { durationMinutes: null, distanceKm: null })])).toEqual([]);
    expect(check([leg(900, [])], null)).toEqual([]);
  });
});

describe("hoursAndMinutes", () => {
  it("writes 5 h 10, 4 h, 45 min and 1 h 05", () => {
    expect([310, 240, 45, 65, 0].map(hoursAndMinutes)).toEqual(["5 h 10", "4 h", "45 min", "1 h 05", "0 min"]);
  });
});
