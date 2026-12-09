// The chat as a pure reducer: what the person sent and the stream's events
// become the transcript. No React, no fetch; the session (chat-session.ts)
// runs the requests and feeds the results in here.
import type { MessageView } from "@/lib/api";
import type { ChatEvent, DoneReason } from "./stream";
import { THINKING, toolWording } from "./wording";

export type UndoState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "undone" }
  /** The server refused (409: a later change touched the same part) or failed; its sentence. */
  | { status: "refused"; message: string };

export type ChatItem =
  /**
   * What someone said; for a flow, the flow's title, never its long prompt.
   * A stored message knows who wrote it (`author`, `mine`) and when (`at`).
   */
  | { kind: "user"; id: number; text: string; flow?: boolean; author?: string; mine?: boolean; at?: string }
  | { kind: "assistant"; id: number; text: string; at?: string }
  /** A change the assistant made, with its own undo. */
  | { kind: "change"; id: number; changeId: string; summary: string; undo: UndoState }
  /**
   * One plain sentence from the app: "quiet" for how things went, "problem"
   * when something failed. `retry`: the message to send again, for an answer
   * that did not finish.
   */
  | { kind: "notice"; id: number; tone: "quiet" | "problem"; text: string; retry?: string }
  /** Where a summary took over for the assistant: everything above is read from it. */
  | { kind: "summary"; id: number; text: string };

export interface ChatState {
  /** The server's conversation, once it has named one. */
  conversationId: string | null;
  items: ChatItem[];
  /** A request is going (from sending until done, error, stop or failure). */
  running: boolean;
  /** Tool calls running now, in the order they started. */
  tools: { id: string; name: string }[];
  /** The latest event was text: the reply itself shows that something is happening. */
  writing: boolean;
  /** For item ids; only grows. */
  nextId: number;
}

export type ChatAction =
  /** `author` and `at`: this person's name and the time, shown like a stored message's. */
  | { type: "send"; text: string; flow?: boolean; author?: string; at?: string }
  | { type: "event"; event: ChatEvent }
  /** Refused before any answer (409, 503, offline…): the message was not taken. */
  | { type: "rejected"; message: string }
  /** The person pressed Stop. */
  | { type: "stopped" }
  /** The connection ended before the answer did. */
  | { type: "dropped" }
  | { type: "undo"; itemId: number; undo: UndoState }
  | { type: "reset" }
  /** The stored conversation, read from the server (after a reload, or when someone else wrote in it). */
  | { type: "loaded"; conversationId: string; items: DistributiveOmit<ChatItem, "id">[] }
  /** Older messages of the same conversation, read on request: they go above. */
  | { type: "older"; conversationId: string; items: DistributiveOmit<ChatItem, "id">[] }
  /** A line from the app at the end of the thread, outside a run (compaction's result). */
  | { type: "note"; tone: "quiet" | "problem"; text: string };

export const initialChat: ChatState = { conversationId: null, items: [], running: false, tools: [], writing: false, nextId: 1 };

/** The sentences the app adds to the transcript. */
export const NOTICES = {
  stopped: "Stopped.",
  dropped:
    "The connection dropped before the answer was finished. The changes listed above stay; send again to carry on.",
  forgotten: "The server no longer had the earlier conversation, so this carries on in a new one.",
  reloaded: "The page was reloaded while the assistant was answering, so the answer stops there.",
  /** An answer left unfinished by something other than Stop (the server restarted). */
  unfinished: "This answer stopped before it was finished.",
  summary: "Older messages above are summarised for the assistant.",
  done: {
    "step-limit": "I stopped after many steps — say “continue” to go on.",
    max_tokens: "The answer got too long and was cut off. Ask for the rest, or for a shorter answer.",
    refusal: "The assistant declined to answer this one.",
    other: "The answer ended unexpectedly. Send it again to retry.",
    aborted: "Stopped.",
  } satisfies Record<Exclude<DoneReason, "end">, string>,
} as const;

