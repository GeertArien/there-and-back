// The assistant's conversations, stored (decision 58). A conversation belongs
// to a trip and is shared with everyone the trip is shared with; any member
// can read, continue, rename or delete it. Chat is not trip data: nothing
// here goes through the change log, nothing is undoable, and the events are
// on a channel of their own. The changes the assistant makes during a run
// are trip changes as before (logged, undoable).
//
// Not part of `Services`, like Settings → AI: no tool reaches it, so an LLM
// cannot list, read or delete conversations. The server's routes call it.
//
// What is stored is what the model was given, message by message, so the
// history a run starts from is rebuilt from the database alone: the latest
// summary (if the conversation was compacted) plus every message after it.
// A run's answer is written as it goes, only ever up to a point where every
// tool call has its result, so a crash or an abort never leaves a history
// the provider would reject.
import type { AgentMessage, AiProvider, ToolResultMessage, UserMessage } from "../ai/provider.js";
import { capped, DEFAULT_MAX_TOOL_RESULT_CHARS, runAssistant, type AssistantEvent, type DoneReason } from "../assistant/agent.js";
import {
  COMPACT_AT_CHARS,
  historyChars,
  summaryForModel,
  transcriptOf,
  writeSummary,
  type TranscriptEntry,
} from "../assistant/compaction.js";
import { CONVERSATION_PROMPT, subjectLine, type PromptSubject } from "../assistant/conversation-prompt.js";
import { assistantPrompt, flowMessage, type FeatureRequestsSetup, type FlowName } from "../assistant/prompt.js";
import { FLOWS } from "../flows/index.js";
import type {
  ConversationRecord,
  ConversationSubjectType,
  MessageRecord,
  MessageStatus,
  StoredAuthor,
} from "../repositories/conversation-repository.js";
import type { Store } from "../repositories/types.js";
import type { RemoteTools } from "../tool-servers/live.js";
import { ToolError, type Actor, type ToolDef } from "../tools/types.js";
import type { AccessService } from "./access-service.js";
import { resolveContext, type ChatContext } from "./conversation-context.js";
import type { ConversationEvent, TripEvents } from "./events.js";
import type { Services } from "./types.js";

/** Generous limits; each refusal says what to do instead. */
export const CONVERSATION_LIMITS = {
  /** Conversations per trip. */
  perTrip: 200,
  /** Stored rows per conversation (a person's message and an answer are two). */
  messagesPerConversation: 2000,
  titleChars: 120,
  /** A person's message, as the chat route already allows. */
  messageChars: 8000,
  /** The shown text of one answer; the rest is cut (the model's own record is kept whole). */
  answerTextChars: 100_000,
  /**
   * A stored tool result. The loop already caps them at 20 000 characters
   * (its cut-off marker adds a little); this only guards the database.
   */
  toolResultChars: DEFAULT_MAX_TOOL_RESULT_CHARS + 2_000,
  /** Messages per page of a thread. */
  pageSize: 100,
  maxPageSize: 500,
} as const;

/** How long a title made from the first message is. */
const TITLE_FROM_MESSAGE = 60;

/** What a person sees when the provider fails; the real error goes to the server's log. */
export const PROVIDER_FAILED = "The assistant could not answer: the AI provider failed. Please try again in a moment.";

/** How the model reads an answer that did not finish, in place of the rest of it. */
export const ANSWER_MARKERS = {
  interrupted: "(This answer was interrupted before it was finished.)",
  failed: "(This answer stopped because the AI provider failed.)",
  stopped: "(This answer stopped here.)",
  none: "(No answer was given to this message.)",
} as const;

// --- Views -------------------------------------------------------------------

/** An answer as it is shown again, in order. Undo state comes from the change log when read. */
export type MessagePart =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; ok: boolean | null }
  | { type: "change"; changeId: string; summary: string };

export type MessagePartView =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; ok: boolean | null }
  | { type: "change"; changeId: string; summary: string; undone: boolean };

export interface SubjectView {
  type: ConversationSubjectType;
  /** null for the trip. */
  id: string | null;
  /** The current name, the last known one when the subject is gone, the trip's title for the trip. */
  name: string;
  /** False when the itinerary or place was deleted (an undo may bring it back). */
  exists: boolean;
}

