import { describe, expect, it } from "vitest";
import { distanceKm, duration, hours, momentText, nights, parsePlainDate, shortDate, shortRange } from "./format";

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

  it("says when a comment was written: the time today, the day and time this year, the year otherwise", () => {
    const now = new Date(2026, 11, 7, 18, 0);
    const opts = { locale: "en-GB", now };
    expect(momentText(new Date(2026, 11, 7, 9, 5).toISOString(), opts)).toBe("today 09:05");
    expect(momentText(new Date(2026, 10, 30, 21, 40).toISOString(), opts)).toBe("30 Nov, 21:40");
    expect(momentText(new Date(2025, 6, 3, 8, 0).toISOString(), opts)).toBe("3 Jul 2025");
    expect(momentText("not a date", opts)).toBe("");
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
