// Places (decision 48): every location used now or earlier in a trip's
// itineraries. A stop points at a place, so the place's name, coordinates,
// description, star, ideas and comments are the same in every itinerary that
// uses it. This file has the place itself, its comments and ideas, and the
// find-or-create rule that turns a stop's place as a caller gives it into a
// place of the trip.
import { greatCircleMeters } from "../geo/math.js";
import type {
  CommentRecord,
  IdeaRecord,
  NewIdea,
  PlaceFields,
  PlaceRecord,
  PlaceRow,
  PlaceUse,
  Repositories,
  Store,
} from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog, MutationScope } from "./change-log.js";
import { roundCoord, type GeocodingService } from "./geocoding.js";

// --- Views -------------------------------------------------------------------

export interface IdeaView {
  id: string;
  title: string;
  note: string;
  link: string | null;
  bookAhead: boolean;
  position: number;
}

export function ideaView(i: IdeaRecord): IdeaView {
  return { id: i.id, title: i.title, note: i.note, link: i.link, bookAhead: i.bookAhead, position: i.position };
}

export interface CommentView {
  id: string;
  /** Who wrote it: a person (by name) or the assistant. */
  author: Actor;
  text: string;
  createdAt: string;
  updatedAt: string;
}

function commentView(c: CommentRecord): CommentView {
  return {
    id: c.id,
    author: { kind: c.authorKind, label: c.authorLabel },
    text: c.text,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/** One stop at a place. */
export interface PlaceUseView {
  itineraryId: string;
  itineraryName: string;
  stopId: string;
  nights: number;
}

/** A place as list_places gives it. */
export interface PlaceSummary {
  id: string;
  tripId: string;
  name: string;
  lat: number;
  lon: number;
  description: string;
  starred: boolean;
  ideasCount: number;
  commentsCount: number;
  /** Every stop at this place, by itinerary then position; empty when no itinerary uses it. */
  usedIn: PlaceUseView[];
  createdAt: string;
  updatedAt: string;
}

/** A place as get_place gives it: the summary plus the ideas and comments themselves. */
export interface PlaceDetail extends PlaceSummary {
  ideas: IdeaView[];
  /** Oldest first. */
  comments: CommentView[];
}

/** A place in get_trip's compact list. */
export interface PlaceCompact {
  id: string;
  name: string;
  starred: boolean;
  /** How many itineraries use it. */
  usedInCount: number;
}

export interface PlaceMutationResult {
  changeId: string;
  place: PlaceDetail;
}

function summary(p: PlaceRecord, uses: PlaceUse[]): PlaceSummary {
  return {
    id: p.id,
    tripId: p.tripId,
    name: p.name,
    lat: p.lat,
    lon: p.lon,
    description: p.description,
    starred: p.starred,
    ideasCount: p.ideas.length,
    commentsCount: p.comments.length,
    usedIn: uses
      .filter((u) => u.placeId === p.id)
      .map((u) => ({ itineraryId: u.itineraryId, itineraryName: u.itineraryName, stopId: u.stopId, nights: u.nights })),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function detail(p: PlaceRecord, uses: PlaceUse[]): PlaceDetail {
  return { ...summary(p, uses), ideas: p.ideas.map(ideaView), comments: p.comments.map(commentView) };
}

/** Starred first, then by name (ignoring case), then oldest first. */
function byStarThenName(a: PlaceSummary, b: PlaceSummary): number {
  return (
    Number(b.starred) - Number(a.starred) ||
    a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/** The trip's places in list order (starred first, then by name), with where each is used. */
export async function listPlaces(repos: Pick<Repositories, "places">, tripId: string): Promise<PlaceSummary[]> {
  const places = await repos.places.listByTrip(tripId);
  const uses = await repos.places.uses(places.map((p) => p.id));
  return places.map((p) => summary(p, uses)).sort(byStarThenName);
}

export function placeCompact(p: PlaceSummary): PlaceCompact {
  return {
    id: p.id,
    name: p.name,
    starred: p.starred,
    usedInCount: new Set(p.usedIn.map((u) => u.itineraryId)).size,
  };
}

/** "A", "A" and "B", "A", "B" and "C": itinerary names for a sentence. */
function quotedList(names: string[]): string {
  const q = names.map((n) => `"${n}"`);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Same title (ignoring case and spaces around it) and the same link: the same idea. */
export function sameIdea(a: { title: string; link?: string | null }, b: { title: string; link?: string | null }): boolean {
  return sameName(a.title, b.title) && (a.link ?? null) === (b.link ?? null);
}

/**
 * How far an existing place of the trip with the same name may be from the
 * coordinates given and still be the same place. A model that types Bath's
 * coordinates from memory lands within a few kilometres of the geocoder's
 * Bath; two different towns of the same name are much further apart.
 */
const SAME_NAME_RADIUS_M = 5_000;

// --- Find or create ----------------------------------------------------------

/** A stop's place as a caller gives it; exactly one of placeId, placeName and copyFromStopId. */
export interface PlaceRef {
  placeId?: string;
  placeName?: string;
  /** Use the place of this stop (of the same trip). */
  copyFromStopId?: string;
  lat?: number;
  lon?: number;
  country?: string;
  /** Only used when the place is created; an existing place keeps its own. */
  description?: string;
}

/**
 * A PlaceRef after the checks and the lookup, which happen outside the
 * change's transaction because geocoding is a network call. Which place it
 * is gets decided inside the change.
 */
export type PreparedPlace = { label: string; description?: string } & (
  | { kind: "id"; placeId: string }
  | { kind: "stop"; stopId: string }
  | { kind: "point"; name: string; lat: number; lon: number }
);

export interface ResolvedPlaceRef {
  place: PlaceRow;
  created: boolean;
  /** Sentences for the caller: what was reused and what was not applied. */
  notices: string[];
  /** For copyFromStopId: the nights of that stop. */
  sourceNights?: number;
}

// --- The service -------------------------------------------------------------

export class PlaceService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly geocoding: GeocodingService,
  ) {}

  async list(tripId: string): Promise<PlaceSummary[]> {
    await this.requireTrip(tripId);
    return listPlaces(this.store, tripId);
  }

  async get(placeId: string): Promise<PlaceDetail> {
    return this.detailOf(this.store, placeId);
  }

  /**
   * Checks a stop's place and looks it up when it is a new name. A name
   * without coordinates that exactly one place of the trip already has is
   * that place, without a lookup. `label` names the stop in messages.
   */
  async prepare(tripId: string, ref: PlaceRef, label: string): Promise<PreparedPlace> {
    const placeId = ref.placeId?.trim();
    const placeName = ref.placeName?.trim();
    const stopId = ref.copyFromStopId?.trim();
    const given = [placeId, placeName, stopId].filter(Boolean).length;
    const base = { label, ...(ref.description !== undefined ? { description: ref.description } : {}) };
    if (given !== 1) {
      throw new ToolError(
        "invalid_input",
        `${label} needs exactly one of placeId (a place of this trip, from list_places), placeName (a place by name, found or added) or copyFromStopId (the place of an existing stop).`,
      );
    }
    const coords = ref.lat !== undefined || ref.lon !== undefined || ref.country !== undefined;
    if (!placeName) {
      if (coords) {
        throw new ToolError(
          "invalid_input",
          `${label} uses an existing place, which keeps its own coordinates: leave out lat, lon and country, or give placeName instead. To move a place, use update_place.`,
        );
      }
      return placeId ? { ...base, kind: "id", placeId } : { ...base, kind: "stop", stopId: stopId! };
    }
    if (ref.lat === undefined && ref.lon === undefined) {
      const named = (await this.store.places.listByTrip(tripId)).filter((p) => sameName(p.name, placeName));
      if (named.length === 1) return { ...base, kind: "id", placeId: named[0]!.id };
    }
    const point = await this.geocoding.resolve({
      name: placeName,
      ...(ref.lat !== undefined ? { lat: ref.lat } : {}),
      ...(ref.lon !== undefined ? { lon: ref.lon } : {}),
      ...(ref.country ? { country: ref.country } : {}),
    });
    return { ...base, kind: "point", ...point };
  }

  /**
   * Inside a change: the place a prepared ref stands for, found or created,
   * and declared in the change's scope. A point is the trip's place at the
   * same coordinates, else its place of the same name within a few
   * kilometres, else a new place. An existing place is never changed here:
   * a description given for it is not applied, and a notice says so.
   */
  async resolveIn(repos: Repositories, scope: MutationScope, tripId: string, p: PreparedPlace): Promise<ResolvedPlaceRef> {
    const notices: string[] = [];
    const keptDescription = (place: PlaceRow) => {
      if (p.description !== undefined && p.description.trim() !== place.description.trim()) {
        notices.push(
          `${place.name} was already a place of this trip, so its description was kept (places share one description); use update_place to change it.`,
        );
      }
    };

    if (p.kind === "id") {
      const place = await repos.places.findById(p.placeId);
      if (!place || place.tripId !== tripId) {
        throw new ToolError(
          "not_found",
          `${p.label}: this trip has no place with id "${p.placeId}". Use list_places to see the trip's places, or give placeName.`,
          { placeId: p.placeId },
        );
      }
      await scope.place(place.id);
      keptDescription(place);
      return { place, created: false, notices };
    }

    if (p.kind === "stop") {
      const stop = await repos.itineraries.findStop(p.stopId);
      if (!stop) {
        throw new ToolError(
          "not_found",
          `${p.label}: there is no stop with id "${p.stopId}" to copy. Use get_itinerary to see the stop ids of this trip's itineraries.`,
          { copyFromStopId: p.stopId },
        );
      }
      if (stop.place.tripId !== tripId) {
        throw new ToolError(
          "invalid_input",
          `${p.label}: stop "${p.stopId}" (${stop.place.name}) belongs to another trip, and copyFromStopId only uses stops of the same trip. Give placeName to add ${stop.place.name} to this trip.`,
          { copyFromStopId: p.stopId },
        );
      }
      await scope.place(stop.placeId);
      keptDescription(stop.place);
      return { place: stop.place, created: false, notices, sourceNights: stop.nights };
    }

    const [atPoint] = await repos.places.findAt(tripId, p.lat, p.lon);
    if (atPoint) {
      await scope.place(atPoint.id);
      if (!sameName(atPoint.name, p.name)) {
        notices.push(
          `Used the trip's place ${atPoint.name}, which is at the same spot as "${p.name}"; use update_place to rename it.`,
        );
      }
      keptDescription(atPoint);
      return { place: atPoint, created: false, notices };
    }
    const near = (await repos.places.listByTrip(tripId))
      .filter((pl) => sameName(pl.name, p.name))
      .map((pl) => ({ pl, m: greatCircleMeters(pl, p) }))
      .filter((x) => x.m <= SAME_NAME_RADIUS_M)
      .sort((a, b) => a.m - b.m)[0];
    if (near) {
      await scope.place(near.pl.id);
      notices.push(
        `Used the trip's place ${near.pl.name}, ${(near.m / 1000).toFixed(1)} km from the coordinates given; use update_place to move it.`,
      );
      keptDescription(near.pl);
      return { place: near.pl, created: false, notices };
    }
    const created = await repos.places.create(tripId, {
      name: p.name,
      lat: p.lat,
      lon: p.lon,
      description: p.description ?? "",
    });
    scope.createdPlace(created.id, tripId);
    return { place: created, created: true, notices };
  }

  /**
   * Inside a change: appends ideas to a place that is already in scope,
   * leaving out those it already has (same title and link), so naming a
   * shared place twice does not double its ideas.
   */
  async appendIdeas(repos: Repositories, placeId: string, ideas: NewIdea[]): Promise<void> {
    if (ideas.length === 0) return;
    const place = await repos.places.findById(placeId);
    if (!place) return;
    const have: Array<{ title: string; link?: string | null }> = [...place.ideas];
    let position = place.ideas.length;
    for (const idea of ideas) {
      if (have.some((h) => sameIdea(h, idea))) continue;
      await repos.places.createIdea(placeId, { ...idea, title: idea.title.trim(), position: position++ });
      have.push(idea);
    }
  }

  // --- Mutations of a place ----------------------------------------------------

  /** A place collected before any itinerary uses it. Refused when the trip already has it. */
  async create(
    actor: Actor,
    input: { tripId: string; name: string; lat?: number; lon?: number; country?: string; description?: string },
  ): Promise<PlaceMutationResult> {
    await this.requireTrip(input.tripId);
    const point = await this.geocoding.resolve({
      name: input.name,
      ...(input.lat !== undefined ? { lat: input.lat } : {}),
      ...(input.lon !== undefined ? { lon: input.lon } : {}),
      ...(input.country ? { country: input.country } : {}),
    });
    const { value, change } = await this.changeLog.record(actor, "create_place", async ({ repos, scope }) => {
      const existing = await this.matchFor(repos, input.tripId, point);
      if (existing) {
        throw new ToolError(
          "conflict",
          `${existing.name} is already a place of this trip; use update_place to change it.`,
          { placeId: existing.id },
        );
      }
      const place = await repos.places.create(input.tripId, {
        name: point.name,
        lat: point.lat,
        lon: point.lon,
        description: input.description ?? "",
      });
      scope.createdPlace(place.id, input.tripId);
      return { value: place.id, summary: `Added the place ${place.name}` };
    });
    return { changeId: change.id, place: await this.get(value) };
  }

  /**
   * Changes the place itself, so every itinerary that uses it changes with
   * it. A new name keeps the coordinates; moving takes lat and lon.
   */
  async update(
    actor: Actor,
    placeId: string,
    input: { name?: string; lat?: number; lon?: number; description?: string; starred?: boolean },
  ): Promise<PlaceMutationResult> {
    const keys = ["name", "lat", "lon", "description", "starred"] as const;
    if (keys.every((k) => input[k] === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give a name, lat and lon, a description or starred.");
    }
    if ((input.lat === undefined) !== (input.lon === undefined)) {
      throw new ToolError("invalid_input", "Give both lat and lon to move a place.");
    }
    const name = input.name?.trim();
    if (name !== undefined && !name) throw new ToolError("invalid_input", "The name cannot be empty.");

    const { change } = await this.changeLog.record(actor, "update_place", async ({ repos, scope }) => {
      const place = await this.requirePlace(repos, placeId);
      await scope.place(place.id);
      const fields: Partial<PlaceFields> = {};
      if (name !== undefined) fields.name = name;
      if (input.description !== undefined) fields.description = input.description;
      if (input.starred !== undefined) fields.starred = input.starred;
      if (input.lat !== undefined && input.lon !== undefined) {
        const lat = roundCoord(input.lat);
        const lon = roundCoord(input.lon);
        const other = (await repos.places.findAt(place.tripId, lat, lon)).find((p) => p.id !== place.id);
        if (other) {
          throw new ToolError(
            "conflict",
            `${other.name} is already at those coordinates. To use it instead of ${place.name} in an itinerary, use update_stop with its placeId.`,
            { placeId: other.id },
          );
        }
        fields.lat = lat;
        fields.lon = lon;
      }
      await repos.places.update(place.id, fields);
      return { value: null, summary: updateSummary(place, fields) };
    });
    return { changeId: change.id, place: await this.get(placeId) };
  }

  /** Only a place that no stop uses; it comes back with undo_last_change. */
  async delete(actor: Actor, placeId: string): Promise<{ changeId: string; tripId: string; deletedPlaceId: string }> {
    const { value, change } = await this.changeLog.record(actor, "delete_place", async ({ repos, scope }) => {
      const place = await this.requirePlace(repos, placeId);
      const uses = await repos.places.uses([place.id]);
      if (uses.length > 0) {
        const names = [...new Set(uses.map((u) => u.itineraryName))];
        throw new ToolError(
          "conflict",
          `${place.name} is still used in ${quotedList(names)}; remove it from ${names.length === 1 ? "that itinerary" : "those itineraries"} first (remove_stop, or update_stop to use another place).`,
          { itineraryIds: [...new Set(uses.map((u) => u.itineraryId))] },
        );
      }
      await scope.place(place.id);
      await repos.places.delete(place.id);
      return { value: place.tripId, summary: `Deleted the place ${place.name}` };
    });
    return { changeId: change.id, tripId: value, deletedPlaceId: placeId };
  }

  // --- Comments ------------------------------------------------------------------

  /** Written by the actor: a person by name, or the assistant. */
  async addComment(actor: Actor, placeId: string, text: string): Promise<PlaceMutationResult & { commentId: string }> {
    const body = checkText(text);
    const { value, change } = await this.changeLog.record(actor, "add_place_comment", async ({ repos, scope }) => {
      const place = await this.requirePlace(repos, placeId);
      await scope.place(place.id);
      const comment = await repos.places.createComment(place.id, {
        authorKind: actor.kind,
        authorLabel: actor.label,
        text: body,
      });
      return { value: comment.id, summary: `${actor.label} commented on ${place.name}` };
    });
    return { changeId: change.id, commentId: value, place: await this.get(placeId) };
  }

  async updateComment(actor: Actor, commentId: string, text: string): Promise<PlaceMutationResult> {
    const body = checkText(text);
    const { value, change } = await this.changeLog.record(actor, "update_place_comment", async ({ repos, scope }) => {
      const { comment, place } = await this.locateComment(repos, commentId);
      await scope.place(place.id);
      await repos.places.updateComment(comment.id, body);
      return { value: place.id, summary: `${actor.label} edited a comment on ${place.name}` };
    });
    return { changeId: change.id, place: await this.get(value) };
  }

  async removeComment(actor: Actor, commentId: string): Promise<PlaceMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_place_comment", async ({ repos, scope }) => {
      const { place } = await this.locateComment(repos, commentId);
      await scope.place(place.id);
      await repos.places.deleteComment(commentId);
      return { value: place.id, summary: `${actor.label} removed a comment on ${place.name}` };
    });
    return { changeId: change.id, place: await this.get(value) };
  }

  // --- Helpers -------------------------------------------------------------------

  /** The trip's place that a new point would be, by the find-or-create rule; null when none. */
  private async matchFor(repos: Repositories, tripId: string, p: { name: string; lat: number; lon: number }) {
    const [atPoint] = await repos.places.findAt(tripId, p.lat, p.lon);
    if (atPoint) return atPoint;
    return (
      (await repos.places.listByTrip(tripId)).find(
        (pl) => sameName(pl.name, p.name) && greatCircleMeters(pl, p) <= SAME_NAME_RADIUS_M,
      ) ?? null
    );
  }

  private async detailOf(repos: Pick<Repositories, "places">, placeId: string): Promise<PlaceDetail> {
    const place = await this.requirePlace(repos, placeId);
    return detail(place, await repos.places.uses([place.id]));
  }

  private async requirePlace(repos: Pick<Repositories, "places">, placeId: string): Promise<PlaceRecord> {
    const place = await repos.places.findById(placeId);
    if (!place) {
      throw new ToolError("not_found", `No place with id "${placeId}". Use list_places to see a trip's places.`);
    }
    return place;
  }

  private async locateComment(repos: Repositories, commentId: string) {
    const comment = await repos.places.findComment(commentId);
    if (!comment) {
      throw new ToolError("not_found", `No comment with id "${commentId}". Use get_place to see a place's comments.`);
    }
    return { comment, place: await this.requirePlace(repos, comment.placeId) };
  }

  private async requireTrip(tripId: string): Promise<void> {
    if (!(await this.store.trips.findById(tripId))) {
      throw new ToolError("not_found", `No trip with id "${tripId}". Use list_trips to see the trips.`);
    }
  }
}

function checkText(text: string): string {
  const body = text.trim();
  if (!body) throw new ToolError("invalid_input", "A comment needs some text.");
  return body;
}

/** "Starred Bath", "Renamed Bath to Bath Spa", "Updated Bath: description, coordinates". */
function updateSummary(place: PlaceRow, f: Partial<PlaceFields>): string {
  const parts: string[] = [];
  if (f.name !== undefined && f.name !== place.name) parts.push("name");
  if (f.description !== undefined && f.description !== place.description) parts.push("description");
  if ((f.lat !== undefined && f.lat !== place.lat) || (f.lon !== undefined && f.lon !== place.lon)) parts.push("coordinates");
  const starChange = f.starred !== undefined && f.starred !== place.starred;
  if (parts.length === 0) {
    if (f.starred !== undefined) return `${f.starred ? "Starred" : "Unstarred"} ${place.name}`;
    return `Updated ${place.name}`;
  }
  if (parts.length === 1 && !starChange) {
    if (parts[0] === "name") return `Renamed ${place.name} to ${f.name}`;
    if (parts[0] === "description") return `Changed the description of ${place.name}`;
    return `Moved ${place.name} on the map`;
  }
  if (starChange) parts.push(f.starred ? "starred" : "unstarred");
  return `Updated ${place.name}: ${parts.join(", ")}`;
}

// --- Ideas ---------------------------------------------------------------------

/** Ideas for things to do at a place, shared by every itinerary that uses it. */
export class IdeaService {
  constructor(
    private readonly changeLog: ChangeLog,
    private readonly places: PlaceService,
  ) {}

  /** At a place (placeId), or at the place of a stop (stopId). */
  async add(
    actor: Actor,
    input: { placeId?: string; stopId?: string; title: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<PlaceMutationResult & { ideaId: string }> {
    checkLink(input.link);
    const placeId = input.placeId?.trim();
    const stopId = input.stopId?.trim();
    if (Boolean(placeId) === Boolean(stopId)) {
      throw new ToolError(
        "invalid_input",
        "Give placeId (a place of the trip, from list_places or get_itinerary) or stopId (the idea goes to that stop's place), not both.",
      );
    }
    const { value, change } = await this.changeLog.record(actor, "add_idea", async ({ repos, scope }) => {
      let target = placeId;
      if (stopId) {
        const stop = await repos.itineraries.findStop(stopId);
        if (!stop) throw new ToolError("not_found", `No stop with id "${stopId}". Use get_itinerary to see an itinerary's stops.`);
        target = stop.placeId;
      }
      const place = await repos.places.findById(target!);
      if (!place) throw new ToolError("not_found", `No place with id "${target}". Use list_places to see a trip's places.`);
      await scope.place(place.id);
      const idea = await repos.places.createIdea(place.id, {
        title: input.title.trim(),
        note: input.note ?? "",
        link: input.link ?? null,
        bookAhead: input.bookAhead ?? false,
        position: place.ideas.length,
      });
      return { value: { placeId: place.id, ideaId: idea.id }, summary: `Added the idea "${idea.title}" to ${place.name}` };
    });
    return { changeId: change.id, ideaId: value.ideaId, place: await this.places.get(value.placeId) };
  }

  async update(
    actor: Actor,
    ideaId: string,
    input: { title?: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<PlaceMutationResult> {
    if (Object.values(input).every((v) => v === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give a title, note, link or bookAhead.");
    }
    checkLink(input.link);
    const { value, change } = await this.changeLog.record(actor, "update_idea", async ({ repos, scope }) => {
      const { idea, place } = await locateIdea(repos, ideaId);
      await scope.place(place.id);
      await repos.places.updateIdea(idea.id, {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.link !== undefined ? { link: input.link } : {}),
        ...(input.bookAhead !== undefined ? { bookAhead: input.bookAhead } : {}),
      });
      return { value: place.id, summary: `Updated the idea "${idea.title}" at ${place.name}` };
    });
    return { changeId: change.id, place: await this.places.get(value) };
  }

  async remove(actor: Actor, ideaId: string): Promise<PlaceMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_idea", async ({ repos, scope }) => {
      const { idea, place } = await locateIdea(repos, ideaId);
      await scope.place(place.id);
      await repos.places.deleteIdea(idea.id);
      await repos.places.placeIdeas(
        place.id,
        place.ideas.map((i) => i.id).filter((id) => id !== idea.id),
      );
      return { value: place.id, summary: `Removed the idea "${idea.title}" from ${place.name}` };
    });
    return { changeId: change.id, place: await this.places.get(value) };
  }
}

async function locateIdea(repos: Repositories, ideaId: string) {
  const idea = await repos.places.findIdea(ideaId);
  if (!idea) throw new ToolError("not_found", `No idea with id "${ideaId}". Use get_place to see a place's ideas.`);
  const place = await repos.places.findById(idea.placeId);
  if (!place) throw new ToolError("not_found", `No place with id "${idea.placeId}".`);
  return { idea, place };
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
