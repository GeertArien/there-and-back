// One trip's chat for as long as the page is open: the transcript (through
// the reducer in chat-state.ts), the running request, undo, and the copy in
// sessionStorage that lets an accidental reload keep the thread. It lives
// above the panel, so closing and reopening the panel loses nothing.
import { ApiError, deleteConversation, errorMessage, undoChange } from "@/lib/api";
import { muteLiveNotices } from "@/lib/live";
import { invalidateTrip } from "@/lib/queries/keys";
import { queryClient } from "@/lib/query-client";
import type { KeyValueStorage } from "@/lib/stores/settings";
import { Store } from "@/lib/stores/store";
import { ASSISTANT_STATUS_KEY } from "./queries";
import { chatReducer, fromSaved, toSaved, type ChatAction, type ChatState } from "./chat-state";
import { streamChat, type ChatRequest } from "./stream";

export interface ChatSessionState extends ChatState {
  /** What is typed in the message box and not sent yet. */
  draft: string;
}

export interface ChatDeps {
  stream: typeof streamChat;
  undo: (tripId: string, changeId: string) => Promise<unknown>;
  forget: (conversationId: string) => Promise<void>;
  storage: KeyValueStorage | null;
  /** The trip changed (a change event, the end of a run, an undo): refetch it. */
  onTripChanged: () => void;
  /** The server said the assistant is unavailable (503): recheck its status. */
  onUnavailable: () => void;
}

export const storageKey = (tripId: string) => `there-and-back.chat.${tripId}`;

/** Text deltas come word by word; the copy in storage is written at most this often while they do. */
const SAVE_EVERY_MS = 400;

/** The person's sentence for a request the server refused before answering. */
function refusal(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return "The assistant is still answering in this conversation. Wait a moment, then send again.";
    if (err.status === 503) return "The assistant is not available on this server right now.";
  }
  return errorMessage(err, "The message could not be sent. Try again.");
}

export class ChatSession extends Store<ChatSessionState> {
  #abort: AbortController | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Changes this chat has listed; their live notices stay quiet. */
  readonly #seen = new Set<string>();

  constructor(
    readonly tripId: string,
    private readonly deps: ChatDeps,
  ) {
    let saved: string | null = null;
    try {
      saved = deps.storage?.getItem(storageKey(tripId)) ?? null;
    } catch {
      saved = null;
    }
    super({ ...fromSaved(saved), draft: "" });
    for (const item of this.state.items) if (item.kind === "change") this.#seen.add(item.changeId);
    // A reload mid-run shows the "stopped there" line once, not after every reload.
    if (saved) this.#save();
  }

