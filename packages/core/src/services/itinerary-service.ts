import type { ItineraryRecord, NewIdea, NewStop, Repositories, Store } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog } from "./change-log.js";
import type { ItineraryView, ItineraryViews, ViewOptions } from "./itinerary-view.js";
import type { PlaceService } from "./places.js";
import { itineraryCompact, type ItineraryCompact } from "./trip-service.js";

/**
 * A stop as a caller gives it: either a new place (`placeName`; without
 * lat/lon it is geocoded) or a copy of an existing stop of the same trip
 * (`copyFromStopId`). The tool schemas leave both optional so that they stay
 * plain objects in JSON Schema; the either/or rule is checked here.
 */
export interface StopInput {
  placeName?: string;
  /** Copy this stop's place, coordinates, nights, reason and ideas into a new stop. */
  copyFromStopId?: string;
  lat?: number;
  lon?: number;
  country?: string;
  /** Required for a new place; for a copy it replaces the source's nights. */
  nights?: number;
  /** For a copy it replaces the source's reason. */
  reason?: string;
  /** For a copy they come after the source's ideas. */
  ideas?: NewIdea[];
}

/**
 * A stop that has been checked, and looked up when it is a new place. A copy
 * is read from its source inside the change, so it copies what is there then.
 */
export type PreparedStop =
  | { kind: "new"; stop: NewStop }
  | { kind: "copy"; label: string; sourceId: string; nights?: number; reason?: string; ideas: NewIdea[] };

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

  /**
   * Checks the stops and looks up the new places. Runs before the change,
   * outside the transaction, because geocoding is a network call. `label`
   * names a stop in error messages ("Stop 2", "The stop").
   */
  async prepareStops(stops: StopInput[], label: (index: number) => string): Promise<PreparedStop[]> {
    const prepared: PreparedStop[] = [];
    // One at a time, to stay inside a public geocoder's rate limit.
    for (const [index, s] of stops.entries()) {
      const which = label(index);
      if (s.nights !== undefined) checkNights(s.nights);
      for (const idea of s.ideas ?? []) checkLink(idea.link);
      const copyFrom = s.copyFromStopId?.trim();
      const placeName = s.placeName?.trim();
      if (copyFrom && placeName) {
        throw new ToolError(
          "invalid_input",
          `${which} has both placeName and copyFromStopId: give placeName for a new place, or copyFromStopId to copy an existing stop, not both.`,
        );
      }
      if (copyFrom) {
        if (s.lat !== undefined || s.lon !== undefined || s.country !== undefined) {
          throw new ToolError(
            "invalid_input",
            `${which} copies stop "${copyFrom}" and keeps that stop's place: leave out lat, lon and country, or give placeName instead of copyFromStopId for another place.`,
          );
        }
        prepared.push({
          kind: "copy",
          label: which,
          sourceId: copyFrom,
          ...(s.nights !== undefined ? { nights: s.nights } : {}),
          ...(s.reason !== undefined ? { reason: s.reason } : {}),
          ideas: s.ideas ?? [],
        });
        continue;
      }
      if (!placeName) {
        throw new ToolError(
          "invalid_input",
          `${which} has neither placeName nor copyFromStopId: give placeName for a new place, or copyFromStopId to copy an existing stop of this trip.`,
        );
      }
      if (s.nights === undefined) {
        throw new ToolError("invalid_input", `${which} (${placeName}) needs nights: a whole number, at least 1.`);
      }
      const place = await this.places.resolve({
        name: placeName,
        ...(s.lat !== undefined ? { lat: s.lat } : {}),
        ...(s.lon !== undefined ? { lon: s.lon } : {}),
        ...(s.country ? { country: s.country } : {}),
      });
      prepared.push({
        kind: "new",
        stop: {
          placeName: place.name,
          lat: place.lat,
          lon: place.lon,
          nights: s.nights,
          reason: s.reason ?? "",
          ideas: s.ideas ?? [],
        },
      });
    }
    return prepared;
  }

  /**
   * The prepared stops as rows to write, inside the change. A copy reads its
   * source now and takes its place, coordinates, nights, reason and ideas;
   * they are written as new rows, so the copy and its ideas get new ids and
   * the source is not touched.
   */
  async completeStops(repos: Repositories, tripId: string, prepared: PreparedStop[]): Promise<NewStop[]> {
    const out: NewStop[] = [];
    for (const p of prepared) {
      if (p.kind === "new") {
        out.push(p.stop);
        continue;
      }
      const source = await repos.itineraries.findStop(p.sourceId);
      const owner = source ? await repos.itineraries.findById(source.itineraryId) : null;
      if (!source || !owner) {
        throw new ToolError(
          "not_found",
          `${p.label}: there is no stop with id "${p.sourceId}" to copy. Use get_itinerary to see the stop ids of this trip's itineraries.`,
          { copyFromStopId: p.sourceId },
        );
      }
      if (owner.tripId !== tripId) {
        throw new ToolError(
          "invalid_input",
          `${p.label}: stop "${p.sourceId}" (${source.placeName}) belongs to another trip, and copyFromStopId only copies stops of the same trip. Give placeName to add ${source.placeName} as a new place.`,
          { copyFromStopId: p.sourceId },
        );
      }
      out.push({
        placeName: source.placeName,
        lat: source.lat,
        lon: source.lon,
        nights: p.nights ?? source.nights,
        reason: p.reason ?? source.reason,
        ideas: [
          ...source.ideas.map((i) => ({ title: i.title, note: i.note, link: i.link, bookAhead: i.bookAhead })),
          ...p.ideas,
        ],
      });
    }
    return out;
  }

  async create(
    actor: Actor,
    input: { tripId: string; name: string; theme?: string; stops: StopInput[] },
  ): Promise<ItineraryMutationResult> {
    if (!(await this.store.trips.findById(input.tripId))) {
      throw new ToolError("not_found", `No trip with id "${input.tripId}". Use list_trips to see the trips.`);
    }
    const prepared = await this.prepareStops(input.stops, (i) => `Stop ${i + 1}`);
    const { value, change } = await this.changeLog.record(actor, "create_itinerary", async ({ repos, scope }) => {
      const stops = await this.completeStops(repos, input.tripId, prepared);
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
