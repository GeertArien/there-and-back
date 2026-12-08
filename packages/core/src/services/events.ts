import type { Actor } from "../tools/types.js";

/**
 * What happened to a trip. The mutation helper emits one per change; an undo
 * emits one with `action: "undo"`, carrying the id and seq of the change it
 * undid.
 */
export interface TripEvent {
  tripId: string;
  changeId: string;
  seq: number;
  actor: Actor;
  action: string;
  summary: string;
  /**
   * A sharing change (decision 51): whose access to the trip it changed.
   * Live streams use it to tell that user, and to stop sending the trip's
   * events to someone who lost access.
   */
  access?: { userId: string; change: "granted" | "revoked" };
}

export type TripEventListener = (event: TripEvent) => void;

/**
 * Derived data of a trip changed without anyone changing the trip: a
 * place's region or its pictures arrived from a background lookup (decision
 * 55). Not a change: nothing to undo or to announce, but clients refetch.
 */
export interface TripRefresh {
  tripId: string;
  reason: "place-details";
}

export type TripRefreshListener = (event: TripRefresh) => void;

/**
 * In-process trip events. The server's SSE route forwards them; a writer in
 * another process is picked up by polling Change.seq instead (see "Events" in
 * docs/decisions.md).
 */
export class TripEvents {
  private readonly listeners = new Set<TripEventListener>();

  /** Returns the function that unsubscribes. */
  subscribe(listener: TripEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: TripEvent): void {
    for (const listener of [...this.listeners]) {
      // A failing listener must not fail the mutation that already happened,
      // nor keep the other listeners from hearing about it.
      try {
        listener(event);
      } catch {
        // Ignored on purpose; see above.
      }
    }
  }

  private readonly refreshListeners = new Set<TripRefreshListener>();

  /** Refreshes are a channel of their own, so change listeners never mistake one for a change. */
  subscribeRefresh(listener: TripRefreshListener): () => void {
    this.refreshListeners.add(listener);
    return () => {
      this.refreshListeners.delete(listener);
    };
  }

  emitRefresh(event: TripRefresh): void {
    for (const listener of [...this.refreshListeners]) {
      try {
        listener(event);
      } catch {
        // As for changes: one failing listener must not stop the others.
      }
    }
  }
}
