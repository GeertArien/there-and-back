import type { ItineraryRecord, NewIdea, NewStop, Repositories, Store } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog } from "./change-log.js";
import type { ItineraryView, ItineraryViews, ViewOptions } from "./itinerary-view.js";
import type { PlaceService } from "./places.js";
import { itineraryCompact, type ItineraryCompact } from "./trip-service.js";

/** A stop as a caller gives it. Without lat/lon the place name is geocoded. */
export interface StopInput {
  placeName: string;
  lat?: number;
  lon?: number;
  country?: string;
  nights: number;
  reason?: string;
  ideas?: NewIdea[];
}

/** What every mutation that touches an itinerary answers with. */
export interface ItineraryMutationResult {
  changeId: string;
  itinerary: ItineraryView;
}

export function checkNights(nights: number): void {
  if (!Number.isInteger(nights) || nights < 1) {
    throw new ToolError("invalid_input", `A stop needs a whole number of nights, at least 1 (got ${nights}).`);
  }
}

export function checkLink(link: string | null | undefined): void {
  if (link === null || link === undefined) return;
  let url: URL | null = null;
  try {
    url = new URL(link);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new ToolError("invalid_input", `The link "${link}" is not an http(s) URL.`);
  }
}

export async function requireItinerary(repos: Repositories, id: string): Promise<ItineraryRecord> {
  const it = await repos.itineraries.findById(id);
  if (!it) throw new ToolError("not_found", `No itinerary with id "${id}". Use get_trip to see a trip's itineraries.`);
  return it;
}

export const nightsText = (n: number) => `${n} night${n === 1 ? "" : "s"}`;

