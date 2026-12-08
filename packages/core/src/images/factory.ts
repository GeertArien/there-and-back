import { DEFAULT_TIMEOUT_MS, type FetchLike } from "../geo/http.js";
import { FixtureImages } from "./fixture.js";
import type { PlaceImageProvider } from "./types.js";
import { WikimediaImages } from "./wikimedia.js";

// Builds the picture provider from env (decision 56), the way createGeo
// builds the geo providers: a wrong value fails at start-up with a message
// naming the variable; no provider is not an error, places then simply
// have no pictures.

export interface ImagesDeps {
  /**
   * Which geocoder createGeo chose ("nominatim", "openrouteservice",
   * "fixture"), or null: without IMAGES_PROVIDER the pictures follow it.
   */
  geocoderId: string | null;
  /** The running build, for the User-Agent, e.g. a tag or short commit. Default "dev". */
  appVersion?: string;
  /** Defaults to the global fetch. Tests pass a fake. */
  fetch?: FetchLike;
}

export interface Images {
  provider: PlaceImageProvider | null;
  /** One line for the start-up log: the provider and its host. */
  describe(): string;
}

const IMAGES_PROVIDERS = ["wikimedia", "fixture", "none"] as const;
type ImagesProviderName = (typeof IMAGES_PROVIDERS)[number];

/** Where the app comes from; Wikimedia asks for a way to reach the operator of a client. */
export const APP_URL_FOR_USER_AGENT = "https://github.com/GeertArien/there-and-back";

export function imagesUserAgent(appVersion = "dev"): string {
  return `there-and-back/${appVersion} (self-hosted holiday planner; ${APP_URL_FOR_USER_AGENT})`;
}

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

/**
 * Without IMAGES_PROVIDER the pictures follow the geocoder: an installation
 * that already looks places up in a public service (Nominatim,
 * openrouteservice) gets Wikimedia, the fixture geocoder gets the fixture
 * pictures, and no geocoder gets none. So tests and CI never reach out, and
 * nobody's place names go somewhere new unless places are already looked up
 * online.
 */
function defaultProvider(geocoderId: string | null): ImagesProviderName {
  if (geocoderId === "nominatim" || geocoderId === "openrouteservice") return "wikimedia";
  if (geocoderId === "fixture") return "fixture";
  return "none";
}

export function createImages(env: NodeJS.ProcessEnv, deps: ImagesDeps): Images {
  const raw = read(env, "IMAGES_PROVIDER")?.toLowerCase();
  if (raw !== undefined && !(IMAGES_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`IMAGES_PROVIDER="${env.IMAGES_PROVIDER}" is not a known provider; use one of: ${IMAGES_PROVIDERS.join(", ")}.`);
  }
  const name = (raw as ImagesProviderName | undefined) ?? defaultProvider(deps.geocoderId);
  const timeoutRaw = read(env, "IMAGES_TIMEOUT_MS");
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (timeoutRaw !== undefined) {
    const n = Number(timeoutRaw);
    if (!Number.isInteger(n) || n < 1) throw new Error(`IMAGES_TIMEOUT_MS must be a whole number of at least 1, got "${timeoutRaw}".`);
    timeoutMs = n;
  }
  const how = raw === undefined ? " (default, following the geocoder)" : "";

  switch (name) {
    case "wikimedia":
      return {
        provider: new WikimediaImages({
          userAgent: imagesUserAgent(deps.appVersion),
          timeoutMs,
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        }),
        describe: () => `images: wikimedia (en.wikipedia.org, commons.wikimedia.org)${how}`,
      };
    case "fixture":
      return { provider: new FixtureImages(), describe: () => `images: fixture${how}` };
    case "none":
      return { provider: null, describe: () => `images: none${how || " (IMAGES_PROVIDER=none)"}` };
  }
}
