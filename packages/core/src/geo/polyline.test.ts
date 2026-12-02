import { describe, expect, it } from "vitest";
import { round5 } from "./math.js";
import { decodePolyline, encodePolyline } from "./polyline.js";

describe("polyline", () => {
  // The worked example from Google's format documentation.
  const points = [
    { lat: 38.5, lon: -120.2 },
    { lat: 40.7, lon: -120.95 },
    { lat: 43.252, lon: -126.453 },
  ];
  const encoded = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

  it("encodes and decodes the documented example", () => {
    expect(encodePolyline(points)).toBe(encoded);
    expect(decodePolyline(encoded)).toEqual(points);
  });

  it("round-trips 5-decimal coordinates", () => {
    const line = [
      { lat: 51.22111, lon: 4.39971 },
      { lat: -33.86882, lon: 151.20929 },
      { lat: 0, lon: 0 },
    ];
    expect(decodePolyline(encodePolyline(line))).toEqual(line);
  });

  it("rejects a truncated string", () => {
    expect(() => decodePolyline("_p~iF~ps|U_")).toThrow(/Truncated/);
  });
});

describe("round5", () => {
  it("rounds to 5 decimals and never returns -0", () => {
    expect(round5(51.2211097)).toBe(51.22111);
    expect(round5(-1.0815361)).toBe(-1.08154);
    expect(Object.is(round5(-0.000001), 0)).toBe(true);
  });
});
