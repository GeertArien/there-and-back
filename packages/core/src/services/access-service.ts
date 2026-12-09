// Who may see which trip (decision 51), in one place. A trip is visible to
// its members only; in single-user mode (an actor without a user) every
// trip is visible to everyone, which is what a missing user means here.
//
// `runTool` calls `checkInput` with every tool's parsed input, so a tool
// does not have to remember the check: any id a tool takes that points into
// a trip (see REF_KEYS) is resolved to its trip and the actor must be a
// member of it. A trip the actor cannot see answers exactly like a trip that
// does not exist, so the answer does not tell that it exists.
import type { MemberRecord, Store, TripRefKind, TripRole } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";

/**
 * The input keys that refer to something inside a trip, at any depth of a
 * tool's input (so `create_itinerary.stops[].copyFromStopId` counts too).
 * A new kind of id needs an entry here; the registry test fails until it has
 * one.
 */
export const REF_KEYS: Readonly<Record<string, TripRefKind>> = {
  tripId: "trip",
  itineraryId: "itinerary",
  toItineraryId: "itinerary",
  stopId: "stop",
  copyFromStopId: "stop",
  afterStopId: "stop",
  beforeStopId: "stop",
  connectionId: "connection",
  placeId: "place",
  ideaId: "idea",
  commentId: "comment",
  changeId: "change",
};

const HINTS: Record<TripRefKind, string> = {
  trip: " Use list_trips to see the trips.",
  itinerary: " Use get_trip to see a trip's itineraries.",
  stop: " Use get_itinerary to see an itinerary's stops.",
  connection: " Use get_itinerary to see an itinerary's connections.",
  place: " Use list_places to see a trip's places.",
  idea: " Use get_place to see a place's ideas.",
  comment: " Use get_place to see a place's comments.",
  change: " Use list_changes to see them.",
};

/** The one answer for "does not exist" and "not yours", so they cannot be told apart. */
export function refNotFound(kind: TripRefKind, id: string): ToolError {
  return new ToolError("not_found", `No ${kind} with id "${id}".${HINTS[kind]}`);
}

/** Every trip reference in a tool input, at any depth. */
export function collectRefs(input: unknown): Array<{ kind: TripRefKind; id: string }> {
  const out: Array<{ kind: TripRefKind; id: string }> = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, v] of Object.entries(value)) {
      const kind = REF_KEYS[key];
      if (kind && typeof v === "string") out.push({ kind, id: v });
      else walk(v);
    }
  };
  walk(input);
  return out;
}

export class AccessService {
  constructor(private readonly store: Store) {}

  /** The user an actor acts for; null in single-user mode, where every trip is visible. */
  static userOf(actor: Actor): string | null {
    return actor.userId ?? null;
  }

  /**
   * Checks every trip reference in a tool's input: the thing must exist and
   * its trip must be one the actor is a member of; otherwise not_found, the
   * same answer either way.
   */
  async checkInput(actor: Actor, input: unknown): Promise<void> {
    const userId = AccessService.userOf(actor);
    if (userId === null) return;
    const allowed = new Map<string, boolean>();
    for (const ref of collectRefs(input)) {
      const tripId = await this.store.members.tripOf(ref.kind, ref.id);
      if (tripId === null) throw refNotFound(ref.kind, ref.id);
      let ok = allowed.get(tripId);
      if (ok === undefined) {
        ok = (await this.store.members.find(tripId, userId)) !== null;
        allowed.set(tripId, ok);
      }
      if (!ok) throw refNotFound(ref.kind, ref.id);
    }
  }

  /**
   * The actor's role in a trip: "owner" or "member"; null in single-user
   * mode (everyone may do everything). not_found when the trip does not
   * exist or the actor is not a member. For the server's own routes (live
   * events, chat), which are not tools.
   */
  async requireTrip(actor: Actor, tripId: string): Promise<TripRole | null> {
    const userId = AccessService.userOf(actor);
    if (userId === null) {
      if ((await this.store.members.tripOf("trip", tripId)) === null) throw refNotFound("trip", tripId);
      return null;
    }
    const member = await this.store.members.find(tripId, userId);
    if (!member) throw refNotFound("trip", tripId);
    return member.role;
  }

  /** Whether the actor can still see the trip (live streams check this on every event). */
  async canSee(actor: Actor, tripId: string): Promise<boolean> {
    const userId = AccessService.userOf(actor);
    if (userId === null) return true;
    return (await this.store.members.find(tripId, userId)) !== null;
  }

  /** The members of a trip, owner first. */
  members(tripId: string): Promise<MemberRecord[]> {
    return this.store.members.listByTrip(tripId);
  }
}
