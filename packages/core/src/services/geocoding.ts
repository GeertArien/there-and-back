import type { Geocoder, Place } from "../geo/types.js";
import { ToolError } from "../tools/types.js";

/** Coordinates are stored rounded to 5 decimals (about a metre). */
export function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

/**
 * A place name the geocoder does not know, said for a person (the first
 * sentence; the web app shows the same one next to the field) and then for
 * a model or an MCP client, which can look the place up itself.
 */
export function placeNotFoundMessage(name: string): string {
  return (
    `Could not find "${name}": try another spelling or a nearby town, or add the country. ` +
    "To pick a match yourself, call find_place with the name and pass the chosen place's lat and lon."
  );
}

/** A place as a caller gives it: a name, and coordinates or a hint to find them. */
export interface PlaceInput {
  name: string;
  lat?: number;
  lon?: number;
  /** ISO 3166-1 alpha-2 hint for the geocoder, e.g. "GB". */
  country?: string;
}

export interface ResolvedPlace {
  name: string;
  lat: number;
  lon: number;
  /**
   * From the lookup by name, when it said (decision 56): a new place starts
   * with them. Absent for coordinates given by the caller; the background
   * fill looks those up.
   */
  region?: string;
  /** The country's name in English. */
  country?: string;
}

/** Looking places up in the world (the geocoder), and turning a name into coordinates. */
export class GeocodingService {
  constructor(private readonly geocoder: Geocoder | null) {}

  async find(query: string, options: { country?: string; limit?: number } = {}): Promise<Place[]> {
    return this.requireGeocoder().search(query, {
      limit: options.limit ?? 5,
      ...(options.country ? { country: options.country } : {}),
    });
  }

  /**
   * The given coordinates (rounded), or the best geocoder match for the name.
   * The name stays as the caller wrote it: it is what the people call the
   * place, the geocoder's label is not.
   */
  async resolve(input: PlaceInput): Promise<ResolvedPlace> {
    const name = input.name.trim();
    if ((input.lat === undefined) !== (input.lon === undefined)) {
      throw new ToolError("invalid_input", `Give both lat and lon for "${name}", or neither to look the place up by name.`);
    }
    if (input.lat !== undefined && input.lon !== undefined) {
      return { name, lat: roundCoord(input.lat), lon: roundCoord(input.lon) };
    }
    const [best] = await this.find(name, { limit: 1, ...(input.country ? { country: input.country } : {}) });
    if (!best) throw new ToolError("invalid_input", placeNotFoundMessage(name), { place: name });
    return {
      name,
      lat: roundCoord(best.lat),
      lon: roundCoord(best.lon),
      ...(best.region !== undefined || best.countryName !== undefined
        ? { region: best.region ?? "", country: best.countryName ?? "" }
        : {}),
    };
  }

  private requireGeocoder(): Geocoder {
    if (!this.geocoder) {
      throw new ToolError(
        "unavailable",
        "No geocoding service is configured, so places cannot be looked up by name. Pass lat and lon instead.",
      );
    }
    return this.geocoder;
  }
}
