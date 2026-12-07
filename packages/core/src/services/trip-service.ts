import type {
  CreatedBy,
  ItineraryRecord,
  Store,
  TransportMode,
  TripFields,
  TripRecord,
} from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog } from "./change-log.js";
import { formatPlainDate, parsePlainDate } from "./dates.js";
import type { GeocodingService, PlaceInput } from "./geocoding.js";
import { listPlaces, placeCompact, type PlaceCompact } from "./place-service.js";

/** The brief fields a caller can set; every one is optional. */
export interface BriefInput {
  title?: string;
  brief?: string;
  /** `YYYY-MM-DD`, or null to clear. */
  startDate?: string | null;
  /** Without lat/lon the name is geocoded. null clears the origin. */
  origin?: PlaceInput | null;
  transportMode?: TransportMode;
  totalNights?: number | null;
  maxDriveHoursPerLeg?: number | null;
  paceRules?: string;
  interests?: string[];
  constraints?: string[];
}

export interface TripView {
  id: string;
  title: string;
  brief: string;
  startDate: string | null;
  origin: { name: string; lat: number | null; lon: number | null } | null;
  transportMode: TransportMode;
  totalNights: number | null;
  maxDriveHoursPerLeg: number | null;
  paceRules: string;
  interests: string[];
  constraints: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ItineraryCompact {
  id: string;
  name: string;
  theme: string;
  chosen: boolean;
  createdBy: CreatedBy;
  totalNights: number;
  stops: Array<{ stopId: string; placeId: string; placeName: string; nights: number }>;
}

export interface TripDetail extends TripView {
  itineraries: ItineraryCompact[];
  /** The trip's places, starred first, then by name (decision 48). */
  places: PlaceCompact[];
}

export interface TripListItem {
  id: string;
  title: string;
  startDate: string | null;
  originName: string | null;
  totalNights: number | null;
  updatedAt: string;
}

export function tripView(t: TripRecord): TripView {
  return {
    id: t.id,
    title: t.title,
    brief: t.brief,
    startDate: t.startDate ? formatPlainDate(t.startDate) : null,
    origin: t.originName === null ? null : { name: t.originName, lat: t.originLat, lon: t.originLon },
    transportMode: t.transportMode,
    totalNights: t.totalNights,
    maxDriveHoursPerLeg: t.maxDriveHoursPerLeg,
    paceRules: t.paceRules,
    interests: t.interests,
    constraints: t.constraints,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

export function itineraryCompact(it: ItineraryRecord): ItineraryCompact {
  return {
    id: it.id,
    name: it.name,
    theme: it.theme,
    chosen: it.chosen,
    createdBy: it.createdBy,
    totalNights: it.stops.reduce((sum, s) => sum + s.nights, 0),
    stops: it.stops.map((s) => ({ stopId: s.id, placeId: s.placeId, placeName: s.place.name, nights: s.nights })),
  };
}

const FIELD_LABELS: Record<keyof BriefInput, string> = {
  title: "title",
  brief: "brief",
  startDate: "start date",
  origin: "origin",
  transportMode: "transport mode",
  totalNights: "total nights",
  maxDriveHoursPerLeg: "max drive per leg",
  paceRules: "pace rules",
  interests: "interests",
  constraints: "constraints",
};

export class TripService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly geocoding: GeocodingService,
  ) {}

  async list(): Promise<TripListItem[]> {
    return (await this.store.trips.list()).map((t) => ({
      id: t.id,
      title: t.title,
      startDate: t.startDate ? formatPlainDate(t.startDate) : null,
      originName: t.originName,
      totalNights: t.totalNights,
      updatedAt: t.updatedAt.toISOString(),
    }));
  }

  async get(tripId: string): Promise<TripDetail> {
    const trip = await this.requireTrip(tripId);
    const itineraries = await this.store.itineraries.listByTrip(tripId);
    const places = await listPlaces(this.store, tripId);
    return { ...tripView(trip), itineraries: itineraries.map(itineraryCompact), places: places.map(placeCompact) };
  }

  async create(actor: Actor, input: BriefInput & { title: string }): Promise<{ changeId: string; trip: TripDetail }> {
    const fields = await this.fieldsFrom(input);
    const base: TripFields = {
      title: input.title.trim(),
      brief: "",
      startDate: null,
      originName: null,
      originLat: null,
      originLon: null,
      transportMode: "car",
      totalNights: null,
      maxDriveHoursPerLeg: null,
      paceRules: "",
      // Json columns have no database default (see schema.prisma): always set.
      interests: [],
      constraints: [],
    };
    const { value, change } = await this.changeLog.record(actor, "create_trip", async ({ repos, scope }) => {
      const trip = await repos.trips.create({ ...base, ...fields });
      scope.createdTrip(trip.id);
      return { value: trip, summary: `Created the trip "${trip.title}"` };
    });
    return { changeId: change.id, trip: { ...tripView(value), itineraries: [], places: [] } };
  }

  async updateBrief(actor: Actor, tripId: string, input: BriefInput): Promise<{ changeId: string; trip: TripDetail }> {
    const given = (Object.keys(FIELD_LABELS) as (keyof BriefInput)[]).filter((k) => input[k] !== undefined);
    if (given.length === 0) {
      throw new ToolError("invalid_input", "Nothing to update: give at least one brief field.");
    }
    await this.requireTrip(tripId);
    const fields = await this.fieldsFrom(input);
    const { change } = await this.changeLog.record(actor, "update_brief", async ({ repos, scope }) => {
      await scope.trip(tripId);
      await repos.trips.update(tripId, fields);
      return { value: null, summary: `Updated the brief: ${given.map((k) => FIELD_LABELS[k]).join(", ")}` };
    });
    return { changeId: change.id, trip: await this.get(tripId) };
  }

  /** Brief input to stored fields; geocodes the origin first, outside any transaction. */
  private async fieldsFrom(input: BriefInput): Promise<Partial<TripFields>> {
    const f: Partial<TripFields> = {};
    if (input.title !== undefined) {
      if (!input.title.trim()) throw new ToolError("invalid_input", "The title cannot be empty.");
      f.title = input.title.trim();
    }
    if (input.brief !== undefined) f.brief = input.brief;
    if (input.startDate !== undefined) {
      if (input.startDate === null) f.startDate = null;
      else {
        const date = parsePlainDate(input.startDate);
        if (!date) throw new ToolError("invalid_input", `"${input.startDate}" is not a date; use YYYY-MM-DD.`);
        f.startDate = date;
      }
    }
    if (input.origin !== undefined) {
      if (input.origin === null) {
        f.originName = null;
        f.originLat = null;
        f.originLon = null;
      } else {
        const place = await this.geocoding.resolve(input.origin);
        f.originName = place.name;
        f.originLat = place.lat;
        f.originLon = place.lon;
      }
    }
    if (input.transportMode !== undefined) f.transportMode = input.transportMode;
    if (input.totalNights !== undefined) {
      if (input.totalNights !== null && (!Number.isInteger(input.totalNights) || input.totalNights < 1)) {
        throw new ToolError("invalid_input", "totalNights must be a whole number of at least 1.");
      }
      f.totalNights = input.totalNights;
    }
    if (input.maxDriveHoursPerLeg !== undefined) {
      if (input.maxDriveHoursPerLeg !== null && !(input.maxDriveHoursPerLeg > 0)) {
        throw new ToolError("invalid_input", "maxDriveHoursPerLeg must be more than 0 hours.");
      }
      f.maxDriveHoursPerLeg = input.maxDriveHoursPerLeg;
    }
    if (input.paceRules !== undefined) f.paceRules = input.paceRules;
    if (input.interests !== undefined) f.interests = [...input.interests];
    if (input.constraints !== undefined) f.constraints = [...input.constraints];
    return f;
  }

  private async requireTrip(tripId: string): Promise<TripRecord> {
    const trip = await this.store.trips.findById(tripId);
    if (!trip) throw new ToolError("not_found", `No trip with id "${tripId}". Use list_trips to see the trips.`);
    return trip;
  }
}
