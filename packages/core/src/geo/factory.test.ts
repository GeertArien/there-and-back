import { describe, expect, it } from "vitest";
import { createGeo, type GeoDeps } from "./factory.js";
import { InMemoryLegCacheRepository } from "./leg-cache.js";
import { fakeFetch, readSample } from "./test-helpers.js";
import { GeoUnavailableError } from "./types.js";

// The factory never touches the database until legs are asked for, so a
// stand-in client is enough here.
const deps = (extra: Partial<GeoDeps> = {}): GeoDeps => ({
  prisma: {} as GeoDeps["prisma"],
  legCache: new InMemoryLegCacheRepository(),
  ...extra,
});
const KEY = "secret-ors-key-123";

describe("createGeo", () => {
  it("configures nothing without env, and legs say which variable to set", async () => {
    const geo = createGeo({}, deps());
    expect(geo.routing).toBeNull();
    expect(geo.geocoder).toBeNull();
    const err = (await geo.legs.legs([{ lat: 51, lon: 4 }, { lat: 51, lon: 1 }], "driving").catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GeoUnavailableError);
    expect(err.message).toMatch(/ORS_API_KEY/);
    expect(err.message).toMatch(/ROUTING_PROVIDER=osrm with OSRM_BASE_URL/);
    expect(geo.describe()).toBe(
      "geo: routing=none (set ORS_API_KEY or ROUTING_PROVIDER), geocoding=none (set ORS_API_KEY or GEOCODING_PROVIDER)",
    );
  });

  it("defaults both to openrouteservice when ORS_API_KEY is set, and never prints the key", () => {
    const geo = createGeo({ ORS_API_KEY: KEY }, deps());
    expect(geo.routing?.id).toBe("openrouteservice");
    expect(geo.geocoder?.id).toBe("openrouteservice");
    expect(geo.describe()).toBe(
      "geo: routing=openrouteservice (api.openrouteservice.org), geocoding=openrouteservice (api.openrouteservice.org)",
    );
    expect(geo.describe()).not.toContain(KEY);
  });

  it("treats empty values as unset", () => {
    const geo = createGeo({ ORS_API_KEY: "", ROUTING_PROVIDER: " ", GEOCODING_PROVIDER: "" }, deps());
    expect(geo.routing).toBeNull();
    expect(geo.geocoder).toBeNull();
  });

  it("selects OSRM and Nominatim, case-insensitively, and routes through the injected fetch", async () => {
    const fetch = fakeFetch([{ status: 200, text: readSample("osrm-route-york-edinburgh.json") }]);
    const geo = createGeo(
      {
        ROUTING_PROVIDER: "OSRM",
        OSRM_BASE_URL: "https://osrm.example.test/",
        GEOCODING_PROVIDER: "nominatim",
        NOMINATIM_USER_AGENT: "tab-test",
      },
      deps({ fetch }),
    );
    expect(geo.routing?.id).toBe("osrm");
    expect(geo.geocoder?.id).toBe("nominatim");
    expect(geo.describe()).toBe("geo: routing=osrm (osrm.example.test), geocoding=nominatim (nominatim.openstreetmap.org)");
    const [leg] = await geo.legs.legs([{ lat: 53.96566, lon: -1.07431 }, { lat: 55.95335, lon: -3.18837 }], "driving");
    expect(leg!.distanceMeters).toBeGreaterThan(300_000);
    expect(fetch.calls[0]!.url).toMatch(/^https:\/\/osrm\.example\.test\/route\/v1\/driving\//);
  });

  it("mixes providers: OSRM routing with openrouteservice geocoding", () => {
    const geo = createGeo(
      { ORS_API_KEY: KEY, ROUTING_PROVIDER: "osrm", OSRM_BASE_URL: "http://osrm:5000", ORS_BASE_URL: "https://ors.example.test/ors/" },
      deps(),
    );
    expect(geo.routing?.id).toBe("osrm");
    expect(geo.geocoder?.id).toBe("openrouteservice");
    expect(geo.describe()).toContain("geocoding=openrouteservice (ors.example.test)");
  });

  it("can switch a provider off with none", () => {
    const geo = createGeo({ ORS_API_KEY: KEY, ROUTING_PROVIDER: "none" }, deps());
    expect(geo.routing).toBeNull();
    expect(geo.geocoder?.id).toBe("openrouteservice");
  });

  it("uses the shipped fixture for both when asked", async () => {
    const geo = createGeo({ ROUTING_PROVIDER: "fixture", GEOCODING_PROVIDER: "fixture" }, deps());
    expect(geo.routing?.id).toBe("fixture");
    const [antwerp] = await geo.geocoder!.search("Antwerp");
    const [canterbury] = await geo.geocoder!.search("Canterbury");
    const [leg] = await geo.legs.legs([antwerp!, canterbury!], "driving");
    expect(leg!.distanceMeters / 1000).toBeCloseTo(295.8, 0);
    expect(geo.describe()).toMatch(/^geo: routing=fixture \(.*uk\.json\), geocoding=fixture \(.*uk\.json\)$/);
  });

  it("fails fast on unknown provider names", () => {
    expect(() => createGeo({ ROUTING_PROVIDER: "google" }, deps())).toThrow(
      'ROUTING_PROVIDER="google" is not a known provider; use one of: openrouteservice, osrm, fixture, none.',
    );
    expect(() => createGeo({ GEOCODING_PROVIDER: "osrm" }, deps())).toThrow(
      /GEOCODING_PROVIDER="osrm" is not a known provider; use one of: openrouteservice, nominatim, fixture, none/,
    );
  });

  it("fails fast when a chosen provider lacks its settings", () => {
    expect(() => createGeo({ ROUTING_PROVIDER: "openrouteservice" }, deps())).toThrow(
      "ROUTING_PROVIDER=openrouteservice needs ORS_API_KEY.",
    );
    expect(() => createGeo({ GEOCODING_PROVIDER: "openrouteservice" }, deps())).toThrow(
      "GEOCODING_PROVIDER=openrouteservice needs ORS_API_KEY.",
    );
    expect(() => createGeo({ ROUTING_PROVIDER: "osrm" }, deps())).toThrow(/needs OSRM_BASE_URL/);
    expect(() => createGeo({ ROUTING_PROVIDER: "osrm", OSRM_BASE_URL: "osrm:5000" }, deps())).toThrow(
      /OSRM_BASE_URL must be an http\(s\) URL|OSRM_BASE_URL is not a valid URL/,
    );
    expect(() => createGeo({ ROUTING_PROVIDER: "fixture", GEO_FIXTURE_PATH: "/nope.json" }, deps())).toThrow(
      /Cannot read the geo fixture at \/nope.json/,
    );
    expect(() => createGeo({ ROUTING_PROVIDER: "fixture", GEO_CONCURRENCY: "0" }, deps())).toThrow(
      /GEO_CONCURRENCY must be a whole number/,
    );
    expect(() => createGeo({ GEO_TIMEOUT_MS: "soon" }, deps())).toThrow(/GEO_TIMEOUT_MS must be a whole number/);
  });
});