export interface ConversationView {
  id: string;
  tripId: string;
  title: string;
  subject: SubjectView;
  createdBy: Actor;
  createdAt: string;
  lastMessageAt: string;
  /** The person's messages and the answers; summaries are not counted. */
  messageCount: number;
  /** A run or a compaction is going: a send now answers 409. */
  busy: boolean;
}

export interface MessageView {
  id: string;
  seq: number;
  /** "summary": compaction's record; the model reads it instead of everything before it. */
  role: "user" | "assistant" | "summary";
  /** "running" only while its run is going; one left by a restart reads as "interrupted". */
  status: MessageStatus;
  author: Actor;
  /** The person's words (a flow's title for a flow), the answer's text, or the summary. */
  text: string;
  flow: { name: string; title: string } | null;
  context: ChatContext | null;
  /** Answers only: text, tools used and changes, in order. */
  parts: MessagePartView[];
  /** Answers: why the run ended (a DoneReason). Summaries: "manual" or "automatic". */
  doneReason: string | null;
  /** The sentence shown when the answer failed. */
  error: string | null;
  createdAt: string;
}

export interface MessagesPage {
  conversation: ConversationView;
  messages: MessageView[];
  /** Older messages exist: ask again with `before` = the first seq here. */
  hasMore: boolean;
}

/** What a run streams, in order: `conversation` first, then compaction (if any), then the assistant's events. */
export type ConversationRunEvent =
  | { type: "conversation"; conversationId: string; created: boolean }
  | { type: "compaction"; ok: boolean; message: string }
  | Exclude<AssistantEvent, { type: "message" }>
  | { type: "error"; message: string };

export interface SendInput {
  tripId: string;
  /** Carry on in this conversation; unknown or another trip's starts a new one (reported by the `conversation` event). */
  conversationId?: string;
  /** Exactly one of message and flow. */
  message?: string;
  flow?: { name: FlowName; request?: string };
  /** Where the person is (a hint, validated against the trip). */
  context?: unknown;
  /** The person sending: the message's author, and whose access counts. */
  person: Actor;
  /** Who the assistant acts as in the change log: ASSISTANT_ACTOR, with the person's userId when signed in. */
  assistant: Actor;
  provider: AiProvider;
  /** The registry; core's TOOLS by default. */
  tools?: readonly ToolDef[];
  remote?: RemoteTools;
  featureRequests?: FeatureRequestsSetup | null;
  maxTokens?: number;
  maxSteps?: number;
  /** YYYY-MM-DD, for the prompt. */
  today: string;
  /** Aborts the run (the client left, the server is closing). */
  signal?: AbortSignal;
  /** Told about failures that people only see as one sentence (the server logs them). */
  onError?: (what: string, err: unknown) => void;
}

export interface ChatRun {
  conversation: ConversationView;
  created: boolean;
  /** Must be read to the end: that is what releases the conversation for the next run. */
  events: AsyncIterable<ConversationRunEvent>;
}

export interface ConversationServiceDeps {
  store: Store;
  events: TripEvents;
  access: AccessService;
  /** The services tools run with (the assistant's tool calls). */
  services: Services;
}

const isFull = (count: number) => count + 2 > CONVERSATION_LIMITS.messagesPerConversation;

function storedAuthor(actor: Actor): StoredAuthor {
  return { kind: actor.kind, label: actor.label, userId: actor.userId ?? null };
}

function actorOf(a: StoredAuthor): Actor {
  return { kind: a.kind, label: a.label, ...(a.userId ? { userId: a.userId } : {}) };
}

/** A title from the first message: its first words, about 60 characters. */
export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= TITLE_FROM_MESSAGE) return flat || "New conversation";
  const cut = flat.slice(0, TITLE_FROM_MESSAGE);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_FROM_MESSAGE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function cleanTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  if (!flat) throw new ToolError("invalid_input", "A conversation's title cannot be empty.");
  if (flat.length > CONVERSATION_LIMITS.titleChars) {
    throw new ToolError("invalid_input", `A conversation's title can be at most ${CONVERSATION_LIMITS.titleChars} characters.`);
  }
  return flat;
}

