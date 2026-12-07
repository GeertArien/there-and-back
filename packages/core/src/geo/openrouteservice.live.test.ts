import { describe, expect, it } from "vitest";
import { OpenRouteServiceGeocoder, OpenRouteServiceRouting } from "./openrouteservice.js";

// Opt-in check against the real openrouteservice API, skipped unless
// ORS_API_KEY is set. It confirms the parsers match the live answers, which
// the offline tests only take from the documentation:
//
//   NODE_USE_ENV_PROXY=1 ORS_API_KEY=... pnpm --filter @there-and-back/core exec vitest run openrouteservice.live
//
// (NODE_USE_ENV_PROXY=1 only where outbound HTTPS needs a proxy.)
const apiKey = process.env.ORS_API_KEY?.trim();
const baseUrl = process.env.ORS_BASE_URL?.trim() || undefined;

describe.skipIf(!apiKey)("openrouteservice live", () => {
  const options = { apiKey: apiKey ?? "", baseUrl, timeoutMs: 30_000 };

  it("routes York to Edinburgh by car", async () => {
    const result = await new OpenRouteServiceRouting(options).route(
      { lat: 53.95997, lon: -1.08137 },
      { lat: 55.95335, lon: -3.18837 },
      "driving",
    );
    expect(result).not.toBeNull();
    expect(result!.distanceMeters / 1000).toBeGreaterThan(280);
    expect(result!.distanceMeters / 1000).toBeLessThan(380);
    expect(result!.durationSeconds / 3600).toBeGreaterThan(3);
    expect(result!.durationSeconds / 3600).toBeLessThan(5.5);
    expect(result!.geometry).toMatch(/^\S+$/);
    // All driving: no crossings, and known to be none.
    expect(result!.crossings).toEqual([]);
  }, 60_000);

  it("reports the Solent ferry on Portsmouth to Ryde (Isle of Wight)", async () => {
    const result = await new OpenRouteServiceRouting(options).route(
      { lat: 50.7989, lon: -1.0912 },
      { lat: 50.7299, lon: -1.1614 },
      "driving",
    );
    expect(result).not.toBeNull();
    expect(result!.crossings).not.toBeNull();
    const ferries = result!.crossings!.filter((c) => c.kind === "ferry");
    expect(ferries.length).toBeGreaterThan(0);
    const ferry = ferries[0]!;
    // Portsmouth–Fishbourne is about 11 km; Portsmouth–Ryde (fast cat) about 8.
    expect(ferry.distanceMeters / 1000).toBeGreaterThan(4);
    expect(ferry.distanceMeters / 1000).toBeLessThan(20);
    expect(ferry.durationSeconds).toBeGreaterThan(5 * 60);
    expect(ferry.durationSeconds).toBeLessThan(result!.durationSeconds);
  }, 60_000);

  it("geocodes Canterbury in the UK", async () => {
    const places = await new OpenRouteServiceGeocoder(options).search("Canterbury", { country: "GB", limit: 3 });
    expect(places.length).toBeGreaterThan(0);
    expect(places[0]!.name).toMatch(/Canterbury/);
    expect(places[0]!.lat).toBeCloseTo(51.28, 1);
    expect(places[0]!.lon).toBeCloseTo(1.08, 1);
    expect(places[0]!.country).toBe("GB");
  }, 60_000);
});
