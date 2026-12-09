import type { Idea, Place, PlaceComment, Prisma } from "@prisma/client";
import { ideaKind, type IdeaKind } from "../services/idea-kinds.js";
import type { Db } from "./db.js";
import type {
  CommentRecord,
  CreatedBy,
  IdeaRecord,
  NewComment,
  NewIdea,
  NewPlace,
  PlaceFields,
  PlaceRecord,
  PlaceRepository,
  PlaceRow,
  PlaceUse,
  PortUse,
  RegionSource,
} from "./types.js";

export function ideaRecord(row: Idea): IdeaRecord {
  return {
    id: row.id,
    placeId: row.placeId,
    title: row.title,
    note: row.note,
    link: row.link,
    kind: ideaKind(row.kind),
    bookAhead: row.bookAhead,
    position: row.position,
    createdAt: row.createdAt,
  };
}

export function placeRow(row: Place): PlaceRow {
  return {
    id: row.id,
    tripId: row.tripId,
    name: row.name,
    lat: row.lat,
    lon: row.lon,
    description: row.description,
    stars: row.stars,
    region: row.region,
    country: row.country,
    regionSource: regionSource(row.regionSource),
    coverImageUrl: row.coverImageUrl,
    hiddenImageUrls: readUrls(row.hiddenImageUrls),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function regionSource(value: string): RegionSource {
  return value === "lookup" || value === "manual" ? value : "";
}

/** The stored JSON text of a URL list; anything unreadable is an empty list. */
function readUrls(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Place fields as columns: the URL list is stored as JSON text (see schema.prisma). */
function placeColumns(data: Partial<PlaceFields>): Prisma.PlaceUpdateInput {
  const { hiddenImageUrls, ...rest } = data;
  return { ...rest, ...(hiddenImageUrls !== undefined ? { hiddenImageUrls: JSON.stringify(hiddenImageUrls) } : {}) };
}

function commentRecord(row: PlaceComment): CommentRecord {
  return {
    id: row.id,
    placeId: row.placeId,
    authorKind: row.authorKind as CreatedBy,
    authorLabel: row.authorLabel,
    text: row.text,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const withAll = {
  ideas: { orderBy: { position: "asc" } },
  comments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.PlaceInclude;

function placeRecord(row: Place & { ideas: Idea[]; comments: PlaceComment[] }): PlaceRecord {
  return { ...placeRow(row), ideas: row.ideas.map(ideaRecord), comments: row.comments.map(commentRecord) };
}

function ideaCreate(idea: NewIdea, position: number) {
  return {
    title: idea.title,
    note: idea.note ?? "",
    link: idea.link ?? null,
    kind: idea.kind ?? "other",
    bookAhead: idea.bookAhead ?? false,
    position,
  };
}

export class PrismaPlaceRepository implements PlaceRepository {
  constructor(private readonly db: Db) {}

  async listByTrip(tripId: string): Promise<PlaceRecord[]> {
    const rows = await this.db.place.findMany({
      where: { tripId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: withAll,
    });
    return rows.map(placeRecord);
  }

  async findById(id: string): Promise<PlaceRecord | null> {
    const row = await this.db.place.findUnique({ where: { id }, include: withAll });
    return row ? placeRecord(row) : null;
  }

  async findAt(tripId: string, lat: number, lon: number): Promise<PlaceRow[]> {
    const rows = await this.db.place.findMany({
      where: { tripId, lat, lon },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(placeRow);
  }

  async uses(placeIds: string[]): Promise<PlaceUse[]> {
    if (placeIds.length === 0) return [];
    const rows = await this.db.stop.findMany({
      where: { placeId: { in: placeIds } },
      include: { itinerary: { select: { id: true, name: true, position: true, createdAt: true } } },
    });
    return rows
      .sort(
        (a, b) =>
          a.itinerary.position - b.itinerary.position ||
          a.itinerary.createdAt.getTime() - b.itinerary.createdAt.getTime() ||
          a.position - b.position,
      )
      .map((r) => ({
        placeId: r.placeId,
        stopId: r.id,
        nights: r.nights,
        stopPosition: r.position,
        itineraryId: r.itinerary.id,
        itineraryName: r.itinerary.name,
        itineraryPosition: r.itinerary.position,
      }));
  }

  async portUses(placeIds: string[]): Promise<PortUse[]> {
    if (placeIds.length === 0) return [];
    const rows = await this.db.connection.findMany({
      where: { OR: [{ fromPlaceId: { in: placeIds } }, { toPlaceId: { in: placeIds } }] },
      include: { itinerary: { select: { id: true, name: true, position: true, createdAt: true } } },
    });
    const wanted = new Set(placeIds);
    return rows
      .sort(
        (a, b) =>
          a.itinerary.position - b.itinerary.position ||
          a.itinerary.createdAt.getTime() - b.itinerary.createdAt.getTime() ||
          a.position - b.position,
      )
      .flatMap((r) =>
        (["from", "to"] as const)
          .filter((end) => wanted.has(end === "from" ? r.fromPlaceId : r.toPlaceId))
          .map((end) => ({
            placeId: end === "from" ? r.fromPlaceId : r.toPlaceId,
            connectionId: r.id,
            connectionName: r.name,
            end,
            position: r.position,
            itineraryId: r.itinerary.id,
            itineraryName: r.itinerary.name,
            itineraryPosition: r.itinerary.position,
          })),
      );
  }

  async create(tripId: string, data: NewPlace): Promise<PlaceRecord> {
    const row = await this.db.place.create({
      data: {
        trip: { connect: { id: tripId } },
        name: data.name,
        lat: data.lat,
        lon: data.lon,
        description: data.description ?? "",
        // Known from the lookup that found the place; otherwise the
        // background fill looks them up (regionSource "").
        ...(data.region !== undefined || data.country !== undefined
          ? { region: data.region ?? "", country: data.country ?? "", regionSource: "lookup" }
          : {}),
      },
      include: withAll,
    });
    return placeRecord(row);
  }

  async update(id: string, data: Partial<PlaceFields>): Promise<void> {
    await this.db.place.update({ where: { id }, data: placeColumns(data) });
  }

  async listAllRows(): Promise<PlaceRow[]> {
    const rows = await this.db.place.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return rows.map(placeRow);
  }

  async fillRegion(id: string, at: { lat: number; lon: number }, values: { region: string; country: string }): Promise<boolean> {
    const row = await this.db.place.findUnique({ where: { id }, select: { updatedAt: true } });
    if (!row) return false;
    const { count } = await this.db.place.updateMany({
      where: { id, lat: at.lat, lon: at.lon, regionSource: "" },
      data: { region: values.region, country: values.country, regionSource: "lookup", updatedAt: row.updatedAt },
    });
    return count === 1;
  }

  async delete(id: string): Promise<void> {
    await this.db.place.delete({ where: { id } });
  }

  async findIdea(id: string): Promise<IdeaRecord | null> {
    const row = await this.db.idea.findUnique({ where: { id } });
    return row ? ideaRecord(row) : null;
  }

  async createIdea(placeId: string, data: NewIdea & { position: number }): Promise<IdeaRecord> {
    const row = await this.db.idea.create({
      data: { ...ideaCreate(data, data.position), place: { connect: { id: placeId } } },
    });
    return ideaRecord(row);
  }

  async updateIdea(
    id: string,
    data: { title?: string; note?: string; link?: string | null; kind?: IdeaKind; bookAhead?: boolean },
  ): Promise<void> {
    await this.db.idea.update({ where: { id }, data });
  }

  async placeIdeas(placeId: string, orderedIdeaIds: string[]): Promise<void> {
    for (const [position, id] of orderedIdeaIds.entries()) {
      await this.db.idea.update({ where: { id }, data: { placeId, position } });
    }
  }

  async deleteIdea(id: string): Promise<void> {
    await this.db.idea.delete({ where: { id } });
  }

  async findComment(id: string): Promise<CommentRecord | null> {
    const row = await this.db.placeComment.findUnique({ where: { id } });
    return row ? commentRecord(row) : null;
  }

  async createComment(placeId: string, data: NewComment): Promise<CommentRecord> {
    const row = await this.db.placeComment.create({
      data: { place: { connect: { id: placeId } }, ...data },
    });
    return commentRecord(row);
  }

  async updateComment(id: string, text: string): Promise<void> {
    await this.db.placeComment.update({ where: { id }, data: { text } });
  }

  async deleteComment(id: string): Promise<void> {
    await this.db.placeComment.delete({ where: { id } });
  }

  async restore(places: PlaceRecord[]): Promise<void> {
    for (const place of places) {
      const fields = {
        name: place.name,
        lat: place.lat,
        lon: place.lon,
        description: place.description,
        stars: place.stars,
        region: place.region,
        country: place.country,
        regionSource: place.regionSource,
        coverImageUrl: place.coverImageUrl,
        hiddenImageUrls: JSON.stringify(place.hiddenImageUrls),
        createdAt: place.createdAt,
      };
      await this.db.place.upsert({
        where: { id: place.id },
        create: { id: place.id, trip: { connect: { id: place.tripId } }, ...fields },
        update: fields,
      });
      // Replace what hangs off it: the ideas and comments there now, and the
      // snapshot's own wherever they are now.
      await this.db.idea.deleteMany({
        where: { OR: [{ placeId: place.id }, { id: { in: place.ideas.map((i) => i.id) } }] },
      });
      await this.db.placeComment.deleteMany({
        where: { OR: [{ placeId: place.id }, { id: { in: place.comments.map((c) => c.id) } }] },
      });
      for (const idea of place.ideas) {
        await this.db.idea.create({
          data: {
            id: idea.id,
            place: { connect: { id: place.id } },
            title: idea.title,
            note: idea.note,
            link: idea.link,
            kind: idea.kind,
            bookAhead: idea.bookAhead,
            position: idea.position,
            createdAt: idea.createdAt,
          },
        });
      }
      for (const comment of place.comments) {
        await this.db.placeComment.create({
          data: {
            id: comment.id,
            place: { connect: { id: place.id } },
            authorKind: comment.authorKind,
            authorLabel: comment.authorLabel,
            text: comment.text,
            createdAt: comment.createdAt,
            // A comment's updatedAt says when its text last changed, which is
            // part of what undo puts back (Prisma only sets it when absent).
            updatedAt: comment.updatedAt,
          },
        });
      }
    }
  }
}
