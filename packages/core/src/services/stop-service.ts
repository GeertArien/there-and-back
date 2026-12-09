import type { Repositories, StopRecord, Store } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog } from "./change-log.js";
import {
  checkNights,
  nightsText,
  noticesField,
  requireItinerary,
  type ItineraryMutationResult,
  type ItineraryService,
  type StopInput,
} from "./itinerary-service.js";
import type { ItineraryView, ItineraryViews } from "./itinerary-view.js";
import type { PlaceService, PreparedPlace } from "./place-service.js";
import { checkPosition, sequenceOf, without } from "./sequence.js";

/**
 * A stop's nights, or another place for it (placeId, or placeName found or
 * added like add_stop does). The place's own name, coordinates and
 * description are changed with update_place, for every itinerary at once.
 */
export interface StopUpdate {
  nights?: number;
  placeId?: string;
  placeName?: string;
  lat?: number;
  lon?: number;
  country?: string;
  /** Only used when the place is created. */
  description?: string;
}

export interface MoveStopResult extends ItineraryMutationResult {
  /** The itinerary the stop left, when it moved to another one. */
  fromItinerary?: ItineraryView;
}

async function requireStop(repos: Repositories, id: string): Promise<StopRecord> {
  const stop = await repos.itineraries.findStop(id);
  if (!stop) throw new ToolError("not_found", `No stop with id "${id}". Use get_itinerary to see an itinerary's stops.`);
  return stop;
}

/**
 * Where a stop goes by default: right after the last stop, so a new stop
 * lands before a connection that takes the people home (decision 59);
 * without connections that is the end, as it always was.
 */
function afterLastStop(seq: ReturnType<typeof sequenceOf>): number {
  for (let i = seq.length - 1; i >= 0; i--) if (seq[i]!.type === "stop") return i + 1;
  return seq.length;
}

