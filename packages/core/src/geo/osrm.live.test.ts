import { describe, expect, it } from "vitest";
import { OsrmRouting } from "./osrm.js";

// Opt-in check against a real OSRM server (the public demo server unless
// OSRM_BASE_URL says otherwise), skipped unless OSRM_LIVE=1. It confirms that
// crossings still come out of the live answers as the recorded samples show:
//
//   NODE_USE_ENV_PROXY=1 OSRM_LIVE=1 pnpm --filter @there-and-back/core exec vitest run osrm.live
//
// Two requests, one at a time; the demo server asks for light use.
const live = process.env.OSRM_LIVE === "1";
const baseUrl = process.env.OSRM_BASE_URL?.trim() || "https://router.project-osrm.org";

const km = (m: number) => Math.round(m / 100) / 10;
const min = (s: number) => Math.round(s / 60);

describe.skipIf(!live)("OSRM live", () => {
  const osrm = new OsrmRouting({ baseUrl, timeoutMs: 30_000 });

  it("Antwerp to Canterbury: the Channel Tunnel is a shuttle train", async () => {
    const leg = (await osrm.route({ lat: 51.22111, lon: 4.39971 }, { lat: 51.28003, lon: 1.08025 }, "driving"))!;
    const [tunnel] = leg.crossings!;
    console.log(
      `Antwerp → Canterbury: ${km(leg.distanceMeters)} km / ${min(leg.durationSeconds)} min in total; ` +
        `${tunnel!.kind} "${tunnel!.name}" ${km(tunnel!.distanceMeters)} km / ${min(tunnel!.durationSeconds)} min; ` +
        `driving ${km(leg.distanceMeters - tunnel!.distanceMeters)} km / ${min(leg.durationSeconds - tunnel!.durationSeconds)} min`,
    );
    expect(leg.crossings).toHaveLength(1);
    expect(tunnel).toMatchObject({ kind: "train" });
    expect(km(tunnel!.distanceMeters)).toBeGreaterThan(40);
    expect(km(tunnel!.distanceMeters)).toBeLessThan(70);
  }, 60_000);

  it("Holyhead to Dublin: a ferry, nearly the whole leg", async () => {
    const leg = (await osrm.route({ lat: 53.3094, lon: -4.6325 }, { lat: 53.3498, lon: -6.2603 }, "driving"))!;
    const [ferry] = leg.crossings!;
    console.log(
      `Holyhead → Dublin: ${km(leg.distanceMeters)} km / ${min(leg.durationSeconds)} min in total; ` +
        `${ferry!.kind} "${ferry!.name}" ${km(ferry!.distanceMeters)} km / ${min(ferry!.durationSeconds)} min; ` +
        `driving ${km(leg.distanceMeters - ferry!.distanceMeters)} km / ${min(leg.durationSeconds - ferry!.durationSeconds)} min`,
    );
    expect(leg.crossings).toHaveLength(1);
    expect(ferry).toMatchObject({ kind: "ferry" });
    expect(km(ferry!.distanceMeters)).toBeGreaterThan(90);
    expect(ferry!.durationSeconds).toBeGreaterThan(2 * 3600);
  }, 60_000);
});