function push(state: ChatState, item: DistributiveOmit<ChatItem, "id">): ChatState {
  return { ...state, items: [...state.items, { ...item, id: state.nextId } as ChatItem], nextId: state.nextId + 1 };
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** The run is over, however it ended. */
const settle = (state: ChatState): ChatState => ({ ...state, running: false, tools: [], writing: false });

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "send":
      return {
        ...push(state, {
          kind: "user",
          text: action.text,
          ...(action.flow ? { flow: true } : {}),
          mine: true,
          ...(action.author ? { author: action.author } : {}),
          ...(action.at ? { at: action.at } : {}),
        }),
        running: true,
        tools: [],
        writing: false,
      };

    case "rejected": {
      // The person's message was not taken: it goes back to the input box
      // (the session does that), and one sentence says why.
      const last = state.items.at(-1);
      const items = last?.kind === "user" ? state.items.slice(0, -1) : state.items;
      return push(settle({ ...state, items }), { kind: "notice", tone: "problem", text: action.message });
    }

    case "stopped":
      return state.running ? push(settle(state), { kind: "notice", tone: "quiet", text: NOTICES.stopped }) : state;

    case "dropped":
      return push(settle(state), { kind: "notice", tone: "problem", text: NOTICES.dropped });

    case "undo":
      return {
        ...state,
        items: state.items.map((item) => (item.id === action.itemId && item.kind === "change" ? { ...item, undo: action.undo } : item)),
      };

    case "reset":
      return { ...initialChat, nextId: state.nextId };

    case "loaded": {
      // Never under a run that is going: its own stream is newer.
      if (state.running) return state;
      const items = action.items.map((item, i) => ({ ...item, id: state.nextId + i }) as ChatItem);
      return { ...initialChat, conversationId: action.conversationId, items, nextId: state.nextId + items.length };
    }

    case "older": {
      if (action.conversationId !== state.conversationId) return state;
      const items = action.items.map((item, i) => ({ ...item, id: state.nextId + i }) as ChatItem);
      return { ...state, items: [...items, ...state.items], nextId: state.nextId + items.length };
    }

    case "note":
      return push(state, { kind: "notice", tone: action.tone, text: action.text });

    case "event":
      return onEvent(state, action.event);
  }
}

function onEvent(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case "conversation": {
      // An id we did not send means the server had forgotten ours (a
      // restart, two idle hours) and started afresh.
      const forgotten = state.conversationId !== null && state.conversationId !== event.conversationId;
      const next = { ...state, conversationId: event.conversationId };
      return forgotten ? insertBeforeLastUser(next, NOTICES.forgotten) : next;
    }

    case "text": {
      const last = state.items.at(-1);
      if (last?.kind === "assistant") {
        return { ...state, writing: true, items: [...state.items.slice(0, -1), { ...last, text: last.text + event.delta }] };
      }
      return { ...push(state, { kind: "assistant", text: event.delta }), writing: true };
    }

    case "tool-call":
      return { ...state, writing: false, tools: [...state.tools, { id: event.id, name: event.name }] };

    case "tool-result":
      // A failed call is not shown: the model reads the error and corrects itself.
      return { ...state, writing: false, tools: state.tools.filter((t) => t.id !== event.id) };

    case "change":
      return push({ ...state, writing: false }, { kind: "change", changeId: event.changeId, summary: event.summary, undo: { status: "idle" } });

    case "compaction":
      return push(state, { kind: "notice", tone: event.ok ? "quiet" : "problem", text: event.message });

    case "done": {
      const settled = settle(state);
      return event.reason === "end" ? settled : push(settled, { kind: "notice", tone: event.reason === "aborted" ? "quiet" : "problem", text: NOTICES.done[event.reason] });
    }

    case "error":
      // What streamed so far stays; sending again retries.
      return push(settle(state), { kind: "notice", tone: "problem", text: event.message });
  }
}

/** The "new conversation" line goes above the message that started it. */
function insertBeforeLastUser(state: ChatState, text: string): ChatState {
  const at = state.items.findLastIndex((i) => i.kind === "user");
  const notice: ChatItem = { kind: "notice", id: state.nextId, tone: "quiet", text };
  const items = at < 0 ? [...state.items, notice] : [...state.items.slice(0, at), notice, ...state.items.slice(at)];
  return { ...state, items, nextId: state.nextId + 1 };
}

/**
 * The one line of what is happening while a run is going: the running
 * tool in plain words, or "Thinking…" while the model works out its next
 * step; null while its text is streaming in, or when no run is going.
 */
export function activity(state: ChatState): string | null {
  if (!state.running) return null;
  const tool = state.tools.at(-1);
  if (tool) return toolWording(tool.name);
  return state.writing ? null : THINKING;
}

// --- The stored thread (decision 58) ---------------------------------------------

/**
 * A stored thread as transcript items: what people wrote (with who and
 * when), the answers' text and changes in order (with Undo, or "undone"
 * from the change log), a sentence where an answer did not finish (with the
 * message to ask again), and a marker where a summary took over for the
 * assistant. `isMe` tells this person's own messages apart.
 */
