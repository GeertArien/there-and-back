// Live updates: `GET /api/events?tripId=…` is a Server-Sent Events stream of
// the trip's changes, whoever made them (the other person, the assistant, an
// MCP client). The web app does not merge them: on a change it refetches the
// trip's queries, as after its own mutations. The stream is read with fetch
// and a stream reader, because EventSource cannot send the bearer header.
//
// Signed in (decision 51) there is a second stream, `GET /api/events`
// without a tripId: whenever a trip is shared with me or taken away, so the
// trips list follows (lib/access.ts). A trip's own stream also says when I
// lose access to it, and then ends.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { apiFetch, headerSafe } from "@/lib/api";
import { lostAccessSoon } from "@/lib/access";
import { invalidateTrip } from "@/lib/queries/keys";
import { parseSse, type SseMessage } from "@/lib/sse";
import { authStore } from "@/lib/stores/auth";
import { cleanName, settingsStore } from "@/lib/stores/settings";
import { toast } from "@/lib/stores/toast";
import type { Actor } from "@/lib/types";

export type LiveEvent =
  | { type: "hello"; tripId: string; seq: number }
  /** A place's region or pictures arrived from a background lookup: not a change, refetch quietly. */
  | { type: "refresh"; tripId: string }
  | {
      type: "change";
      tripId: string;
      seq: number;
      changeId: string;
      action: string;
      summary: string;
      actor: Actor;
    }
  /** My own stream is open (sign-in mode); changes may have been missed before it. */
  | { type: "user-hello"; userId: string }
  /**
   * A trip was shared with me or taken away. The per-user stream adds the
   * change's summary; a trip's own stream does not.
   */
  | { type: "access"; tripId: string; change: "granted" | "revoked"; summary: string | null }
  /**
   * One of the trip's conversations with the assistant changed (decision 58):
   * not a change to the trip, so no refetch of it and no notice; the chat
   * refetches the conversation it shows.
   */
  | { type: "conversation"; tripId: string; conversationId: string; kind: string; by?: Actor };

/** One SSE message as a live event; null for anything this app does not know. */
export function toLiveEvent(message: SseMessage): LiveEvent | null {
  if (
    message.event !== "hello" &&
    message.event !== "change" &&
    message.event !== "access" &&
    message.event !== "refresh" &&
    message.event !== "conversation"
  ) {
    return null;
  }
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(message.data);
    if (!parsed || typeof parsed !== "object") return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (message.event === "hello" && data.tripId === undefined && typeof data.userId === "string") {
    return { type: "user-hello", userId: data.userId };
  }
  if (typeof data.tripId !== "string") return null;
  if (message.event === "access") {
    if (data.change !== "granted" && data.change !== "revoked") return null;
    return { type: "access", tripId: data.tripId, change: data.change, summary: typeof data.summary === "string" ? data.summary : null };
  }
  if (message.event === "refresh") return { type: "refresh", tripId: data.tripId };
  if (message.event === "conversation") {
    if (typeof data.conversationId !== "string") return null;
    const by = data.by as Partial<Actor> | undefined;
    return {
      type: "conversation",
      tripId: data.tripId,
      conversationId: data.conversationId,
      kind: typeof data.kind === "string" ? data.kind : "",
      // Who did it, so the chat can say "Ann is asking…".
      ...(by && typeof by.label === "string"
        ? { by: { kind: by.kind === "ai" ? "ai" : "person", label: by.label, ...(typeof by.userId === "string" ? { userId: by.userId } : {}) } }
        : {}),
    };
  }
  const seq = typeof data.seq === "number" ? data.seq : 0;
  if (message.event === "hello") return { type: "hello", tripId: data.tripId, seq };
  const actor = data.actor as Partial<Actor> | undefined;
  return {
    type: "change",
    tripId: data.tripId,
    seq,
    changeId: typeof data.changeId === "string" ? data.changeId : "",
    action: typeof data.action === "string" ? data.action : "",
    summary: typeof data.summary === "string" ? data.summary : "",
    actor: {
      kind: actor?.kind === "ai" ? "ai" : "person",
      label: typeof actor?.label === "string" ? actor.label : "",
      ...(typeof actor?.userId === "string" ? { userId: actor.userId } : {}),
    },
  };
}

