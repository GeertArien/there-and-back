import { greatCircleMeters } from "../geo/math.js";
import { GeoUnavailableError, type Geocoder, type Place } from "../geo/types.js";

const UK = "United Kingdom";

/** A handful of real places, enough for most tests. Two ambiguous names on purpose. */
export const SAMPLE_PLACES: Place[] = [
  { name: "Ghent", label: "Ghent, East Flanders, Belgium", lat: 51.05434, lon: 3.71742, country: "BE", region: "East Flanders", countryName: "Belgium" },
  { name: "Dover", label: "Dover, Kent, England", lat: 51.12598, lon: 1.31257, country: "GB", region: "England", countryName: UK },
  { name: "London", label: "London, England", lat: 51.50735, lon: -0.12776, country: "GB", region: "England", countryName: UK },
  { name: "Bath", label: "Bath, Somerset, England", lat: 51.38106, lon: -2.35901, country: "GB", region: "England", countryName: UK },
  { name: "York", label: "York, North Yorkshire, England", lat: 53.95996, lon: -1.08729, country: "GB", region: "England", countryName: UK },
  { name: "Edinburgh", label: "Edinburgh, Scotland", lat: 55.95325, lon: -3.18827, country: "GB", region: "Scotland", countryName: UK },
  { name: "Inverness", label: "Inverness, Highland, Scotland", lat: 57.47779, lon: -4.22468, country: "GB", region: "Scotland", countryName: UK },
  { name: "St Ives", label: "St Ives, Cornwall, England", lat: 50.21106, lon: -5.48054, country: "GB", region: "England", countryName: UK },
  { name: "St Ives", label: "St Ives, Cambridgeshire, England", lat: 52.33333, lon: -0.07507, country: "GB", region: "England", countryName: UK },
  { name: "Newport", label: "Newport, Wales", lat: 51.58774, lon: -2.99835, country: "GB", region: "Wales", countryName: UK },
  { name: "Newport", label: "Newport, Rhode Island, United States", lat: 41.49008, lon: -71.31283, country: "US", region: "Rhode Island", countryName: "United States" },
];

/**
 * A table-based Geocoder for tests: a place matches when its name or label
 * contains the query (case-insensitive), in table order. A reverse lookup
 * answers the nearest place in the table within 50 km.
 */
export class FakeGeocoder implements Geocoder {
  readonly id = "fake";
  /** Every query, for tests that check whether a lookup happened. */
  readonly queries: string[] = [];
  /** Every reverse lookup, as "lat,lon". */
  readonly reverses: string[] = [];
  /** When true, `search` and `reverse` throw GeoUnavailableError. */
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
      .slice(0, options.limit ?? 5)
      .map((p) => ({ ...p }));
  }

  async reverse(lat: number, lon: number): Promise<Place | null> {
    this.reverses.push(`${lat},${lon}`);
    if (this.unavailable) throw new GeoUnavailableError("The fake geocoder is switched off.");
    const nearest = this.places
      .map((p) => ({ p, m: greatCircleMeters(p, { lat, lon }) }))
      .filter((x) => x.m <= 50_000)
      .sort((a, b) => a.m - b.m)[0];
    return nearest ? { ...nearest.p } : null;
  }
}
