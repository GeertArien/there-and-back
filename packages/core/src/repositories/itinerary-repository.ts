import type { Idea, Itinerary, Prisma, Stop } from "@prisma/client";
import type { Db } from "./db.js";
import type {
  CreatedBy,
  IdeaRecord,
  ItineraryRecord,
  ItineraryRepository,
  NewIdea,
  NewItinerary,
  NewStop,
  StopRecord,
} from "./types.js";

const stopsWithIdeas = {
  orderBy: { position: "asc" },
  include: { ideas: { orderBy: { position: "asc" } } },
} satisfies Prisma.Itinerary$stopsArgs;

const withStops = { stops: stopsWithIdeas } satisfies Prisma.ItineraryInclude;

function ideaRecord(row: Idea): IdeaRecord {
  return {
    id: row.id,
    stopId: row.stopId,
    title: row.title,
    note: row.note,
    link: row.link,
    bookAhead: row.bookAhead,
    position: row.position,
    createdAt: row.createdAt,
  };
}

function stopRecord(row: Stop & { ideas: Idea[] }): StopRecord {
  return {
    id: row.id,
    itineraryId: row.itineraryId,
    placeName: row.placeName,
    lat: row.lat,
    lon: row.lon,
    nights: row.nights,
    position: row.position,
    reason: row.reason,
    createdAt: row.createdAt,
    ideas: row.ideas.map(ideaRecord),
  };
}

function itineraryRecord(row: Itinerary & { stops: (Stop & { ideas: Idea[] })[] }): ItineraryRecord {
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
  };
}

function ideaCreate(idea: NewIdea, position: number): Prisma.IdeaCreateWithoutStopInput {
  return {
    title: idea.title,
    note: idea.note ?? "",
    link: idea.link ?? null,
    bookAhead: idea.bookAhead ?? false,
    position,
  };
}

function stopCreate(stop: NewStop, position: number): Prisma.StopCreateWithoutItineraryInput {
  return {
    placeName: stop.placeName,
    lat: stop.lat,
    lon: stop.lon,
    nights: stop.nights,
    reason: stop.reason ?? "",
    position,
    ideas: { create: (stop.ideas ?? []).map(ideaCreate) },
  };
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
    const row = await this.db.stop.findUnique({
      where: { id },
      include: { ideas: { orderBy: { position: "asc" } } },
    });
    return row ? stopRecord(row) : null;
  }

  async findIdea(id: string): Promise<IdeaRecord | null> {
    const row = await this.db.idea.findUnique({ where: { id } });
    return row ? ideaRecord(row) : null;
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
      include: { ideas: { orderBy: { position: "asc" } } },
    });
    return stopRecord(row);
  }

  async updateStop(
    id: string,
    data: { placeName?: string; lat?: number; lon?: number; nights?: number; reason?: string },
  ): Promise<void> {
    await this.db.stop.update({ where: { id }, data });
  }

  async placeStops(itineraryId: string, orderedStopIds: string[]): Promise<void> {
    // One by one: there is no unique index on (itineraryId, position), so the
    // order of the updates cannot collide.
    for (const [position, id] of orderedStopIds.entries()) {
      await this.db.stop.update({ where: { id }, data: { itineraryId, position } });
    }
  }

  async deleteStop(id: string): Promise<void> {
    await this.db.stop.delete({ where: { id } });
  }

  async createIdea(stopId: string, data: NewIdea & { position: number }): Promise<IdeaRecord> {
    const row = await this.db.idea.create({
      data: { ...ideaCreate(data, data.position), stop: { connect: { id: stopId } } },
    });
    return ideaRecord(row);
  }

  async updateIdea(
    id: string,
    data: { title?: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<void> {
    await this.db.idea.update({ where: { id }, data });
  }

  async placeIdeas(stopId: string, orderedIdeaIds: string[]): Promise<void> {
    for (const [position, id] of orderedIdeaIds.entries()) {
      await this.db.idea.update({ where: { id }, data: { stopId, position } });
    }
  }

  async deleteIdea(id: string): Promise<void> {
    await this.db.idea.delete({ where: { id } });
  }

  async restore(entries: Array<{ id: string; itinerary: ItineraryRecord | null }>): Promise<void> {
    const ids = entries.map((e) => e.id);
    const kept = entries.flatMap((e) => (e.itinerary ? [e.itinerary] : []));
    const stopIds = kept.flatMap((it) => it.stops.map((s) => s.id));

    // Clear the stops that are there now, and the snapshot's stops wherever
    // they are now (a moved stop lives in another itinerary of the scope).
    // Their ideas go with them through the cascade.
    await this.db.stop.deleteMany({
      where: { OR: [{ itineraryId: { in: ids } }, { id: { in: stopIds } }] },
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
            placeName: stop.placeName,
            lat: stop.lat,
            lon: stop.lon,
            nights: stop.nights,
            position: stop.position,
            reason: stop.reason,
            createdAt: stop.createdAt,
            ideas: {
              create: stop.ideas.map((idea) => ({
                id: idea.id,
                title: idea.title,
                note: idea.note,
                link: idea.link,
                bookAhead: idea.bookAhead,
                position: idea.position,
                createdAt: idea.createdAt,
              })),
            },
          },
        });
      }
    }
  }
}