/** The label the server logs my changes under (the X-Actor it receives). */
export function myActorLabel(name: string): string {
  return headerSafe(cleanName(name)) || "Someone";
}

/**
 * Whether a change is my own, by hand. Signed in, the server says whose it
 * is (`actor.userId`), and only that counts: two people may share a display
 * name. Otherwise it is the name this device sends.
 */
export function isMine(actor: Actor, me: { myName: string; myUserId?: string | null }): boolean {
  if (actor.kind !== "person") return false;
  if (me.myUserId) return actor.userId === me.myUserId;
  return actor.label === myActorLabel(me.myName);
}

/**
 * What to do with one live event:
 * - a change to this trip: refetch, and when someone else made it (another
 *   person, or the AI) a one-line notice with its summary; my own changes
 *   were already refetched by the mutation, and need no notice;
 * - refresh: refetch, quietly; background data (a region, pictures)
 *   arrived, which nobody did and nobody can undo;
 * - hello: refetch, quietly. After a reconnect, changes may have been
 *   missed while the stream was down; on the first connection, the page's
 *   data was read before (or while) the stream opened, so a change made in
 *   between came with no event. The server sends hello once it listens, so
 *   a refetch after it misses nothing. Data on screen stays while it
 *   refetches.
 * Access events are not changes to show; liveHandler passes them on.
 */
export function reactTo(
  event: LiveEvent,
  ctx: { tripId: string; myName: string; myUserId?: string | null },
): { invalidate: boolean; notice: string | null } {
  if (event.type === "user-hello" || event.type === "access" || event.type === "conversation") return { invalidate: false, notice: null };
  if (event.tripId !== ctx.tripId) return { invalidate: false, notice: null };
  if (event.type === "hello" || event.type === "refresh") return { invalidate: true, notice: null };
  const mine = isMine(event.actor, ctx);
  return { invalidate: true, notice: mine || !event.summary ? null : event.summary };
}

/** 1 s, 2 s, 4 s, 8 s, then every 10 s. */
export function backoffDelay(attempt: number, min = 1000, max = 10_000): number {
  return Math.min(max, min * 2 ** Math.max(0, attempt));
}

/** No bytes for this long (the server pings every 25 s): the stream is dead. */
export const SILENCE_MS = 60_000;

export interface LiveConnectionOptions {
  /** Open the stream; resolves with the response (any status). */
  open: (signal: AbortSignal) => Promise<Response>;
  onEvent: (event: LiveEvent) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * One trip's stream, kept open: reconnects with backoff after any failure
 * (a 404 from a server without the endpoint, a dropped connection, a stream
 * that went silent), quietly, with no notices. `wake()` (the tab became
 * visible, the network came back) retries at once with the backoff reset.
 * `stop()` ends it for good.
 */
export class LiveConnection {
  #attempt = 0;
  #stopped = false;
  #running = false;
  #abort: AbortController | null = null;
  #retry: unknown = null;
  #silence: unknown = null;
  #hangUp: (() => void) | null = null;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;

  constructor(private readonly options: LiveConnectionOptions) {
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Whether a stream is open or being opened (not waiting to retry). */
  get connected(): boolean {
    return this.#running;
  }

  start(): void {
    if (this.#stopped || this.#running) return;
    this.#cancelRetry();
    void this.#connect();
  }

  wake(): void {
    if (this.#stopped || this.#running) return;
    this.#attempt = 0;
    this.start();
  }

  stop(): void {
    this.#stopped = true;
    this.#cancelRetry();
    this.#cancelSilence();
    this.#abort?.abort();
    this.#hangUp?.();
  }

  async #connect(): Promise<void> {
    this.#running = true;
    const abort = new AbortController();
    this.#abort = abort;
    try {
      const response = await this.options.open(abort.signal);
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        return;
      }
      this.#attempt = 0;
      await this.#read(response.body, abort);
    } catch {
      // Network errors and aborts alike: retry below unless stopped.
    } finally {
      this.#running = false;
      this.#cancelSilence();
      if (!this.#stopped) this.#scheduleRetry();
    }
  }

  async #read(body: ReadableStream<Uint8Array>, abort: AbortController): Promise<void> {
    const reader = body.getReader();
    // Hanging up cancels the reader as well as the request, so a pending
    // read ends whatever the fetch implementation does with the abort.
    const hangUp = () => {
      abort.abort();
      reader.cancel().catch(() => {});
    };
    this.#hangUp = hangUp;
    const decoder = new TextDecoder();
    let buffer = "";
    this.#watchSilence(hangUp);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.#stopped) return;
        this.#watchSilence(hangUp);
        const parsed = parseSse(buffer + decoder.decode(value, { stream: true }));
        buffer = parsed.rest;
        for (const message of parsed.messages) {
          const event = toLiveEvent(message);
          if (event) this.options.onEvent(event);
        }
      }
    } finally {
      this.#hangUp = null;
      reader.releaseLock();
    }
  }

