import { GeoUnavailableError, type Geocoder, type Place } from "../geo/types.js";

/** A handful of real places, enough for most tests. Two ambiguous names on purpose. */
export const SAMPLE_PLACES: Place[] = [
  { name: "Ghent", label: "Ghent, East Flanders, Belgium", lat: 51.05434, lon: 3.71742, country: "BE" },
  { name: "Dover", label: "Dover, Kent, England", lat: 51.12598, lon: 1.31257, country: "GB" },
  { name: "London", label: "London, England", lat: 51.50735, lon: -0.12776, country: "GB" },
  { name: "Bath", label: "Bath, Somerset, England", lat: 51.38106, lon: -2.35901, country: "GB" },
  { name: "York", label: "York, North Yorkshire, England", lat: 53.95996, lon: -1.08729, country: "GB" },
  { name: "Edinburgh", label: "Edinburgh, Scotland", lat: 55.95325, lon: -3.18827, country: "GB" },
  { name: "Inverness", label: "Inverness, Highland, Scotland", lat: 57.47779, lon: -4.22468, country: "GB" },
  { name: "St Ives", label: "St Ives, Cornwall, England", lat: 50.21106, lon: -5.48054, country: "GB" },
  { name: "St Ives", label: "St Ives, Cambridgeshire, England", lat: 52.33333, lon: -0.07507, country: "GB" },
  { name: "Newport", label: "Newport, Wales", lat: 51.58774, lon: -2.99835, country: "GB" },
  { name: "Newport", label: "Newport, Rhode Island, United States", lat: 41.49008, lon: -71.31283, country: "US" },
];

/**
 * A table-based Geocoder for tests: a place matches when its name or label
 * contains the query (case-insensitive), in table order.
 */
export class FakeGeocoder implements Geocoder {
  readonly id = "fake";
  /** Every query, for tests that check whether a lookup happened. */
  readonly queries: string[] = [];
  /** When true, `search` throws GeoUnavailableError. */
  unavailable = false;

  constructor(private readonly places: Place[] = SAMPLE_PLACES) {}

  async search(query: string, options: { limit?: number; country?: string } = {}): Promise<Place[]> {
    this.queries.push(query);
    if (this.unavailable) throw new GeoUnavailableError("The fake geocoder is switched off.");
    const q = query.trim().toLowerCase();
    const country = options.country?.toUpperCase();
    return this.places
      .filter((p) => p.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q))
      .filter((p) => !country || p.country === country)
      .slice(0, options.limit ?? 5);
  }
}
