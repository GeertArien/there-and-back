import type { Crossing } from "./types.js";

// What the providers have in common when they report crossings.
//
// This file has no runtime imports, so scripts/record-geo-fixtures.ts can
// load it with plain Node and record fixtures with the same reading of OSRM's
// steps as the provider.
//
// Neither OSRM's car profile nor openrouteservice tells a car shuttle train
// from a ferry: both route a `route=shuttle_train` way as a ferry. The public
// OSRM server reports the Channel Tunnel as a step with mode "ferry" named
// "Le Shuttle". So a shuttle train is recognised by its name; a self-hosted
// OSRM profile that reports mode "train" is taken at its word.

const SHUTTLE_TRAIN_NAME = /le shuttle|eurotunnel|channel tunnel|shuttle train|autozug|syltshuttle|autoverlad|car train|motorail/i;

export function crossingKind(name: string | undefined, saysTrain = false): Crossing["kind"] {
  return saysTrain || (name !== undefined && SHUTTLE_TRAIN_NAME.test(name)) ? "train" : "ferry";
}

/** A provider's name for a way, or undefined when it has none ("" or "-"). */
export function cleanName(name: string | undefined | null): string | undefined {
  const trimmed = name?.trim();
  return trimmed && trimmed !== "-" ? trimmed : undefined;
}

/** A piece of a route in order: a crossing of some kind, or null for driving. */
export interface RoutePiece {
  kind: Crossing["kind"] | null;
  distanceMeters: number;
  durationSeconds: number;
  name?: string;
}

/**
 * Crossings from route pieces in order: consecutive pieces of the same kind
 * are one crossing (a ferry way is often split in several), named after the
 * first piece that has a name, unless two of them carry different names (two
 * ferries back to back). Pieces without length or time (an "arrive"
 * step) neither add to nor split a crossing.
 */
export function mergeCrossings(pieces: RoutePiece[]): Crossing[] {
  const out: Crossing[] = [];
  let open: Crossing | null = null;
  for (const p of pieces) {
    if (p.distanceMeters === 0 && p.durationSeconds === 0) continue;
    if (p.kind === null) {
      open = null;
      continue;
    }
    const otherName = open?.name !== undefined && p.name !== undefined && open.name !== p.name;
    if (open && open.kind === p.kind && !otherName) {
      open.distanceMeters += p.distanceMeters;
      open.durationSeconds += p.durationSeconds;
      if (open.name === undefined && p.name !== undefined) open.name = p.name;
      continue;
    }
    open = {
      kind: p.kind,
      distanceMeters: p.distanceMeters,
      durationSeconds: p.durationSeconds,
      ...(p.name !== undefined ? { name: p.name } : {}),
    };
    out.push(open);
  }
  // Summing step figures leaves float noise (58480.5 + 0.1 …); a tenth of a
  // metre or second is as precise as the providers are.
  return out.map((c) => ({
    ...c,
    distanceMeters: Math.round(c.distanceMeters * 10) / 10,
    durationSeconds: Math.round(c.durationSeconds * 10) / 10,
  }));
}

/** What crossings need from an OSRM route step. */
export interface OsrmStep {
  mode: string;
  name?: string;
  distance: number;
  duration: number;
}

/** OSRM's modes for being carried rather than driving. */
const OSRM_CROSSING_MODES = new Set(["ferry", "train"]);

/**
 * The crossings of an OSRM route from its legs' steps (asked for with
 * `steps=true`); null when the answer has no steps to read them from.
 */
export function osrmCrossings(legs: Array<{ steps?: OsrmStep[] }> | undefined): Crossing[] | null {
  if (!legs || legs.length === 0 || legs.some((l) => !l.steps)) return null;
  return mergeCrossings(
    legs.flatMap((l) =>
      (l.steps ?? []).map((s) => {
        const name = cleanName(s.name);
        return {
          kind: OSRM_CROSSING_MODES.has(s.mode) ? crossingKind(name, s.mode === "train") : null,
          distanceMeters: s.distance,
          durationSeconds: s.duration,
          ...(name !== undefined ? { name } : {}),
        };
      }),
    ),
  );
}