  /**
   * Whether a live event's notice would repeat what this chat shows: the
   * assistant's changes while it runs (the live event can come before the
   * chat's own) and those already listed.
   */
  shows(event: { tripId: string; changeId?: string; actor?: { kind: string; label: string } }): boolean {
    if (event.tripId !== this.tripId) return false;
    if (event.changeId && this.#seen.has(event.changeId)) return true;
    return this.state.running && event.actor?.kind === "ai" && event.actor.label === "Assistant";
  }

  setDraft(draft: string): void {
    if (draft !== this.state.draft) this.setState({ draft });
  }

  /** Sends a message; false when there is nothing to send or a run is going. */
  send(text: string): boolean {
    const message = text.trim();
    if (!message || this.state.running) return false;
    this.#dispatch({ type: "send", text: message });
    this.setState({ draft: "" });
    void this.#run({ message }, message);
    return true;
  }

  /** Starts a flow; the transcript shows its title, not its prompt. */
  startFlow(flow: { name: string; title: string }): boolean {
    if (this.state.running) return false;
    this.#dispatch({ type: "send", text: flow.title, flow: true });
    void this.#run({ flow: flow.name }, null);
    return true;
  }

  /** Stops the running answer: the request is aborted, and the server stops the run. */
  stop(): void {
    this.#abort?.abort();
  }

  async undo(itemId: number): Promise<void> {
    const item = this.state.items.find((i) => i.id === itemId);
    if (item?.kind !== "change" || item.undo.status === "pending" || item.undo.status === "undone") return;
    this.#dispatch({ type: "undo", itemId, undo: { status: "pending" } });
    try {
      await this.deps.undo(this.tripId, item.changeId);
      this.#dispatch({ type: "undo", itemId, undo: { status: "undone" } });
      this.deps.onTripChanged();
    } catch (err) {
      // 409: a later change touched the same part; the server's sentence says so.
      this.#dispatch({ type: "undo", itemId, undo: { status: "refused", message: errorMessage(err, "Could not undo this change.") } });
    }
  }

  /** Clears the thread and forgets the conversation on the server. */
  newConversation(): void {
    const id = this.state.conversationId;
    const abort = this.#abort;
    this.#abort = null;
    abort?.abort();
    this.#dispatch({ type: "reset" });
    this.setState({ draft: "" });
    if (id) this.deps.forget(id).catch(() => {});
  }

  async #run(request: ChatRequest, restore: string | null): Promise<void> {
    const abort = new AbortController();
    this.#abort = abort;
    const conversationId = this.state.conversationId;
    try {
      const outcome = await this.deps.stream(
        this.tripId,
        { ...request, ...(conversationId ? { conversationId } : {}) },
        (event) => {
          if (event.type === "change") this.#seen.add(event.changeId);
          this.#dispatch({ type: "event", event });
          // The view behind the panel stays current even while the live
          // stream is reconnecting.
          if (event.type === "change" || event.type === "done") this.deps.onTripChanged();
        },
        abort.signal,
      );
      if (outcome === "dropped") {
        this.#dispatch({ type: "dropped" });
        this.deps.onTripChanged();
      }
    } catch (err) {
      // A new conversation already cleared this run away.
      if (this.#abort !== abort) return;
      if (abort.signal.aborted) {
        this.#dispatch({ type: "stopped" });
        this.deps.onTripChanged();
      } else {
        this.#dispatch({ type: "rejected", message: refusal(err) });
        if (restore && !this.state.draft) this.setState({ draft: restore });
        if (err instanceof ApiError && err.status === 503) this.deps.onUnavailable();
      }
    } finally {
      if (this.#abort === abort) this.#abort = null;
    }
  }

  #dispatch(action: ChatAction): void {
    const { draft, ...chat } = this.state;
    this.setState({ ...chatReducer(chat, action), draft });
    if (action.type === "event" && action.event.type === "text") this.#saveSoon();
    else this.#save();
  }

  #saveSoon(): void {
    this.#saveTimer ??= setTimeout(() => this.#save(), SAVE_EVERY_MS);
  }

  #save(): void {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    const key = storageKey(this.tripId);
    try {
      if (this.state.items.length === 0 && !this.state.conversationId) this.deps.storage?.removeItem(key);
      else this.deps.storage?.setItem(key, JSON.stringify(toSaved(this.state)));
    } catch {
      // Storage full or denied: the thread is kept in memory for this page.
    }
  }
}

function browserSessionStorage(): KeyValueStorage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

const sessions = new Map<string, ChatSession>();

/** The chat of one trip, made on first use and kept while the page is open. */
export function chatSession(tripId: string): ChatSession {
  let session = sessions.get(tripId);
  if (!session) {
    session = new ChatSession(tripId, {
      stream: streamChat,
      undo: (id, changeId) => undoChange(id, changeId),
      forget: deleteConversation,
      storage: browserSessionStorage(),
      onTripChanged: () => void invalidateTrip(queryClient, tripId),
      onUnavailable: () => void queryClient.invalidateQueries({ queryKey: ASSISTANT_STATUS_KEY }),
    });
    const s = session;
    muteLiveNotices((event) => event.type === "change" && s.shows(event));
    sessions.set(tripId, session);
  }
  return session;
}