  #watchSilence(hangUp: () => void): void {
    this.#cancelSilence();
    this.#silence = this.#setTimer(hangUp, SILENCE_MS);
  }

  #cancelSilence(): void {
    if (this.#silence !== null) this.#clearTimer(this.#silence);
    this.#silence = null;
  }

  #scheduleRetry(): void {
    this.#cancelRetry();
    const delay = backoffDelay(this.#attempt);
    this.#attempt += 1;
    this.#retry = this.#setTimer(() => {
      this.#retry = null;
      this.start();
    }, delay);
  }

  #cancelRetry(): void {
    if (this.#retry !== null) this.#clearTimer(this.#retry);
    this.#retry = null;
  }
}

const mutes = new Set<(event: LiveEvent) => boolean>();

/**
 * Keeps the notice of matching events quiet (they still refetch), for a
 * part of the page that already shows them: the assistant's chat lists the
 * changes it makes. Returns the function that ends the mute.
 */
export function muteLiveNotices(test: (event: LiveEvent) => boolean): () => void {
  mutes.add(test);
  return () => {
    mutes.delete(test);
  };
}

type ConversationLiveEvent = Extract<LiveEvent, { type: "conversation" }>;
const conversationListeners = new Set<(event: ConversationLiveEvent) => void>();

/** Hears about the trips' conversations (the chat follows the one it shows). Returns the function that stops it. */
export function onLiveConversation(listener: (event: ConversationLiveEvent) => void): () => void {
  conversationListeners.add(listener);
  return () => {
    conversationListeners.delete(listener);
  };
}

/** The handler the page uses: refetch, and the quiet notice for someone else's change. */
export function liveHandler(client: QueryClient, tripId: string) {
  return (event: LiveEvent) => {
    if (event.type === "access") {
      // The server ends the stream after this; the page goes to the trips.
      if (event.tripId === tripId && event.change === "revoked") lostAccessSoon(client, tripId);
      return;
    }
    if (event.type === "conversation") {
      if (event.tripId === tripId) for (const listener of [...conversationListeners]) listener(event);
      return;
    }
    const { invalidate, notice } = reactTo(event, {
      tripId,
      myName: settingsStore.state.name,
      myUserId: authStore.state.user?.id ?? null,
    });
    if (invalidate) void invalidateTrip(client, tripId);
    if (notice && ![...mutes].some((muted) => muted(event))) toast.info(notice);
  };
}

/**
 * Keep the trip's queries live while its page is shown: one stream per trip,
 * reconnecting when the tab becomes visible or the network comes back, and
 * closed when the page unmounts.
 */
export function useLiveUpdates(tripId: string): void {
  const client = useQueryClient();
  useEffect(() => keepOpen(`/events?tripId=${encodeURIComponent(tripId)}`, liveHandler(client, tripId)), [client, tripId]);
}

/**
 * Opens the stream at `path` and keeps it open (see LiveConnection) until
 * the returned function is called. Also the per-user stream's (lib/access.ts).
 */
export function keepOpen(path: string, onEvent: (event: LiveEvent) => void): () => void {
  const connection = new LiveConnection({
    open: (signal) =>
      apiFetch(path, {
        signal,
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
      }),
    onEvent,
  });
  const wake = () => {
    if (document.visibilityState === "visible") connection.wake();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  connection.start();
  return () => {
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
    connection.stop();
  };
}
