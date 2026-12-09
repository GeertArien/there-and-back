import type { ItemRef, ItineraryRecord, NewIdea, NewStop, Repositories, Store } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog, MutationScope } from "./change-log.js";
import { completeConnection, prepareConnection, type ConnectionInput, type PreparedConnection } from "./connection-service.js";
import type { ItineraryView, ItineraryViews, ViewOptions } from "./itinerary-view.js";
import { checkLink, type PlaceRef, type PlaceService, type PreparedPlace } from "./place-service.js";
import type { PlaceImageService } from "./place-images.js";
import { sequenceOf } from "./sequence.js";
import { itineraryCompact, type ItineraryCompact } from "./trip-service.js";

export { checkLink };

/**
 * A stop as a caller gives it: its place (exactly one of placeId, placeName
 * or copyFromStopId; see PlaceRef) and its nights. A placeName is found
 * among the trip's places or added as a new one (decision 48). The tool
 * schemas leave all three optional so that they stay plain objects in JSON
 * Schema; the either/or rule is checked here.
 */
export interface StopInput extends PlaceRef {
  /** Required with placeId and placeName; with copyFromStopId the source's nights by default. */
  nights?: number;
  /** Added to the place, leaving out ideas it already has. */
  ideas?: NewIdea[];
}

/**
 * A chosen connection in create_itinerary (decision 59): it comes right
 * before the stop with this 0-based index among the stops; the number of
 * stops (the default) puts it after the last stop, on the way home.
 */
export interface ConnectionInItinerary extends ConnectionInput {
  beforeStopIndex?: number;
}

/** A stop that has been checked, with its place looked up; which place it is gets settled inside the change. */
export interface PreparedStop {
  place: PreparedPlace;
  nights?: number;
  ideas: NewIdea[];
}

/** What every mutation that touches an itinerary answers with. */
export interface ItineraryMutationResult {
  changeId: string;
  itinerary: ItineraryView;
  /**
   * Sentences about the places used, when there is something to say: an
   * existing place was reused, or a description given for it was not
   * applied. Left out when empty.
   */
  notices?: string[];
}

export function checkNights(nights: number): void {
  if (!Number.isInteger(nights) || nights < 1) {
    throw new ToolError("invalid_input", `A stop needs a whole number of nights, at least 1 (got ${nights}).`);
  }
}

export async function requireItinerary(repos: Repositories, id: string): Promise<ItineraryRecord> {
  const it = await repos.itineraries.findById(id);
  if (!it) throw new ToolError("not_found", `No itinerary with id "${id}". Use get_trip to see a trip's itineraries.`);
  return it;
}

export const nightsText = (n: number) => `${n} night${n === 1 ? "" : "s"}`;

/** The notices as a result field: left out when there are none. */
export function noticesField(notices: Iterable<string>): { notices?: string[] } {
  const list = [...new Set(notices)];
  return list.length > 0 ? { notices: list } : {};
}

