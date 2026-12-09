import type { Connection, Itinerary, Place, Prisma } from "@prisma/client";
import type { Db } from "./db.js";
import { ideaRecord, placeRow } from "./place-repository.js";
import type {
  ConnectionMode,
  ConnectionRecord,
  CreatedBy,
  ItemRef,
  ItineraryRecord,
  ItineraryRepository,
  ItineraryWithStopRows,
  NewConnection,
  NewItinerary,
  NewStop,
  StopRecord,
} from "./types.js";

// A stop with its place: the place's ideas, and only the number of its
// comments (the itinerary view shows the count, the place page the list).
const stopInclude = {
  place: {
    include: {
      ideas: { orderBy: { position: "asc" } },
      _count: { select: { comments: true } },
    },
  },
} satisfies Prisma.StopInclude;

type StopRow = Prisma.StopGetPayload<{ include: typeof stopInclude }>;

// A connection with the two places it joins (decision 59).
const connectionInclude = { fromPlace: true, toPlace: true } satisfies Prisma.ConnectionInclude;

type ConnectionRowWithPlaces = Connection & { fromPlace: Place; toPlace: Place };

const withStops = {
  stops: { orderBy: { position: "asc" }, include: stopInclude },
  connections: { orderBy: { position: "asc" }, include: connectionInclude },
} satisfies Prisma.ItineraryInclude;

export function connectionRecord(row: ConnectionRowWithPlaces): ConnectionRecord {
  return {
    id: row.id,
    itineraryId: row.itineraryId,
    position: row.position,
    fromPlaceId: row.fromPlaceId,
    toPlaceId: row.toPlaceId,
    mode: row.mode as ConnectionMode,
    name: row.name,
    durationMinutes: row.durationMinutes,
    nightsOnBoard: row.nightsOnBoard,
    link: row.link,
    note: row.note,
    createdAt: row.createdAt,
    fromPlace: placeRow(row.fromPlace),
    toPlace: placeRow(row.toPlace),
  };
}

function stopRecord(row: StopRow): StopRecord {
  return {
    id: row.id,
    itineraryId: row.itineraryId,
    placeId: row.placeId,
    nights: row.nights,
    position: row.position,
    createdAt: row.createdAt,
    place: {
      ...placeRow(row.place),
      ideas: row.place.ideas.map(ideaRecord),
      commentsCount: row.place._count.comments,
    },
  };
}

function itineraryRecord(row: Itinerary & { stops: StopRow[]; connections: ConnectionRowWithPlaces[] }): ItineraryRecord {
  return {
    id: row.id,
    tripId: row.tripId,
    name: row.name,
    theme: row.theme,
    chosen: row.chosen,
    copiedFromId: row.copiedFromId,
    createdBy: row.createdBy as CreatedBy,
    position: row.position,
    createdAt: row.createdAt,
    stops: row.stops.map(stopRecord),
    connections: row.connections.map(connectionRecord),
  };
}

function connectionData(data: Partial<NewConnection>): Prisma.ConnectionUpdateInput {
  const { fromPlaceId, toPlaceId, ...fields } = data;
  return {
    ...fields,
    ...(fromPlaceId !== undefined ? { fromPlace: { connect: { id: fromPlaceId } } } : {}),
    ...(toPlaceId !== undefined ? { toPlace: { connect: { id: toPlaceId } } } : {}),
  };
}

function stopCreate(stop: NewStop, position: number): Prisma.StopCreateWithoutItineraryInput {
  return { place: { connect: { id: stop.placeId } }, nights: stop.nights, position };
}

export class PrismaItineraryRepository implements ItineraryRepository {
  constructor(private readonly db: Db) {}

