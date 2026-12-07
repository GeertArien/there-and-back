-- Legs know their crossings (ferries, shuttle trains). Written by hand as two
-- ADD COLUMNs instead of Prisma's table rebuild: same result, and existing
-- rows stay where they are. They get detail 0, which the leg service reads
-- as "fetch again", so cached legs gain their crossings on the next read.

-- AlterTable
ALTER TABLE "LegCache" ADD COLUMN "crossings" JSONB;

-- AlterTable
ALTER TABLE "LegCache" ADD COLUMN "detail" INTEGER NOT NULL DEFAULT 0;
