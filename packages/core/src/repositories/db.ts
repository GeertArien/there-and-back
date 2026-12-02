import type { Prisma, PrismaClient } from "@prisma/client";

/** Either the client or the client inside a transaction; repositories work on both. */
export type Db = PrismaClient | Prisma.TransactionClient;