const flowTitle = (name: string) => FLOWS.find((f) => f.name === name)?.title ?? name;

/**
 * The model's history from stored rows: the summary (if any) and the rows
 * after it. An answer that did not end on a plain reply gets a short marker
 * from the app, so every person's message is followed by an answer and the
 * provider always gets turns it accepts.
 */
export function rebuildHistory(summary: MessageRecord | null, rows: readonly MessageRecord[]): AgentMessage[] {
  const out: AgentMessage[] = summary ? summaryForModel(summary.text) : [];
  const marker = (text: string): AgentMessage => ({ role: "assistant", text, toolCalls: [] });
  for (const row of rows) {
    if (row.role === "summary") continue;
    if (row.role === "user") {
      if (out.at(-1)?.role === "user") out.push(marker(ANSWER_MARKERS.none));
      out.push(...row.model.filter((m) => m.role === "user"));
      continue;
    }
    out.push(...row.model);
    const last = out.at(-1);
    if (last?.role === "assistant" && last.toolCalls.length === 0) continue;
    out.push(
      marker(
        row.status === "failed"
          ? ANSWER_MARKERS.failed
          : row.status === "interrupted" || row.status === "running"
            ? ANSWER_MARKERS.interrupted
            : ANSWER_MARKERS.stopped,
      ),
    );
  }
  return out;
}

/**
 * One run's answer as it streams: the model's messages (kept only up to the
 * last point where every tool call has its result) and what is shown.
 */
class AnswerRecorder {
  readonly model: AgentMessage[] = [];
  readonly parts: MessagePart[] = [];
  private consistent = 0;
  private readonly pending = new Set<string>();
  private textChars = 0;

  /** True when the stored copy should be brought up to date. */
  add(event: AssistantEvent): boolean {
    switch (event.type) {
      case "text": {
        const room = CONVERSATION_LIMITS.answerTextChars - this.textChars;
        if (room <= 0) return false;
        const delta = event.delta.slice(0, room);
        this.textChars += delta.length;
        const last = this.parts.at(-1);
        if (last?.type === "text") last.text += delta;
        else this.parts.push({ type: "text", text: delta });
        return false;
      }
      case "tool-call":
        this.parts.push({ type: "tool", id: event.id, name: event.name, ok: null });
        return false;
      case "tool-result": {
        const part = this.parts.find((p) => p.type === "tool" && p.id === event.id);
        if (part?.type === "tool") part.ok = event.ok;
        return false;
      }
      case "change":
        this.parts.push({ type: "change", changeId: event.changeId, summary: event.summary });
        return true;
      case "message": {
        const message = event.message.role === "tool" ? guardResult(event.message) : event.message;
        this.model.push(message);
        if (message.role === "assistant") {
          this.pending.clear();
          for (const call of message.toolCalls) this.pending.add(call.id);
        } else if (message.role === "tool") {
          this.pending.delete(message.toolCallId);
        }
        if (this.pending.size === 0) {
          this.consistent = this.model.length;
          return true;
        }
        return false;
      }
      case "done":
        return false;
    }
  }

  /**
   * The run ended between a tool call and its result (it was stopped
   * between two calls): the calls that never ran get a result saying so.
   * Then the calls that did run, and the changes they made, stay in the
   * history instead of being dropped with the unfinished turn.
   */
  close(): void {
    if (this.pending.size === 0) return;
    const last = [...this.model].reverse().find((m) => m.role === "assistant");
    for (const call of last?.role === "assistant" ? last.toolCalls : []) {
      if (!this.pending.has(call.id)) continue;
      this.model.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify({ error: { code: "not_run", message: "Not run: the answer was stopped before this call." } }),
        isError: true,
      });
    }
    this.pending.clear();
    this.consistent = this.model.length;
  }

  /** The model's messages a provider will accept as they are. */
  get stored(): AgentMessage[] {
    return this.model.slice(0, this.consistent);
  }

  get text(): string {
    return this.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  }
}

