// The chat stream: `POST /api/trips/:tripId/chat` answers with server-sent
// events, read with fetch (the bearer header rules out EventSource) and the
// app's one SSE parser (lib/sse.ts).
import { apiFetch, errorFrom } from "@/lib/api";
import { readSse, type SseMessage } from "@/lib/sse";
import type { DoneReason } from "@there-and-back/core";

export type { DoneReason };

/** One event of the chat stream, as the server sends it (apps/server/src/routes/chat.ts). */
export type ChatEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "text"; delta: string }
  | { type: "tool-call"; id: string; name: string }
  | { type: "tool-result"; id: string; name: string; ok: boolean }
  | { type: "change"; changeId: string; summary: string }
  /** A long conversation was summarised for the assistant first, or could not be. */
  | { type: "compaction"; ok: boolean; message: string }
  | { type: "done"; reason: DoneReason }
  | { type: "error"; message: string };

const DONE_REASONS: readonly string[] = ["end", "step-limit", "max_tokens", "refusal", "aborted", "other"] satisfies DoneReason[];

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** One SSE message as a chat event; null for anything unknown or malformed. */
export function toChatEvent(message: SseMessage): ChatEvent | null {
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(message.data);
    if (!parsed || typeof parsed !== "object") return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (message.event) {
    case "conversation": {
      const conversationId = str(data.conversationId);
      return conversationId ? { type: "conversation", conversationId } : null;
    }
    case "text": {
      const delta = str(data.delta);
      return delta !== null ? { type: "text", delta } : null;
    }
    case "tool-call": {
      const id = str(data.id);
      const name = str(data.name);
      return id && name ? { type: "tool-call", id, name } : null;
    }
    case "tool-result": {
      const id = str(data.id);
      const name = str(data.name);
      return id && name ? { type: "tool-result", id, name, ok: data.ok === true } : null;
    }
    case "change": {
      const changeId = str(data.changeId);
      return changeId ? { type: "change", changeId, summary: str(data.summary) ?? "" } : null;
    }
    case "compaction": {
      const text = str(data.message);
      return text ? { type: "compaction", ok: data.ok === true, message: text } : null;
    }
    case "done": {
      const reason = str(data.reason);
      return { type: "done", reason: (reason && DONE_REASONS.includes(reason) ? reason : "other") as DoneReason };
    }
    case "error":
      return { type: "error", message: str(data.message) || "The assistant could not answer." };
    default:
      return null;
  }
}

export interface ChatRequest {
  conversationId?: string;
  message?: string;
  flow?: string;
  /** With mix_options only: what to mix. The app sends none; the assistant asks. */
  request?: string;
  /** Where the person is in the app (decision 58); the server checks it against the trip. */
  context?: ChatContext;
}

/** What the server accepts as `context`. */
export interface ChatContext {
  view: string;
  itineraryId?: string;
  placeId?: string;
  stopId?: string;
  legIndex?: number;
}

/**
 * Where the person is, from the page's address, so "here" in a message
 * means the place, stop, itinerary or leg on screen. Null outside a trip.
 */
export function contextFromPath(pathname: string, tripId: string): ChatContext | null {
  const prefix = `/trips/${encodeURIComponent(tripId)}/route`;
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length).split("/").filter(Boolean).map(decodeURIComponent);
  const [section, id, sub, index] = rest;
  if (section === "places" && id) return { view: "place", placeId: id };
  if (section === "stops" && id) return { view: "stop", stopId: id };
  if (section === "itineraries" && id && sub === "legs" && index !== undefined && /^\d+$/.test(index)) {
    return { view: "leg", itineraryId: id, legIndex: Number(index) };
  }
  if (section === "itineraries" && id) return { view: "itinerary", itineraryId: id };
  if (section === "brief" || section === "itineraries" || section === "places" || section === "sharing") return { view: section };
  return null;
}

/**
 * How a stream that started ended: `finished` with a `done` or `error`
 * event, or `dropped` when the connection ended or failed before either.
 */
export type StreamOutcome = "finished" | "dropped";

/**
 * Sends one chat request and hands on its events in order. Throws an
 * ApiError when the server refuses before streaming (400, 404, 409, 503, a
 * network failure), and the abort error when `signal` aborts. Once the
 * stream has started it never throws for a broken connection: that is the
 * `dropped` outcome, since what streamed so far stays valid.
 */
export async function streamChat(
  tripId: string,
  request: ChatRequest,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<StreamOutcome> {
  const response = await apiFetch(`/trips/${encodeURIComponent(tripId)}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(request),
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await errorFrom(response);
  if (!response.body) return "dropped";

  let finished = false;
  try {
    await readSse(
      response.body,
      (message) => {
        const event = toChatEvent(message);
        // Nothing after the end counts, and nothing once stopped.
        if (!event || finished || signal?.aborted) return;
        if (event.type === "done" || event.type === "error") finished = true;
        onEvent(event);
      },
      signal,
    );
  } catch {
    // The connection broke mid-stream; reported below.
  }
  signal?.throwIfAborted();
  return finished ? "finished" : "dropped";
}
