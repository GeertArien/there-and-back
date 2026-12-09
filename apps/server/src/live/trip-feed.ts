import type { Actor, ChangeMarkView, ConversationEvent, Services, TripEvent, TripRefresh } from "@there-and-back/core";

/**
 * One change to a trip as `/api/events` sends it. `action` is the tool's
 * name, `"undo"` for an undo, or `"external"` for changes made by another
 * process (the stdio MCP program) that only the poller saw.
 */
export interface FeedEvent {
  tripId: string;
  seq: number;
  changeId: string;
  action: string;
  summary: string;
  actor: Actor;
  /** A sharing change: whose access it granted or revoked (decision 51). */
  access?: { userId: string; change: "granted" | "revoked" };
}

/**
 * Derived data of the trip arrived (a place's region or pictures, decision
 * 55): not a change, so not in the log or the undo list; clients refetch.
 */
export interface FeedRefresh {
  type: "refresh";
  tripId: string;
  reason: TripRefresh["reason"];
}

/**
 * One of the trip's conversations with the assistant changed (decision 58):
 * not a change to the trip, so no notice and no undo; clients refetch the
 * conversation or the list.
 */
export interface FeedConversation {
  type: "conversation";
  tripId: string;
  conversationId: string;
  kind: ConversationEvent["kind"];
  by: Actor;
}

export type FeedItem = FeedEvent | FeedRefresh | FeedConversation;

export type FeedListener = (event: FeedItem) => void;

export interface TripFeedOptions {
  /** How often each watched trip's change log is read. Default 2 s. */
  pollMs?: number;
  /**
   * How long the poller waits, when it finds a change no in-process event
   * covered, before calling it external: the change log commits a moment
   * before it emits, and a poll can land in between. Default 250 ms.
   */
  graceMs?: number;
  /** Told about a failed poll; the poller carries on. */
  onError?: (err: unknown) => void;
}

/**
 * An undo is not logged (decision 12), so the poller cannot say who undid a
 * change in another process. The only other writer is the stdio MCP program,
 * whose changes are the AI's.
 */
export const EXTERNAL_UNDO_ACTOR: Actor = { kind: "ai", label: "Another program" };

/** How long an in-process event is remembered for the poller to match. */
const SEEN_TTL_MS = 60_000;

interface Watch {
  tripId: string;
  listeners: Set<FeedListener>;
  /** The poller's point in the log: highest seq and newest undo it has accounted for. */
  seq: number;
  undoneAt: Date | null;
  /** Changes (by id) that in-process events already reported, and when. */
  seenChanges: Map<string, number>;
  seenUndos: Map<string, number>;
  timer: NodeJS.Timeout;
  busy: boolean;
}

const later = (a: Date | null, b: Date | null) => (a === null ? b : b === null || a > b ? a : b);
const isAfter = (a: Date | null, b: Date | null) => a !== null && (b === null || a > b);

/**
 * Live changes per trip, for the SSE route. Two sources:
 *
 * - core's in-process `TripEvents`, for every change made through this
 *   server (REST, `/api/mcp`, the assistant), forwarded at once;
 * - a poller per watched trip that reads the change log every two seconds
 *   and reports what no in-process event covered, as one `external` event:
 *   how writes by the stdio MCP program are noticed (decision 12).
 *
 * A trip is watched while it has listeners; the last one leaving stops its
 * poller.
 */
export class TripFeed {
  private readonly watches = new Map<string, Watch>();
  private readonly pollMs: number;
  private readonly graceMs: number;
  private unsubscribeEvents: (() => void) | null = null;
  private unsubscribeRefresh: (() => void) | null = null;
  private unsubscribeConversations: (() => void) | null = null;

  constructor(
    private readonly services: Services,
    private readonly options: TripFeedOptions = {},
  ) {
    this.pollMs = options.pollMs ?? 2_000;
    this.graceMs = options.graceMs ?? 250;
  }

  /** Trips with a running poller (for tests). */
  get watchedTrips(): number {
    return this.watches.size;
  }

  /** Listeners over all trips (for tests). */
  get listenerCount(): number {
    let n = 0;
    for (const w of this.watches.values()) n += w.listeners.size;
    return n;
  }

