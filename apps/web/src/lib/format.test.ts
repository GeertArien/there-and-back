import { describe, expect, it } from "vitest";
import { crossingsNote, distanceKm, duration, hours, nights, parsePlainDate, shortDate, shortRange } from "./format";

describe("formatting", () => {
  it("pluralises nights", () => {
    expect(nights(1)).toBe("1 night");
    expect(nights(0)).toBe("0 nights");
    expect(nights(21)).toBe("21 nights");
  });

  it("rounds distances to whole kilometres", () => {
    expect(distanceKm(250.4)).toBe("250 km");
    expect(distanceKm(1240.6)).toBe("1,241 km");
    expect(distanceKm(null)).toBe("–");
  });

  it('writes durations as "3 h 40"', () => {
    expect(duration(220)).toBe("3 h 40");
    expect(duration(185)).toBe("3 h 05");
    expect(duration(180)).toBe("3 h");
    expect(duration(45)).toBe("45 min");
    expect(duration(59.6)).toBe("1 h");
    expect(duration(null)).toBe("–");
    expect(hours(3.5)).toBe("3 h 30");
  });

  it("says crossings apart from the driving, and nothing when there are none", () => {
    expect(crossingsNote(90, 2)).toBe("plus 1 h 30 on 2 crossings");
    expect(crossingsNote(35, 1)).toBe("plus 35 min on 1 crossing");
    expect(crossingsNote(0, 0)).toBe("");
    expect(crossingsNote(null, null)).toBe("");
  });

  it("shows plain dates as short dates on the same day in every time zone", () => {
    expect(shortDate("2027-07-03", { locale: "en-GB" })).toBe("Sat 3 Jul");
    expect(shortDate("2027-07-03", { locale: "en-GB", year: true })).toBe("Sat, 3 Jul 2027");
    expect(shortDate("not a date")).toBe("not a date");
  });

  it("shows a stay as a short range where a row has little room", () => {
    // Intl decides the spacing around the dash (thin spaces in newer ICU versions).
    expect(shortRange("2027-07-03", "2027-07-05", "en-GB")).toMatch(/^3\s?–\s?5 Jul$/);
    expect(shortRange("2027-07-30", "2027-08-02", "en-GB")).toMatch(/^30 Jul\s–\s2 Aug$/);
  });

  it("reads only real plain dates", () => {
    expect(parsePlainDate("2027-02-29")).toBeNull();
    expect(parsePlainDate("2028-02-29")?.toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });
});
