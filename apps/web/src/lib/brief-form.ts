// The brief form's values and the patch they make. Pure, so the rules are
// tested without React: only changed fields are sent (update_brief leaves
// out what is not given), an emptied field clears it (null), and the origin is
// only sent when its name changed, so saving another field never looks the
// origin up again and moves it.
import type { BriefPatch, TripView } from "@/lib/types";

export interface BriefFormValues {
  title: string;
  brief: string;
  /** `YYYY-MM-DD`, or "" for none. */
  startDate: string;
  originName: string;
  /** A two-letter country code that helps find the origin; not stored by the server. */
  originCountry: string;
  transportMode: "car" | "bicycle";
  totalNights: string;
  maxDriveHours: string;
  paceRules: string;
  /** One per line. */
  interests: string;
  constraints: string;
}

export type BriefField = keyof BriefFormValues;

export function formValues(trip: TripView): BriefFormValues {
  return {
    title: trip.title,
    brief: trip.brief,
    startDate: trip.startDate ?? "",
    originName: trip.origin?.name ?? "",
    originCountry: "",
    transportMode: trip.transportMode,
    totalNights: trip.totalNights === null ? "" : String(trip.totalNights),
    maxDriveHours: trip.maxDriveHoursPerLeg === null ? "" : String(trip.maxDriveHoursPerLeg),
    paceRules: trip.paceRules,
    interests: trip.interests.join("\n"),
    constraints: trip.constraints.join("\n"),
  };
}

/** Lines to a list: trimmed, empty lines dropped. */
export function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** "3,5" and "3.5" alike; null for empty; NaN for nonsense. */
function number(text: string): number | null {
  const t = text.trim().replace(",", ".");
  if (t === "") return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
}

/**
 * The update_brief input for what changed, or the problems to fix first
 * (by field, one sentence each). An empty patch means nothing changed.
 */
export function briefPatch(
  trip: TripView,
  values: BriefFormValues,
): { patch: BriefPatch; errors: Partial<Record<BriefField, string>> } {
  const errors: Partial<Record<BriefField, string>> = {};
  const patch: BriefPatch = {};

  const title = values.title.trim();
  if (!title) errors.title = "The trip needs a title.";
  else if (title !== trip.title) patch.title = title;

  if (values.brief !== trip.brief) patch.brief = values.brief;

  const start = values.startDate.trim();
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) errors.startDate = "Use a date like 2027-07-03.";
  else if ((start || null) !== trip.startDate) patch.startDate = start || null;

  const originName = values.originName.trim();
  const country = values.originCountry.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    errors.originCountry = "Use a two-letter country code, such as BE or GB.";
  } else if (!originName) {
    if (trip.origin) patch.origin = null;
  } else if (originName !== trip.origin?.name || country) {
    patch.origin = { name: originName, ...(country ? { country } : {}) };
  }

  if (values.transportMode !== trip.transportMode) patch.transportMode = values.transportMode;

  const total = number(values.totalNights);
  if (total !== null && (!Number.isInteger(total) || total < 1)) {
    errors.totalNights = "Use a whole number of nights, at least 1.";
  } else if (total !== trip.totalNights) patch.totalNights = total;

  const maxDrive = number(values.maxDriveHours);
  if (maxDrive !== null && !(maxDrive > 0)) {
    errors.maxDriveHours = "Use a number of hours, such as 3 or 3.5.";
  } else if (maxDrive !== trip.maxDriveHoursPerLeg) patch.maxDriveHoursPerLeg = maxDrive;

  if (values.paceRules !== trip.paceRules) patch.paceRules = values.paceRules;

  const interests = lines(values.interests);
  if (!sameList(interests, trip.interests)) patch.interests = interests;
  const constraints = lines(values.constraints);
  if (!sameList(constraints, trip.constraints)) patch.constraints = constraints;

  return { patch, errors };
}