export class ItineraryService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly places: PlaceService,
    private readonly views: ItineraryViews,
  ) {}

  async list(tripId: string, detail: "compact"): Promise<ItineraryCompact[]>;
  async list(tripId: string, detail: "full", options?: ViewOptions): Promise<ItineraryView[]>;
  async list(
    tripId: string,
    detail: "compact" | "full",
    options: ViewOptions = {},
  ): Promise<ItineraryCompact[] | ItineraryView[]> {
    const trip = await this.store.trips.findById(tripId);
    if (!trip) throw new ToolError("not_found", `No trip with id "${tripId}". Use list_trips to see the trips.`);
    const itineraries = await this.store.itineraries.listByTrip(tripId);
    if (detail === "compact") return itineraries.map(itineraryCompact);
    const views: ItineraryView[] = [];
    for (const it of itineraries) views.push(await this.views.build(trip, it, options));
    return views;
  }

  get(itineraryId: string, options: ViewOptions = {}): Promise<ItineraryView> {
    return this.views.get(itineraryId, options);
  }

  /** Places resolved first, outside the transaction: geocoding is a network call. */
  async resolveStops(stops: StopInput[]): Promise<NewStop[]> {
    const resolved: NewStop[] = [];
    // One at a time, to stay inside a public geocoder's rate limit.
    for (const s of stops) {
      checkNights(s.nights);
      for (const idea of s.ideas ?? []) checkLink(idea.link);
      const place = await this.places.resolve({
        name: s.placeName,
        ...(s.lat !== undefined ? { lat: s.lat } : {}),
        ...(s.lon !== undefined ? { lon: s.lon } : {}),
        ...(s.country ? { country: s.country } : {}),
      });
      resolved.push({
        placeName: place.name,
        lat: place.lat,
        lon: place.lon,
        nights: s.nights,
        reason: s.reason ?? "",
        ideas: s.ideas ?? [],
      });
    }
    return resolved;
  }

  async create(
    actor: Actor,
    input: { tripId: string; name: string; theme?: string; stops: StopInput[] },
  ): Promise<ItineraryMutationResult> {
    if (!(await this.store.trips.findById(input.tripId))) {
      throw new ToolError("not_found", `No trip with id "${input.tripId}". Use list_trips to see the trips.`);
    }
    const stops = await this.resolveStops(input.stops);
    const { value, change } = await this.changeLog.record(actor, "create_itinerary", async ({ repos, scope }) => {
      const it = await repos.itineraries.create({
        tripId: input.tripId,
        name: input.name.trim(),
        theme: input.theme ?? "",
        createdBy: actor.kind,
        stops,
        position: await repos.itineraries.nextPosition(input.tripId),
      });
      scope.createdItinerary(it.id, it.tripId);
      const count = `${stops.length} stop${stops.length === 1 ? "" : "s"}`;
      return { value: it.id, summary: `Created "${it.name}" with ${count}` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  async update(
    actor: Actor,
    itineraryId: string,
    input: { name?: string; theme?: string },
  ): Promise<ItineraryMutationResult> {
    if (input.name === undefined && input.theme === undefined) {
      throw new ToolError("invalid_input", "Nothing to update: give a name or a theme.");
    }
    if (input.name !== undefined && !input.name.trim()) {
      throw new ToolError("invalid_input", "The name cannot be empty.");
    }
    const { change } = await this.changeLog.record(actor, "update_itinerary", async ({ repos, scope }) => {
      const it = await requireItinerary(repos, itineraryId);
      await scope.itinerary(it.id);
      const name = input.name?.trim();
      await repos.itineraries.update(it.id, {
        ...(name !== undefined ? { name } : {}),
        ...(input.theme !== undefined ? { theme: input.theme } : {}),
      });
      const summary =
        name !== undefined && name !== it.name
          ? `Renamed "${it.name}" to "${name}"`
          : `Changed the theme of "${it.name}"`;
      return { value: null, summary };
    });
    return { changeId: change.id, itinerary: await this.views.get(itineraryId) };
  }

  /** A copy with new ids for the itinerary, its stops and their ideas; never chosen. */
  async copy(actor: Actor, itineraryId: string, name?: string): Promise<ItineraryMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "copy_itinerary", async ({ repos, scope }) => {
      const source = await requireItinerary(repos, itineraryId);
      const copyName = name?.trim() || `Copy of ${source.name}`;
      const copy = await repos.itineraries.create({
        tripId: source.tripId,
        name: copyName,
        theme: source.theme,
        createdBy: actor.kind,
        copiedFromId: source.id,
        position: await repos.itineraries.nextPosition(source.tripId),
        stops: source.stops.map((s) => ({
          placeName: s.placeName,
          lat: s.lat,
          lon: s.lon,
          nights: s.nights,
          reason: s.reason,
          ideas: s.ideas.map((i) => ({ title: i.title, note: i.note, link: i.link, bookAhead: i.bookAhead })),
        })),
      });
      scope.createdItinerary(copy.id, copy.tripId);
      return { value: copy.id, summary: `Copied "${source.name}" as "${copyName}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  /** At most one itinerary per trip is chosen: choosing one unchooses the others. */
  async choose(actor: Actor, itineraryId: string, chosen = true): Promise<ItineraryMutationResult> {
    const { change } = await this.changeLog.record(actor, "choose_itinerary", async ({ repos, scope }) => {
      const target = await requireItinerary(repos, itineraryId);
      if (chosen) {
        const others = (await repos.itineraries.listByTrip(target.tripId)).filter(
          (it) => it.chosen && it.id !== target.id,
        );
        for (const other of others) {
          await scope.itinerary(other.id);
          await repos.itineraries.update(other.id, { chosen: false });
        }
      }
      await scope.itinerary(target.id);
      await repos.itineraries.update(target.id, { chosen });
      return { value: null, summary: chosen ? `Chose "${target.name}"` : `Unchose "${target.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(itineraryId) };
  }

  async delete(actor: Actor, itineraryId: string): Promise<{ changeId: string; tripId: string; deletedItineraryId: string }> {
    const { value, change } = await this.changeLog.record(actor, "delete_itinerary", async ({ repos, scope }) => {
      const it = await requireItinerary(repos, itineraryId);
      await scope.itinerary(it.id);
      await repos.itineraries.delete(it.id);
      return { value: it.tripId, summary: `Deleted "${it.name}"` };
    });
    return { changeId: change.id, tripId: value, deletedItineraryId: itineraryId };
  }
}
