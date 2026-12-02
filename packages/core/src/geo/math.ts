import type { LatLon } from "./types.js";

/** Coordinates are kept to 5 decimals (about a metre) everywhere in the app. */
export function round5(n: number): number {
  // `+ 0` turns -0 into 0 so keys built from the number stay stable.
  return Math.round(n * 1e5) / 1e5 + 0;
}

export function roundPoint(p: LatLon): LatLon {
  return { lat: round5(p.lat), lon: round5(p.lon) };
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle (haversine) distance in metres. */
export function greatCircleMeters(a: LatLon, b: LatLon): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
