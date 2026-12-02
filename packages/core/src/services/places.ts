import type { Geocoder, Place } from "../geo/types.js";
import { ToolError } from "../tools/types.js";

/** Coordinates are stored rounded to 5 decimals (about a metre). */
export function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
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
}

/** Looking places up, and turning a named place into coordinates. */
export class PlaceService {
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
    if (!best) {
      throw new ToolError(
        "invalid_input",
        `Could not find a place called "${name}". Use find_place to search for it, then pass its lat and lon.`,
        { place: name },
      );
    }
    return { name, lat: roundCoord(best.lat), lon: roundCoord(best.lon) };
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
