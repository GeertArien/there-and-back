// One trip's chat for as long as the page is open: the open conversation's
// transcript (through the reducer in chat-state.ts), the running request,
// undo, and the copy in sessionStorage that shows the thread at once after a
// reload. Conversations are stored on the server and shared with the trip's
// members (decision 58): the thread is read from there when the panel opens
// and again when someone else writes in it. Which conversation opens, and
// what the panel does with the others, is decision 59. It lives above the
// panel, so closing and reopening the panel loses nothing.
import {
  ApiError,
  compactConversation,
  conversationMessages,
  createConversation,
  deleteConversation,
  errorMessage,
  renameConversation,
  undoChange,
  type ConversationView,
  type MessagesPage,
  type MessageView,
} from "@/lib/api";
import { isMine, muteLiveNotices, myActorLabel, onLiveConversation } from "@/lib/live";
import { invalidateTrip } from "@/lib/queries/keys";
import { queryClient } from "@/lib/query-client";
import { authStore } from "@/lib/stores/auth";
import { settingsStore, type KeyValueStorage } from "@/lib/stores/settings";
import { Store } from "@/lib/stores/store";
import type { Actor } from "@/lib/types";
import { ASSISTANT_STATUS_KEY, conversationsKey, conversationsQuery } from "./queries";
import { chatReducer, fromSaved, itemsFromMessages, toSaved, type ChatAction, type ChatState } from "./chat-state";
import { chooseConversation, isAbout, newestFirst, readRemembered, titleFrom, writeRemembered, type NewSubject, type PageSubject } from "./conversations";
import { contextFromPath, streamChat, type ChatContext, type ChatRequest } from "./stream";

export type { NewSubject };

export interface ChatSessionState extends ChatState {
  /** What is typed in the message box and not sent yet. */
  draft: string;
  /** The open conversation as the server last described it (title, subject, busy). */
  meta: ConversationView | null;
  /** A new conversation about a place or an itinerary, saved with its first message. */
  newSubject: NewSubject | null;
  /** The server has older messages than those shown. */
  hasMore: boolean;
  loadingOlder: boolean;
  /** A summary of the conversation is being written (Summarise older messages). */
  compacting: boolean;
  /**
   * Someone else's question is being answered in this conversation: their
   * name, or "" when it is not known (or it is this person in another window).
   */
  busyBy: string | null;
  /** The open conversation was deleted: its title, and who did it (null: this person). */
  removed: { title: string; by: string | null } | null;
}

export interface ChatDeps {
  stream: typeof streamChat;
  undo: (tripId: string, changeId: string) => Promise<unknown>;
  /** This tab's copy of the thread (sessionStorage). */
  storage: KeyValueStorage | null;
  /** This device's memory of the open conversation per trip (localStorage). */
  device?: KeyValueStorage | null;
  /** The stored thread (the newest messages, or those before `before`); left out (tests), the chat keeps what it has. */
  load?: (conversationId: string, before?: number) => Promise<MessagesPage>;
  /** The trip's conversations, for the rule of which one opens. */
  list?: (tripId: string) => Promise<ConversationView[]>;
  /** The trip's most recent conversation, when there is no list (older tests). */
  latest?: (tripId: string) => Promise<string | null>;
  create?: (tripId: string, input: { subjectType: "place" | "itinerary"; subjectId: string; title: string }) => Promise<ConversationView>;
  rename?: (conversationId: string, title: string) => Promise<ConversationView>;
  remove?: (conversationId: string) => Promise<void>;
  compact?: (conversationId: string) => Promise<{ compacted: boolean }>;
  /** Whether a message's author is the person using this device. */
  isMe?: (author: Actor) => boolean;
  /** This person's name, on their own messages until the thread is read again. */
  myName?: () => string;
  /** Where the person is, sent with each message. */
  context?: () => ChatContext | null;
  /** The trip's list of conversations may have changed: refetch it. */
  onConversationsChanged?: () => void;
  /** The trip changed (a change event, the end of a run, an undo): refetch it. */
  onTripChanged: () => void;
  /** The server said the assistant is unavailable (503): recheck its status. */
  onUnavailable: () => void;
}

export const storageKey = (tripId: string) => `there-and-back.chat.${tripId}`;

/** Text deltas come word by word; the copy in storage is written at most this often while they do. */
const SAVE_EVERY_MS = 400;

