import {
  GeoUnavailableError,
  type Crossing,
  type LatLon,
  type LegService,
  type RouteProfile,
  type RouteResult,
} from "../geo/types.js";

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance in metres. */
export function haversineMeters(a: LatLon, b: LatLon): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Encodes points as a precision-5 polyline (Google's algorithm). */
export function encodePolyline(points: LatLon[]): string {
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const encode = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5);
    const lon = Math.round(p.lon * 1e5);
    encode(lat - prevLat);
    encode(lon - prevLon);
    prevLat = lat;
    prevLon = lon;
  }
  return out;
}

export interface FakeLegServiceOptions {
  /** Road distance over straight-line distance; default 1.3. */
  detour?: number;
  /** Average speed in km/h per profile; default driving 80, cycling 16. */
  speedKmh?: Partial<Record<RouteProfile, number>>;
}

const key = (a: LatLon, b: LatLon) => `${a.lat},${a.lon}->${b.lat},${b.lon}`;

/**
 * A deterministic LegService for tests: distance is the great-circle distance
 * times a detour factor, duration follows from a fixed speed, geometry is the
 * straight line. Tests can make a pair unroutable or the whole service
 * unavailable.
 */
export class FakeLegService implements LegService {
  /** Every call to `legs`, for tests that count calls. */
  readonly calls: Array<{ points: LatLon[]; profile: RouteProfile }> = [];
  /** When true, `legs` throws GeoUnavailableError. */
  unavailable = false;
  private readonly unroutable = new Set<string>();
  private readonly crossings = new Map<string, Crossing[] | null>();
  private readonly detour: number;
  private readonly speed: Record<RouteProfile, number>;

  constructor(options: FakeLegServiceOptions = {}) {
    this.detour = options.detour ?? 1.3;
    this.speed = { driving: 80, cycling: 16, ...options.speedKmh };
  }

  /** No route between these two points, in this direction. */
  setUnroutable(from: LatLon, to: LatLon): void {
    this.unroutable.add(key(from, to));
  }

  /**
   * The leg between these points (this direction) includes these crossings,
   * on top of its driving figures; null makes its crossings unknown. Without
   * this a leg is all driving.
   */
  setCrossings(from: LatLon, to: LatLon, crossings: Crossing[] | null): void {
    this.crossings.set(key(from, to), crossings);
  }

  /** The answer for one pair, as `legs` gives it. */
  route(from: LatLon, to: LatLon, profile: RouteProfile): RouteResult | null {
    if (this.unroutable.has(key(from, to))) return null;
    const crossings = this.crossings.has(key(from, to)) ? this.crossings.get(key(from, to))! : [];
    let distanceMeters = Math.round(haversineMeters(from, to) * this.detour);
    let durationSeconds = Math.round((distanceMeters / 1000 / this.speed[profile]) * 3600);
    for (const c of crossings ?? []) {
      distanceMeters += c.distanceMeters;
      durationSeconds += c.durationSeconds;
    }
    return {
      distanceMeters,
      durationSeconds,
      geometry: encodePolyline([from, to]),
      crossings: crossings === null ? null : crossings.map((c) => ({ ...c })),
    };
  }

  async legs(points: LatLon[], profile: RouteProfile): Promise<(RouteResult | null)[]> {
    this.calls.push({ points, profile });
    if (this.unavailable) throw new GeoUnavailableError("The fake routing service is switched off.");
    const out: (RouteResult | null)[] = [];
    for (let i = 0; i + 1 < points.length; i++) out.push(this.route(points[i]!, points[i + 1]!, profile));
    return out;
  }
}
