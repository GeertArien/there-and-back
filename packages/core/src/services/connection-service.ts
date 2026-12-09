// Chosen connections (decision 58): a ferry, car train, flight, train or
// coach that the people picked between two points of the route, e.g. the
// overnight DFDS ferry IJmuiden – Newcastle. The routing service picks its
// own way between two places and cannot be told to take a particular
// sailing (it sends Antwerp → Newcastle through the Channel Tunnel), so a
// connection is an item of its own in the itinerary's sequence, between
// stops, with its two ends as places of the trip.
//
// Its duration is the one figure in the app that is entered rather than
// computed: no routing service knows a ferry's or a flight's timetable. It
// is typed by a person or taken by the assistant from the operator's
// published timetable (with the link), and it is marked as entered wherever
// it is shown; it is never counted as driving.
import type { ConnectionFields, ConnectionMode, ConnectionRecord, NewConnection, Repositories, Store } from "../repositories/types.js";
import { CONNECTION_MODES } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import type { ChangeLog, MutationScope } from "./change-log.js";
import { noticesField, requireItinerary, type ItineraryMutationResult } from "./itinerary-service.js";
import type { ItineraryViews } from "./itinerary-view.js";
import { checkLink, type PlaceService, type PreparedPlace } from "./place-service.js";
import { insertionIndex, sequenceOf, without } from "./sequence.js";

/** One end of a connection as a caller gives it: like a stop's place, without copyFromStopId. */
export interface ConnectionEndInput {
  placeId?: string;
  placeName?: string;
  lat?: number;
  lon?: number;
  country?: string;
  /** Only used when the place is new to the trip. */
  description?: string;
}

export interface ConnectionInput {
  from: ConnectionEndInput;
  to: ConnectionEndInput;
  mode: ConnectionMode;
  name: string;
  /** From the operator's timetable; null or left out = not known yet. */
  durationMinutes?: number | null;
  nightsOnBoard?: number;
  link?: string | null;
  note?: string;
}

/** Where an item goes: one of these, or none for the end. */
export interface ItemPlacement {
  position?: number;
  afterStopId?: string;
  beforeStopId?: string;
}

export type ConnectionUpdate = Partial<ConnectionInput>;

/** Whether the car travels with the people: a ferry or a car train carries it; a flight, train or coach does not. */
export function carriesCar(mode: ConnectionMode): boolean {
  return mode === "ferry" || mode === "car_train";
}

const MODE_WORDS: Record<ConnectionMode, string> = {
  ferry: "ferry",
  car_train: "car train",
  flight: "flight",
  train: "train",
  coach: "coach",
  other: "connection",
};

/** "the ferry "DFDS IJmuiden – Newcastle"" */
export function connectionLabel(c: { mode: ConnectionMode; name: string }): string {
  return `the ${MODE_WORDS[c.mode]} "${c.name}"`;
}

/** At most a fortnight on board: a typo guard, not a rule about travel. */
const MAX_NIGHTS_ON_BOARD = 14;
/** At most four days: longer than any ferry or train, a typo guard. */
const MAX_DURATION_MINUTES = 4 * 24 * 60;

function checkFields(input: ConnectionUpdate): void {
  if (input.mode !== undefined && !CONNECTION_MODES.includes(input.mode)) {
    throw new ToolError("invalid_input", `mode is one of ${CONNECTION_MODES.join(", ")}.`);
  }
  if (input.name !== undefined && !input.name.trim()) {
    throw new ToolError("invalid_input", 'A connection needs a name: the operator and route, e.g. "DFDS IJmuiden – Newcastle".');
  }
  const d = input.durationMinutes;
  if (d !== undefined && d !== null && !(Number.isInteger(d) && d >= 0 && d <= MAX_DURATION_MINUTES)) {
    throw new ToolError("invalid_input", `durationMinutes is a whole number of minutes from the timetable (0 to ${MAX_DURATION_MINUTES}), or null when not known yet.`);
  }
  const n = input.nightsOnBoard;
  if (n !== undefined && !(Number.isInteger(n) && n >= 0 && n <= MAX_NIGHTS_ON_BOARD)) {
    throw new ToolError("invalid_input", `nightsOnBoard is a whole number from 0 to ${MAX_NIGHTS_ON_BOARD} (1 for an overnight ferry).`);
  }
  checkLink(input.link);
}

