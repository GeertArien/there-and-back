// The geo contracts from docs/decisions.md ("Geo contracts"). Providers
// (openrouteservice, OSRM, Nominatim, fixture) implement these; the rest of
// core only sees the interfaces, so tests never need the network.

export interface LatLon { lat: number; lon: number }
export type RouteProfile = "driving" | "cycling";
export interface Place {
  name: string;
  label: string;
  lat: number;
  lon: number;
  /** ISO 3166-1 alpha-2, upper case, e.g. "GB". */
  country?: string;
  /**
   * The first-level area people travel by, in English: for the UK England,
   * Scotland, Wales or Northern Ireland; elsewhere the state, province or
   * region. Absent when the provider does not say (decision 55).
   */
  region?: string;
  /** The country's name in English, e.g. "United Kingdom". */
  countryName?: string;
}
export interface Geocoder {
  readonly id: string;
  /** Best matches first; an empty array when nothing matches. */
  search(query: string, options?: { limit?: number; country?: string }): Promise<Place[]>;
  /**
   * What is at these coordinates, at about town level; null when nothing is
   * (the open sea). Used for a place's region and country. Throws
   * GeoUnavailableError on failure.
   */
  reverse(lat: number, lon: number): Promise<Place | null>;
}
/**
 * A part of a leg that is not driving (or riding): a car ferry, or a car
 * shuttle train such as the Channel Tunnel's. Its figures are included in the
 * leg's totals.
 */
export interface Crossing {
  kind: "ferry" | "train";
  distanceMeters: number;
  durationSeconds: number;
  /** The provider's name for it, e.g. "Le Shuttle"; absent when it has none. */
  name?: string;
}
export interface RouteResult {
  /** The whole leg, door to door, crossings included. */
  distanceMeters: number;
  durationSeconds: number;
  /** Encoded polyline, precision 5; null when the provider gives none. */
  geometry: string | null;
  /** In route order. [] = all driving; null = the provider could not tell. */
  crossings: Crossing[] | null;
}
export interface RoutingProvider {
  readonly id: string;
  /** null = the provider answered that no route exists. Throws on failure. */
  route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null>;
}
/** Legs between consecutive points, from the cache or the provider. */
export interface LegService {
  legs(points: LatLon[], profile: RouteProfile): Promise<(RouteResult | null)[]>;
}
/** No provider configured, or the provider cannot be reached. */
export class GeoUnavailableError extends Error {}
