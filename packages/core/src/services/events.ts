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
}

export type TripEventListener = (event: TripEvent) => void;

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
}
