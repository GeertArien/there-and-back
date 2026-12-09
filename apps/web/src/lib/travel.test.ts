import { describe, expect, it } from "vitest";
import { ferryItinerary, itinerary, roadLeg } from "./testing/fixtures";
import {
  connectionModeLabel,
  crossingsInShort,
  dayLimit,
  enteredDuration,
  legInShort,
  legLimit,
  legLimit as limitOf,
  legNumbers,
  legParts,
  legText,
  longestDriveText,
  nightsOnBoardText,
  nightsWithBoard,
  routeTotals,
  straightLineKm,
  wholeKmParts,
} from "./travel";
import type { ConnectionMode, Leg } from "./types";

// Antwerp → Rye through the tunnel, as the fixture routing has it.
const tunnel: Leg = roadLeg({
  index: 0,
  fromStopId: null,
  toStopId: "s1",
  fromName: "Antwerp",
  toName: "Rye",
  distanceKm: 295.8,
  durationMinutes: 213,
  crossings: [{ kind: "train", name: "Le Shuttle", distanceKm: 58.4, durationMinutes: 35 }],
  drivingDistanceKm: 237.4,
  drivingMinutes: 178,
  geometry: null,
});
const plain: Leg = { ...tunnel, crossings: [], drivingDistanceKm: 295.8, drivingMinutes: 213 };
const unknown: Leg = { ...tunnel, crossings: null, drivingDistanceKm: null, drivingMinutes: null };
const unrouted: Leg = { ...unknown, distanceKm: null, durationMinutes: null };

describe("the words for a leg", () => {
  it("says driving without the crossing, and the crossing apart", () => {
    expect(legInShort(tunnel, "car")).toEqual({ main: "2 h 58 driving · 237 km", crossings: "+ car shuttle train 35 min" });
    expect(legText(plain, "car")).toBe("3 h 33 driving · 296 km");
    expect(legText(plain, "bicycle")).toBe("3 h 33 riding · 296 km");
  });

  it("says door to door, never driving, while the crossings are unknown; and when there is no route", () => {
    expect(legText(unknown, "car")).toBe("3 h 33 door to door · 296 km");
    expect(legText(unrouted, "car")).toBe("no route known");
  });

  it("names several crossings in short", () => {
    const ferry = { kind: "ferry" as const, name: "Corran Ferry", distanceKm: 0.4, durationMinutes: 5 };
    const sound = { kind: "ferry" as const, name: "Lochaline - Fishnish", distanceKm: 8, durationMinutes: 20 };
    expect(crossingsInShort([ferry])).toBe("ferry 5 min");
    expect(crossingsInShort([ferry, sound])).toBe("2 ferries 25 min");
    expect(crossingsInShort([ferry, tunnel.crossings![0]!])).toBe("2 crossings 40 min");
    expect(crossingsInShort([])).toBe("");
  });

  it("splits a leg into driving, each crossing and door to door, with parts that add up", () => {
    expect(legParts(tunnel)).toEqual({
      state: "split",
      driving: { time: "2 h 58", distance: "237 km" },
      crossings: [{ label: "Car shuttle train", name: "Le Shuttle", time: "35 min", distance: "59 km" }],
      total: { time: "3 h 33", distance: "296 km" },
    });
    expect(legParts(unknown)).toEqual({ state: "unknown", total: { time: "3 h 33", distance: "296 km" } });
    expect(legParts(unrouted)).toEqual({ state: "unrouted" });
  });

  it("rounds parts together so they add up to the rounded total", () => {
    expect(wholeKmParts([237.4, 58.4])).toEqual([237, 59]);
    expect(wholeKmParts([10.5, 10.5])).toEqual([10, 11]);
    expect(wholeKmParts([10.6, 10.5])).toEqual([11, 10]);
    expect(wholeKmParts([0.3, 100])).toEqual([0, 100]);
  });

  it("keeps each duration in the limit sentence on one line", () => {
    expect(legLimit(tunnel, 3, "car")?.text).toContain("this leg's 2\u00a0h\u00a058 is");
  });

  it("measures the leg against the limit on driving", () => {
    // Durations hold no-break spaces (tested above); plain spaces here keep the sentences readable.
    const legLimit = (...args: Parameters<typeof limitOf>) => {
      const result = limitOf(...args);
      return result && { ...result, text: result.text.replace(/\u00a0/g, " ") };
    };
    expect(legLimit(tunnel, 3, "car")).toEqual({
      over: false,
      text: "The limit is 3 h of driving per leg; this leg's 2 h 58 is within it. The crossing does not count.",
    });
    expect(legLimit(tunnel, 2.5, "car")).toMatchObject({ over: true, text: expect.stringContaining("is over it by 28 min.") });
    expect(legLimit(unknown, 3, "car")).toEqual({
      over: true,
      text: "The limit is 3 h of driving per leg. Which part of this leg is a crossing is not known, so the whole 3 h 33 counts: over it by 33 min.",
    });
    expect(legLimit(tunnel, null, "car")?.text).toBe("The brief sets no limit on driving per leg.");
    expect(legLimit(unrouted, 3, "car")).toBeNull();
  });
});