  /**
   * Starts listening to one trip. Resolves with the trip's highest change
   * seq (for the stream's `hello`); rejects with core's not_found for an
   * unknown trip.
   */
  async subscribe(tripId: string, listener: FeedListener): Promise<{ seq: number; unsubscribe: () => void }> {
    const now = await this.services.changes.activity(tripId);
    let watch = this.watches.get(tripId);
    if (!watch) {
      watch = {
        tripId,
        listeners: new Set(),
        seq: now.seq,
        undoneAt: now.undoneAt,
        seenChanges: new Map(),
        seenUndos: new Map(),
        busy: false,
        timer: setInterval(() => void this.poll(tripId), this.pollMs),
      };
      watch.timer.unref();
      this.watches.set(tripId, watch);
      this.unsubscribeEvents ??= this.services.events.subscribe((e) => this.onEvent(e));
      this.unsubscribeRefresh ??= this.services.events.subscribeRefresh((e) => this.onRefresh(e));
      this.unsubscribeConversations ??= this.services.events.subscribeConversation((e) => this.onConversation(e));
    }
    watch.listeners.add(listener);
    const w = watch;
    return {
      seq: now.seq,
      unsubscribe: () => {
        w.listeners.delete(listener);
        if (w.listeners.size === 0 && this.watches.get(tripId) === w) this.stop(w);
      },
    };
  }

  /** Stops every poller; the app calls this when it closes. */
  close(): void {
    for (const w of [...this.watches.values()]) this.stop(w);
  }

  private stop(w: Watch): void {
    clearInterval(w.timer);
    this.watches.delete(w.tripId);
    if (this.watches.size === 0 && this.unsubscribeEvents) {
      this.unsubscribeEvents();
      this.unsubscribeEvents = null;
      this.unsubscribeRefresh?.();
      this.unsubscribeRefresh = null;
      this.unsubscribeConversations?.();
      this.unsubscribeConversations = null;
    }
  }

  private onRefresh(e: TripRefresh): void {
    const w = this.watches.get(e.tripId);
    if (w) this.emit(w, { type: "refresh", tripId: e.tripId, reason: e.reason });
  }

  private onConversation(e: ConversationEvent): void {
    const w = this.watches.get(e.tripId);
    if (w) this.emit(w, { type: "conversation", tripId: e.tripId, conversationId: e.conversationId, kind: e.kind, by: e.by });
  }

  private emit(w: Watch, event: FeedItem): void {
    for (const listener of [...w.listeners]) {
      try {
        listener(event);
      } catch {
        // One broken stream must not keep the others from hearing it.
      }
    }
  }

  private onEvent(e: TripEvent): void {
    const w = this.watches.get(e.tripId);
    if (!w) return;
    (e.action === "undo" ? w.seenUndos : w.seenChanges).set(e.changeId, Date.now());
    this.emit(w, {
      tripId: e.tripId,
      seq: e.seq,
      changeId: e.changeId,
      action: e.action,
      summary: e.summary,
      actor: e.actor,
      ...(e.access ? { access: e.access } : {}),
    });
  }

  /** The changes in `changes` that no in-process event reported. */
  private uncovered(w: Watch, changes: ChangeMarkView[]) {
    const made = changes.filter((c) => c.seq > w.seq && !w.seenChanges.has(c.id));
    const undone = changes.filter((c) => isAfter(c.undoneAt, w.undoneAt) && !w.seenUndos.has(c.id));
    return { made, undone };
  }

  private async poll(tripId: string): Promise<void> {
    const w = this.watches.get(tripId);
    if (!w || w.busy) return;
    w.busy = true;
    try {
      const a = await this.services.changes.activity(tripId, { seq: w.seq, undoneAt: w.undoneAt });
      let found = this.uncovered(w, a.changes);
      if ((found.made.length || found.undone.length) && this.graceMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.graceMs));
        found = this.uncovered(w, a.changes);
      }

      // Account for everything read, covered or not.
      for (const c of a.changes) {
        if (c.seq > w.seq) w.seenChanges.delete(c.id);
        if (isAfter(c.undoneAt, w.undoneAt)) w.seenUndos.delete(c.id);
      }
      w.seq = Math.max(w.seq, a.seq, ...a.changes.map((c) => c.seq));
      w.undoneAt = a.changes.reduce((at, c) => later(at, c.undoneAt), later(w.undoneAt, a.undoneAt));
      // Events whose rows the poller never sees (they committed before it
      // started) would otherwise stay forever.
      const cutoff = Date.now() - SEEN_TTL_MS;
      for (const seen of [w.seenChanges, w.seenUndos]) {
        for (const [id, at] of seen) if (at < cutoff) seen.delete(id);
      }

      if (this.watches.get(tripId) !== w) return;
      const newest = found.made.at(-1);
      if (newest) {
        this.emit(w, { tripId, seq: w.seq, changeId: newest.id, action: "external", summary: newest.summary, actor: newest.actor });
        return;
      }
      const undone = found.undone.reduce<ChangeMarkView | null>(
        (best, c) => (best === null || isAfter(c.undoneAt, best.undoneAt) ? c : best),
        null,
      );
      if (undone) {
        this.emit(w, {
          tripId,
          seq: w.seq,
          changeId: undone.id,
          action: "external",
          summary: `Undid: ${undone.summary}`,
          actor: EXTERNAL_UNDO_ACTOR,
        });
      }
    } catch (err) {
      this.options.onError?.(err);
    } finally {
      w.busy = false;
    }
  }
}
