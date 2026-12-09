// The assistant's stored conversations (decision 58). Like every repository,
// the only code that touches Prisma for them. The JSON columns are text; this
// file reads and writes them, and anything unreadable reads as empty rather
// than failing a whole thread.
import type { Conversation, ConversationMessage, Prisma } from "@prisma/client";
import type { AgentMessage } from "../ai/provider.js";
import type { Db } from "./db.js";
import type { CreatedBy } from "./types.js";

export type ConversationSubjectType = "trip" | "itinerary" | "place";
/** "summary": compaction's record; it stands in for every message before it when the model reads the conversation. */
export type MessageRole = "user" | "assistant" | "summary";
/** "running" left behind by a restart is read as interrupted by the service. */
export type MessageStatus = "done" | "running" | "interrupted" | "failed";

export interface StoredAuthor {
  kind: CreatedBy;
  label: string;
  userId: string | null;
}

export interface ConversationRecord {
  id: string;
  tripId: string;
  title: string;
  subjectType: ConversationSubjectType;
  subjectId: string | null;
  /** The subject's name when it was last seen, kept for when it is gone. */
  subjectName: string;
  createdBy: StoredAuthor;
  createdAt: Date;
  updatedAt: Date;
  lastMessageAt: Date;
  /** Messages people see: the person's and the assistant's, not summaries. */
  messageCount: number;
}

export interface NewConversation {
  tripId: string;
  title: string;
  subjectType: ConversationSubjectType;
  subjectId: string | null;
  subjectName: string;
  createdBy: StoredAuthor;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  seq: number;
  role: MessageRole;
  status: MessageStatus;
  author: StoredAuthor;
  text: string;
  flow: string | null;
  /** The validated context as stored (see ConversationService); null when none was sent. */
  context: unknown;
  /** Exactly what the model was given for this row. */
  model: AgentMessage[];
  /** How an answer is shown again; see MessagePart in the service. */
  parts: unknown[];
  doneReason: string | null;
  error: string | null;
  chars: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewMessage {
  role: MessageRole;
  status?: MessageStatus;
  author: StoredAuthor;
  text?: string;
  flow?: string | null;
  context?: unknown;
  model?: AgentMessage[];
  parts?: unknown[];
  doneReason?: string | null;
  error?: string | null;
}

export type MessageUpdate = Partial<Pick<NewMessage, "status" | "text" | "model" | "parts" | "doneReason" | "error">>;

export interface ConversationRepository {
  /** Newest activity first; optionally only those about one subject. */
  listByTrip(tripId: string, subject?: { type: ConversationSubjectType; id: string | null }): Promise<ConversationRecord[]>;
  countByTrip(tripId: string): Promise<number>;
  findById(id: string): Promise<ConversationRecord | null>;
  create(data: NewConversation): Promise<ConversationRecord>;
  update(id: string, data: { title?: string; subjectName?: string; lastMessageAt?: Date }): Promise<void>;
  /** With its messages. */
  delete(id: string): Promise<void>;

  /** The next message gets seq = this + 1; 0 for none. */
  lastSeq(conversationId: string): Promise<number>;
  /** Every row of the conversation, summaries included. */
  countMessages(conversationId: string): Promise<number>;
  /** Up to `limit` rows before `beforeSeq` (all when left out), oldest first. */
  page(conversationId: string, options: { beforeSeq?: number; limit: number }): Promise<MessageRecord[]>;
  /** Every row after `afterSeq` (0: all), oldest first. */
  messagesAfter(conversationId: string, afterSeq: number): Promise<MessageRecord[]>;
  /** The newest summary, or null when the conversation was never compacted. */
  latestSummary(conversationId: string): Promise<MessageRecord | null>;
  createMessage(conversationId: string, seq: number, data: NewMessage): Promise<MessageRecord>;
  updateMessage(id: string, data: MessageUpdate): Promise<void>;
}

function author(kind: string, label: string, userId: string | null): StoredAuthor {
  return { kind: kind === "ai" ? "ai" : "person", label, userId };
}

function subjectType(value: string): ConversationSubjectType {
  return value === "itinerary" || value === "place" ? value : "trip";
}

function readJson(text: string | null, fallback: unknown): unknown {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fallback;
  }
}

function readList<T>(text: string): T[] {
  const value = readJson(text, []);
  return Array.isArray(value) ? (value as T[]) : [];
}

