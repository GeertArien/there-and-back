// Formatting for the screens. Figures come from the server (distances and
// durations from the routing service); these only present them.

/** "1 night", "3 nights". */
export function nights(n: number): string {
  return `${n} ${n === 1 ? "night" : "nights"}`;
}

/** Kilometres, rounded to whole ones with a thousands separator: "1,240 km". */
export function distanceKm(km: number | null | undefined, locale?: string): string {
  if (km === null || km === undefined || !Number.isFinite(km)) return "–";
  return `${Math.round(km).toLocaleString(locale ?? "en-GB")} km`;
}

/** Minutes as "3 h 40", "3 h", "45 min"; whole minutes. */
export function duration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "–";
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${String(m).padStart(2, "0")}`;
}

/**
 * Ferry and shuttle-train time next to the driving figures, e.g. "plus 1 h 30
 * on 2 crossings"; empty when there are none (or it is not known).
 */
export function crossingsNote(minutes: number | null | undefined, count: number | null | undefined): string {
  if (!count || minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "";
  return `plus ${duration(minutes)} on ${count === 1 ? "1 crossing" : `${count} crossings`}`;
}

/** Hours as the brief states them: 4 → "4 h", 3.5 → "3 h 30". */
export function hours(h: number): string {
  return duration(h * 60);
}

/**
 * A plain date (`YYYY-MM-DD`) as a short local date, e.g. "Sat 3 Jul".
 * Plain dates have no time zone, so they are read and shown as UTC; the day
 * never shifts with the device's zone. The year is added when asked for.
 */
export function shortDate(plain: string, options: { year?: boolean; locale?: string } = {}): string {
  const date = parsePlainDate(plain);
  if (!date) return plain;
  return new Intl.DateTimeFormat(options.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(options.year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(date);
}

/**
 * A stay as a short range without weekdays, e.g. "3–5 Jul" or "30 Jul – 2 Aug"
 * (in the device's own order), where a row has little room: the itinerary's
 * page while editing.
 */
export function shortRange(arrival: string, departure: string, locale?: string): string {
  const from = parsePlainDate(arrival);
  const to = parsePlainDate(departure);
  if (!from || !to) return `${arrival} – ${departure}`;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).formatRange(from, to);
}

export function parsePlainDate(plain: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(plain);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(date.getTime()) || date.getUTCDate() !== Number(m[3]) ? null : date;
}

/** "Car" / "Bicycle" for the transport mode. */
export function transportLabel(mode: "car" | "bicycle"): string {
  return mode === "bicycle" ? "Bicycle" : "Car";
}
