-- Chosen connections (decision 58): a new table only. Existing stops already
-- have positions 0..n-1 in their itinerary, which is exactly the shared
-- sequence of an itinerary without connections, so no data moves.

-- CreateTable
CREATE TABLE "Connection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itineraryId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "fromPlaceId" TEXT NOT NULL,
    "toPlaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "durationMinutes" INTEGER,
    "nightsOnBoard" INTEGER NOT NULL DEFAULT 0,
    "link" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Connection_itineraryId_fkey" FOREIGN KEY ("itineraryId") REFERENCES "Itinerary" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Connection_fromPlaceId_fkey" FOREIGN KEY ("fromPlaceId") REFERENCES "Place" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "Connection_toPlaceId_fkey" FOREIGN KEY ("toPlaceId") REFERENCES "Place" ("id") ON DELETE NO ACTION ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Connection_itineraryId_position_idx" ON "Connection"("itineraryId", "position");

-- CreateIndex
CREATE INDEX "Connection_fromPlaceId_idx" ON "Connection"("fromPlaceId");

-- CreateIndex
CREATE INDEX "Connection_toPlaceId_idx" ON "Connection"("toPlaceId");

