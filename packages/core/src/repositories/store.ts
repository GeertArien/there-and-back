import type { PrismaClient } from "@prisma/client";
import { PrismaImageCacheRepository } from "../images/cache.prisma.js";
import { PrismaChangeRepository } from "./change-repository.js";
import { PrismaConversationRepository } from "./conversation-repository.js";
import type { Db } from "./db.js";
import { PrismaItineraryRepository } from "./itinerary-repository.js";
import { PrismaPlaceRepository } from "./place-repository.js";
import { PrismaTripRepository } from "./trip-repository.js";
import {
  PrismaAccessTokenRepository,
  PrismaMemberRepository,
  PrismaSessionRepository,
  PrismaUserRepository,
} from "./user-repository.js";
import type { Repositories, Store } from "./types.js";

function repositories(db: Db): Repositories {
  return {
    trips: new PrismaTripRepository(db),
    itineraries: new PrismaItineraryRepository(db),
    places: new PrismaPlaceRepository(db),
    changes: new PrismaChangeRepository(db),
    users: new PrismaUserRepository(db),
    members: new PrismaMemberRepository(db),
    sessions: new PrismaSessionRepository(db),
    tokens: new PrismaAccessTokenRepository(db),
    imageCache: new PrismaImageCacheRepository(db),
    conversations: new PrismaConversationRepository(db),
  };
}

/** The Prisma-backed store: the one place that turns a client into repositories. */
export function createPrismaStore(db: PrismaClient): Store {
  // One transaction at a time per store. Each mutation reads, then writes,
  // and SQLite has a single writer: several interactive transactions at once
  // wait on each other until Prisma times them out (clock-compass #105).
  // Queued, each takes a few milliseconds.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    ...repositories(db),
    transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T> {
      const run = () => db.$transaction((tx) => work(repositories(tx)));
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
