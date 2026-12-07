import { describe, expect, it } from "vitest";
import { itinerary } from "./testing/fixtures";
import type { Violation } from "./types";
import { placeViolations, violationText } from "./violations";

const tooLong: Violation = {
  code: "leg_too_long",
  severity: "error",
  message: "The leg from Canterbury to Bath takes 250 minutes, over the 240-minute limit; add a stop in between.",
  legIndex: 1,
  stopId: "s2",
  details: { leg: { index: 1, fromName: "Canterbury", toName: "Bath" }, actualMinutes: 250, allowedMinutes: 240 },
};

describe("violations as plain sentences", () => {
  it("rewrites the known codes for people, without tool names", () => {
    expect(violationText(tooLong)).toBe("Canterbury to Bath takes 4 h 10 driving, longer than the 4 h limit on driving.");
    expect(violationText(tooLong, { mode: "bicycle" })).toBe("Canterbury to Bath takes 4 h 10 riding, longer than the 4 h limit on riding.");
    expect(
      violationText({ code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 21, actual: 19 } }),
    ).toBe("The stops add up to 19 nights, 2 nights short of the 21 in the brief.");
    expect(
      violationText({ code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 5, actual: 6 } }),
    ).toBe("The stops add up to 6 nights, 1 night more than the 5 in the brief.");
    expect(violationText({ code: "origin_missing", severity: "warning", message: "… update_brief." })).not.toContain("update_brief");
  });

  it("keeps a leg's crossings out of the driving time it reports", () => {
    const withFerry = { ...tooLong, details: { ...tooLong.details, actualMinutes: 310, allowedMinutes: 270, crossingMinutes: 90, crossingsKnown: true } };
    expect(violationText(withFerry)).toBe("Canterbury to Bath takes 5 h 10 driving (+ crossings 1 h 30), longer than the 4 h 30 limit on driving.");
    // With the itinerary's legs at hand, the crossing is named as on the leg's own line.
    const legs = itinerary().summary.legs.map((l) =>
      l.index === 1 ? { ...l, crossings: [{ kind: "ferry" as const, name: "Bristol Ferry", distanceKm: 20, durationMinutes: 90 }] } : l,
    );
    expect(violationText(withFerry, { legs })).toBe("Canterbury to Bath takes 5 h 10 driving (+ ferry 1 h 30), longer than the 4 h 30 limit on driving.");
    const unknown = { ...tooLong, details: { ...tooLong.details, crossingMinutes: null, crossingsKnown: false } };
    expect(violationText(unknown)).toBe("Canterbury to Bath takes 4 h 10 door to door, longer than the 4 h limit on driving.");
  });

  it("falls back to the server's message for a code it does not know", () => {
    expect(violationText({ code: "stay_unbooked", severity: "warning", message: "York has no stay yet." })).toBe("York has no stay yet.");
  });

  it("places each violation with its stop, with the drive home, or under the totals", () => {
    const home: Violation = { code: "leg_unroutable", severity: "error", message: "…", legIndex: 2, details: { leg: { fromName: "Bath", toName: "Antwerp" } } };
    const general: Violation = { code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 6, actual: 5 } };
    const placed = placeViolations(itinerary({ violations: [tooLong, home, general] }));
    expect(placed.byStop.get("s2")).toEqual([tooLong]);
    expect(placed.home).toEqual([home]);
    expect(placed.general).toEqual([general]);
  });
});