/** A connection after its checks and the lookups of its two ends, which happen outside the change. */
export interface PreparedConnection {
  from: PreparedPlace;
  to: PreparedPlace;
  fields: ConnectionFields;
}

const fieldsOf = (input: ConnectionInput): ConnectionFields => ({
  mode: input.mode,
  name: input.name.trim(),
  durationMinutes: input.durationMinutes ?? null,
  nightsOnBoard: input.nightsOnBoard ?? 0,
  link: input.link ?? null,
  note: input.note ?? "",
});

/** Checks a connection and looks its two ends up; `label` names it in messages ("Connection 1", "The connection"). */
export async function prepareConnection(
  places: PlaceService,
  tripId: string,
  input: ConnectionInput,
  label: string,
): Promise<PreparedConnection> {
  checkFields(input);
  return {
    from: await places.prepare(tripId, input.from, `${label}'s departure point (from)`),
    to: await places.prepare(tripId, input.to, `${label}'s arrival point (to)`),
    fields: fieldsOf(input),
  };
}

/**
 * Inside the change: both ends found or created (and declared in the
 * change's scope, as a stop's place is). A connection from a place to the
 * same place is refused: it goes nowhere.
 */
export async function completeConnection(
  places: PlaceService,
  repos: Repositories,
  scope: MutationScope,
  tripId: string,
  p: { from: PreparedPlace; to: PreparedPlace },
): Promise<{ fromPlaceId: string; toPlaceId: string; fromName: string; toName: string; notices: string[] }> {
  const from = await places.resolveIn(repos, scope, tripId, p.from);
  const to = await places.resolveIn(repos, scope, tripId, p.to);
  if (from.place.id === to.place.id) {
    throw new ToolError(
      "invalid_input",
      `A connection needs two different places, but both ends are ${from.place.name}; give the departure and the arrival terminal, station or airport.`,
      { placeId: from.place.id },
    );
  }
  return {
    fromPlaceId: from.place.id,
    toPlaceId: to.place.id,
    fromName: from.place.name,
    toName: to.place.name,
    notices: [...from.notices, ...to.notices],
  };
}

async function requireConnection(repos: Pick<Repositories, "itineraries">, id: string): Promise<ConnectionRecord> {
  const c = await repos.itineraries.findConnection(id);
  if (!c) throw new ToolError("not_found", `No connection with id "${id}". Use get_itinerary to see an itinerary's connections.`);
  return c;
}

