// One trip's chat for as long as the page is open: the transcript (through
// the reducer in chat-state.ts), the running request, undo, and the copy in
// sessionStorage that shows the thread at once after a reload. The
// conversation itself is stored on the server and shared with the trip's
// members (decision 58): the thread is read from there when the chat opens
// and again when someone else writes in it. It lives above the panel, so
// closing and reopening the panel loses nothing.
import { ApiError, conversationMessages, errorMessage, listConversations, undoChange, type MessagesPage } from "@/lib/api";
import { muteLiveNotices, onLiveConversation } from "@/lib/live";
import { invalidateTrip } from "@/lib/queries/keys";
import { queryClient } from "@/lib/query-client";
import type { KeyValueStorage } from "@/lib/stores/settings";
import { Store } from "@/lib/stores/store";
import { ASSISTANT_STATUS_KEY } from "./queries";
import { chatReducer, fromSaved, itemsFromMessages, toSaved, type ChatAction, type ChatState } from "./chat-state";
import { contextFromPath, streamChat, type ChatContext, type ChatRequest } from "./stream";

export interface ChatSessionState extends ChatState {
  /** What is typed in the message box and not sent yet. */
  draft: string;
}

export interface ChatDeps {
  stream: typeof streamChat;
  undo: (tripId: string, changeId: string) => Promise<unknown>;
  storage: KeyValueStorage | null;
  /** The stored thread; left out (tests), the chat keeps what it has. */
  load?: (conversationId: string) => Promise<MessagesPage>;
  /** The trip's most recent conversation, to show when this tab has none yet. */
  latest?: (tripId: string) => Promise<string | null>;
  /** Where the person is, sent with each message. */
  context?: () => ChatContext | null;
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
  /** "New conversation" was pressed: do not bring the trip's latest one back. */
  #fresh = false;
  /** Only the newest read of the thread counts. */
  #loads = 0;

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
    try {
      this.#fresh = saved ? (JSON.parse(saved) as { fresh?: unknown }).fresh === true : false;
    } catch {
      this.#fresh = false;
    }
    for (const item of this.state.items) if (item.kind === "change") this.#seen.add(item.changeId);
    // A reload mid-run shows the "stopped there" line once, not after every reload.
    if (saved) this.#save();
    void this.refresh();
  }

  /**
   * Reads the stored thread: this tab's conversation, or else the trip's
   * most recent one. A conversation someone deleted clears the thread.
   */
  async refresh(): Promise<void> {
    const { load, latest } = this.deps;
    if (!load || this.state.running) return;
    const token = ++this.#loads;
    try {
      const id = this.state.conversationId ?? (this.#fresh || !latest ? null : await latest(this.tripId));
      if (!id || token !== this.#loads) return;
      const page = await load(id);
      if (token !== this.#loads || this.state.running) return;
      const items = itemsFromMessages(page.messages);
      for (const item of items) if (item.kind === "change") this.#seen.add(item.changeId);
      this.#dispatch({ type: "loaded", conversationId: id, items });
    } catch (err) {
      if (token !== this.#loads || this.state.running) return;
      if (err instanceof ApiError && err.status === 404 && this.state.conversationId) {
        this.#dispatch({ type: "reset" });
      }
      // Otherwise (offline, a server error) the copy from this tab stays.
    }
  }

  /** Someone (here or elsewhere) changed a conversation of this trip. */
  onConversationEvent(event: { conversationId: string; kind: string }): void {
    if (this.state.running) return;
    const mine = event.conversationId === this.state.conversationId;
    const waiting = this.state.conversationId === null && !this.#fresh && this.state.items.length === 0;
    if ((mine && ["message", "idle", "deleted"].includes(event.kind)) || (waiting && event.kind === "message")) void this.refresh();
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

  /**
   * Clears the thread; the next message starts a new conversation. The old
   * one stays on the server for the others on the trip (deleting is a
   * separate choice).
   */
  newConversation(): void {
    const abort = this.#abort;
    this.#abort = null;
    abort?.abort();
    this.#fresh = true;
    this.#loads++;
    this.#dispatch({ type: "reset" });
    this.setState({ draft: "" });
  }

  async #run(request: ChatRequest, restore: string | null): Promise<void> {
    const abort = new AbortController();
    this.#abort = abort;
    const conversationId = this.state.conversationId;
    const context = this.deps.context?.() ?? null;
    // A read of the thread that lands now would be older than this run.
    this.#loads++;
    try {
      const outcome = await this.deps.stream(
        this.tripId,
        { ...request, ...(conversationId ? { conversationId } : {}), ...(context ? { context } : {}) },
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
      if (this.state.items.length === 0 && !this.state.conversationId && !this.#fresh) this.deps.storage?.removeItem(key);
      else this.deps.storage?.setItem(key, JSON.stringify({ ...toSaved(this.state), ...(this.#fresh ? { fresh: true } : {}) }));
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
      storage: browserSessionStorage(),
      load: (conversationId) => conversationMessages(conversationId),
      latest: async (id) => (await listConversations(id)).conversations[0]?.id ?? null,
      context: () => (typeof window === "undefined" ? null : contextFromPath(window.location.pathname, tripId)),
      onTripChanged: () => void invalidateTrip(queryClient, tripId),
      onUnavailable: () => void queryClient.invalidateQueries({ queryKey: ASSISTANT_STATUS_KEY }),
    });
    const s = session;
    muteLiveNotices((event) => event.type === "change" && s.shows(event));
    onLiveConversation((event) => s.onConversationEvent(event));
    sessions.set(tripId, session);
  }
  return session;
}
