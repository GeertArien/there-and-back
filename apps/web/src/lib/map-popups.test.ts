import { describe, expect, it } from "vitest";
import { shortRange } from "./format";
import { connectionPopup, legPopup, markerLabel, originPopup, stopPopup, withPopups } from "./map-popups";
import { routeShape } from "./route-shape";
import { connection, ferryItinerary, itinerary } from "./testing/fixtures";
import { legText } from "./travel";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };

describe("the itinerary map's popups", () => {
  it("a stop: its number and name, nights and dates, and a link to its page", () => {
    const bath = itinerary().stops[1]!;
    expect(stopPopup(bath, 2, "/stops/s2")).toEqual({
      title: "2. Bath",
      detail: [`3 nights · ${shortRange("2027-07-05", "2027-07-08")}`],
      link: { href: "/stops/s2", label: "Open stop" },
    });
    expect(stopPopup({ ...bath, arrivalDate: null, departureDate: null }, 2, "/s").detail).toEqual(["3 nights"]);
  });

  it("a leg: from → to with the travel time in the app's words, and a link to its page", () => {
    const leg = itinerary().summary.legs[0]!;
    expect(legPopup(leg, "car", "/legs/0")).toEqual({
      title: "Antwerp → Canterbury",
      detail: ["3 h 20 driving · 250 km"],
      link: { href: "/legs/0", label: "Open leg" },
    });
    const shuttle = { ...leg, durationMinutes: 235, crossings: [{ kind: "train" as const, name: "Le Shuttle", distanceKm: 58.5, durationMinutes: 35 }], drivingMinutes: 200 };
    // The same words as the leg lines (lib/travel.ts), the crossing after the driving.
    expect(legPopup(shuttle, "car", "/legs/0").detail).toEqual([legText(shuttle, "car")]);
    expect(legPopup(shuttle, "car", "/legs/0").detail[0]).toMatch(/driving · \d+ km \+ car shuttle train 35 min$/);
    expect(legPopup(leg, "bicycle", "/legs/0").detail[0]).toContain("riding");
  });

  it("the origin has nothing to open", () => {
    expect(originPopup("Antwerp")).toEqual({ title: "Antwerp", detail: ["Where the route starts and ends"] });
  });

  it("puts them on the shape: every stop, the origin and every leg", () => {
    const it0 = itinerary();
    const shape = withPopups(routeShape(it0, antwerp), it0, {
      mode: "car",
      stopHref: (id) => `/stops/${id}`,
      legHref: (i) => `/legs/${i}`,
    });
    expect(shape.markers.map((m) => m.popup?.title)).toEqual(["Antwerp", "1. Canterbury", "2. Bath"]);
    expect(shape.lines.map((l) => l.popup?.link?.href)).toEqual(["/legs/0", "/legs/1", "/legs/2"]);
  });

  it("a stop with a cover picture shows its small version, with who made it", () => {
    const bath = itinerary().stops[1]!;
    const image = { url: "https://x/l.jpg", thumbUrl: "https://x/t.jpg", width: 1280, height: 853, credit: "Ann", license: "CC BY 4.0", sourcePageUrl: "https://x/p" };
    expect(stopPopup({ ...bath, image }, 2, "/s").image).toEqual({ src: "https://x/t.jpg", credit: "Ann, CC BY 4.0" });
    expect(stopPopup(bath, 2, "/s").image).toBeUndefined();
  });

  it("names markers for screen readers", () => {
    expect(markerLabel({ kind: "stop", name: "Bath", number: 2 }, 7, "3 nights")).toBe("Stop 2 of 7: Bath, 3 nights");
    expect(markerLabel({ kind: "origin", name: "Antwerp", number: null }, 7)).toBe("Antwerp, start and end of the route");
    expect(markerLabel({ kind: "place", name: "Rye", number: null }, 0)).toBe("Rye");
  });
});

describe("a chosen connection's popups", () => {
  it("the line: mode and name, from → to, entered duration and nights on board, and Open leg", () => {
    expect(connectionPopup(connection("c1"), "/legs/1")).toEqual({
      title: "Ferry: DFDS IJmuiden – Newcastle",
      detail: ["IJmuiden ferry terminal → North Shields ferry terminal", "16 h 15, as entered · 1 night on board"],
      link: { href: "/legs/1", label: "Open leg" },
    });
    // A daytime connection without a duration yet.
    expect(connectionPopup(connection("c2", { durationMinutes: null, nightsOnBoard: 0 }), "/legs/3").detail[1]).toBe("duration not known yet");
  });

  it("on the itinerary's map: the connection's line and its ports get theirs, the roads keep the leg popup", () => {
    const it = ferryItinerary();
    const shape = withPopups(routeShape(it, antwerp), it, { mode: "car", stopHref: (id) => `/stops/${id}`, legHref: (i) => `/legs/${i}` });
    const line = shape.lines.find((l) => l.kind === "connection")!;
    expect(line.popup?.title).toBe("Ferry: DFDS IJmuiden – Newcastle");
    expect(line.popup?.link?.href).toBe("/legs/1");
    expect(shape.lines[0]!.popup?.title).toBe("Antwerp → IJmuiden ferry terminal");
    const port = shape.markers.find((m) => m.key === "c1:to")!;
    expect(port.popup).toEqual({ title: "North Shields ferry terminal", detail: ['Arrival of the ferry "DFDS IJmuiden – Newcastle"'] });
    expect(markerLabel(port, 2)).toBe("North Shields ferry terminal");
  });
});