/** Chosen connections: add, change, move (keeping their id) and remove. */
export class ConnectionService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
    private readonly places: PlaceService,
    private readonly views: ItineraryViews,
  ) {}

  async add(actor: Actor, input: ConnectionInput & ItemPlacement & { itineraryId: string }): Promise<ItineraryMutationResult & { connectionId: string }> {
    const target = await requireItinerary(this.store, input.itineraryId);
    const prepared = await prepareConnection(this.places, target.tripId, input, "The connection");
    const { value, change } = await this.changeLog.record(actor, "add_connection", async ({ repos, scope }) => {
      const it = await requireItinerary(repos, input.itineraryId);
      const order = sequenceOf(it);
      const at = insertionIndex(order, input, it.name);
      await scope.itinerary(it.id);
      const ends = await completeConnection(this.places, repos, scope, it.tripId, prepared);
      const created = await repos.itineraries.createConnection(it.id, { ...prepared.fields, ...ends, position: at });
      order.splice(at, 0, { type: "connection", id: created.id });
      await repos.itineraries.placeItems(it.id, order);
      return {
        value: { id: created.id, notices: ends.notices },
        summary: `Added ${connectionLabel(created)} from ${ends.fromName} to ${ends.toName} to "${it.name}"`,
      };
    });
    return {
      changeId: change.id,
      connectionId: value.id,
      itinerary: await this.views.get(input.itineraryId),
      ...noticesField(value.notices),
    };
  }

  /** Changes what is given; the connection keeps its id and position. */
  async update(actor: Actor, connectionId: string, input: ConnectionUpdate): Promise<ItineraryMutationResult> {
    const keys = ["from", "to", "mode", "name", "durationMinutes", "nightsOnBoard", "link", "note"] as const;
    if (keys.every((k) => input[k] === undefined)) {
      throw new ToolError("invalid_input", "Nothing to update: give from, to, mode, name, durationMinutes, nightsOnBoard, link or note.");
    }
    checkFields(input);
    const current = await requireConnection(this.store, connectionId);
    const tripId = current.fromPlace.tripId;
    const from = input.from ? await this.places.prepare(tripId, input.from, "The connection's departure point (from)") : null;
    const to = input.to ? await this.places.prepare(tripId, input.to, "The connection's arrival point (to)") : null;

    const { value, change } = await this.changeLog.record(actor, "update_connection", async ({ repos, scope }) => {
      const c = await requireConnection(repos, connectionId);
      const it = await requireItinerary(repos, c.itineraryId);
      await scope.itinerary(it.id);
      // The places it points at now: undo needs them, and they may stop being used.
      await scope.place(c.fromPlaceId);
      await scope.place(c.toPlaceId);
      const ends = await completeConnection(this.places, repos, scope, it.tripId, {
        from: from ?? { kind: "id", placeId: c.fromPlaceId, label: "The connection's departure point (from)" },
        to: to ?? { kind: "id", placeId: c.toPlaceId, label: "The connection's arrival point (to)" },
      });
      const data: Partial<NewConnection> = {
        ...(ends.fromPlaceId !== c.fromPlaceId ? { fromPlaceId: ends.fromPlaceId } : {}),
        ...(ends.toPlaceId !== c.toPlaceId ? { toPlaceId: ends.toPlaceId } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
        ...(input.nightsOnBoard !== undefined ? { nightsOnBoard: input.nightsOnBoard } : {}),
        ...(input.link !== undefined ? { link: input.link } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      };
      await repos.itineraries.updateConnection(c.id, data);
      return {
        value: { itineraryId: it.id, notices: ends.notices },
        summary: `Changed ${connectionLabel({ mode: data.mode ?? c.mode, name: data.name ?? c.name })} in "${it.name}"`,
      };
    });
    return { changeId: change.id, itinerary: await this.views.get(value.itineraryId), ...noticesField(value.notices) };
  }

  /** Within its itinerary, to a 0-based position or next to a stop; it keeps its id. */
  async move(actor: Actor, connectionId: string, input: ItemPlacement): Promise<ItineraryMutationResult> {
    if (input.position === undefined && !input.afterStopId && !input.beforeStopId) {
      throw new ToolError("invalid_input", "Say where to: position, afterStopId or beforeStopId.");
    }
    const { value, change } = await this.changeLog.record(actor, "move_connection", async ({ repos, scope }) => {
      const c = await requireConnection(repos, connectionId);
      const it = await requireItinerary(repos, c.itineraryId);
      const order = without(sequenceOf(it), c.id);
      const at = insertionIndex(order, input, it.name);
      await scope.itinerary(it.id);
      order.splice(at, 0, { type: "connection", id: c.id });
      await repos.itineraries.placeItems(it.id, order);
      return { value: it.id, summary: `Moved ${connectionLabel(c)} to place ${at + 1} in "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }

  /** Removes the connection; its two places stay among the trip's places. */
  async remove(actor: Actor, connectionId: string): Promise<ItineraryMutationResult> {
    const { value, change } = await this.changeLog.record(actor, "remove_connection", async ({ repos, scope }) => {
      const c = await requireConnection(repos, connectionId);
      const it = await requireItinerary(repos, c.itineraryId);
      await scope.itinerary(it.id);
      await scope.place(c.fromPlaceId);
      await scope.place(c.toPlaceId);
      await repos.itineraries.deleteConnection(c.id);
      await repos.itineraries.placeItems(it.id, without(sequenceOf(it), c.id));
      return { value: it.id, summary: `Removed ${connectionLabel(c)} from "${it.name}"` };
    });
    return { changeId: change.id, itinerary: await this.views.get(value) };
  }
}