export class ItineraryService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly places: PlaceService,
    private readonly views: ItineraryViews,
    private readonly images: PlaceImageService,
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
    if (detail === "compact") {
      const places = [...new Map(itineraries.flatMap((it) => it.stops.map((s) => [s.placeId, s.place] as const))).values()];
      const covers = await this.images.covers(places);
      return itineraries.map((it) => itineraryCompact(it, covers));
    }
    const views: ItineraryView[] = [];
    for (const it of itineraries) views.push(await this.views.build(trip, it, options));
    return views;
  }

  get(itineraryId: string, options: ViewOptions = {}): Promise<ItineraryView> {
    return this.views.get(itineraryId, options);
  }

  /**
   * Checks the stops and looks up the new place names. Runs before the
   * change, outside the transaction, because geocoding is a network call.
   * `label` names a stop in error messages ("Stop 2", "The stop").
   */
  async prepareStops(tripId: string, stops: StopInput[], label: (index: number) => string): Promise<PreparedStop[]> {
    const prepared: PreparedStop[] = [];
    // One at a time, to stay inside a public geocoder's rate limit.
    for (const [index, s] of stops.entries()) {
      const which = label(index);
      if (s.nights !== undefined) checkNights(s.nights);
      for (const idea of s.ideas ?? []) checkLink(idea.link);
      const place = await this.places.prepare(tripId, s, which);
      if (s.nights === undefined && place.kind !== "stop") {
        const name = s.placeName?.trim();
        throw new ToolError("invalid_input", `${which}${name ? ` (${name})` : ""} needs nights: a whole number, at least 1.`);
      }
      prepared.push({ place, ...(s.nights !== undefined ? { nights: s.nights } : {}), ideas: s.ideas ?? [] });
    }
    return prepared;
  }

  /**
   * Inside the change: each prepared stop's place found or created (and
   * declared in the change's scope), its ideas added to the place, and the
   * rows to write. A stop given by copyFromStopId takes that stop's place
   * and, unless nights are given, its nights; the source is not touched.
   */
  async completeStops(
    repos: Repositories,
    scope: MutationScope,
    tripId: string,
    prepared: PreparedStop[],
  ): Promise<{ stops: Array<NewStop & { placeName: string }>; notices: string[] }> {
    const stops: Array<NewStop & { placeName: string }> = [];
    const notices: string[] = [];
    for (const p of prepared) {
      const resolved = await this.places.resolveIn(repos, scope, tripId, p.place);
      notices.push(...resolved.notices);
      await this.places.appendIdeas(repos, resolved.place.id, p.ideas);
      const nights = p.nights ?? resolved.sourceNights;
      if (nights === undefined) throw new Error("A prepared stop without nights.");
      stops.push({ placeId: resolved.place.id, placeName: resolved.place.name, nights });
    }
    return { stops, notices };
  }

  async create(
    actor: Actor,
    input: { tripId: string; name: string; theme?: string; stops: StopInput[]; connections?: ConnectionInItinerary[] },
  ): Promise<ItineraryMutationResult> {
    if (!(await this.store.trips.findById(input.tripId))) {
      throw new ToolError("not_found", `No trip with id "${input.tripId}". Use list_trips to see the trips.`);
    }
    const prepared = await this.prepareStops(input.tripId, input.stops, (i) => `Stop ${i + 1}`);
    const connections = input.connections ?? [];
    const preparedConnections: Array<{ before: number; prepared: PreparedConnection }> = [];
    for (const [i, c] of connections.entries()) {
      const before = c.beforeStopIndex ?? input.stops.length;
      if (!Number.isInteger(before) || before < 0 || before > input.stops.length) {
        throw new ToolError(
          "invalid_input",
          `Connection ${i + 1}: beforeStopIndex is the 0-based index of the stop it comes before, from 0 to ${input.stops.length} (${input.stops.length} = after the last stop, on the way home).`,
        );
      }
      preparedConnections.push({ before, prepared: await prepareConnection(this.places, input.tripId, c, `Connection ${i + 1}`) });
    }
    const { value, change } = await this.changeLog.record(actor, "create_itinerary", async ({ repos, scope }) => {
      const { stops, notices } = await this.completeStops(repos, scope, input.tripId, prepared);
      const it = await repos.itineraries.create({
        tripId: input.tripId,
        name: input.name.trim(),
        theme: input.theme ?? "",
        createdBy: actor.kind,
        stops: stops.map(({ placeId, nights }) => ({ placeId, nights })),
        position: await repos.itineraries.nextPosition(input.tripId),
      });
      scope.createdItinerary(it.id, it.tripId);
      const count = `${stops.length} stop${stops.length === 1 ? "" : "s"}`;
      if (preparedConnections.length === 0) {
        return { value: { id: it.id, notices }, summary: `Created "${it.name}" with ${count}` };
      }
      // Each connection goes right before its stop, in the order given.
      const order: ItemRef[] = [];
      for (let i = 0; i <= it.stops.length; i++) {
        for (const c of preparedConnections.filter((x) => x.before === i)) {
          const ends = await completeConnection(this.places, repos, scope, input.tripId, c.prepared);
          notices.push(...ends.notices);
          const created = await repos.itineraries.createConnection(it.id, { ...c.prepared.fields, ...ends, position: order.length });
          order.push({ type: "connection", id: created.id });
        }
        if (i < it.stops.length) order.push({ type: "stop", id: it.stops[i]!.id });
      }
      await repos.itineraries.placeItems(it.id, order);
      const n = preparedConnections.length;
      return { value: { id: it.id, notices }, summary: `Created "${it.name}" with ${count} and ${n} connection${n === 1 ? "" : "s"}` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value.id), ...noticesField(value.notices) };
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

  /** A copy with new ids for the itinerary, its stops and connections, at the same places; never chosen. */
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
        stops: source.stops.map((s) => ({ placeId: s.placeId, nights: s.nights })),
      });
      scope.createdItinerary(copy.id, copy.tripId);
      for (const s of source.stops) await scope.place(s.placeId);
      if (source.connections.length > 0) {
        // The same order as the source: its stops are copied in order, so
        // the n-th stop of the source is the n-th stop of the copy.
        const stopIds = new Map(source.stops.map((s, i) => [s.id, copy.stops[i]!.id]));
        const order: ItemRef[] = [];
        for (const item of sequenceOf(source)) {
          if (item.type === "stop") {
            order.push({ type: "stop", id: stopIds.get(item.id)! });
            continue;
          }
          const c = source.connections.find((x) => x.id === item.id)!;
          await scope.place(c.fromPlaceId);
          await scope.place(c.toPlaceId);
          const created = await repos.itineraries.createConnection(copy.id, {
            fromPlaceId: c.fromPlaceId,
            toPlaceId: c.toPlaceId,
            mode: c.mode,
            name: c.name,
            durationMinutes: c.durationMinutes,
            nightsOnBoard: c.nightsOnBoard,
            link: c.link,
            note: c.note,
            position: order.length,
          });
          order.push({ type: "connection", id: created.id });
        }
        await repos.itineraries.placeItems(copy.id, order);
      }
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
      // Its places stay, now perhaps unused; undo needs them to be there.
      for (const s of it.stops) await scope.place(s.placeId);
      for (const c of it.connections) {
        await scope.place(c.fromPlaceId);
        await scope.place(c.toPlaceId);
      }
      await repos.itineraries.delete(it.id);
      return { value: it.tripId, summary: `Deleted "${it.name}"` };
    });
    return { changeId: change.id, tripId: value, deletedItineraryId: itineraryId };
  }
}
