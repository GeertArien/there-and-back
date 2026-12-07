-- Places (decision 48). A stop no longer holds its own name, coordinates,
-- reason and ideas: it points at a place of its trip, which holds them, so
-- "Bath" in three itineraries is one place.
--
-- The schema part is what `prisma migrate diff` generates; the data part in
-- between is written by hand. For each trip, stops at the same rounded
-- coordinates become one place:
--   - name: the most common name among those stops (ties: the name of the
--     oldest stop, then alphabetical);
--   - description: the longest non-empty reason (ties: the oldest stop);
--   - starred: false; createdAt: the oldest stop's, updatedAt: the newest.
-- Their ideas move to the place in stop order (oldest stop first, each
-- stop's own order kept); an idea with the same title (ignoring case and
-- surrounding spaces) and the same link as an earlier one is a duplicate and
-- is dropped, so the first one stays with its id. Stops keep their ids.
--
-- Old Change rows keep their snapshots in the old shape. They have no
-- version, and undo refuses them with a clear message instead of writing
-- them back.

-- CreateTable
CREATE TABLE "Place" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tripId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "lat" REAL NOT NULL,
    "lon" REAL NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "starred" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Place_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PlaceComment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "placeId" TEXT NOT NULL,
    "authorKind" TEXT NOT NULL,
    "authorLabel" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PlaceComment_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Data: one place per trip and rounded coordinate pair. The ids look like
-- the app's own ('c' and 24 characters); the UNIQUE makes a collision fail
-- the migration instead of merging two places.
CREATE TABLE "_PlaceGroup" (
    "placeId" TEXT NOT NULL PRIMARY KEY,
    "tripId" TEXT NOT NULL,
    "lat" REAL NOT NULL,
    "lon" REAL NOT NULL,
    UNIQUE ("tripId", "lat", "lon")
);
INSERT INTO "_PlaceGroup" ("placeId", "tripId", "lat", "lon")
SELECT 'c' || lower(hex(randomblob(12))), "tripId", "lat", "lon"
FROM (
    SELECT DISTINCT i."tripId" AS "tripId", ROUND(s."lat", 5) AS "lat", ROUND(s."lon", 5) AS "lon"
    FROM "Stop" s JOIN "Itinerary" i ON i."id" = s."itineraryId"
);

-- Which place each stop becomes.
CREATE TABLE "_StopPlace" (
    "stopId" TEXT NOT NULL PRIMARY KEY,
    "placeId" TEXT NOT NULL
);
INSERT INTO "_StopPlace" ("stopId", "placeId")
SELECT s."id", g."placeId"
FROM "Stop" s
JOIN "Itinerary" i ON i."id" = s."itineraryId"
JOIN "_PlaceGroup" g ON g."tripId" = i."tripId" AND g."lat" = ROUND(s."lat", 5) AND g."lon" = ROUND(s."lon", 5);

INSERT INTO "Place" ("id", "tripId", "name", "lat", "lon", "description", "starred", "createdAt", "updatedAt")
SELECT
    g."placeId",
    g."tripId",
    (SELECT s."placeName" FROM "Stop" s JOIN "_StopPlace" sp ON sp."stopId" = s."id"
      WHERE sp."placeId" = g."placeId"
      GROUP BY s."placeName"
      ORDER BY COUNT(*) DESC, MIN(s."createdAt") ASC, s."placeName" ASC
      LIMIT 1),
    g."lat",
    g."lon",
    COALESCE(
      (SELECT s."reason" FROM "Stop" s JOIN "_StopPlace" sp ON sp."stopId" = s."id"
        WHERE sp."placeId" = g."placeId" AND trim(s."reason") <> ''
        ORDER BY length(trim(s."reason")) DESC, s."createdAt" ASC, s."id" ASC
        LIMIT 1),
      ''),
    false,
    (SELECT MIN(s."createdAt") FROM "Stop" s JOIN "_StopPlace" sp ON sp."stopId" = s."id" WHERE sp."placeId" = g."placeId"),
    (SELECT MAX(s."updatedAt") FROM "Stop" s JOIN "_StopPlace" sp ON sp."stopId" = s."id" WHERE sp."placeId" = g."placeId")
FROM "_PlaceGroup" g;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Idea" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "placeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "link" TEXT,
    "bookAhead" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Idea_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
-- `dup` numbers the copies of one idea at one place; only the first stays.
-- Positions are then 0..n-1 per place, in stop order.
INSERT INTO "new_Idea" ("id", "placeId", "title", "note", "link", "bookAhead", "position", "createdAt", "updatedAt")
SELECT "id", "placeId", "title", "note", "link", "bookAhead",
       ROW_NUMBER() OVER (PARTITION BY "placeId" ORDER BY "ord") - 1,
       "createdAt", "updatedAt"
FROM (
    SELECT i."id", sp."placeId", i."title", i."note", i."link", i."bookAhead", i."createdAt", i."updatedAt",
           ROW_NUMBER() OVER (
             PARTITION BY sp."placeId"
             ORDER BY s."createdAt", s."id", i."position", i."id") AS "ord",
           ROW_NUMBER() OVER (
             PARTITION BY sp."placeId", lower(trim(i."title")), IFNULL(i."link", '')
             ORDER BY s."createdAt", s."id", i."position", i."id") AS "dup"
    FROM "Idea" i
    JOIN "Stop" s ON s."id" = i."stopId"
    JOIN "_StopPlace" sp ON sp."stopId" = s."id"
)
WHERE "dup" = 1;
DROP TABLE "Idea";
ALTER TABLE "new_Idea" RENAME TO "Idea";
CREATE INDEX "Idea_placeId_position_idx" ON "Idea"("placeId", "position");
CREATE TABLE "new_Stop" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itineraryId" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "nights" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Stop_itineraryId_fkey" FOREIGN KEY ("itineraryId") REFERENCES "Itinerary" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Stop_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place" ("id") ON DELETE NO ACTION ON UPDATE CASCADE
);
INSERT INTO "new_Stop" ("createdAt", "id", "itineraryId", "placeId", "nights", "position", "updatedAt")
SELECT s."createdAt", s."id", s."itineraryId", sp."placeId", s."nights", s."position", s."updatedAt"
FROM "Stop" s JOIN "_StopPlace" sp ON sp."stopId" = s."id";
DROP TABLE "Stop";
ALTER TABLE "new_Stop" RENAME TO "Stop";
CREATE INDEX "Stop_itineraryId_position_idx" ON "Stop"("itineraryId", "position");
CREATE INDEX "Stop_placeId_idx" ON "Stop"("placeId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

DROP TABLE "_StopPlace";
DROP TABLE "_PlaceGroup";

-- CreateIndex
CREATE INDEX "Place_tripId_lat_lon_idx" ON "Place"("tripId", "lat", "lon");

-- CreateIndex
CREATE INDEX "PlaceComment_placeId_createdAt_idx" ON "PlaceComment"("placeId", "createdAt");
