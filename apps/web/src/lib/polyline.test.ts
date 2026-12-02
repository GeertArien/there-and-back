import { describe, expect, it } from "vitest";
import { decodePolyline } from "./polyline";

describe("decodePolyline", () => {
  it("decodes Google's documented example (precision 5)", () => {
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });

  it("decodes an empty string to no points", () => {
    expect(decodePolyline("")).toEqual([]);
  });

  it("keeps the points before a string that is cut short or has a bad character", () => {
    expect(decodePolyline("_p~iF~ps|U_ulL")).toEqual([[38.5, -120.2]]);
    expect(decodePolyline("_p~iF~ps|U \u0001")).toEqual([[38.5, -120.2]]);
  });

  it("takes another precision when asked (polyline6)", () => {
    expect(decodePolyline("_izlhA~rlgdF", 6)).toEqual([[38.5, -120.2]]);
  });
});
