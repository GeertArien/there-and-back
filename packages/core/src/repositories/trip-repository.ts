import type { Prisma, Trip } from "@prisma/client";
import type { Db } from "./db.js";
import type { TransportMode, TripFields, TripRecord, TripRepository } from "./types.js";

/** Json columns come back as unknown JSON; the service only ever writes string lists. */
function stringList(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function toRecord(row: Trip): TripRecord {
  return {
    id: row.id,
    title: row.title,
    brief: row.brief,
    startDate: row.startDate,
    originName: row.originName,
    originLat: row.originLat,
    originLon: row.originLon,
    transportMode: row.transportMode as TransportMode,
    totalNights: row.totalNights,
    maxDriveHoursPerLeg: row.maxDriveHoursPerLeg,
    paceRules: row.paceRules,
    interests: stringList(row.interests),
    constraints: stringList(row.constraints),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaTripRepository implements TripRepository {
  constructor(private readonly db: Db) {}

  async list(): Promise<TripRecord[]> {
    const rows = await this.db.trip.findMany({ orderBy: { createdAt: "desc" } });
    return rows.map(toRecord);
  }

  async listForUser(userId: string): Promise<TripRecord[]> {
    const rows = await this.db.trip.findMany({ where: { members: { some: { userId } } }, orderBy: { createdAt: "desc" } });
    return rows.map(toRecord);
  }

  async findById(id: string): Promise<TripRecord | null> {
    const row = await this.db.trip.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async create(fields: TripFields): Promise<TripRecord> {
    return toRecord(await this.db.trip.create({ data: fields }));
  }

  async update(id: string, fields: Partial<TripFields>): Promise<TripRecord> {
    return toRecord(await this.db.trip.update({ where: { id }, data: fields }));
  }
}