/** The sentences for what the panel asks of the server about a conversation. */
export const CONVERSATION_SENTENCES = {
  busy: "The assistant is still answering in this conversation. Wait a moment, then send again.",
  deleteBusy: "The assistant is answering in this conversation. It can be deleted once the answer is finished.",
  compactBusy: "The assistant is answering in this conversation. Summarise it once the answer is finished.",
  compactUnavailable: "Summarising needs the assistant, which is not available right now. Nothing was changed.",
  compacted: "Summarised. From now on the assistant reads a summary of the messages above; you still see them all here.",
  nothingToCompact: "There is nothing new to summarise yet.",
} as const;

/** The person's sentence for a request the server refused before answering. */
function refusal(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return CONVERSATION_SENTENCES.busy;
    if (err.status === 503) return "The assistant is not available on this server right now.";
  }
  return errorMessage(err, "The message could not be sent. Try again.");
}

/** Who is waiting for an answer in a stored thread that is busy: the last person to ask. */
function asker(messages: MessageView[], isMe: (a: Actor) => boolean): string {
  const last = messages.findLast((m) => m.role === "user");
  return !last || isMe(last.author) ? "" : last.author.label;
}

export class ChatSession extends Store<ChatSessionState> {
  #abort: AbortController | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Changes this chat has listed; their live notices stay quiet. */
  readonly #seen = new Set<string>();
  /** "New conversation" was pressed: do not bring the trip's latest one back. */
  #fresh = false;
  /** The person chose a conversation (or a new one, id null) during this visit (decision 59). */
  #picked: { id: string | null } | null = null;
  /** The page's subject at the last open, for opening again when a conversation appears. */
  #subject: PageSubject | null = null;
  /** The seq of the first message shown, for reading older ones. */
  #firstSeq: number | null = null;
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
    let extra: { fresh?: unknown; subject?: unknown } = {};
    try {
      extra = saved ? (JSON.parse(saved) as typeof extra) : {};
    } catch {
      extra = {};
    }
    super({
      ...fromSaved(saved),
      draft: "",
      meta: null,
      newSubject: isNewSubject(extra.subject) ? extra.subject : null,
      hasMore: false,
      loadingOlder: false,
      compacting: false,
      busyBy: null,
      removed: null,
    });
    this.#fresh = extra.fresh === true;
    // A new conversation started in this tab stays the one shown after a reload.
    if (this.#fresh) this.#picked = { id: null };
    for (const item of this.state.items) if (item.kind === "change") this.#seen.add(item.changeId);
    // A reload mid-run shows the "stopped there" line once, not after every reload.
    if (saved) this.#save();
    void this.refresh();
  }

