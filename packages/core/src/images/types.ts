// Pictures of places (decision 55). Like routing and geocoding, the rest of
// core only sees these interfaces, so tests never need the network. Results
// are public data from the provider, cached by place name and coordinates;
// they are not trip data and never go through the change log.

/** What a provider is asked: a place of a trip, by name and where it is. */
export interface PlaceImageQuery {
  name: string;
  lat: number;
  lon: number;
  /** The country's name in English, when known; helps tell two towns apart. */
  country?: string;
}

/**
 * One picture. The browser loads `url` and `thumbUrl` straight from the
 * provider's servers, so every picture carries what an attribution line
 * needs: who made it, its licence and the page it comes from.
 */
export interface PlaceImage {
  /** A large version, about 1280 pixels wide (smaller originals as they are). */
  url: string;
  /** A small version for lists, about 330 pixels wide. */
  thumbUrl: string;
  /** Of `url`. */
  width: number;
  height: number;
  /** What the picture shows, in a few words (often the file's name). */
  title: string;
  /** Who made it, as plain text, e.g. "Diliff". */
  credit: string;
  /** The licence's short name, e.g. "CC BY-SA 4.0" or "Public domain". */
  license: string;
  /** Where the licence is described; null when the provider gives none. */
  licenseUrl: string | null;
  /** The picture's own page at the provider (description, full credit, licence). */
  sourcePageUrl: string;
}

export interface PlaceImageProvider {
  readonly id: string;
  /**
   * Bumped when the provider's query or filtering changes, so cached
   * answers from an older version are fetched again.
   */
  readonly version: number;
  /**
   * Up to MAX_PLACE_IMAGES pictures of the place, best first; [] when the
   * provider has none. Throws ImagesUnavailableError when it cannot be
   * reached; a "nothing found" is never an error.
   */
  find(query: PlaceImageQuery): Promise<PlaceImage[]>;
}

/** How many pictures a place gets at most. */
export const MAX_PLACE_IMAGES = 6;

/** The provider could not be reached or answered something unusable. */
export class ImagesUnavailableError extends Error {}