/** Overnight stops: add, change, move (keeping their id) and remove. */
export class StopService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly places: PlaceService,
    private readonly itineraries: ItineraryService,
    private readonly views: ItineraryViews,
  ) {}

  async add(
    actor: Actor,
    input: StopInput & { itineraryId: string; position?: number },
  ): Promise<ItineraryMutationResult> {
    const target = await requireItinerary(this.store, input.itineraryId);
    const prepared = await this.itineraries.prepareStops(target.tripId, [input], () => "The stop");
    const { value, change } = await this.changeLog.record(actor, "add_stop", async ({ repos, scope }) => {
      const it = await requireItinerary(repos, input.itineraryId);
      const order = sequenceOf(it);
      const position = input.position ?? afterLastStop(order);
      checkPosition(position, order.length, "(0 is the first item of the route, stops and connections counted together; the number of items appends it)");
      await scope.itinerary(it.id);
      const { stops, notices } = await this.itineraries.completeStops(repos, scope, it.tripId, prepared);
      const stop = stops[0]!;
      const created = await repos.itineraries.createStop(it.id, { placeId: stop.placeId, nights: stop.nights, position });
      order.splice(position, 0, { type: "stop", id: created.id });
      await repos.itineraries.placeItems(it.id, order);
      return { value: notices, summary: `Added ${stop.placeName} (${nightsText(stop.nights)}) to "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(input.itineraryId), ...noticesField(value) };
  }

  /** Nights, and/or another place for this stop; the stop keeps its id and position. */
  async update(actor: Actor, stopId: string, input: StopUpdate): Promise<ItineraryMutationResult> {
    const placeKeys = ["placeId", "placeName", "lat", "lon", "country", "description"] as const;
    const repoint = placeKeys.some((k) => input[k] !== undefined);
    if (input.nights === undefined && !repoint) {
      throw new ToolError(
        "invalid_input",
        "Nothing to update: give nights, or placeId or placeName for another place. To change the place itself (its name, description or coordinates, in every itinerary), use update_place.",
      );
    }
    if (input.nights !== undefined) checkNights(input.nights);
    const newPlace = [input.placeId, input.placeName, input.lat, input.lon].some((v) => v !== undefined);
    if (repoint && !newPlace) {
      throw new ToolError(
        "invalid_input",
        "description and country only go with placeName (another place for this stop). To change this place's description everywhere, use update_place.",
      );
    }
    const current = await requireStop(this.store, stopId);

    let prepared: PreparedPlace | null = null;
    if (repoint) {
      // Only coordinates: the same name at another spot.
      const placeName =
        input.placeName ?? (input.placeId === undefined && (input.lat !== undefined || input.lon !== undefined) ? current.place.name : undefined);
      prepared = await this.places.prepare(
        current.place.tripId,
        {
          ...(input.placeId !== undefined ? { placeId: input.placeId } : {}),
          ...(placeName !== undefined ? { placeName } : {}),
          ...(input.lat !== undefined ? { lat: input.lat } : {}),
          ...(input.lon !== undefined ? { lon: input.lon } : {}),
          ...(input.country !== undefined ? { country: input.country } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
        "The stop",
      );
    }

    const { value, change } = await this.changeLog.record(actor, "update_stop", async ({ repos, scope }) => {
      const stop = await requireStop(repos, stopId);
      const it = await requireItinerary(repos, stop.itineraryId);
      await scope.itinerary(it.id);
      const resolved = prepared ? await this.places.resolveIn(repos, scope, it.tripId, prepared) : null;
      const moved = resolved !== null && resolved.place.id !== stop.placeId;
      // The old place loses a stop: undo needs it.
      if (moved) await scope.place(stop.placeId);
      await repos.itineraries.updateStop(stop.id, {
        ...(moved ? { placeId: resolved.place.id } : {}),
        ...(input.nights !== undefined ? { nights: input.nights } : {}),
      });

      const nightsChanged = input.nights !== undefined && input.nights !== stop.nights;
      let summary: string;
      if (moved) {
        summary =
          `${resolved.place.name} is now used at stop ${stop.position + 1} in "${it.name}", instead of ${stop.place.name}` +
          (nightsChanged ? `, for ${nightsText(input.nights!)}` : "");
      } else if (nightsChanged) {
        summary = `Changed ${stop.place.name} to ${nightsText(input.nights!)} in "${it.name}"`;
      } else {
        summary = `Updated ${stop.place.name} in "${it.name}"`;
      }
      return { value: { itineraryId: it.id, notices: resolved?.notices ?? [] }, summary };
    });
    return {
      changeId: change.id,
      itinerary: await this.views.get(value.itineraryId),
      ...noticesField(value.notices),
    };
  }

  /**
   * Moves the stop row itself, so its id stays. Positions stay 0..n-1 in
   * both itineraries.
   */
  async move(
    actor: Actor,
    stopId: string,
    input: { toItineraryId?: string; position: number },
  ): Promise<MoveStopResult> {
    const { value, change } = await this.changeLog.record<{ toId: string; fromId: string | null }>(actor, "move_stop", async ({ repos, scope }) => {
      const stop = await requireStop(repos, stopId);
      const from = await requireItinerary(repos, stop.itineraryId);
      const to = input.toItineraryId ? await requireItinerary(repos, input.toItineraryId) : from;
      if (to.tripId !== from.tripId) {
        throw new ToolError("invalid_input", "A stop can only move to an itinerary of the same trip.");
      }
      const name = stop.place.name;

      const item = { type: "stop" as const, id: stop.id };
      const fromOrder = without(sequenceOf(from), stop.id);
      if (to.id === from.id) {
        checkPosition(input.position, fromOrder.length, "(0 is the first item of the route, stops and connections counted together)");
        await scope.itinerary(from.id);
        fromOrder.splice(input.position, 0, item);
        await repos.itineraries.placeItems(from.id, fromOrder);
        return {
          value: { toId: to.id, fromId: null },
          summary: `Moved ${name} to stop ${input.position + 1} in "${from.name}"`,
        };
      }

      const toOrder = sequenceOf(to);
      checkPosition(input.position, toOrder.length, "(stops and connections counted together; the number of items appends it)");
      await scope.itinerary(from.id);
      await scope.itinerary(to.id);
      toOrder.splice(input.position, 0, item);
      await repos.itineraries.placeItems(to.id, toOrder);
      await repos.itineraries.placeItems(from.id, fromOrder);
      return {
        value: { toId: to.id, fromId: from.id },
        summary: `Moved ${name} from "${from.name}" to "${to.name}"`,
      };
    });
    const itinerary = await this.views.get(value.toId);
    return {
      changeId: change.id,
      itinerary,
      ...(value.fromId ? { fromItinerary: await this.views.get(value.fromId) } : {}),
    };
  }

  /** Removes the stop; its place stays in the trip's places, with its ideas and comments. */
  async remove(actor: Actor, stopId: string): Promise<ItineraryMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_stop", async ({ repos, scope }) => {
      const stop = await requireStop(repos, stopId);
      const it = await requireItinerary(repos, stop.itineraryId);
      await scope.itinerary(it.id);
      await scope.place(stop.placeId);
      await repos.itineraries.deleteStop(stop.id);
      await repos.itineraries.placeItems(it.id, without(sequenceOf(it), stop.id));
      return { value: it.id, summary: `Removed ${stop.place.name} from "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }
}
