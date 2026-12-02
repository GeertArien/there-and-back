// The change log behind undo and live updates ("Change log and undo" in
// docs/decisions.md). Every mutation in core runs through `ChangeLog.record`:
// it snapshots the scope the mutation declares, runs it, snapshots the scope
// again, writes one Change row, all in one transaction, and then emits a trip
// event. Undo puts a change's `before` snapshot back, row by row, with the
// original ids.
import type {
  ChangeRecord,
  CreatedBy,
  IdeaRecord,
  ItineraryRecord,
  Repositories,
  Store,
  StopRecord,
  TransportMode,
  TripFields,
} from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { TripEvents } from "./events.js";

// --- Snapshots ---------------------------------------------------------------
// Stored as JSON, so dates are ISO strings. Only what undo writes back is in
// here; `updatedAt` is left out because undo is itself an update.

interface TripSnapshot extends Omit<TripFields, "startDate"> {
  startDate: string | null;
}
interface IdeaSnapshot extends Omit<IdeaRecord, "createdAt"> {
  createdAt: string;
}
interface StopSnapshot extends Omit<StopRecord, "createdAt" | "ideas"> {
  createdAt: string;
  ideas: IdeaSnapshot[];
}
interface ItinerarySnapshot extends Omit<ItineraryRecord, "createdAt" | "stops"> {
  createdAt: string;
  stops: StopSnapshot[];
}

/**
 * The scope of one change. `trip` is present only when the trip's fields are
 * in scope (null: the trip did not exist). Every itinerary in scope has a key;
 * null means it did not exist.
 */
export interface ChangeSnapshot {
  trip?: TripSnapshot | null;
  itineraries: Record<string, ItinerarySnapshot | null>;
}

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

function itinerarySnapshot(it: ItineraryRecord): ItinerarySnapshot {
  return {
    ...it,
    createdAt: it.createdAt.toISOString(),
    stops: it.stops.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
      ideas: s.ideas.map((i) => ({ ...i, createdAt: i.createdAt.toISOString() })),
    })),
  };
}

function itineraryFromSnapshot(s: ItinerarySnapshot): ItineraryRecord {
  return {
    ...s,
    createdBy: s.createdBy as CreatedBy,
    createdAt: new Date(s.createdAt),
    stops: s.stops.map((stop) => ({
      ...stop,
      createdAt: new Date(stop.createdAt),
      ideas: stop.ideas.map((i) => ({ ...i, createdAt: new Date(i.createdAt) })),
    })),
  };
}

function asSnapshot(value: unknown): ChangeSnapshot {
  const v = (value ?? {}) as Partial<ChangeSnapshot>;
  return { ...v, itineraries: v.itineraries ?? {} };
}

/** What a change touched: the trip's fields and/or these itineraries. */
function touched(change: ChangeRecord): { trip: boolean; itineraryIds: Set<string> } {
  const before = asSnapshot(change.before);
  return { trip: "trip" in before, itineraryIds: new Set(Object.keys(before.itineraries)) };
}

// --- Recording ---------------------------------------------------------------

/**
 * How a mutation declares what it is about to change. Declare before
 * writing: the declaration takes the `before` snapshot.
 */
export interface MutationScope {
  /** The trip's fields are part of this change. */
  trip(tripId: string): Promise<void>;
  /** This existing itinerary (its row, stops and ideas) is part of this change. */
  itinerary(itineraryId: string): Promise<void>;
  /** The change created this trip; it did not exist before. */
  createdTrip(tripId: string): void;
  /** The change created this itinerary; it did not exist before. */
  createdItinerary(itineraryId: string, tripId: string): void;
}

export interface Mutation {
  repos: Repositories;
  scope: MutationScope;
}

export interface MutationOutcome<T> {
  value: T;
  /** One short sentence for the change list, e.g. `Moved York from "A" to "B"`. */
  summary: string;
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

export function changeView(c: ChangeRecord): ChangeView {
  return {
    id: c.id,
    seq: c.seq,
    actor: { kind: c.actorKind, label: c.actorLabel },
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
    const { value, change } = await this.store.transaction(async (repos) => {
      let tripId: string | null = null;
      const before: ChangeSnapshot = { itineraries: {} };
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
        createdTrip(id) {
          sameTrip(id);
          before.trip = null;
        },
        createdItinerary(id, inTrip) {
          sameTrip(inTrip);
          before.itineraries[id] = null;
        },
      };

      const outcome = await work({ repos, scope });
      if (tripId === null) throw new Error(`The ${action} mutation declared no scope.`);

      const after: ChangeSnapshot = { itineraries: {} };
      if ("trip" in before) {
        const trip = await repos.trips.findById(tripId);
        after.trip = trip ? tripSnapshot(trip) : null;
      }
      for (const id of Object.keys(before.itineraries)) {
        const it = await repos.itineraries.findById(id);
        after.itineraries[id] = it ? itinerarySnapshot(it) : null;
      }

      const change = await repos.changes.create({
        tripId,
        actorKind: actor.kind,
        actorLabel: actor.label,
        action,
        summary: outcome.summary,
        before,
        after,
      });
      return { value: outcome.value, change };
    });

    // After the commit, so a listener that reads sees the new state.
    this.events.emit({
      tripId: change.tripId,
      changeId: change.id,
      seq: change.seq,
      actor,
      action: change.action,
      summary: change.summary,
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
        actor: { kind: c.actorKind, label: c.actorLabel },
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
   * itinerary or the trip's fields, because putting the old rows back would
   * silently throw that later change away.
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
      } else {
        change = await repos.changes.newestLive(tripId);
      }

      const before = change ? asSnapshot(change.before) : null;
      if (!change || !before || before.trip === null) {
        // The trip's own creation is the floor: undoing it would delete the
        // trip together with this change log.
        throw new ToolError("conflict", "There is nothing left to undo in this trip.");
      }

      if (changeId) {
        const mine = touched(change);
        const later = await repos.changes.listLiveAfter(tripId, change.seq);
        const blocking = later.filter((c) => {
          const theirs = touched(c);
          return (mine.trip && theirs.trip) || [...theirs.itineraryIds].some((id) => mine.itineraryIds.has(id));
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
      const entries = Object.entries(before.itineraries).map(([id, s]) => ({
        id,
        itinerary: s ? itineraryFromSnapshot(s) : null,
      }));
      await repos.itineraries.restore(entries);
      const undoneAt = new Date();
      await repos.changes.markUndone(change.id, undoneAt);

      return {
        undone: changeView({ ...change, undoneAt }),
        tripId,
        restoredItineraryIds: entries.filter((e) => e.itinerary).map((e) => e.id),
        deletedItineraryIds: entries.filter((e) => !e.itinerary).map((e) => e.id),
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