describe("the words for a route's totals", () => {
  it("is one driving row when there are no crossings", () => {
    expect(routeTotals(itinerary().summary, "car")).toEqual({
      rows: [{ label: "Driving", figures: "14 h 30 · 1,090 km" }],
      note: null,
      longest: "Longest drive: Bath to Antwerp, 7 h",
    });
  });

  it("puts crossings on their own row, with door to door under them", () => {
    const summary = {
      ...itinerary().summary,
      totalDrivingDistanceKm: 1032,
      totalDrivingMinutes: 835,
      totalCrossingDistanceKm: 58.4,
      totalCrossingMinutes: 35,
      crossingsCount: 1,
    };
    expect(routeTotals(summary, "car").rows).toEqual([
      { label: "Driving", figures: "13 h 55 · 1,032 km" },
      { label: "1 crossing", figures: "35 min · 58 km" },
      { label: "Door to door", figures: "14 h 30 · 1,090 km", quiet: true },
    ]);
  });

  it("says only door to door while some crossings are unknown, and why", () => {
    const summary = {
      ...itinerary().summary,
      totalDrivingDistanceKm: null,
      totalDrivingMinutes: null,
      totalCrossingDistanceKm: null,
      totalCrossingMinutes: null,
      crossingsCount: null,
      longestLeg: { index: 2, durationMinutes: 420, drivingMinutes: null },
      // The same day as the server gives it since decision 58: its crossings unknown, so no driving figure.
      longestDrive: { ...itinerary().summary.longestDrive!, drivingMinutes: null, crossingMinutes: null, crossingsKnown: false },
    };
    const totals = routeTotals(summary, "car");
    expect(totals.rows).toEqual([{ label: "Door to door", figures: "14 h 30 · 1,090 km" }]);
    expect(totals.note).toContain("did not say which part is a ferry or car shuttle train");
    expect(totals.longest).toBe("Longest leg: Bath to Antwerp, 7 h door to door");
  });
});

describe("the words for a chosen connection", () => {
  const ferry = ferryItinerary();
  const ferryLeg = ferry.summary.legs[1]!;
  const plainSpaces = (r: { text: string } | null) => r?.text.replace(/\u00a0/g, " ");

  it("names each mode in plain words", () => {
    const modes: ConnectionMode[] = ["ferry", "car_train", "flight", "train", "coach"];
    expect(modes.map(connectionModeLabel)).toEqual(["Ferry", "Car shuttle train", "Flight", "Train", "Coach"]);
  });

  it("marks the duration as entered, and says when there is none yet", () => {
    expect(enteredDuration(975)).toBe("16 h 15, as entered");
    expect(enteredDuration(null)).toBe("duration not known yet");
    expect(nightsOnBoardText(1)).toBe("1 night on board");
    expect(nightsOnBoardText(0)).toBe("");
    expect(straightLineKm(487.3)).toBe("about 487 km in a straight line");
  });

  it("never calls a connection's leg driving", () => {
    expect(legText(ferryLeg, "car")).toBe("Ferry · 16 h 15, as entered · 1 night on board");
    expect(legLimit(ferryLeg, 4, "car", ferry.summary.drivingDays)).toEqual({
      over: false,
      text: "A connection is not driving, so it does not count towards the limit; the night on board ends the travel day before it.",
    });
  });

  it("counts the nights on board in the nights", () => {
    expect(nightsWithBoard(21, 2)).toBe("21 nights, 2 of them on board");
    expect(nightsWithBoard(12, 0)).toBe("12 nights");
  });

  it("puts connections on their own row of the totals, apart from driving and crossings", () => {
    expect(routeTotals(ferry.summary, "car")).toEqual({
      rows: [
        { label: "Driving", figures: "16 h 22 · 1,342 km" },
        { label: "1 crossing", figures: "35 min · 50 km" },
        { label: "1 connection", figures: "16 h 15 · about 487 km" },
        { label: "Door to door", figures: "33 h 07 · about 1,879 km", quiet: true },
      ],
      note: null,
      longest: "Longest driving day: Edinburgh to Antwerp, 11 h 05",
    });
  });

  it("says the longest driving day over several legs, and as before without connections", () => {
    const day = { ...ferry.summary.drivingDays[1]!, legIndexes: [2, 3, 4], roadLegIndexes: [2, 4], drivingMinutes: 194, measuredMinutes: 194 };
    expect(longestDriveText({ longestDrive: day, connectionsCount: 1 }, "car")).toBe(
      "Longest driving day: IJmuiden ferry terminal to Newcastle upon Tyne, 3 h 14 over 2 legs",
    );
    expect(longestDriveText(itinerary().summary, "car")).toBe("Longest drive: Bath to Antwerp, 7 h");
  });

  it("measures a travel day of several legs against the limit as one", () => {
    const day = {
      legIndexes: [3, 4, 5],
      roadLegIndexes: [3, 5],
      fromName: "Oban",
      toName: "Tobermory",
      drivingMinutes: 270,
      measuredMinutes: 270,
      durationMinutes: 320,
      crossingMinutes: 0,
      connectionMinutes: 50,
      crossingsKnown: true,
    };
    const result = dayLimit(day, 4, "car");
    expect(result.over).toBe(true);
    expect(plainSpaces(result)).toBe(
      "Oban to Tobermory is one travel day (legs 4 and 6): 4 h 30 of driving together. The limit is 4 h of driving per day: over it by 30 min. The connection in between does not count.",
    );
    // A road leg of that day is measured with the whole day, not on its own.
    const toPort = roadLeg({ index: 3, fromStopId: "s3", toStopId: null, fromName: "Oban", toName: "Oban ferry port", distanceKm: 5, durationMinutes: 10, crossings: [], drivingDistanceKm: 5, drivingMinutes: 10, geometry: null });
    expect(plainSpaces(legLimit(toPort, 4, "car", [day]))).toBe(plainSpaces(result));
    expect(legNumbers([7, 9])).toBe("legs 8 and 10");
  });
});