function conversationRecord(row: Conversation & { _count?: { messages: number } }): ConversationRecord {
  return {
    id: row.id,
    tripId: row.tripId,
    title: row.title,
    subjectType: subjectType(row.subjectType),
    subjectId: row.subjectId,
    subjectName: row.subjectName,
    createdBy: author(row.createdByKind, row.createdByLabel, row.createdByUserId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastMessageAt: row.lastMessageAt,
    messageCount: row._count?.messages ?? 0,
  };
}

const STATUSES: readonly MessageStatus[] = ["done", "running", "interrupted", "failed"];

function messageRecord(row: ConversationMessage): MessageRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: row.seq,
    role: row.role === "assistant" || row.role === "summary" ? row.role : "user",
    status: (STATUSES as readonly string[]).includes(row.status) ? (row.status as MessageStatus) : "done",
    author: author(row.authorKind, row.authorLabel, row.authorUserId),
    text: row.text,
    flow: row.flow,
    context: readJson(row.context, null),
    model: readList<AgentMessage>(row.model),
    parts: readList<unknown>(row.parts),
    doneReason: row.doneReason,
    error: row.error,
    chars: row.chars,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The visible messages: summaries are compaction's, not something anyone said. */
const visibleCount = { _count: { select: { messages: { where: { role: { not: "summary" } } } } } } satisfies Prisma.ConversationInclude;

export class PrismaConversationRepository implements ConversationRepository {
  constructor(private readonly db: Db) {}

  async listByTrip(tripId: string, subject?: { type: ConversationSubjectType; id: string | null }): Promise<ConversationRecord[]> {
    const rows = await this.db.conversation.findMany({
      where: { tripId, ...(subject ? { subjectType: subject.type, subjectId: subject.id } : {}) },
      orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      include: visibleCount,
    });
    return rows.map(conversationRecord);
  }

  countByTrip(tripId: string): Promise<number> {
    return this.db.conversation.count({ where: { tripId } });
  }

  async findById(id: string): Promise<ConversationRecord | null> {
    const row = await this.db.conversation.findUnique({ where: { id }, include: visibleCount });
    return row ? conversationRecord(row) : null;
  }

  async create(data: NewConversation): Promise<ConversationRecord> {
    const row = await this.db.conversation.create({
      data: {
        trip: { connect: { id: data.tripId } },
        title: data.title,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        subjectName: data.subjectName,
        createdByKind: data.createdBy.kind,
        createdByLabel: data.createdBy.label,
        createdByUserId: data.createdBy.userId,
      },
      include: visibleCount,
    });
    return conversationRecord(row);
  }

  async update(id: string, data: { title?: string; subjectName?: string; lastMessageAt?: Date }): Promise<void> {
    await this.db.conversation.update({ where: { id }, data });
  }

  async delete(id: string): Promise<void> {
    await this.db.conversation.delete({ where: { id } });
  }

  async lastSeq(conversationId: string): Promise<number> {
    const row = await this.db.conversationMessage.findFirst({
      where: { conversationId },
      orderBy: { seq: "desc" },
      select: { seq: true },
    });
    return row?.seq ?? 0;
  }

  countMessages(conversationId: string): Promise<number> {
    return this.db.conversationMessage.count({ where: { conversationId } });
  }

  async page(conversationId: string, options: { beforeSeq?: number; limit: number }): Promise<MessageRecord[]> {
    const rows = await this.db.conversationMessage.findMany({
      where: { conversationId, ...(options.beforeSeq !== undefined ? { seq: { lt: options.beforeSeq } } : {}) },
      orderBy: { seq: "desc" },
      take: options.limit,
    });
    return rows.reverse().map(messageRecord);
  }

  async messagesAfter(conversationId: string, afterSeq: number): Promise<MessageRecord[]> {
    const rows = await this.db.conversationMessage.findMany({
      where: { conversationId, seq: { gt: afterSeq } },
      orderBy: { seq: "asc" },
    });
    return rows.map(messageRecord);
  }

  async latestSummary(conversationId: string): Promise<MessageRecord | null> {
    const row = await this.db.conversationMessage.findFirst({
      where: { conversationId, role: "summary" },
      orderBy: { seq: "desc" },
    });
    return row ? messageRecord(row) : null;
  }

  async createMessage(conversationId: string, seq: number, data: NewMessage): Promise<MessageRecord> {
    const model = JSON.stringify(data.model ?? []);
    const row = await this.db.conversationMessage.create({
      data: {
        conversation: { connect: { id: conversationId } },
        seq,
        role: data.role,
        status: data.status ?? "done",
        authorKind: data.author.kind,
        authorLabel: data.author.label,
        authorUserId: data.author.userId,
        text: data.text ?? "",
        flow: data.flow ?? null,
        context: data.context === undefined || data.context === null ? null : JSON.stringify(data.context),
        model,
        parts: JSON.stringify(data.parts ?? []),
        doneReason: data.doneReason ?? null,
        error: data.error ?? null,
        chars: model.length,
      },
    });
    return messageRecord(row);
  }

  async updateMessage(id: string, data: MessageUpdate): Promise<void> {
    const model = data.model ? JSON.stringify(data.model) : undefined;
    await this.db.conversationMessage.update({
      where: { id },
      data: {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.text !== undefined ? { text: data.text } : {}),
        ...(model !== undefined ? { model, chars: model.length } : {}),
        ...(data.parts !== undefined ? { parts: JSON.stringify(data.parts) } : {}),
        ...(data.doneReason !== undefined ? { doneReason: data.doneReason } : {}),
        ...(data.error !== undefined ? { error: data.error } : {}),
      },
    });
  }
}
