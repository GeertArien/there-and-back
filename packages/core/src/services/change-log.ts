// The change log behind undo and live updates ("Change log and undo" in
// docs/decisions.md). Every mutation in core runs through `ChangeLog.record`:
// it snapshots the scope the mutation declares, runs it, snapshots the scope
// again, writes one Change row, all in one transaction, and then emits a trip
// event. Undo puts a change's `before` snapshot back, row by row, with the
// original ids.
import type {
  ChangeRecord,
  CommentRecord,
  ConnectionMode,
  ConnectionRow,
  CreatedBy,
  IdeaRecord,
  ItineraryRecord,
  ItineraryRow,
  ItineraryWithStopRows,
  PlaceRecord,
  PlaceRow,
  Repositories,
  Store,
  StopRow,
  TransportMode,
  TripFields,
  TripRole,
} from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { TripEvents } from "./events.js";
import { ideaKind } from "./idea-kinds.js";

// --- Snapshots ---------------------------------------------------------------
// Stored as JSON, so dates are ISO strings. Only what undo writes back is in
// here; `updatedAt` is left out because undo is itself an update (a
// comment's is kept: it says when its text was last edited).

/**
 * The snapshot format. 2 = places (decision 48). Snapshots without a
 * version were written before places existed; undo refuses them.
 */
export const SNAPSHOT_VERSION = 2;

interface TripSnapshot extends Omit<TripFields, "startDate"> {
  startDate: string | null;
}
interface StopSnapshot extends Omit<StopRow, "createdAt"> {
  createdAt: string;
}
interface ConnectionSnapshot extends Omit<ConnectionRow, "createdAt"> {
  createdAt: string;
}
interface ItinerarySnapshot extends Omit<ItineraryRow, "createdAt"> {
  createdAt: string;
  stops: StopSnapshot[];
  /**
   * Chosen connections (decision 59). Absent in snapshots written before
   * they existed, which means the itinerary had none; the format stays v 2.
   */
  connections?: ConnectionSnapshot[];
}
interface IdeaSnapshot extends Omit<IdeaRecord, "createdAt"> {
  createdAt: string;
}
interface CommentSnapshot extends Omit<CommentRecord, "createdAt" | "updatedAt"> {
  createdAt: string;
  updatedAt: string;
}
interface PlaceSnapshot extends Omit<PlaceRow, "createdAt" | "updatedAt"> {
  createdAt: string;
  ideas: IdeaSnapshot[];
  comments: CommentSnapshot[];
}

/**
 * The scope of one change. `trip` is present only when the trip's fields are
 * in scope (null: the trip did not exist). Every itinerary and place in scope
 * has a key; null means it did not exist.
 */
export interface ChangeSnapshot {
  v: typeof SNAPSHOT_VERSION;
  trip?: TripSnapshot | null;
  /**
   * Who the trip is shared with, only in a sharing change (decision 51).
   * Kept for the record; sharing changes are not undone.
   */
  members?: MemberSnapshot[];
  itineraries: Record<string, ItinerarySnapshot | null>;
  places: Record<string, PlaceSnapshot | null>;
}

interface MemberSnapshot {
  userId: string;
  username: string;
  role: TripRole;
}

/**
 * Changes to who a trip is shared with (decision 51). They are logged, so
 * the change list and live updates show them, but undo walks past them and
 * refuses them by id: whether someone can see a trip is decided by its
 * owner, not by whoever presses undo.
 */
export const SHARING_ACTIONS: readonly string[] = ["share_trip", "unshare_trip", "leave_trip"];

function tripSnapshot(trip: TripFields): TripSnapshot {
  return {
    title: trip.title,
    brief: trip.brief,
    startDate: trip.startDate ? trip.startDate.toISOString() : null,
    originName: trip.originName,
    originLat: trip.originLat,
    originLon: trip.originLon,
    transportMode: trip.transportMode,
    totalNights: trip.totalNights,
    maxDriveHoursPerLeg: trip.maxDriveHoursPerLeg,
    paceRules: trip.paceRules,
    interests: [...trip.interests],
    constraints: [...trip.constraints],
  };
}