  async listByTrip(tripId: string): Promise<ItineraryRecord[]> {
    const rows = await this.db.itinerary.findMany({
      where: { tripId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      include: withStops,
    });
    return rows.map(itineraryRecord);
  }

  async findById(id: string): Promise<ItineraryRecord | null> {
    const row = await this.db.itinerary.findUnique({ where: { id }, include: withStops });
    return row ? itineraryRecord(row) : null;
  }

  async findStop(id: string): Promise<StopRecord | null> {
    const row = await this.db.stop.findUnique({ where: { id }, include: stopInclude });
    return row ? stopRecord(row) : null;
  }

  async nextPosition(tripId: string): Promise<number> {
    const top = await this.db.itinerary.aggregate({ where: { tripId }, _max: { position: true } });
    return (top._max.position ?? -1) + 1;
  }

  async create(data: NewItinerary & { position: number }): Promise<ItineraryRecord> {
    const row = await this.db.itinerary.create({
      data: {
        trip: { connect: { id: data.tripId } },
        name: data.name,
        theme: data.theme,
        createdBy: data.createdBy,
        copiedFromId: data.copiedFromId ?? null,
        position: data.position,
        stops: { create: data.stops.map(stopCreate) },
      },
      include: withStops,
    });
    return itineraryRecord(row);
  }

  async update(id: string, data: { name?: string; theme?: string; chosen?: boolean }): Promise<void> {
    await this.db.itinerary.update({ where: { id }, data });
  }

  async delete(id: string): Promise<void> {
    await this.db.itinerary.delete({ where: { id } });
  }

  async createStop(itineraryId: string, data: NewStop & { position: number }): Promise<StopRecord> {
    const row = await this.db.stop.create({
      data: { ...stopCreate(data, data.position), itinerary: { connect: { id: itineraryId } } },
      include: stopInclude,
    });
    return stopRecord(row);
  }

  async updateStop(id: string, data: { placeId?: string; nights?: number }): Promise<void> {
    await this.db.stop.update({ where: { id }, data });
  }

  async placeItems(itineraryId: string, ordered: ItemRef[]): Promise<void> {
    // One by one: there is no unique index on (itineraryId, position), so the
    // order of the updates cannot collide.
    for (const [position, item] of ordered.entries()) {
      if (item.type === "stop") {
        await this.db.stop.update({ where: { id: item.id }, data: { itineraryId, position } });
      } else {
        await this.db.connection.update({ where: { id: item.id }, data: { itineraryId, position } });
      }
    }
  }

  async deleteStop(id: string): Promise<void> {
    await this.db.stop.delete({ where: { id } });
  }

  async findConnection(id: string): Promise<ConnectionRecord | null> {
    const row = await this.db.connection.findUnique({ where: { id }, include: connectionInclude });
    return row ? connectionRecord(row) : null;
  }

  async createConnection(itineraryId: string, data: NewConnection & { position: number }): Promise<ConnectionRecord> {
    const row = await this.db.connection.create({
      data: {
        itinerary: { connect: { id: itineraryId } },
        fromPlace: { connect: { id: data.fromPlaceId } },
        toPlace: { connect: { id: data.toPlaceId } },
        position: data.position,
        mode: data.mode,
        name: data.name,
        durationMinutes: data.durationMinutes,
        nightsOnBoard: data.nightsOnBoard,
        link: data.link,
        note: data.note,
      },
      include: connectionInclude,
    });
    return connectionRecord(row);
  }

  async updateConnection(id: string, data: Partial<NewConnection>): Promise<void> {
    await this.db.connection.update({ where: { id }, data: connectionData(data) });
  }

  async deleteConnection(id: string): Promise<void> {
    await this.db.connection.delete({ where: { id } });
  }

  async restore(entries: Array<{ id: string; itinerary: ItineraryWithStopRows | null }>): Promise<void> {
    const ids = entries.map((e) => e.id);
    const kept = entries.flatMap((e) => (e.itinerary ? [e.itinerary] : []));
    const stopIds = kept.flatMap((it) => it.stops.map((s) => s.id));
    const connectionIds = kept.flatMap((it) => it.connections.map((c) => c.id));

    // Clear the stops and connections that are there now, and the
    // snapshot's own wherever they are now (a moved stop lives in another
    // itinerary of the scope).
    await this.db.stop.deleteMany({
      where: { OR: [{ itineraryId: { in: ids } }, { id: { in: stopIds } }] },
    });
    await this.db.connection.deleteMany({
      where: { OR: [{ itineraryId: { in: ids } }, { id: { in: connectionIds } }] },
    });

    for (const { id, itinerary } of entries) {
      if (!itinerary) {
        await this.db.itinerary.deleteMany({ where: { id } });
        continue;
      }
      const fields = {
        name: itinerary.name,
        theme: itinerary.theme,
        chosen: itinerary.chosen,
        copiedFromId: itinerary.copiedFromId,
        createdBy: itinerary.createdBy,
        position: itinerary.position,
        createdAt: itinerary.createdAt,
      };
      await this.db.itinerary.upsert({
        where: { id },
        create: { id, trip: { connect: { id: itinerary.tripId } }, ...fields },
        update: fields,
      });
      for (const stop of itinerary.stops) {
        await this.db.stop.create({
          data: {
            id: stop.id,
            itinerary: { connect: { id } },
            place: { connect: { id: stop.placeId } },
            nights: stop.nights,
            position: stop.position,
            createdAt: stop.createdAt,
          },
        });
      }
      for (const c of itinerary.connections) {
        await this.db.connection.create({
          data: {
            id: c.id,
            itinerary: { connect: { id } },
            fromPlace: { connect: { id: c.fromPlaceId } },
            toPlace: { connect: { id: c.toPlaceId } },
            position: c.position,
            mode: c.mode,
            name: c.name,
            durationMinutes: c.durationMinutes,
            nightsOnBoard: c.nightsOnBoard,
            link: c.link,
            note: c.note,
            createdAt: c.createdAt,
          },
        });
      }
    }
  }
}