/** Results are capped by the loop already; this keeps an oversized one from reaching the database. */
function guardResult(message: ToolResultMessage): ToolResultMessage {
  return message.content.length <= CONVERSATION_LIMITS.toolResultChars
    ? message
    : { ...message, content: capped(message.content, DEFAULT_MAX_TOOL_RESULT_CHARS) };
}

export class ConversationService {
  private readonly store: Store;
  private readonly events: TripEvents;
  private readonly access: AccessService;
  private readonly services: Services;
  /** Conversations with a run or a compaction going, in this process. */
  private readonly busy = new Map<string, { kind: "run" | "compact"; abort: AbortController | null }>();

  constructor(deps: ConversationServiceDeps) {
    this.store = deps.store;
    this.events = deps.events;
    this.access = deps.access;
    this.services = deps.services;
  }

  isBusy(conversationId: string): boolean {
    return this.busy.has(conversationId);
  }

  // --- Reading ---------------------------------------------------------------

  /** The trip's conversations, newest activity first; optionally those about one subject. */
  async list(actor: Actor, tripId: string, filter?: { subjectType?: string; subjectId?: string }): Promise<ConversationView[]> {
    await this.access.requireTrip(actor, tripId);
    let subject: { type: ConversationSubjectType; id: string | null } | undefined;
    if (filter?.subjectType !== undefined || filter?.subjectId !== undefined) {
      const type = subjectTypeOf(filter.subjectType ?? (filter.subjectId ? undefined : "trip"));
      subject = { type, id: type === "trip" ? null : (filter.subjectId ?? null) };
      if (type !== "trip" && !subject.id) throw new ToolError("invalid_input", "Give subjectId with subjectType itinerary or place.");
    }
    const rows = await this.store.conversations.listByTrip(tripId, subject);
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(actor: Actor, id: string): Promise<ConversationView> {
    return this.view(await this.require(actor, id));
  }

  /** One page of the thread, oldest first: the newest messages, or those before `before`. */
  async messages(actor: Actor, id: string, options: { before?: number; limit?: number } = {}): Promise<MessagesPage> {
    const conversation = await this.require(actor, id);
    const limit = Math.min(Math.max(1, options.limit ?? CONVERSATION_LIMITS.pageSize), CONVERSATION_LIMITS.maxPageSize);
    const rows = await this.store.conversations.page(id, { ...(options.before !== undefined ? { beforeSeq: options.before } : {}), limit: limit + 1 });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(1) : rows;
    const busy = this.isBusy(id);
    return {
      conversation: await this.view(conversation),
      messages: await Promise.all(page.map((row) => this.messageView(row, busy))),
      hasMore,
    };
  }

  /** What the model will be given as the conversation so far (before a new message). */
  async modelHistory(conversationId: string): Promise<AgentMessage[]> {
    const summary = await this.store.conversations.latestSummary(conversationId);
    const rows = await this.store.conversations.messagesAfter(conversationId, summary?.seq ?? 0);
    return rebuildHistory(summary, rows);
  }

  // --- Changing ----------------------------------------------------------------

  async create(
    actor: Actor,
    tripId: string,
    input: { title?: string; subjectType?: string; subjectId?: string | null } = {},
  ): Promise<ConversationView> {
    await this.access.requireTrip(actor, tripId);
    const subject = await this.subjectFor(tripId, input.subjectType, input.subjectId ?? undefined);
    const record = await this.createRecord(actor, tripId, input.title !== undefined ? cleanTitle(input.title) : "New conversation", subject);
    return this.view(record);
  }

  async rename(actor: Actor, id: string, title: string): Promise<ConversationView> {
    const conversation = await this.require(actor, id);
    const clean = cleanTitle(title);
    await this.store.transaction((repos) => repos.conversations.update(id, { title: clean }));
    this.emit(conversation, "renamed", actor);
    return this.view({ ...conversation, title: clean });
  }

  /** Any member may delete a conversation (decision 58); not while it is answering. */
  async delete(actor: Actor, id: string): Promise<void> {
    const conversation = await this.require(actor, id);
    if (this.isBusy(id)) throw busyError();
    await this.store.transaction((repos) => repos.conversations.delete(id));
    this.emit(conversation, "deleted", actor);
  }

  /**
   * Compacts the conversation now: the model reads a summary of everything
   * so far instead of the messages. Nothing to compact: `compacted: false`.
   * A provider failure answers `unavailable` and leaves everything as it was.
   */
  async compact(actor: Actor, id: string, provider: AiProvider, options: { signal?: AbortSignal; onError?: SendInput["onError"] } = {}) {
    const conversation = await this.require(actor, id);
    this.lock(id, "compact", null);
    this.emit(conversation, "busy", actor);
    try {
      const summary = await this.compactLocked(conversation, provider, actor, "manual", options.signal);
      return { compacted: summary !== null, summary: summary ? await this.messageView(summary, false) : null };
    } catch (err) {
      if (err instanceof ToolError) throw err;
      options.onError?.("compaction failed", err);
      throw new ToolError(
        "unavailable",
        "The conversation could not be compacted: the AI provider failed. Nothing was lost; it carries on as it was.",
      );
    } finally {
      this.busy.delete(id);
      this.emit(conversation, "idle", actor);
    }
  }

  /**
   * Starts a run: checks access, finds or makes the conversation and takes
   * it for this run (409 while another run or a compaction is going). The
   * run itself happens as `events` is read.
   */
  async send(input: SendInput): Promise<ChatRun> {
    const { person } = input;
    await this.access.requireTrip(person, input.tripId);
    const trip = await this.store.trips.findById(input.tripId);
    if (!trip) throw new ToolError("not_found", `No trip with id "${input.tripId}".`);
    if ((input.message === undefined) === (input.flow === undefined)) {
      throw new ToolError("invalid_input", "Send either a message or a flow, not both.");
    }
    const message = input.message?.trim();
    if (input.message !== undefined && !message) throw new ToolError("invalid_input", "The message is empty.");
    if (message && message.length > CONVERSATION_LIMITS.messageChars) {
      throw new ToolError("invalid_input", `A message can be at most ${CONVERSATION_LIMITS.messageChars} characters.`);
    }

    let conversation = input.conversationId ? await this.store.conversations.findById(input.conversationId) : null;
    if (conversation && conversation.tripId !== input.tripId) conversation = null;
    if (conversation && this.isBusy(conversation.id)) throw busyError();
    if (conversation && isFull(await this.store.conversations.countMessages(conversation.id))) {
      throw new ToolError(
        "conflict",
        `This conversation is full (${CONVERSATION_LIMITS.messagesPerConversation} messages). Start a new conversation to carry on.`,
        { reason: "full" },
      );
    }
    const created = conversation === null;
    if (!conversation) {
      const title = message ? titleFrom(message) : flowTitle(input.flow!.name);
      conversation = await this.createRecord(person, input.tripId, title, { type: "trip", id: null, name: "" });
    }
    // Taken before anything else is awaited, so two sends cannot both start.
    if (this.isBusy(conversation.id)) throw busyError();
    const abort = new AbortController();
    this.lock(conversation.id, "run", abort);
    try {
      const view = await this.view(conversation);
      return { conversation: view, created, events: this.run(conversation, trip, input, message, created, abort) };
    } catch (err) {
      this.busy.delete(conversation.id);
      throw err;
    }
  }

  // --- The run -------------------------------------------------------------------

  private async *run(
    conversation: ConversationRecord,
    trip: { id: string; title: string },
    input: SendInput,
    message: string | undefined,
    created: boolean,
    abort: AbortController,
  ): AsyncGenerator<ConversationRunEvent> {
    const { person } = input;
    const stop = () => abort.abort();
    input.signal?.addEventListener("abort", stop);
    if (input.signal?.aborted) abort.abort();
    const signal = abort.signal;
    const id = conversation.id;
    const answerAuthor: StoredAuthor = { kind: "ai", label: input.assistant.label, userId: null };
    let answerId: string | null = null;
    const recorder = new AnswerRecorder();
    let status: MessageStatus = "running";
    let doneReason: DoneReason | null = null;
    let error: string | null = null;
    let done: Extract<ConversationRunEvent, { type: "done" }> | null = null;
    let finished = false;

    /** Saves how the answer ended and frees the conversation; once, whichever way the run ends. */
    const finish = async (): Promise<void> => {
      if (finished) return;
      finished = true;
      input.signal?.removeEventListener("abort", stop);
      if (status === "running") {
        status = "interrupted";
        doneReason ??= "aborted";
      }
      try {
        if (answerId) {
          if (status !== "done") recorder.close();
          await this.saveAnswer(answerId, recorder, status, doneReason, error);
          await this.store.transaction((repos) => repos.conversations.update(id, { lastMessageAt: new Date() }));
          this.emit(conversation, "message", { kind: "ai", label: answerAuthor.label, ...(person.userId ? { userId: person.userId } : {}) });
        }
      } catch (err) {
        input.onError?.("saving the answer failed", err);
      } finally {
        this.busy.delete(id);
        this.emit(conversation, "idle", person);
      }
    };

    try {
      this.emit(conversation, "busy", person);
      yield { type: "conversation", conversationId: id, created };

      const resolved = await resolveContext(this.store, trip.id, input.context);
      const content = input.flow
        ? flowMessage(input.flow.name, trip.id, input.flow.request ? { request: input.flow.request } : {})
        : message!;
      const userMessage: UserMessage = { role: "user", content, ...(resolved ? { context: resolved.note } : {}) };

      // Compact first when the history is long: the summary then covers
      // everything before this message.
      let history = await this.modelHistory(id);
      if (historyChars(history) + historyChars([userMessage]) > COMPACT_AT_CHARS) {
        try {
          const summary = await this.compactLocked(conversation, input.provider, person, "automatic", signal);
          if (summary) {
            history = await this.modelHistory(id);
            yield { type: "compaction", ok: true, message: "The conversation was long, so its older messages were summarised for the assistant." };
          }
        } catch (err) {
          // Stopped meanwhile: the message is still stored below, and the run then ends at once.
          if (!signal.aborted) {
            input.onError?.("compaction failed", err);
            yield {
              type: "compaction",
              ok: false,
              message: "The conversation is long and could not be summarised (the AI provider failed), so it carries on in full.",
            };
          }
        }
      }

      // The person's message and an answer in the making, together: from
      // here on the message is kept whatever happens to the run.
      answerId = await this.store.transaction(async (repos) => {
        const seq = await repos.conversations.lastSeq(id);
        await repos.conversations.createMessage(id, seq + 1, {
          role: "user",
          author: storedAuthor(person),
          text: input.flow ? flowTitle(input.flow.name) : content,
          flow: input.flow?.name ?? null,
          context: resolved?.context ?? null,
          model: [userMessage],
        });
        const answer = await repos.conversations.createMessage(id, seq + 2, { role: "assistant", status: "running", author: answerAuthor });
        await repos.conversations.update(id, { lastMessageAt: new Date() });
        return answer.id;
      });
      this.emit(conversation, "message", person);

      const subject = await this.promptSubject(conversation);
      const prompt = assistantPrompt({ today: input.today, trip: { id: trip.id, title: trip.title } });
      const tail = [prompt.tail, subjectLine(subject)].filter(Boolean).join("\n");

      for await (const event of runAssistant(
        {
          provider: input.provider,
          services: this.services,
          actor: input.assistant,
          ...(input.tools ? { tools: input.tools } : {}),
          ...(input.remote ? { remote: input.remote } : {}),
          ...(input.featureRequests !== undefined ? { featureRequests: input.featureRequests } : {}),
          ...(input.maxTokens ? { maxTokens: input.maxTokens } : {}),
          ...(input.maxSteps ? { maxSteps: input.maxSteps } : {}),
        },
        { system: `${prompt.system}\n\n${CONVERSATION_PROMPT}`, systemTail: tail, history: [...history, userMessage], signal },
      )) {
        if (recorder.add(event)) await this.saveAnswer(answerId, recorder, "running");
        if (event.type === "done") {
          doneReason = event.reason;
          status = event.reason === "aborted" ? "interrupted" : "done";
          done = event;
        } else if (event.type !== "message") yield event;
      }
      if (status === "running") status = "done";
      // Saved and released before the client hears the end, so a message
      // sent the moment it does finds the conversation free.
      await finish();
      if (done) yield done;
    } catch (err) {
      const failed = !signal.aborted;
      if (failed) {
        status = "failed";
        error = PROVIDER_FAILED;
        input.onError?.("assistant run failed", err);
      } else {
        status = "interrupted";
        doneReason = "aborted";
      }
      await finish();
      if (failed) yield { type: "error", message: PROVIDER_FAILED };
    } finally {
      // Reading stopped early (the client left): the run is over all the same.
      await finish();
    }
  }

  private async saveAnswer(
    id: string,
    recorder: AnswerRecorder,
    status: MessageStatus,
    doneReason?: string | null,
    error?: string | null,
  ): Promise<void> {
    await this.store.transaction((repos) =>
      repos.conversations.updateMessage(id, {
        status,
        text: recorder.text,
        model: recorder.stored,
        parts: recorder.parts,
        ...(doneReason !== undefined ? { doneReason } : {}),
        ...(error !== undefined ? { error } : {}),
      }),
    );
  }

  /**
   * Writes a summary of everything stored so far and stores it after the
   * last message; null when there is nothing new to summarise. Throws when
   * the provider fails; nothing is stored then.
   */
  private async compactLocked(
    conversation: ConversationRecord,
    provider: AiProvider,
    by: Actor,
    how: "manual" | "automatic",
    signal?: AbortSignal,
  ): Promise<MessageRecord | null> {
    const id = conversation.id;
    const previous = await this.store.conversations.latestSummary(id);
    const rows = await this.store.conversations.messagesAfter(id, previous?.seq ?? 0);
    if (!rows.some((r) => r.role !== "summary")) return null;
    const entries: TranscriptEntry[] = [
      ...(previous ? [{ role: "summary" as const, label: "", text: previous.text, model: [] }] : []),
      ...rows.map((r) => ({ role: r.role, label: r.author.label, text: r.text, model: r.model })),
    ];
    const text = await writeSummary(provider, transcriptOf(entries), signal);
    const summary = await this.store.transaction(async (repos) => {
      const seq = await repos.conversations.lastSeq(id);
      return repos.conversations.createMessage(id, seq + 1, { role: "summary", author: storedAuthor(by), text, doneReason: how });
    });
    this.emit(conversation, "message", by);
    return summary;
  }

  // --- Helpers ---------------------------------------------------------------------

  private lock(id: string, kind: "run" | "compact", abort: AbortController | null): void {
    if (this.busy.has(id)) throw busyError();
    this.busy.set(id, { kind, abort });
  }

  /** The conversation, when the actor may see its trip; the same not_found otherwise. */
  private async require(actor: Actor, id: string): Promise<ConversationRecord> {
    const conversation = await this.store.conversations.findById(id);
    const missing = () => new ToolError("not_found", `No conversation with id "${id}".`);
    if (!conversation) throw missing();
    try {
      await this.access.requireTrip(actor, conversation.tripId);
    } catch (err) {
      if (err instanceof ToolError && err.code === "not_found") throw missing();
      throw err;
    }
    return conversation;
  }

  private async createRecord(
    actor: Actor,
    tripId: string,
    title: string,
    subject: { type: ConversationSubjectType; id: string | null; name: string },
  ): Promise<ConversationRecord> {
    const record = await this.store.transaction(async (repos) => {
      if ((await repos.conversations.countByTrip(tripId)) >= CONVERSATION_LIMITS.perTrip) {
        throw new ToolError(
          "conflict",
          `This trip has ${CONVERSATION_LIMITS.perTrip} conversations, the most it can have. Delete one you no longer need first.`,
          { reason: "too_many" },
        );
      }
      return repos.conversations.create({
        tripId,
        title,
        subjectType: subject.type,
        subjectId: subject.id,
        subjectName: subject.name,
        createdBy: storedAuthor(actor),
      });
    });
    this.emit(record, "created", actor);
    return record;
  }

  /** A subject for a new conversation: the trip, or an itinerary or place of this trip. */
  private async subjectFor(
    tripId: string,
    type: string | undefined,
    subjectId: string | undefined,
  ): Promise<{ type: ConversationSubjectType; id: string | null; name: string }> {
    const kind = subjectTypeOf(type ?? (subjectId ? undefined : "trip"));
    if (kind === "trip") {
      if (subjectId) throw new ToolError("invalid_input", "A conversation about the trip takes no subjectId.");
      return { type: "trip", id: null, name: "" };
    }
    if (!subjectId) throw new ToolError("invalid_input", `Give the subjectId of the ${kind}.`);
    const found = await this.subjectRecord(kind, subjectId);
    if (!found || found.tripId !== tripId) {
      throw new ToolError("not_found", `No ${kind} with id "${subjectId}" in this trip.`);
    }
    return { type: kind, id: subjectId, name: found.name };
  }

  private async subjectRecord(type: "itinerary" | "place", id: string): Promise<{ tripId: string; name: string } | null> {
    return type === "place" ? this.store.places.findById(id) : this.store.itineraries.findById(id);
  }

  /** The subject now: its current name, or the stored one when it is gone. */
  private async subjectView(c: ConversationRecord): Promise<SubjectView> {
    if (c.subjectType === "trip" || !c.subjectId) {
      const trip = await this.store.trips.findById(c.tripId);
      return { type: "trip", id: null, name: trip?.title ?? "", exists: trip !== null };
    }
    const found = await this.subjectRecord(c.subjectType, c.subjectId);
    const exists = found !== null && found.tripId === c.tripId;
    return { type: c.subjectType, id: c.subjectId, name: exists ? found.name : c.subjectName, exists };
  }

  private async promptSubject(c: ConversationRecord): Promise<PromptSubject | null> {
    if (c.subjectType === "trip" || !c.subjectId) return null;
    const subject = await this.subjectView(c);
    // Keep the stored name current, so a deleted subject keeps its last name.
    if (subject.exists && subject.name !== c.subjectName) {
      await this.store.transaction((repos) => repos.conversations.update(c.id, { subjectName: subject.name }));
    }
    return { type: c.subjectType, id: c.subjectId, name: subject.name, exists: subject.exists };
  }

  private async view(c: ConversationRecord): Promise<ConversationView> {
    return {
      id: c.id,
      tripId: c.tripId,
      title: c.title,
      subject: await this.subjectView(c),
      createdBy: actorOf(c.createdBy),
      createdAt: c.createdAt.toISOString(),
      lastMessageAt: c.lastMessageAt.toISOString(),
      messageCount: c.messageCount,
      busy: this.isBusy(c.id),
    };
  }

  private async messageView(row: MessageRecord, busy: boolean): Promise<MessageView> {
    const parts: MessagePartView[] = [];
    for (const part of row.parts as MessagePart[]) {
      if (part?.type === "change") {
        const change = await this.store.changes.findById(part.changeId);
        parts.push({ ...part, undone: change ? change.undoneAt !== null : false });
      } else if (part?.type === "text" || part?.type === "tool") {
        parts.push(part);
      }
    }
    return {
      id: row.id,
      seq: row.seq,
      role: row.role,
      status: row.status === "running" && !busy ? "interrupted" : row.status,
      author: actorOf(row.author),
      text: row.text,
      flow: row.flow ? { name: row.flow, title: flowTitle(row.flow) } : null,
      context: (row.context as ChatContext | null) ?? null,
      parts,
      doneReason: row.doneReason,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private emit(c: Pick<ConversationRecord, "id" | "tripId">, kind: ConversationEvent["kind"], by: Actor): void {
    this.events.emitConversation({ tripId: c.tripId, conversationId: c.id, kind, by });
  }
}

function busyError(): ToolError {
  return new ToolError("conflict", "The assistant is still answering in this conversation. Wait for it, or stop it first.", {
    reason: "busy",
  });
}

/** The conversations on the same store and events as the services (the server and the test harness use this). */
export function createConversations(store: Store, services: Services): ConversationService {
  return new ConversationService({ store, events: services.events, access: services.access, services });
}

function subjectTypeOf(value: string | undefined): ConversationSubjectType {
  if (value === "trip" || value === "itinerary" || value === "place") return value;
  throw new ToolError("invalid_input", 'subjectType is "trip", "itinerary" or "place".');
}