function tripFromSnapshot(s: TripSnapshot): TripFields {
  return {
    title: s.title,
    brief: s.brief,
    startDate: s.startDate ? new Date(s.startDate) : null,
    originName: s.originName,
    originLat: s.originLat,
    originLon: s.originLon,
    transportMode: s.transportMode as TransportMode,
    totalNights: s.totalNights,
    maxDriveHoursPerLeg: s.maxDriveHoursPerLeg,
    paceRules: s.paceRules,
    interests: [...s.interests],
    constraints: [...s.constraints],
  };
}

/** The itinerary's row, its stop rows and its connection rows; the places are snapshotted apart. */
function itinerarySnapshot(it: ItineraryRecord): ItinerarySnapshot {
  return {
    id: it.id,
    tripId: it.tripId,
    name: it.name,
    theme: it.theme,
    chosen: it.chosen,
    copiedFromId: it.copiedFromId,
    createdBy: it.createdBy,
    position: it.position,
    createdAt: it.createdAt.toISOString(),
    stops: it.stops.map((s) => ({
      id: s.id,
      itineraryId: s.itineraryId,
      placeId: s.placeId,
      nights: s.nights,
      position: s.position,
      createdAt: s.createdAt.toISOString(),
    })),
    connections: it.connections.map((c) => ({
      id: c.id,
      itineraryId: c.itineraryId,
      position: c.position,
      fromPlaceId: c.fromPlaceId,
      toPlaceId: c.toPlaceId,
      mode: c.mode,
      name: c.name,
      durationMinutes: c.durationMinutes,
      nightsOnBoard: c.nightsOnBoard,
      link: c.link,
      note: c.note,
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

function itineraryFromSnapshot(s: ItinerarySnapshot): ItineraryWithStopRows {
  return {
    ...s,
    createdBy: s.createdBy as CreatedBy,
    createdAt: new Date(s.createdAt),
    stops: s.stops.map((stop) => ({ ...stop, createdAt: new Date(stop.createdAt) })),
    connections: (s.connections ?? []).map((c) => ({ ...c, mode: c.mode as ConnectionMode, createdAt: new Date(c.createdAt) })),
  };
}

function placeSnapshot(p: PlaceRecord): PlaceSnapshot {
  return {
    id: p.id,
    tripId: p.tripId,
    name: p.name,
    lat: p.lat,
    lon: p.lon,
    description: p.description,
    stars: p.stars,
    region: p.region,
    country: p.country,
    regionSource: p.regionSource,
    coverImageUrl: p.coverImageUrl,
    hiddenImageUrls: [...p.hiddenImageUrls],
    createdAt: p.createdAt.toISOString(),
    ideas: p.ideas.map((i) => ({ ...i, createdAt: i.createdAt.toISOString() })),
    comments: p.comments.map((c) => ({
      ...c,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
  };
}

/**
 * A place snapshot as stored: written by this version, or by an earlier one
 * of the same format (v 2), whose places had `starred` instead of `stars`
 * and nothing about regions or pictures (decision 56).
 */
type StoredPlaceSnapshot = Omit<
  PlaceSnapshot,
  "stars" | "region" | "country" | "regionSource" | "coverImageUrl" | "hiddenImageUrls"
> &
  Partial<Pick<PlaceSnapshot, "stars" | "region" | "country" | "regionSource" | "coverImageUrl" | "hiddenImageUrls">> & {
    starred?: boolean;
  };

/**
 * The region a restored place gets. Region and country can be filled in by
 * the background lookup, which is not a change (decision 56), so a snapshot
 * taken before it landed says "not looked up yet". Putting that back would
 * throw the lookup away; while the place is at the same spot, the current
 * values stay. A place that moved (or is gone) gets "not looked up", and the
 * background lookup runs again after the undo.
 */
function regionForRestore(s: StoredPlaceSnapshot, current: PlaceRow | null): Pick<PlaceRow, "region" | "country" | "regionSource"> {
  if (s.regionSource === "lookup" || s.regionSource === "manual") {
    return { region: s.region ?? "", country: s.country ?? "", regionSource: s.regionSource };
  }
  if (current && current.lat === s.lat && current.lon === s.lon) {
    return { region: current.region, country: current.country, regionSource: current.regionSource };
  }
  return { region: "", country: "", regionSource: "" };
}

function placeFromSnapshot(stored: StoredPlaceSnapshot, current: PlaceRow | null): PlaceRecord {
  const { starred, ...s } = stored;
  const createdAt = new Date(s.createdAt);
  return {
    ...s,
    // A star used to mean "favourite": 3, as the migration made it.
    stars: s.stars ?? (starred ? 3 : 0),
    ...regionForRestore(stored, current),
    coverImageUrl: s.coverImageUrl ?? null,
    hiddenImageUrls: s.hiddenImageUrls ? [...s.hiddenImageUrls] : [],
    createdAt,
    // Not written back (the row's updatedAt moves with the undo itself).
    updatedAt: createdAt,
    // An idea snapshotted before kinds existed (decision 58) comes back as "other".
    ideas: s.ideas.map((i) => ({ ...i, kind: ideaKind(i.kind), createdAt: new Date(i.createdAt) })),
    comments: s.comments.map((c) => ({
      ...c,
      authorKind: c.authorKind as CreatedBy,
      createdAt: new Date(c.createdAt),
      updatedAt: new Date(c.updatedAt),
    })),
  };
}

/** A stored snapshot in the current format, or null for one from before it. */
function currentSnapshot(value: unknown): ChangeSnapshot | null {
  const v = (value ?? {}) as Partial<ChangeSnapshot>;
  if (v.v !== SNAPSHOT_VERSION) return null;
  return { ...v, v: SNAPSHOT_VERSION, itineraries: v.itineraries ?? {}, places: v.places ?? {} };
}

/**
 * What a change touched: the trip's fields and/or these itineraries and
 * places. Read from any snapshot version (the old one has no places), since
 * it only looks at the keys.
 */
function touched(change: ChangeRecord): { trip: boolean; itineraryIds: Set<string>; placeIds: Set<string> } {
  const before = (change.before ?? {}) as { trip?: unknown; itineraries?: object; places?: object };
  return {
    trip: "trip" in before,
    itineraryIds: new Set(Object.keys(before.itineraries ?? {})),
    placeIds: new Set(Object.keys(before.places ?? {})),
  };
}

const overlaps = (a: Set<string>, b: Set<string>) => [...a].some((id) => b.has(id));

/** The places the stops and connections of a snapshot's itineraries point at. */
function placesOf(s: ChangeSnapshot): Set<string> {
  return new Set(
    Object.values(s.itineraries).flatMap((it) => [
      ...(it?.stops.map((st) => st.placeId) ?? []),
      ...(it?.connections ?? []).flatMap((c) => [c.fromPlaceId, c.toPlaceId]),
    ]),
  );
}

function symmetricDifference(a: Set<string>, b: Set<string>): Set<string> {
  return new Set([...[...a].filter((x) => !b.has(x)), ...[...b].filter((x) => !a.has(x))]);
}

// --- Recording ---------------------------------------------------------------

/**
 * How a mutation declares what it is about to change. Declare before
 * writing: the declaration takes the `before` snapshot.
 *
 * A place whose stops or connections change (a stop or a connection's end
 * starts or stops pointing at it: add, remove, repoint, copy, delete an
 * itinerary) must be declared too, even
 * though its own row does not change. Undo puts those stops back, so the
 * place has to be there; declaring it makes a later change that deletes it,
 * or that a place created here depends on, count as touching the same part
 * of the trip. `record` checks this and fails a mutation that forgets.
 */
export interface MutationScope {
  /** The trip's fields are part of this change. */
  trip(tripId: string): Promise<void>;
  /** This existing itinerary (its row and its stops) is part of this change. */
  itinerary(itineraryId: string): Promise<void>;
  /** This existing place (its row, ideas and comments) is part of this change. */
  place(placeId: string): Promise<void>;
  /** Who this trip is shared with is part of this change (sharing only; not undoable). */
  members(tripId: string): Promise<void>;
  /** The change created this trip; it did not exist before. */
  createdTrip(tripId: string): void;
  /** The change created this itinerary; it did not exist before. */
  createdItinerary(itineraryId: string, tripId: string): void;
  /** The change created this place; it did not exist before. */
  createdPlace(placeId: string, tripId: string): void;
}

export interface Mutation {
  repos: Repositories;
  scope: MutationScope;
}

export interface MutationOutcome<T> {
  value: T;
  /** One short sentence for the change list, e.g. `Moved York from "A" to "B"`. */
  summary: string;
  /** A sharing change: whose access it changed, for the live streams. */
  access?: { userId: string; change: "granted" | "revoked" };
}

/** A change as the change list shows it. */
export interface ChangeView {
  id: string;
  seq: number;
  actor: Actor;
  action: string;
  summary: string;
  createdAt: string;
  undone: boolean;
}

/** The stored actor, with the user when there was one. */
export function actorOf(c: Pick<ChangeRecord, "actorKind" | "actorLabel"> & { actorUserId?: string | null }): Actor {
  return { kind: c.actorKind, label: c.actorLabel, ...(c.actorUserId ? { userId: c.actorUserId } : {}) };
}

async function memberSnapshot(repos: Repositories, tripId: string): Promise<MemberSnapshot[]> {
  return (await repos.members.listByTrip(tripId)).map((m) => ({ userId: m.userId, username: m.username, role: m.role }));
}

export function changeView(c: ChangeRecord): ChangeView {
  return {
    id: c.id,
    seq: c.seq,
    actor: actorOf(c),
    action: c.action,
    summary: c.summary,
    createdAt: c.createdAt.toISOString(),
    undone: c.undoneAt !== null,
  };
}

/** A change as the live feed sees it: who, what, and whether and when it was undone. */
export interface ChangeMarkView {
  id: string;
  seq: number;
  actor: Actor;
  summary: string;
  undoneAt: Date | null;
}

/** Where a trip's change log stands; see `ChangeLog.activity`. */
export interface ChangeActivity {
  /** The highest Change.seq of the trip, 0 with none. */
  seq: number;
  /** The newest undo in the trip, null when nothing was undone. */
  undoneAt: Date | null;
  /** With `since`: the changes made or undone after it, oldest first. */
  changes: ChangeMarkView[];
}

/** What an undo put back. */
export interface UndoOutcome {
  undone: ChangeView;
  tripId: string;
  /** The itineraries in the change's scope that exist again after the undo. */
  restoredItineraryIds: string[];
  /** The itineraries in the change's scope that the undo deleted. */
  deletedItineraryIds: string[];
  /** The places in the change's scope that exist again after the undo. */
  restoredPlaceIds: string[];
  /** The places in the change's scope that the undo deleted. */
  deletedPlaceIds: string[];
  /** Whether the trip's fields were put back. */
  tripRestored: boolean;
}

export class ChangeLog {
  constructor(
    private readonly store: Store,
    private readonly events: TripEvents,
  ) {}

  /**
   * Runs one mutation as one logged, undoable change. `work` declares its
   * scope on `m.scope` before writing, then writes through `m.repos`.
   */
  async record<T>(
    actor: Actor,
    action: string,
    work: (m: Mutation) => Promise<MutationOutcome<T>>,
  ): Promise<{ value: T; change: ChangeRecord }> {
    const { value, change, access } = await this.store.transaction(async (repos) => {
      let tripId: string | null = null;
      const before: ChangeSnapshot = { v: SNAPSHOT_VERSION, itineraries: {}, places: {} };
      const sameTrip = (id: string) => {
        if (tripId !== null && tripId !== id) {
          throw new Error("One change cannot span two trips.");
        }
        tripId = id;
      };

      const scope: MutationScope = {
        async trip(id) {
          if ("trip" in before) return;
          const trip = await repos.trips.findById(id);
          if (!trip) throw new ToolError("not_found", `No trip with id "${id}".`);
          sameTrip(id);
          before.trip = tripSnapshot(trip);
        },
        async itinerary(id) {
          if (id in before.itineraries) return;
          const it = await repos.itineraries.findById(id);
          if (!it) throw new ToolError("not_found", `No itinerary with id "${id}".`);
          sameTrip(it.tripId);
          before.itineraries[id] = itinerarySnapshot(it);
        },
        async place(id) {
          if (id in before.places) return;
          const place = await repos.places.findById(id);
          if (!place) throw new ToolError("not_found", `No place with id "${id}".`);
          sameTrip(place.tripId);
          before.places[id] = placeSnapshot(place);
        },
        async members(id) {
          if (before.members) return;
          if (!(await repos.trips.findById(id))) throw new ToolError("not_found", `No trip with id "${id}".`);
          sameTrip(id);
          before.members = await memberSnapshot(repos, id);
        },
        createdTrip(id) {
          sameTrip(id);
          before.trip = null;
        },
        createdItinerary(id, inTrip) {
          sameTrip(inTrip);
          before.itineraries[id] = null;
        },
        createdPlace(id, inTrip) {
          sameTrip(inTrip);
          before.places[id] = null;
        },
      };

      const outcome = await work({ repos, scope });
      if (tripId === null) throw new Error(`The ${action} mutation declared no scope.`);

      const after: ChangeSnapshot = { v: SNAPSHOT_VERSION, itineraries: {}, places: {} };
      if (before.members) after.members = await memberSnapshot(repos, tripId);
      if ("trip" in before) {
        const trip = await repos.trips.findById(tripId);
        after.trip = trip ? tripSnapshot(trip) : null;
      }
      for (const id of Object.keys(before.itineraries)) {
        const it = await repos.itineraries.findById(id);
        after.itineraries[id] = it ? itinerarySnapshot(it) : null;
      }
      const undeclared = [...symmetricDifference(placesOf(before), placesOf(after))].find((p) => !(p in before.places));
      if (undeclared) {
        throw new Error(`The ${action} mutation changed which stops or connections use place "${undeclared}" without declaring it.`);
      }
      for (const id of Object.keys(before.places)) {
        const place = await repos.places.findById(id);
        after.places[id] = place ? placeSnapshot(place) : null;
      }

      const change = await repos.changes.create({
        tripId,
        actorKind: actor.kind,
        actorLabel: actor.label,
        actorUserId: actor.userId ?? null,
        action,
        summary: outcome.summary,
        before,
        after,
      });
      return { value: outcome.value, change, access: outcome.access };
    });

    // After the commit, so a listener that reads sees the new state.
    this.events.emit({
      tripId: change.tripId,
      changeId: change.id,
      seq: change.seq,
      actor,
      action: change.action,
      summary: change.summary,
      ...(access ? { access } : {}),
    });
    return { value, change };
  }

  // --- Reading and undo ------------------------------------------------------

  async list(tripId: string, limit = 20): Promise<ChangeView[]> {
    await this.requireTrip(tripId);
    return (await this.store.changes.listByTrip(tripId, limit)).map(changeView);
  }

  /**
   * Where the trip's change log stands (the highest seq and the newest undo)
   * and, with `since`, what was changed or undone after that point. The
   * server polls it to notice changes made by another process, such as the
   * stdio MCP program (decision 12). Unknown trip: not_found.
   */
  async activity(tripId: string, since?: { seq: number; undoneAt: Date | null }): Promise<ChangeActivity> {
    await this.requireTrip(tripId);
    const a = await this.store.changes.activity(tripId, since);
    return {
      seq: a.maxSeq,
      undoneAt: a.lastUndoneAt,
      changes: a.changes.map((c) => ({
        id: c.id,
        seq: c.seq,
        actor: actorOf(c),
        summary: c.summary,
        undoneAt: c.undoneAt,
      })),
    };
  }

  /** One change by id, or null; the assistant reads its summary to show an undo button. */
  async get(changeId: string): Promise<ChangeView | null> {
    const change = await this.store.changes.findById(changeId);
    return change ? changeView(change) : null;
  }

  /**
   * Undoes one change. Without `changeId`: the newest change that is not
   * undone yet, so calling it again walks further back. With `changeId`: that
   * change, refused when a later change that is still live touched the same
   * itinerary, place or the trip's fields, because putting the old rows back
   * would silently throw that later change away. A change made before places
   * existed is refused: its snapshot has the old shape.
   */
  async undo(tripId: string, actor: Actor, changeId?: string): Promise<UndoOutcome> {
    const outcome = await this.store.transaction(async (repos) => {
      const trip = await repos.trips.findById(tripId);
      if (!trip) throw new ToolError("not_found", `No trip with id "${tripId}".`);

      let change: ChangeRecord | null;
      if (changeId) {
        change = await repos.changes.findById(changeId);
        if (!change || change.tripId !== tripId) {
          throw new ToolError("not_found", `No change with id "${changeId}" in this trip. Use list_changes to see them.`);
        }
        if (change.undoneAt) {
          throw new ToolError("conflict", `That change ("${change.summary}") is already undone.`);
        }
        if (SHARING_ACTIONS.includes(change.action)) {
          throw new ToolError(
            "conflict",
            `That change ("${change.summary}") changed who the trip is shared with, which is not undone; share or unshare the trip instead.`,
            { changeId: change.id },
          );
        }
      } else {
        change = await repos.changes.newestLive(tripId, SHARING_ACTIONS);
      }

      if (!change || (change.before as { trip?: unknown } | null)?.trip === null) {
        // The trip's own creation is the floor: undoing it would delete the
        // trip together with this change log.
        throw new ToolError("conflict", "There is nothing left to undo in this trip.");
      }
      const before = currentSnapshot(change.before);
      if (!before) {
        throw new ToolError(
          "conflict",
          `That change ("${change.summary}") was made before places were introduced; it can no longer be undone.`,
          { changeId: change.id },
        );
      }

      if (changeId) {
        const mine = touched(change);
        const later = await repos.changes.listLiveAfter(tripId, change.seq);
        const blocking = later.filter((c) => {
          const theirs = touched(c);
          return (
            (mine.trip && theirs.trip) ||
            overlaps(theirs.itineraryIds, mine.itineraryIds) ||
            overlaps(theirs.placeIds, mine.placeIds)
          );
        });
        if (blocking.length > 0) {
          throw new ToolError(
            "conflict",
            `A later change touched the same part of the trip ("${blocking[0]!.summary}"); undo the later changes first.`,
            { blockingChangeIds: blocking.map((c) => c.id) },
          );
        }
      }

      if (before.trip) {
        await repos.trips.update(tripId, tripFromSnapshot(before.trip));
      }
      // Places first, so the stops put back below can point at them; places
      // the change created go last, once no restored stop uses them.
      const places: Array<{ id: string; place: PlaceRecord | null }> = [];
      for (const [id, s] of Object.entries(before.places as Record<string, StoredPlaceSnapshot | null>)) {
        places.push({ id, place: s ? placeFromSnapshot(s, await repos.places.findById(id)) : null });
      }
      await repos.places.restore(places.flatMap((p) => (p.place ? [p.place] : [])));
      const itineraries = Object.entries(before.itineraries).map(([id, s]) => ({
        id,
        itinerary: s ? itineraryFromSnapshot(s) : null,
      }));
      await repos.itineraries.restore(itineraries);
      const created = places.filter((p) => !p.place).map((p) => p.id);
      const stillUsed = [...(await repos.places.uses(created)), ...(await repos.places.portUses(created))];
      if (stillUsed.length > 0) {
        // Only reachable if a change outside the scope uses the place; the
        // checks above should prevent that. Refusing rolls everything back.
        throw new ToolError(
          "conflict",
          `That change created a place that "${stillUsed[0]!.itineraryName}" still uses; undo the later changes first.`,
        );
      }
      for (const id of created) {
        if (await repos.places.findById(id)) await repos.places.delete(id);
      }
      const undoneAt = new Date();
      await repos.changes.markUndone(change.id, undoneAt);

      return {
        undone: changeView({ ...change, undoneAt }),
        tripId,
        restoredItineraryIds: itineraries.filter((e) => e.itinerary).map((e) => e.id),
        deletedItineraryIds: itineraries.filter((e) => !e.itinerary).map((e) => e.id),
        restoredPlaceIds: places.filter((p) => p.place).map((p) => p.id),
        deletedPlaceIds: created,
        tripRestored: Boolean(before.trip),
      } satisfies UndoOutcome;
    });

    this.events.emit({
      tripId,
      changeId: outcome.undone.id,
      seq: outcome.undone.seq,
      actor,
      action: "undo",
      summary: `Undid: ${outcome.undone.summary}`,
    });
    return outcome;
  }

  private async requireTrip(tripId: string): Promise<void> {
    if (!(await this.store.trips.findById(tripId))) {
      throw new ToolError("not_found", `No trip with id "${tripId}". Use list_trips to see the trips.`);
    }
  }
}
