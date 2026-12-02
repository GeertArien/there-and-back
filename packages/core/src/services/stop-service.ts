import type { Repositories, StopRecord, Store } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog } from "./change-log.js";
import {
  checkLink,
  checkNights,
  nightsText,
  requireItinerary,
  type ItineraryMutationResult,
  type ItineraryService,
  type StopInput,
} from "./itinerary-service.js";
import type { ItineraryView, ItineraryViews } from "./itinerary-view.js";
import type { PlaceService, ResolvedPlace } from "./places.js";

export interface StopUpdate {
  /** A new name without lat/lon is geocoded again. */
  placeName?: string;
  lat?: number;
  lon?: number;
  country?: string;
  nights?: number;
  reason?: string;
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

function checkPosition(position: number, max: number, what: string): void {
  if (!Number.isInteger(position) || position < 0 || position > max) {
    throw new ToolError("invalid_input", `The position must be a whole number from 0 to ${max} ${what}.`);
  }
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
    await requireItinerary(this.store, input.itineraryId);
    const prepared = await this.itineraries.prepareStops([input], () => "The stop");
    const { change } = await this.changeLog.record(actor, "add_stop", async ({ repos, scope }) => {
      const it = await requireItinerary(repos, input.itineraryId);
      const position = input.position ?? it.stops.length;
      checkPosition(position, it.stops.length, "(the number of stops appends it)");
      const [stop] = await this.itineraries.completeStops(repos, it.tripId, prepared);
      await scope.itinerary(it.id);
      const created = await repos.itineraries.createStop(it.id, { ...stop!, position });
      const order = it.stops.map((s) => s.id);
      order.splice(position, 0, created.id);
      await repos.itineraries.placeStops(it.id, order);
      return { value: null, summary: `Added ${created.placeName} (${nightsText(created.nights)}) to "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(input.itineraryId) };
  }

  async update(actor: Actor, stopId: string, input: StopUpdate): Promise<ItineraryMutationResult> {
    const fields = ["placeName", "lat", "lon", "nights", "reason"] as const;
    if (fields.every((f) => input[f] === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give placeName, lat and lon, nights or reason.");
    }
    if (input.nights !== undefined) checkNights(input.nights);
    const current = await requireStop(this.store, stopId);

    // Coordinates given win; a new name without them is looked up again.
    let place: ResolvedPlace | null = null;
    if (input.lat !== undefined || input.lon !== undefined) {
      place = await this.places.resolve({
        name: input.placeName ?? current.placeName,
        ...(input.lat !== undefined ? { lat: input.lat } : {}),
        ...(input.lon !== undefined ? { lon: input.lon } : {}),
      });
    } else if (input.placeName !== undefined) {
      place = await this.places.resolve({
        name: input.placeName,
        ...(input.country ? { country: input.country } : {}),
      });
    }

    const { value, change } = await this.changeLog.record(actor, "update_stop", async ({ repos, scope }) => {
      const stop = await requireStop(repos, stopId);
      const it = await requireItinerary(repos, stop.itineraryId);
      await scope.itinerary(it.id);
      await repos.itineraries.updateStop(stop.id, {
        ...(place ? { placeName: place.name, lat: place.lat, lon: place.lon } : {}),
        ...(input.nights !== undefined ? { nights: input.nights } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });

      const parts: string[] = [];
      if (place && place.name !== stop.placeName) parts.push(place.name);
      if (input.nights !== undefined && input.nights !== stop.nights) parts.push(nightsText(input.nights));
      const summary =
        parts.length > 0
          ? `Changed ${stop.placeName} to ${parts.join(", ")} in "${it.name}"`
          : `Updated ${stop.placeName} in "${it.name}"`;
      return { value: it.id, summary };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  /**
   * Moves the stop row itself, so its id and ideas stay. Positions stay
   * 0..n-1 in both itineraries.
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

      const fromOrder = from.stops.map((s) => s.id).filter((id) => id !== stop.id);
      if (to.id === from.id) {
        checkPosition(input.position, fromOrder.length, "(0 is the first stop)");
        await scope.itinerary(from.id);
        fromOrder.splice(input.position, 0, stop.id);
        await repos.itineraries.placeStops(from.id, fromOrder);
        return {
          value: { toId: to.id, fromId: null },
          summary: `Moved ${stop.placeName} to stop ${input.position + 1} in "${from.name}"`,
        };
      }

      const toOrder = to.stops.map((s) => s.id);
      checkPosition(input.position, toOrder.length, "(the number of stops appends it)");
      await scope.itinerary(from.id);
      await scope.itinerary(to.id);
      toOrder.splice(input.position, 0, stop.id);
      await repos.itineraries.placeStops(to.id, toOrder);
      await repos.itineraries.placeStops(from.id, fromOrder);
      return {
        value: { toId: to.id, fromId: from.id },
        summary: `Moved ${stop.placeName} from "${from.name}" to "${to.name}"`,
      };
    });
    const itinerary = await this.views.get(value.toId);
    return {
      changeId: change.id,
      itinerary,
      ...(value.fromId ? { fromItinerary: await this.views.get(value.fromId) } : {}),
    };
  }

  async remove(actor: Actor, stopId: string): Promise<ItineraryMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_stop", async ({ repos, scope }) => {
      const stop = await requireStop(repos, stopId);
      const it = await requireItinerary(repos, stop.itineraryId);
      await scope.itinerary(it.id);
      await repos.itineraries.deleteStop(stop.id);
      await repos.itineraries.placeStops(
        it.id,
        it.stops.map((s) => s.id).filter((id) => id !== stop.id),
      );
      return { value: it.id, summary: `Removed ${stop.placeName} from "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }
}

/** Ideas for things to do at a stop. */
export class IdeaService {
  constructor(
    private readonly changeLog: ChangeLog,
    private readonly views: ItineraryViews,
  ) {}

  async add(
    actor: Actor,
    input: { stopId: string; title: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<ItineraryMutationResult & { ideaId: string }> {
    checkLink(input.link);
    const { value, change } = await this.changeLog.record(actor, "add_idea", async ({ repos, scope }) => {
      const stop = await requireStop(repos, input.stopId);
      const it = await requireItinerary(repos, stop.itineraryId);
      await scope.itinerary(it.id);
      const idea = await repos.itineraries.createIdea(stop.id, {
        title: input.title.trim(),
        note: input.note ?? "",
        link: input.link ?? null,
        bookAhead: input.bookAhead ?? false,
        position: stop.ideas.length,
      });
      return {
        value: { itineraryId: it.id, ideaId: idea.id },
        summary: `Added the idea "${idea.title}" to ${stop.placeName} in "${it.name}"`,
      };
    });
    return { changeId: change.id, ideaId: value.ideaId, itinerary: await this.views.get(value.itineraryId) };
  }

  async update(
    actor: Actor,
    ideaId: string,
    input: { title?: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<ItineraryMutationResult> {
    if (Object.values(input).every((v) => v === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give a title, note, link or bookAhead.");
    }
    checkLink(input.link);
    const { value, change } = await this.changeLog.record(actor, "update_idea", async ({ repos, scope }) => {
      const { idea, stop, itinerary } = await this.locate(repos, ideaId);
      await scope.itinerary(itinerary.id);
      await repos.itineraries.updateIdea(idea.id, {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.link !== undefined ? { link: input.link } : {}),
        ...(input.bookAhead !== undefined ? { bookAhead: input.bookAhead } : {}),
      });
      return {
        value: itinerary.id,
        summary: `Updated the idea "${idea.title}" at ${stop.placeName} in "${itinerary.name}"`,
      };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  async remove(actor: Actor, ideaId: string): Promise<ItineraryMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_idea", async ({ repos, scope }) => {
      const { idea, stop, itinerary } = await this.locate(repos, ideaId);
      await scope.itinerary(itinerary.id);
      await repos.itineraries.deleteIdea(idea.id);
      await repos.itineraries.placeIdeas(
        stop.id,
        stop.ideas.map((i) => i.id).filter((id) => id !== idea.id),
      );
      return {
        value: itinerary.id,
        summary: `Removed the idea "${idea.title}" from ${stop.placeName} in "${itinerary.name}"`,
      };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  private async locate(repos: Repositories, ideaId: string) {
    const idea = await repos.itineraries.findIdea(ideaId);
    if (!idea) throw new ToolError("not_found", `No idea with id "${ideaId}". Use get_itinerary to see a stop's ideas.`);
    const stop = await requireStop(repos, idea.stopId);
    const itinerary = await requireItinerary(repos, stop.itineraryId);
    return { idea, stop, itinerary };
  }
}
