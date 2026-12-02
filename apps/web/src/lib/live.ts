// Live updates: `GET /api/events?tripId=…` is a Server-Sent Events stream of
// the trip's changes, whoever made them (the other person, the assistant, an
// MCP client). The web app does not merge them: on a change it refetches the
// trip's queries, as after its own mutations. The stream is read with fetch
// and a stream reader, because EventSource cannot send the bearer header.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { apiFetch, headerSafe } from "@/lib/api";
import { invalidateTrip } from "@/lib/queries/keys";
import { parseSse, type SseMessage } from "@/lib/sse";
import { cleanName, settingsStore } from "@/lib/stores/settings";
import { toast } from "@/lib/stores/toast";
import type { Actor } from "@/lib/types";

export type LiveEvent =
  | { type: "hello"; tripId: string; seq: number }
  | {
      type: "change";
      tripId: string;
      seq: number;
      changeId: string;
      action: string;
      summary: string;
      actor: Actor;
    };

/** One SSE message as a live event; null for anything this app does not know. */
export function toLiveEvent(message: SseMessage): LiveEvent | null {
  if (message.event !== "hello" && message.event !== "change") return null;
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(message.data);
    if (!parsed || typeof parsed !== "object") return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof data.tripId !== "string") return null;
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
    },
  };
}

/** The label the server logs my changes under (the X-Actor it receives). */
export function myActorLabel(name: string): string {
  return headerSafe(cleanName(name)) || "Someone";
}

/**
 * What to do with one live event:
 * - a change to this trip: refetch, and when someone else made it (another
 *   name, or the AI) a one-line notice with its summary; my own changes were
 *   already refetched by the mutation, and need no notice;
 * - hello: refetch only after a reconnect, since changes may have been
 *   missed while the stream was down. The first hello follows a fresh load.
 */
export function reactTo(
  event: LiveEvent,
  ctx: { tripId: string; myName: string; reconnected: boolean },
): { invalidate: boolean; notice: string | null } {
  if (event.tripId !== ctx.tripId) return { invalidate: false, notice: null };
  if (event.type === "hello") return { invalidate: ctx.reconnected, notice: null };
  const mine = event.actor.kind === "person" && event.actor.label === myActorLabel(ctx.myName);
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
  /** Each event, with whether it came on a reconnect (not the first connection). */
  onEvent: (event: LiveEvent, reconnected: boolean) => void;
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
  #opened = false;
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
      const reconnected = this.#opened;
      this.#opened = true;
      this.#attempt = 0;
      await this.#read(response.body, reconnected, abort);
    } catch {
      // Network errors and aborts alike: retry below unless stopped.
    } finally {
      this.#running = false;
      this.#cancelSilence();
      if (!this.#stopped) this.#scheduleRetry();
    }
  }

  async #read(body: ReadableStream<Uint8Array>, reconnected: boolean, abort: AbortController): Promise<void> {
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
          if (event) this.options.onEvent(event, reconnected);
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

/** The handler the page uses: refetch, and the quiet notice for someone else's change. */
export function liveHandler(client: QueryClient, tripId: string) {
  return (event: LiveEvent, reconnected: boolean) => {
    const { invalidate, notice } = reactTo(event, { tripId, myName: settingsStore.state.name, reconnected });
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
  useEffect(() => {
    const connection = new LiveConnection({
      open: (signal) =>
        apiFetch(`/events?tripId=${encodeURIComponent(tripId)}`, {
          signal,
          headers: { Accept: "text/event-stream" },
          cache: "no-store",
        }),
      onEvent: liveHandler(client, tripId),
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
  }, [client, tripId]);
}
