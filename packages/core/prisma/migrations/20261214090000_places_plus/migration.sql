-- Stars, regions and pictures for places (decision 56).
--
-- The schema part is what `prisma migrate diff` generates; the one change by
-- hand is the copy into the new Place table: `starred` becomes `stars`, a
-- star (which so far meant "favourite") as 3, no star as 0. Region and
-- country start empty with regionSource '' (not looked up), so the server's
-- background fill looks them up after start; no network call happens here.
--
-- Old Change rows keep `starred` in their place snapshots; undo reads it as
-- 3 or 0 (see placeFromSnapshot in src/services/change-log.ts).

-- CreateTable
CREATE TABLE "PlaceImageCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "lat" REAL NOT NULL,
    "lon" REAL NOT NULL,
    "version" INTEGER NOT NULL,
    "images" JSONB NOT NULL,
    "fetchedAt" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Place" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tripId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "lat" REAL NOT NULL,
    "lon" REAL NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "stars" INTEGER NOT NULL DEFAULT 0,
    "region" TEXT NOT NULL DEFAULT '',
    "country" TEXT NOT NULL DEFAULT '',
    "regionSource" TEXT NOT NULL DEFAULT '',
    "coverImageUrl" TEXT,
    "hiddenImageUrls" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Place_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Place" ("createdAt", "description", "id", "lat", "lon", "name", "tripId", "updatedAt", "stars")
SELECT "createdAt", "description", "id", "lat", "lon", "name", "tripId", "updatedAt",
       CASE WHEN "starred" THEN 3 ELSE 0 END
FROM "Place";
DROP TABLE "Place";
ALTER TABLE "new_Place" RENAME TO "Place";
CREATE INDEX "Place_tripId_lat_lon_idx" ON "Place"("tripId", "lat", "lon");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "PlaceImageCache_provider_nameKey_lat_lon_key" ON "PlaceImageCache"("provider", "nameKey", "lat", "lon");
