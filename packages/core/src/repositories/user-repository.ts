import type { AccessToken, Session, User } from "@prisma/client";
import type { Db } from "./db.js";
import type {
  AccessTokenRecord,
  AccessTokenRepository,
  MemberRecord,
  MemberRepository,
  NewUser,
  SessionRecord,
  SessionRepository,
  TripRefKind,
  TripRole,
  UserRecord,
  UserRepository,
} from "./types.js";

// Users, trip members, sessions and personal access tokens (decision 51).

function toUser(row: User): UserRecord {
  return {
    id: row.id,
    issuer: row.issuer,
    subject: row.subject,
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    isAdmin: row.isAdmin,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
  };
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string): Promise<UserRecord | null> {
    const row = await this.db.user.findUnique({ where: { id } });
    return row ? toUser(row) : null;
  }

  async findBySubject(issuer: string, subject: string): Promise<UserRecord | null> {
    const row = await this.db.user.findUnique({ where: { issuer_subject: { issuer, subject } } });
    return row ? toUser(row) : null;
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const row = await this.db.user.findUnique({ where: { username } });
    return row ? toUser(row) : null;
  }

  async list(): Promise<UserRecord[]> {
    return (await this.db.user.findMany({ orderBy: { username: "asc" } })).map(toUser);
  }

  count(): Promise<number> {
    return this.db.user.count();
  }

  async create(data: NewUser): Promise<UserRecord> {
    return toUser(await this.db.user.create({ data }));
  }

  async update(id: string, data: Partial<Omit<NewUser, "issuer" | "subject">> & { lastSeenAt?: Date }): Promise<UserRecord> {
    return toUser(await this.db.user.update({ where: { id }, data }));
  }
}

type MemberRow = { tripId: string; userId: string; role: string; createdAt: Date; user: { username: string; displayName: string } };

function toMember(row: MemberRow): MemberRecord {
  return {
    tripId: row.tripId,
    userId: row.userId,
    role: row.role as TripRole,
    createdAt: row.createdAt,
    username: row.user.username,
    displayName: row.user.displayName,
  };
}

/** Owner first, then by when they joined. */
const byRole = (a: MemberRecord, b: MemberRecord) =>
  (a.role === "owner" ? 0 : 1) - (b.role === "owner" ? 0 : 1) || a.createdAt.getTime() - b.createdAt.getTime();

const withUser = { user: { select: { username: true, displayName: true } } } as const;

export class PrismaMemberRepository implements MemberRepository {
  constructor(private readonly db: Db) {}

  async listByTrip(tripId: string): Promise<MemberRecord[]> {
    return this.listByTrips([tripId]);
  }

  async listByTrips(tripIds: string[]): Promise<MemberRecord[]> {
    if (tripIds.length === 0) return [];
    const rows = await this.db.tripMember.findMany({ where: { tripId: { in: tripIds } }, include: withUser });
    return rows.map(toMember).sort(byRole);
  }

  async find(tripId: string, userId: string): Promise<MemberRecord | null> {
    const row = await this.db.tripMember.findUnique({ where: { tripId_userId: { tripId, userId } }, include: withUser });
    return row ? toMember(row) : null;
  }

  async add(tripId: string, userId: string, role: TripRole): Promise<void> {
    await this.db.tripMember.create({ data: { tripId, userId, role } });
  }

  async remove(tripId: string, userId: string): Promise<void> {
    await this.db.tripMember.deleteMany({ where: { tripId, userId } });
  }

  async adoptOwnerless(userId: string): Promise<string[]> {
    const trips = await this.db.trip.findMany({ where: { members: { none: { role: "owner" } } }, select: { id: true } });
    for (const { id } of trips) {
      // Normally a trip without an owner has no members at all; should this
      // user already be a member, they become its owner.
      await this.db.tripMember.upsert({
        where: { tripId_userId: { tripId: id, userId } },
        create: { tripId: id, userId, role: "owner" },
        update: { role: "owner" },
      });
    }
    return trips.map((t) => t.id);
  }

  async tripOf(kind: TripRefKind, id: string): Promise<string | null> {
    switch (kind) {
      case "trip":
        return (await this.db.trip.findUnique({ where: { id }, select: { id: true } }))?.id ?? null;
      case "itinerary":
        return (await this.db.itinerary.findUnique({ where: { id }, select: { tripId: true } }))?.tripId ?? null;
      case "stop":
        return (await this.db.stop.findUnique({ where: { id }, select: { itinerary: { select: { tripId: true } } } }))?.itinerary.tripId ?? null;
      case "connection":
        return (await this.db.connection.findUnique({ where: { id }, select: { itinerary: { select: { tripId: true } } } }))?.itinerary.tripId ?? null;
      case "place":
        return (await this.db.place.findUnique({ where: { id }, select: { tripId: true } }))?.tripId ?? null;
      case "idea":
        return (await this.db.idea.findUnique({ where: { id }, select: { place: { select: { tripId: true } } } }))?.place.tripId ?? null;
      case "comment":
        return (await this.db.placeComment.findUnique({ where: { id }, select: { place: { select: { tripId: true } } } }))?.place.tripId ?? null;
      case "change":
        return (await this.db.change.findUnique({ where: { id }, select: { tripId: true } }))?.tripId ?? null;
    }
  }
}

const toSession = (row: Session): SessionRecord => ({ id: row.id, userId: row.userId, createdAt: row.createdAt, expiresAt: row.expiresAt });

export class PrismaSessionRepository implements SessionRepository {
  constructor(private readonly db: Db) {}

  async create(data: { id: string; userId: string; expiresAt: Date }): Promise<SessionRecord> {
    return toSession(await this.db.session.create({ data }));
  }

  async find(id: string): Promise<SessionRecord | null> {
    const row = await this.db.session.findUnique({ where: { id } });
    return row ? toSession(row) : null;
  }

  async extend(id: string, expiresAt: Date): Promise<void> {
    await this.db.session.updateMany({ where: { id }, data: { expiresAt } });
  }

  async delete(id: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id } });
  }

  async deleteExpired(now: Date): Promise<number> {
    return (await this.db.session.deleteMany({ where: { expiresAt: { lte: now } } })).count;
  }
}

const toToken = (row: AccessToken): AccessTokenRecord => ({
  id: row.id,
  userId: row.userId,
  name: row.name,
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
});

export class PrismaAccessTokenRepository implements AccessTokenRepository {
  constructor(private readonly db: Db) {}

  async create(data: { userId: string; name: string; tokenHash: string }): Promise<AccessTokenRecord> {
    return toToken(await this.db.accessToken.create({ data }));
  }

  async listByUser(userId: string): Promise<AccessTokenRecord[]> {
    return (await this.db.accessToken.findMany({ where: { userId }, orderBy: { createdAt: "desc" } })).map(toToken);
  }

  async findByHash(tokenHash: string): Promise<AccessTokenRecord | null> {
    const row = await this.db.accessToken.findUnique({ where: { tokenHash } });
    return row ? toToken(row) : null;
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.db.accessToken.updateMany({ where: { id }, data: { lastUsedAt: at } });
  }

  async delete(userId: string, id: string): Promise<boolean> {
    return (await this.db.accessToken.deleteMany({ where: { id, userId } })).count > 0;
  }
}