export function itemsFromMessages(
  messages: MessageView[],
  isMe: (author: MessageView["author"]) => boolean = () => false,
): DistributiveOmit<ChatItem, "id">[] {
  const items: DistributiveOmit<ChatItem, "id">[] = [];
  // The person's words before an answer, to send again; never a flow's title.
  let asked: string | undefined;
  for (const m of messages) {
    if (m.role === "user") {
      items.push({
        kind: "user",
        text: m.text,
        ...(m.flow ? { flow: true } : {}),
        author: m.author.label,
        ...(isMe(m.author) ? { mine: true } : {}),
        at: m.createdAt,
      });
      asked = m.flow ? undefined : m.text;
      continue;
    }
    if (m.role === "summary") {
      items.push({ kind: "summary", text: NOTICES.summary });
      continue;
    }
    let first = true;
    for (const part of m.parts) {
      if (part.type === "text") {
        const last = items.at(-1);
        if (last?.kind === "assistant") last.text += part.text;
        else items.push({ kind: "assistant", text: part.text, ...(first ? { at: m.createdAt } : {}) });
        first = false;
      } else if (part.type === "change") {
        items.push({ kind: "change", changeId: part.changeId, summary: part.summary, undo: part.undone ? { status: "undone" } : { status: "idle" } });
      }
    }
    const retry = asked ? { retry: asked } : {};
    if (m.status === "failed") items.push({ kind: "notice", tone: "problem", text: m.error ?? NOTICES.done.other, ...retry });
    else if (m.status === "interrupted") {
      // Stop pressed reads as before; a run cut off by a restart says what happened.
      items.push({ kind: "notice", tone: "quiet", text: m.doneReason === "aborted" ? NOTICES.stopped : NOTICES.unfinished, ...retry });
    } else if (m.status === "done" && m.doneReason && m.doneReason !== "end" && m.doneReason in NOTICES.done) {
      items.push({
        kind: "notice",
        tone: m.doneReason === "aborted" ? "quiet" : "problem",
        text: NOTICES.done[m.doneReason as Exclude<DoneReason, "end">],
        ...(m.doneReason === "aborted" || m.doneReason === "other" ? retry : {}),
      });
    }
  }
  return items;
}

// --- Keeping the thread across a reload ------------------------------------------

/** What is kept in sessionStorage: the conversation id and the visible transcript. */
export interface SavedChat {
  v: 1;
  conversationId: string | null;
  items: ChatItem[];
  /** A run was going when this was saved. */
  running: boolean;
}

export function toSaved(state: ChatState): SavedChat {
  return { v: 1, conversationId: state.conversationId, items: state.items, running: state.running };
}

const isItem = (v: unknown): v is ChatItem => {
  if (!v || typeof v !== "object") return false;
  const i = v as Record<string, unknown>;
  if (typeof i.id !== "number") return false;
  switch (i.kind) {
    case "user":
    case "assistant":
      return typeof i.text === "string";
    case "change":
      return typeof i.changeId === "string" && typeof i.summary === "string" && !!i.undo && typeof i.undo === "object";
    case "notice":
      return typeof i.text === "string" && (i.tone === "quiet" || i.tone === "problem");
    case "summary":
      return typeof i.text === "string";
    default:
      return false;
  }
};

/**
 * The state from what was saved, or the empty chat when there is nothing
 * (usable). An undo that was waiting for an answer is offered again; a run
 * that was going is over, and says so.
 */
export function fromSaved(raw: string | null): ChatState {
  if (!raw) return initialChat;
  let saved: Partial<SavedChat>;
  try {
    saved = JSON.parse(raw) as Partial<SavedChat>;
  } catch {
    return initialChat;
  }
  if (saved?.v !== 1 || !Array.isArray(saved.items)) return initialChat;
  const items = saved.items.filter(isItem).map((item) =>
    item.kind === "change" && item.undo.status === "pending" ? { ...item, undo: { status: "idle" } as const } : item,
  );
  const state: ChatState = {
    ...initialChat,
    conversationId: typeof saved.conversationId === "string" ? saved.conversationId : null,
    items,
    nextId: Math.max(0, ...items.map((i) => i.id)) + 1,
  };
  return saved.running ? push(state, { kind: "notice", tone: "quiet", text: NOTICES.reloaded }) : state;
}
