import { randomUUID } from "node:crypto";
import type { AgentMessage, UserMessage } from "@there-and-back/core";

// Chats live in memory only: the app keeps core data, and a conversation is
// not core data. A restart, two idle hours or a DELETE ends one; the trip's
// changes stay in the change log either way.

export interface Conversation {
  readonly id: string;
  /** A conversation is about one trip. */
  readonly tripId: string;
  /** Whose it is, in sign-in mode; null in single-user mode. Nobody else can continue or end it. */
  readonly userId: string | null;
  /** What the model has seen so far, in core's provider-neutral shape. */
  readonly history: AgentMessage[];
  lastUsed: number;
  /** The run in progress, if any: one at a time per conversation. */
  run: AbortController | null;
}

export interface ConversationStoreOptions {
  /** At most this many; a new one pushes out the one idle the longest. Default 50. */
  max?: number;
  /** Dropped after this long without use. Default 2 h. */
  idleMs?: number;
  /** How often idle ones are swept. Default 5 min (at most idleMs). */
  sweepMs?: number;
}

export class ConversationStore {
  private readonly conversations = new Map<string, Conversation>();
  private readonly max: number;
  private readonly idleMs: number;
  private readonly timer: NodeJS.Timeout;

  constructor(options: ConversationStoreOptions = {}) {
    this.max = options.max ?? 50;
    this.idleMs = options.idleMs ?? 2 * 60 * 60 * 1000;
    this.timer = setInterval(() => this.sweep(), options.sweepMs ?? Math.min(5 * 60 * 1000, this.idleMs));
    this.timer.unref();
  }

  get size(): number {
    return this.conversations.size;
  }

  /** The conversation with this id about this trip, of this user; undefined otherwise. */
  find(id: string | undefined, tripId: string, userId: string | null = null): Conversation | undefined {
    const c = id ? this.conversations.get(id) : undefined;
    return c && c.tripId === tripId && c.userId === userId ? c : undefined;
  }

  get(id: string): Conversation | undefined {
    return this.conversations.get(id);
  }

  create(tripId: string, userId: string | null = null): Conversation {
    if (this.conversations.size >= this.max) {
      // Prefer one that is not running; a running one would lose its answer.
      const byAge = [...this.conversations.values()].sort((a, b) => a.lastUsed - b.lastUsed);
      const victim = byAge.find((c) => !c.run) ?? byAge[0];
      if (victim) this.delete(victim.id);
    }
    const conversation: Conversation = { id: randomUUID(), tripId, userId, history: [], lastUsed: Date.now(), run: null };
    this.conversations.set(conversation.id, conversation);
    return conversation;
  }

  /** Drops a conversation, stopping its run. False when there was none. */
  delete(id: string): boolean {
    const c = this.conversations.get(id);
    if (!c) return false;
    c.run?.abort();
    this.conversations.delete(id);
    return true;
  }

  /** Drops the conversations idle for longer than `idleMs`. */
  sweep(now = Date.now()): void {
    for (const c of [...this.conversations.values()]) {
      if (!c.run && now - c.lastUsed > this.idleMs) this.conversations.delete(c.id);
    }
  }

  close(): void {
    clearInterval(this.timer);
    for (const id of [...this.conversations.keys()]) this.delete(id);
  }
}

/**
 * Appends one run's messages to a conversation and keeps the history valid
 * for the next run, however this one ends. A provider rejects a history in
 * which an assistant turn's tool calls have no results, so after a failure
 * or an abort the history goes back to the last point where every tool call
 * was answered. A run that got no answer at all also drops the people's
 * message: they see the error and ask again, and the question is not sent
 * twice.
 */
export class TurnRecorder {
  private consistent: number;
  private readonly pending = new Set<string>();

  constructor(
    private readonly history: AgentMessage[],
    message: UserMessage,
  ) {
    this.consistent = history.length;
    history.push(message);
  }

  add(message: AgentMessage): void {
    this.history.push(message);
    if (message.role === "assistant") {
      this.pending.clear();
      for (const call of message.toolCalls) this.pending.add(call.id);
    } else if (message.role === "tool") {
      this.pending.delete(message.toolCallId);
    }
    if (this.pending.size === 0 && message.role !== "user") this.consistent = this.history.length;
  }

  /** Cuts the history back to the last consistent point (a no-op after a clean run). */
  finish(): void {
    this.history.length = this.consistent;
  }
}
