import type { Change, Prisma } from "@prisma/client";
import type { Db } from "./db.js";
import type { ChangeActivityRecord, ChangeRecord, ChangeRepository, CreatedBy, NewChange } from "./types.js";

function toRecord(row: Change): ChangeRecord {
  return {
    id: row.id,
    seq: row.seq,
    tripId: row.tripId,
    actorKind: row.actorKind as CreatedBy,
    actorLabel: row.actorLabel,
    actorUserId: row.actorUserId,
    action: row.action,
    summary: row.summary,
    before: row.before,
    after: row.after,
    undoneAt: row.undoneAt,
    createdAt: row.createdAt,
  };
}

export class PrismaChangeRepository implements ChangeRepository {
  constructor(private readonly db: Db) {}

  async create(data: NewChange): Promise<ChangeRecord> {
    const row = await this.db.change.create({
      data: {
        trip: { connect: { id: data.tripId } },
        actorKind: data.actorKind,
        actorLabel: data.actorLabel,
        actorUserId: data.actorUserId ?? null,
        action: data.action,
        summary: data.summary,
        before: data.before as Prisma.InputJsonValue,
        after: data.after as Prisma.InputJsonValue,
      },
    });
    return toRecord(row);
  }

  async findById(id: string): Promise<ChangeRecord | null> {
    const row = await this.db.change.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async listByTrip(tripId: string, limit: number): Promise<ChangeRecord[]> {
    const rows = await this.db.change.findMany({ where: { tripId }, orderBy: { seq: "desc" }, take: limit });
    return rows.map(toRecord);
  }

  async listLiveAfter(tripId: string, afterSeq: number): Promise<ChangeRecord[]> {
    const rows = await this.db.change.findMany({
      where: { tripId, undoneAt: null, seq: { gt: afterSeq } },
      orderBy: { seq: "asc" },
    });
    return rows.map(toRecord);
  }

  async newestLive(tripId: string, skipActions: readonly string[] = []): Promise<ChangeRecord | null> {
    const row = await this.db.change.findFirst({
      where: { tripId, undoneAt: null, ...(skipActions.length ? { action: { notIn: [...skipActions] } } : {}) },
      orderBy: { seq: "desc" },
    });
    return row ? toRecord(row) : null;
  }

  async markUndone(id: string, at: Date): Promise<void> {
    await this.db.change.update({ where: { id }, data: { undoneAt: at } });
  }

  async activity(tripId: string, since?: { seq: number; undoneAt: Date | null }): Promise<ChangeActivityRecord> {
    const max = await this.db.change.aggregate({ where: { tripId }, _max: { seq: true, undoneAt: true } });
    const maxSeq = max._max.seq ?? 0;
    const lastUndoneAt = max._max.undoneAt ?? null;
    const moved =
      since !== undefined &&
      (maxSeq > since.seq || (lastUndoneAt !== null && (since.undoneAt === null || lastUndoneAt > since.undoneAt)));
    if (!moved) return { maxSeq, lastUndoneAt, changes: [] };
    const rows = await this.db.change.findMany({
      where: {
        tripId,
        OR: [{ seq: { gt: since.seq } }, { undoneAt: since.undoneAt ? { gt: since.undoneAt } : { not: null } }],
      },
      orderBy: { seq: "asc" },
      // The snapshots stay in the database: the feed only needs these.
      select: { id: true, seq: true, actorKind: true, actorLabel: true, actorUserId: true, summary: true, undoneAt: true },
    });
    return {
      maxSeq,
      lastUndoneAt,
      changes: rows.map((r) => ({ ...r, actorKind: r.actorKind as CreatedBy })),
    };
  }
}