  /**
   * The panel opened: shows the conversation decision 59 picks for this page
   * (the device's last one, one about the page, the trip's latest, or a new
   * one), and reads it again from the server.
   */
  async open(subject: PageSubject | null): Promise<void> {
    this.#subject = subject;
    const { list } = this.deps;
    if (this.state.running) return;
    if (!list) return this.refresh();
    const token = ++this.#loads;
    let conversations: ConversationView[];
    try {
      conversations = await list(this.tripId);
    } catch {
      // Offline or a server error: what this tab has stays, read again if it can be.
      if (token === this.#loads) await this.refresh();
      return;
    }
    if (token !== this.#loads || this.state.running) return;
    const remembered = readRemembered(this.deps.device ?? null, this.tripId) ?? this.state.conversationId;
    const id = chooseConversation({ conversations, remembered, subject, picked: this.#picked });
    if (this.#picked?.id && id !== this.#picked.id) this.#picked = null;
    if (id === null) {
      // Nothing to open: a new conversation, about the whole trip unless one was started here.
      if (this.#picked?.id !== null && (this.state.conversationId !== null || this.state.items.length > 0)) this.#reset(null, false);
      return;
    }
    await this.#show(id, conversations.find((c) => c.id === id) ?? null);
  }

  /**
   * A page asked to talk about a place or an itinerary ("Ask the assistant
   * about Bath"): the newest conversation about it, or a new one.
   */
  async openAbout(subject: NewSubject): Promise<void> {
    if (this.state.running) return;
    // Already talking about it: stay in that conversation.
    const { meta, conversationId, newSubject } = this.state;
    const same = meta && conversationId ? isAbout(meta, subject) : !conversationId && newSubject?.type === subject.type && newSubject.id === subject.id;
    if (same) {
      this.#picked = { id: conversationId };
      return this.refresh();
    }
    let conversations: ConversationView[] = [];
    try {
      conversations = (await this.deps.list?.(this.tripId)) ?? [];
    } catch {
      // Offline: a new conversation about it, which is saved with its first message.
    }
    if (this.state.running) return;
    const about = newestFirst(conversations).find((c) => isAbout(c, subject));
    if (about) await this.select(about);
    else this.newConversation(subject);
  }

  /** The person picked a conversation from the list. */
  async select(conversation: ConversationView): Promise<void> {
    if (this.state.running) return;
    this.#picked = { id: conversation.id };
    await this.#show(conversation.id, conversation);
  }

  /**
   * Reads the open conversation again: this tab's, or else the trip's most
   * recent one (with `latest` only). A conversation someone deleted clears the thread.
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
      this.#apply(id, page);
    } catch (err) {
      if (token !== this.#loads || this.state.running) return;
      if (err instanceof ApiError && err.status === 404 && this.state.conversationId) this.#gone(null);
      // Otherwise (offline, a server error) the copy from this tab stays.
    }
  }

  /** Reads the messages before the first one shown. */
  async loadOlder(): Promise<void> {
    const { load } = this.deps;
    const id = this.state.conversationId;
    if (!load || !id || !this.state.hasMore || this.state.loadingOlder || this.#firstSeq === null) return;
    this.setState({ loadingOlder: true });
    try {
      const page = await load(id, this.#firstSeq);
      if (id !== this.state.conversationId) return;
      this.#firstSeq = page.messages[0]?.seq ?? this.#firstSeq;
      this.#dispatch({ type: "older", conversationId: id, items: this.#items(page.messages) });
      this.setState({ hasMore: page.hasMore });
    } catch {
      // The button stays, to try again.
    } finally {
      this.setState({ loadingOlder: false });
    }
  }

  /** Someone (here or elsewhere) changed a conversation of this trip. */
  onConversationEvent(event: { conversationId: string; kind: string; by?: Actor }): void {
    if (event.conversationId !== this.state.conversationId) {
      // A first conversation appeared while this panel waits with an empty one nobody chose.
      const waiting = this.state.conversationId === null && !this.#fresh && !this.#picked && this.state.items.length === 0;
      if (waiting && event.kind === "message" && !this.state.running) void (this.deps.list ? this.open(this.#subject) : this.refresh());
      return;
    }
    // This chat's own run: its stream is newer than anything the event could say.
    if (this.state.running) return;
    const me = event.by ? (this.deps.isMe?.(event.by) ?? false) : false;
    switch (event.kind) {
      case "busy":
        this.setState({ busyBy: event.by && !me ? event.by.label : "" });
        return;
      case "idle":
        this.setState({ busyBy: null });
        void this.refresh();
        return;
      case "message":
      case "renamed":
        void this.refresh();
        return;
      case "deleted":
        this.#gone(event.by && !me ? event.by.label : null);
        return;
    }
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

  /**
   * Sends a message; false when there is nothing to send, a run is going, or
   * someone else's is. `title` names a new conversation about a place or an
   * itinerary (a starting suggestion's own title); else its first words do.
   */
  send(text: string, options: { title?: string } = {}): boolean {
    const message = text.trim();
    if (!message || this.state.running || this.state.busyBy !== null) return false;
    this.#dispatch({ type: "send", text: message, ...this.#me() });
    this.setState({ draft: "" });
    void this.#run({ message }, message, options.title ?? titleFrom(message));
    return true;
  }

  /** Starts a flow; the transcript shows its title, not its prompt. */
  startFlow(flow: { name: string; title: string }): boolean {
    if (this.state.running || this.state.busyBy !== null) return false;
    this.#dispatch({ type: "send", text: flow.title, flow: true, ...this.#me() });
    void this.#run({ flow: flow.name }, null, flow.title);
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
   * Clears the thread; the next message starts a new conversation, about
   * `subject` when given (a place or an itinerary), else the whole trip. The
   * old one stays on the server for the others on the trip (deleting is a
   * separate choice).
   */
  newConversation(subject: NewSubject | null = null): void {
    const abort = this.#abort;
    this.#abort = null;
    abort?.abort();
    this.#picked = { id: null };
    this.#reset(subject, true);
  }

  /** Renames the open conversation; null when done, else the sentence to show. */
  async rename(title: string): Promise<string | null> {
    const id = this.state.conversationId;
    if (!id || !this.deps.rename) return null;
    try {
      const meta = await this.deps.rename(id, title);
      if (id === this.state.conversationId) this.setState({ meta });
      this.deps.onConversationsChanged?.();
      return null;
    } catch (err) {
      return errorMessage(err, "The conversation could not be renamed. Try again.");
    }
  }

  /** Deletes the open conversation for everyone on the trip; null when done, else the sentence to show. */
  async remove(): Promise<string | null> {
    const id = this.state.conversationId;
    if (!id || !this.deps.remove) return null;
    if (this.state.running) return CONVERSATION_SENTENCES.deleteBusy;
    try {
      await this.deps.remove(id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) return CONVERSATION_SENTENCES.deleteBusy;
      return errorMessage(err, "The conversation could not be deleted. Try again.");
    }
    if (id === this.state.conversationId) this.#gone(null);
    this.deps.onConversationsChanged?.();
    return null;
  }

  /**
   * Asks the assistant to summarise the open conversation. The thread then
   * shows where the summary took over, and one line says how it went.
   */
  async compact(): Promise<void> {
    const id = this.state.conversationId;
    if (!id || !this.deps.compact || this.state.running || this.state.compacting) return;
    this.setState({ compacting: true });
    try {
      const result = await this.deps.compact(id);
      this.setState({ compacting: false });
      if (id !== this.state.conversationId) return;
      if (result.compacted) await this.refresh();
      this.#dispatch({ type: "note", tone: "quiet", text: result.compacted ? CONVERSATION_SENTENCES.compacted : CONVERSATION_SENTENCES.nothingToCompact });
    } catch (err) {
      this.setState({ compacting: false });
      if (id !== this.state.conversationId) return;
      const text =
        err instanceof ApiError && err.status === 409
          ? CONVERSATION_SENTENCES.compactBusy
          : err instanceof ApiError && err.status === 503
            ? CONVERSATION_SENTENCES.compactUnavailable
            : errorMessage(err, "The conversation could not be summarised. Nothing was changed.");
      this.#dispatch({ type: "note", tone: "problem", text });
    }
  }

  /** Done with the "was deleted" sentence (the person read the list). */
  dismissRemoved(): void {
    if (this.state.removed) this.setState({ removed: null });
  }

  async #show(id: string, meta: ConversationView | null): Promise<void> {
    if (id !== this.state.conversationId) {
      // The other conversation's thread, not this one's, until it arrives.
      this.#loads++;
      this.#fresh = false;
      this.#firstSeq = null;
      this.#dispatch({ type: "loaded", conversationId: id, items: [] });
      this.setState({ draft: "", meta, newSubject: null, hasMore: false, busyBy: meta?.busy ? "" : null, removed: null });
    } else if (meta) {
      this.setState({ meta, removed: null });
    }
    writeRemembered(this.deps.device ?? null, this.tripId, id);
    await this.refresh();
  }

  #apply(id: string, page: MessagesPage): void {
    this.#fresh = false;
    this.#firstSeq = page.messages[0]?.seq ?? null;
    this.#dispatch({ type: "loaded", conversationId: id, items: this.#items(page.messages) });
    const busy = page.conversation.busy === true;
    this.setState({
      meta: page.conversation,
      newSubject: null,
      hasMore: page.hasMore === true,
      busyBy: busy ? asker(page.messages, this.deps.isMe ?? (() => false)) : null,
      removed: null,
    });
    writeRemembered(this.deps.device ?? null, this.tripId, id);
  }

  #items(messages: MessageView[]) {
    const items = itemsFromMessages(messages, this.deps.isMe);
    for (const item of items) if (item.kind === "change") this.#seen.add(item.changeId);
    return items;
  }

  /** The open conversation is gone (deleted, here or elsewhere): an empty one, and the sentence. */
  #gone(by: string | null): void {
    const title = this.state.meta?.title ?? "";
    if (this.#picked?.id === this.state.conversationId) this.#picked = null;
    writeRemembered(this.deps.device ?? null, this.tripId, null);
    this.#reset(null, false);
    this.setState({ removed: { title, by } });
  }

  /**
   * An empty thread. `chosen`: the person asked for a new conversation, so
   * it stays (also after a reload) instead of the trip's latest coming back.
   */
  #reset(subject: NewSubject | null, chosen: boolean): void {
    this.#fresh = chosen;
    this.#loads++;
    this.#firstSeq = null;
    this.#dispatch({ type: "reset" });
    this.setState({ draft: "", meta: null, newSubject: subject, hasMore: false, busyBy: null, removed: null });
    this.#save();
  }

  #me(): { author?: string; at: string } {
    const name = this.deps.myName?.();
    return { ...(name ? { author: name } : {}), at: new Date().toISOString() };
  }

  async #run(request: ChatRequest, restore: string | null, title: string): Promise<void> {
    const abort = new AbortController();
    this.#abort = abort;
    const context = this.deps.context?.() ?? null;
    // A read of the thread that lands now would be older than this run.
    this.#loads++;
    try {
      let conversationId = this.state.conversationId;
      const subject = this.state.newSubject;
      if (!conversationId && subject && this.deps.create) {
        // The chat starts conversations about the whole trip; one about a
        // place or an itinerary is made first, then talked in.
        const made = await this.deps.create(this.tripId, { subjectType: subject.type, subjectId: subject.id, title });
        if (this.#abort !== abort) return;
        conversationId = made.id;
        this.#dispatch({ type: "event", event: { type: "conversation", conversationId } });
        this.setState({ meta: made, newSubject: null });
        this.#taken(conversationId);
      }
      const outcome = await this.deps.stream(
        this.tripId,
        { ...request, ...(conversationId ? { conversationId } : {}), ...(context ? { context } : {}) },
        (event) => {
          if (event.type === "change") this.#seen.add(event.changeId);
          this.#dispatch({ type: "event", event });
          if (event.type === "conversation") this.#taken(event.conversationId);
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
      if (this.#abort === abort) {
        this.#abort = null;
        this.deps.onConversationsChanged?.();
      }
    }
  }

  /** The server named the conversation this run is in: it is the one this device has open now. */
  #taken(id: string): void {
    this.#fresh = false;
    if (this.#picked?.id === null) this.#picked = { id };
    writeRemembered(this.deps.device ?? null, this.tripId, id);
    this.deps.onConversationsChanged?.();
  }

  #dispatch(action: ChatAction): void {
    // The reducer's answer is a patch: the session's own fields stay as they are.
    this.setState(chatReducer(this.state, action));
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
      else {
        const extra = { ...(this.#fresh ? { fresh: true } : {}), ...(this.state.newSubject ? { subject: this.state.newSubject } : {}) };
        this.deps.storage?.setItem(key, JSON.stringify({ ...toSaved(this.state), ...extra }));
      }
    } catch {
      // Storage full or denied: the thread is kept in memory for this page.
    }
  }
}

function isNewSubject(value: unknown): value is NewSubject {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (v.type === "place" || v.type === "itinerary") && typeof v.id === "string" && typeof v.name === "string";
}

function browserStorage(kind: "sessionStorage" | "localStorage"): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window[kind];
  } catch {
    return null;
  }
}

const sessions = new Map<string, ChatSession>();

/** The chat of one trip, made on first use and kept while the page is open. */
export function chatSession(tripId: string): ChatSession {
  let session = sessions.get(tripId);
  if (!session) {
    const changed = () => void queryClient.invalidateQueries({ queryKey: conversationsKey(tripId) });
    session = new ChatSession(tripId, {
      stream: streamChat,
      undo: (id, changeId) => undoChange(id, changeId),
      storage: browserStorage("sessionStorage"),
      device: browserStorage("localStorage"),
      load: (conversationId, before) => conversationMessages(conversationId, undefined, before === undefined ? {} : { before }),
      // Through the query cache, so the list in the panel shows the same answer.
      list: (id) => queryClient.fetchQuery({ ...conversationsQuery(id), staleTime: 0 }),
      create: (id, input) => createConversation(id, input),
      rename: (id, title) => renameConversation(id, title),
      remove: (id) => deleteConversation(id),
      compact: (id) => compactConversation(id),
      isMe: (author) =>
        author.kind === "person" && isMine(author, { myName: settingsStore.state.name, myUserId: authStore.state.user?.id ?? null }),
      myName: () => authStore.state.user?.displayName ?? myActorLabel(settingsStore.state.name),
      context: () => (typeof window === "undefined" ? null : contextFromPath(window.location.pathname, tripId)),
      onConversationsChanged: changed,
      onTripChanged: () => void invalidateTrip(queryClient, tripId),
      onUnavailable: () => void queryClient.invalidateQueries({ queryKey: ASSISTANT_STATUS_KEY }),
    });
    const s = session;
    muteLiveNotices((event) => event.type === "change" && s.shows(event));
    onLiveConversation((event) => {
      changed();
      s.onConversationEvent(event);
    });
    sessions.set(tripId, session);
  }
  return session;
}
