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
  PortUse,
  Repositories,
  Store,
} from "../repositories/types.js";
import type { PlaceImage } from "../images/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog, MutationScope } from "./change-log.js";
import { roundCoord, type GeocodingService } from "./geocoding.js";
import { imageRef, type ImageRef, type PlaceImageService, type PlaceImageSet } from "./place-images.js";
import type { IdeaKind } from "./idea-kinds.js";

// --- Views -------------------------------------------------------------------

export interface IdeaView {
  id: string;
  title: string;
  note: string;
  link: string | null;
  /** see | eat | do | transport | other (decision 58). */
  kind: IdeaKind;
  bookAhead: boolean;
  position: number;
}

export function ideaView(i: IdeaRecord): IdeaView {
  return { id: i.id, title: i.title, note: i.note, link: i.link, kind: i.kind, bookAhead: i.bookAhead, position: i.position };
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
export interface PlaceStopUse {
  /** A stop (decision 48). Older clients that read no `as` see the same fields as before. */
  as: "stop";
  itineraryId: string;
  itineraryName: string;
  stopId: string;
  nights: number;
}

/** A place as the departure or arrival point of a chosen connection (decision 59). */
export interface PlacePortUse {
  as: "port";
  itineraryId: string;
  itineraryName: string;
  connectionId: string;
  connectionName: string;
  /** "from": the connection departs here; "to": it arrives here. */
  end: "from" | "to";
}

export type PlaceUseView = PlaceStopUse | PlacePortUse;

/** A place as list_places gives it. */
export interface PlaceSummary {
  id: string;
  tripId: string;
  name: string;
  lat: number;
  lon: number;
  description: string;
  /** 0 to 3: 3 must see, 2 want to, 1 maybe, 0 none (decision 56). */
  stars: number;
  /**
   * @deprecated `stars > 0`, kept for one release while clients move to
   * `stars` (decision 56).
   */
  starred: boolean;
  /** For grouping, e.g. "Wales"; "" when unknown. */
  region: string;
  /** The country's name, e.g. "United Kingdom"; "" when unknown. */
  country: string;
  ideasCount: number;
  commentsCount: number;
  /**
   * Every stop at this place and every connection that departs or arrives
   * here, by itinerary then position; empty when no itinerary uses it.
   */
  usedIn: PlaceUseView[];
  /**
   * Used as a connection's terminal, station or airport (decision 59), so a
   * client can show it quietly in the places list. Derived, not stored.
   */
  usedAsPort: boolean;
  /** The cover picture (derived, decision 56); null when there is none (yet). */
  image: ImageRef | null;
  /** Pictures are still to be looked up; clients get a refresh event when they land. */
  imagesPending: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A place as get_place gives it: the summary plus the ideas, comments and pictures themselves. */
export interface PlaceDetail extends PlaceSummary {
  ideas: IdeaView[];
  /** Oldest first. */
  comments: CommentView[];
  /** The pictures shown, cover first (derived from the image provider's answer). */
  images: PlaceImage[];
  /** The pictures a person hid; offered again with update_place hiddenImageUrls. */
  hiddenImages: PlaceImage[];
  /** The chosen cover's URL; null = the provider's first picture. */
  coverImageUrl: string | null;
}

/** A place in get_trip's compact list. */
export interface PlaceCompact {
  id: string;
  name: string;
  stars: number;
  /** @deprecated `stars > 0`; see PlaceSummary. */
  starred: boolean;
  region: string;
  /** How many itineraries use it. */
  usedInCount: number;
}

export interface PlaceMutationResult {
  changeId: string;
  place: PlaceDetail;
}

const NO_IMAGES: PlaceImageSet = { images: [], hidden: [], pending: false };

/** The two kinds of use of a place, by itinerary, then position in it. */
interface Uses {
  stops: PlaceUse[];
  ports: PortUse[];
}

function usedIn(placeId: string, uses: Uses): PlaceUseView[] {
  const all = [
    ...uses.stops
      .filter((u) => u.placeId === placeId)
      .map((u) => ({
        order: [u.itineraryPosition, u.stopPosition] as const,
        itineraryId: u.itineraryId,
        view: { as: "stop" as const, itineraryId: u.itineraryId, itineraryName: u.itineraryName, stopId: u.stopId, nights: u.nights },
      })),
    ...uses.ports
      .filter((u) => u.placeId === placeId)
      .map((u) => ({
        order: [u.itineraryPosition, u.position] as const,
        itineraryId: u.itineraryId,
        view: {
          as: "port" as const,
          itineraryId: u.itineraryId,
          itineraryName: u.itineraryName,
          connectionId: u.connectionId,
          connectionName: u.connectionName,
          end: u.end,
        },
      })),
  ];
  // Itineraries in the order the stops came (the repositories sort them the
  // same way), then by position in the itinerary.
  const itineraryOrder = [...new Set([...uses.stops, ...uses.ports].map((u) => u.itineraryId))];
  return all
    .sort(
      (a, b) =>
        a.order[0] - b.order[0] ||
        itineraryOrder.indexOf(a.itineraryId) - itineraryOrder.indexOf(b.itineraryId) ||
        a.order[1] - b.order[1],
    )
    .map((x) => x.view);
}

function summary(p: PlaceRecord, uses: Uses, images: PlaceImageSet): PlaceSummary {
  const cover = images.images[0];
  return {
    id: p.id,
    tripId: p.tripId,
    name: p.name,
    lat: p.lat,
    lon: p.lon,
    description: p.description,
    stars: p.stars,
    starred: p.stars > 0,
    region: p.region,
    country: p.country,
    ideasCount: p.ideas.length,
    commentsCount: p.comments.length,
    usedIn: usedIn(p.id, uses),
    usedAsPort: uses.ports.some((u) => u.placeId === p.id),
    image: cover ? imageRef(cover) : null,
    imagesPending: images.pending,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function detail(p: PlaceRecord, uses: Uses, images: PlaceImageSet): PlaceDetail {
  return {
    ...summary(p, uses, images),
    ideas: p.ideas.map(ideaView),
    comments: p.comments.map(commentView),
    images: images.images,
    hiddenImages: images.hidden,
    coverImageUrl: p.coverImageUrl,
  };
}

/** Most stars first, then by name (ignoring case), then oldest first. */
function byStarsThenName(a: PlaceSummary, b: PlaceSummary): number {
  return (
    b.stars - a.stars ||
    a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/** The trip's places in list order (most stars first, then by name), with where each is used and its cover. */
export async function listPlaces(
  repos: Pick<Repositories, "places">,
  images: PlaceImageService,
  tripId: string,
): Promise<PlaceSummary[]> {
  const places = await repos.places.listByTrip(tripId);
  const ids = places.map((p) => p.id);
  const uses = { stops: await repos.places.uses(ids), ports: await repos.places.portUses(ids) };
  const pictures = await images.forPlaces(places);
  return places.map((p) => summary(p, uses, pictures.get(p.id) ?? NO_IMAGES)).sort(byStarsThenName);
}

export function placeCompact(p: PlaceSummary): PlaceCompact {
  return {
    id: p.id,
    name: p.name,
    stars: p.stars,
    starred: p.stars > 0,
    region: p.region,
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

/** A stop's (or a connection end's) place as a caller gives it; exactly one of placeId, placeName and copyFromStopId. */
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
  | { kind: "point"; name: string; lat: number; lon: number; region?: string; country?: string }
);

/** Region and country for a new place, when the lookup gave them; otherwise left to the background fill. */
function regionOf(p: { region?: string; country?: string }): { region?: string; country?: string } {
  return p.region !== undefined || p.country !== undefined ? { region: p.region ?? "", country: p.country ?? "" } : {};
}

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
    private readonly images: PlaceImageService,
  ) {}

  async list(tripId: string): Promise<PlaceSummary[]> {
    await this.requireTrip(tripId);
    return listPlaces(this.store, this.images, tripId);
  }

  /**
   * Forgets the place's cached pictures and looks them up again in the
   * background. Not a change to the trip: the pictures are derived, and the
   * person's choices (hidden, cover) stay.
   */
  async refreshImages(placeId: string): Promise<PlaceDetail> {
    const place = await this.requirePlace(this.store, placeId);
    if (this.images.providerId === null) {
      throw new ToolError("unavailable", "Pictures are turned off on this server (IMAGES_PROVIDER=none), so there is nothing to refresh.");
    }
    await this.images.refresh(place);
    return this.get(placeId);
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
      ...regionOf(p),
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
        ...regionOf(point),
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
  async update(actor: Actor, placeId: string, input: PlaceUpdateInput): Promise<PlaceMutationResult> {
    const keys = [
      "name",
      "lat",
      "lon",
      "description",
      "stars",
      "starred",
      "region",
      "country",
      "coverImageUrl",
      "hiddenImageUrls",
    ] as const;
    if (keys.every((k) => input[k] === undefined)) {
      throw new ToolError(
        "invalid_input",
        "Nothing to update: give a name, lat and lon, a description, stars, a region or country, coverImageUrl or hiddenImageUrls.",
      );
    }
    if ((input.lat === undefined) !== (input.lon === undefined)) {
      throw new ToolError("invalid_input", "Give both lat and lon to move a place.");
    }
    const name = input.name?.trim();
    if (name !== undefined && !name) throw new ToolError("invalid_input", "The name cannot be empty.");
    if (input.stars !== undefined && !(Number.isInteger(input.stars) && input.stars >= 0 && input.stars <= 3)) {
      throw new ToolError("invalid_input", "stars is a whole number from 0 to 3.");
    }
    const resetRegion = input.region === null || input.country === null;
    if (resetRegion && (typeof input.region === "string" || typeof input.country === "string")) {
      throw new ToolError(
        "invalid_input",
        "Give region and country as text to set them, or null to have them looked up again, not both at once.",
      );
    }
    // Only pictures the provider offered for this place (or ones already
    // hidden): the assistant cannot put an outside URL in front of the
    // people's browser this way (decision 56).
    if (input.coverImageUrl !== undefined || input.hiddenImageUrls !== undefined) {
      const current = await this.requirePlace(this.store, placeId);
      const offered = new Set([...(await this.images.offered(current)).map((i) => i.url), ...current.hiddenImageUrls]);
      const unknown = [...(input.hiddenImageUrls ?? []), ...(input.coverImageUrl ? [input.coverImageUrl] : [])].find(
        (url) => !offered.has(url),
      );
      if (unknown !== undefined) {
        throw new ToolError(
          "invalid_input",
          `"${unknown}" is not one of the pictures offered for ${current.name}; use a url from get_place's images or hiddenImages.`,
          { url: unknown },
        );
      }
      if (input.coverImageUrl && (input.hiddenImageUrls ?? current.hiddenImageUrls).includes(input.coverImageUrl)) {
        throw new ToolError("invalid_input", "A hidden picture cannot be the cover; show it again first (hiddenImageUrls).");
      }
    }

    const { change } = await this.changeLog.record(actor, "update_place", async ({ repos, scope }) => {
      const place = await this.requirePlace(repos, placeId);
      await scope.place(place.id);
      const fields: Partial<PlaceFields> = {};
      if (name !== undefined) fields.name = name;
      if (input.description !== undefined) fields.description = input.description;
      if (input.stars !== undefined) fields.stars = input.stars;
      // The boolean of before stars, for one release: a star (1 when there
      // was none, else the stars stay) or none.
      else if (input.starred !== undefined) fields.stars = input.starred ? Math.max(place.stars, 1) : 0;
      if (input.coverImageUrl !== undefined) fields.coverImageUrl = input.coverImageUrl;
      if (input.hiddenImageUrls !== undefined) fields.hiddenImageUrls = [...new Set(input.hiddenImageUrls)];
      // Region and country typed by a person win over any lookup until the
      // place moves or they are set to null (decision 56).
      if (resetRegion) {
        Object.assign(fields, { region: "", country: "", regionSource: "" });
      } else if (input.region !== undefined || input.country !== undefined) {
        if (input.region !== undefined) fields.region = input.region!.trim();
        if (input.country !== undefined) fields.country = input.country!.trim();
        fields.regionSource = "manual";
      }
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
        // Somewhere else: the old region may be wrong. Looked up again in
        // the background, unless this call sets it by hand.
        const moved = lat !== place.lat || lon !== place.lon;
        if (moved && fields.regionSource !== "manual") Object.assign(fields, { region: "", country: "", regionSource: "" });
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
      const stops = await repos.places.uses([place.id]);
      const ports = await repos.places.portUses([place.id]);
      if (stops.length > 0 || ports.length > 0) {
        const names = [...new Set([...stops, ...ports].map((u) => u.itineraryName))];
        const how =
          ports.length === 0
            ? "remove_stop, or update_stop to use another place"
            : stops.length === 0
              ? "it is a connection's departure or arrival point: remove_connection, or update_connection to use another place"
              : "remove_stop or remove_connection, or update_stop or update_connection to use another place";
        throw new ToolError(
          "conflict",
          `${place.name} is still used in ${quotedList(names)}; remove it from ${names.length === 1 ? "that itinerary" : "those itineraries"} first (${how}).`,
          { itineraryIds: [...new Set([...stops, ...ports].map((u) => u.itineraryId))] },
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
    const pictures = await this.images.forPlaces([place]);
    const uses = { stops: await repos.places.uses([place.id]), ports: await repos.places.portUses([place.id]) };
    return detail(place, uses, pictures.get(place.id) ?? NO_IMAGES);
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

/** What update_place takes (decision 56 for stars, region and pictures). */
export interface PlaceUpdateInput {
  name?: string;
  lat?: number;
  lon?: number;
  description?: string;
  /** 0 to 3. */
  stars?: number;
  /** @deprecated For one release: true = a star (1 when there were none), false = no stars. `stars` wins. */
  starred?: boolean;
  /** Typed by a person; null = look it up again (with country). */
  region?: string | null;
  country?: string | null;
  /** One of the place's pictures; null = the provider's first. */
  coverImageUrl?: string | null;
  /** The whole list of hidden pictures (an empty list shows them all). */
  hiddenImageUrls?: string[];
}

const starWord = (n: number) => `${n} star${n === 1 ? "" : "s"}`;

/**
 * One sentence for the change list: "Gave Bath 2 stars", "Removed Bath's
 * stars", "Renamed Bath to Bath Spa", "Hid a picture of Bath", "Updated
 * Bath: description, 2 stars".
 */
function updateSummary(place: PlaceRow, f: Partial<PlaceFields>): string {
  const name = place.name;
  const parts: Array<{ part: string; alone: string }> = [];
  if (f.name !== undefined && f.name !== name) parts.push({ part: "name", alone: `Renamed ${name} to ${f.name}` });
  if (f.description !== undefined && f.description !== place.description) {
    parts.push({ part: "description", alone: `Changed the description of ${name}` });
  }
  if ((f.lat !== undefined && f.lat !== place.lat) || (f.lon !== undefined && f.lon !== place.lon)) {
    parts.push({ part: "coordinates", alone: `Moved ${name} on the map` });
  }
  if (f.stars !== undefined && f.stars !== place.stars) {
    parts.push({
      part: f.stars > 0 ? starWord(f.stars) : "no stars",
      alone: f.stars > 0 ? `Gave ${name} ${starWord(f.stars)}` : `Removed ${name}'s stars`,
    });
  }
  if (f.regionSource === "manual" && (f.region !== undefined || f.country !== undefined)) {
    const where = [f.region ?? place.region, f.country ?? place.country].filter(Boolean).join(", ");
    parts.push({ part: "region", alone: where ? `Put ${name} in ${where}` : `Took ${name} out of its region` });
  } else if (f.regionSource === "" && place.regionSource === "manual" && f.lat === undefined) {
    parts.push({ part: "region", alone: `Let ${name}'s region be looked up again` });
  }
  if (f.coverImageUrl !== undefined && f.coverImageUrl !== place.coverImageUrl) {
    parts.push({
      part: "cover picture",
      alone: f.coverImageUrl ? `Chose a cover picture for ${name}` : `Went back to the first picture as ${name}'s cover`,
    });
  }
  if (f.hiddenImageUrls !== undefined) {
    const before = new Set(place.hiddenImageUrls);
    const after = new Set(f.hiddenImageUrls);
    const hid = [...after].filter((u) => !before.has(u)).length;
    const shown = [...before].filter((u) => !after.has(u)).length;
    if (hid || shown) {
      const alone =
        hid && shown
          ? `Changed which pictures of ${name} are hidden`
          : hid
            ? `Hid ${hid === 1 ? "a picture" : `${hid} pictures`} of ${name}`
            : `Showed ${shown === 1 ? "a hidden picture" : `${shown} hidden pictures`} of ${name} again`;
      parts.push({ part: "hidden pictures", alone });
    }
  }
  if (parts.length === 0) return `Updated ${name}`;
  if (parts.length === 1) return parts[0]!.alone;
  return `Updated ${name}: ${parts.map((p) => p.part).join(", ")}`;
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
    input: {
      placeId?: string;
      stopId?: string;
      title: string;
      note?: string;
      link?: string | null;
      kind?: IdeaKind;
      bookAhead?: boolean;
    },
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
        kind: input.kind ?? "other",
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
    input: { title?: string; note?: string; link?: string | null; kind?: IdeaKind; bookAhead?: boolean },
  ): Promise<PlaceMutationResult> {
    if (Object.values(input).every((v) => v === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give a title, note, link, kind or bookAhead.");
    }
    checkLink(input.link);
    const { value, change } = await this.changeLog.record(actor, "update_idea", async ({ repos, scope }) => {
      const { idea, place } = await locateIdea(repos, ideaId);
      await scope.place(place.id);
      await repos.places.updateIdea(idea.id, {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.link !== undefined ? { link: input.link } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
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
